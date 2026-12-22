"""Payload sanitization and allowlist helpers for `/v1/*` Bearer-authenticated browser requests."""

from __future__ import annotations

import base64
import binascii
import re
from typing import Any

from fastapi import HTTPException

from app.platform.http_safe import redact_url_secrets, wrap_untrusted_web_page_context

BROWSER_FORBIDDEN_FIELDS = frozenset(
    {
        "provider",
        "provider_config",
        "providerConfig",
        "api_key",
        "apiKey",
        "current_file",
        "currentFile",
        "workspace_path",
        "workspacePath",
        "workspace_context",
        "workspaceContext",
        "workspace_file_snapshot",
        "workspaceFileSnapshot",
        "browser_page_context",
        "browserPageContext",
    }
)

MAX_BODY_BYTES = 1536 * 1024
MAX_MESSAGE_CHARS = 32_000
MAX_ID_CHARS = 200
MAX_NESTING_DEPTH = 4
MAX_LIST_ITEMS = 50
MAX_STRING_CHARS = 32_000
MAX_IMAGE_BASE64_CHARS = 240_000
MAX_IMAGE_DECODED_BYTES = 180_000
LANGUAGE_TAG_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
SAFE_RESOURCE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$")
PAGE_CONTEXT_LIMITS = {
    "url": 2048,
    "title": 240,
    "selection": 4000,
    "content": 24_000,
    "text": 24_000,
}
ALLOWED_RESOURCE_MODES = frozenset({"locate", "analyze", "download", "organize", "cards"})
ALLOWED_ANSWER_MODES = frozenset({"auto", "guided", "balanced", "direct"})
ALLOWED_BROWSER_INTENTS = frozenset({"coach", "plan", "task", "next_task"})
ALLOWED_IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"})
ALLOWED_NON_CODE_LANGUAGES = frozenset(
    {
        "markdown",
        "md",
        "text",
        "plaintext",
        "plain",
        "txt",
        "latex",
        "tex",
        "math",
        "theory",
        "paper",
        "essay",
        "prose",
        "writing",
    }
)


class InvalidBrowserPayload(ValueError):
    """A browser-lane body that exceeds size or nesting bounds."""


def bounded_copy(value: Any, *, depth: int = 0) -> Any:
    if depth > MAX_NESTING_DEPTH:
        raise InvalidBrowserPayload("nesting")
    if value is None or isinstance(value, bool) or isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if value == value and value not in (float("inf"), float("-inf")) else None
    if isinstance(value, str):
        if len(value) > MAX_STRING_CHARS:
            raise InvalidBrowserPayload("string")
        return value
    if isinstance(value, list):
        if len(value) > MAX_LIST_ITEMS:
            raise InvalidBrowserPayload("list")
        return [bounded_copy(item, depth=depth + 1) for item in value]
    if isinstance(value, dict):
        if len(value) > MAX_LIST_ITEMS:
            raise InvalidBrowserPayload("object")
        return {str(key)[:64]: bounded_copy(item, depth=depth + 1) for key, item in value.items()}
    return None


def clean_page_context(value: Any) -> dict[str, str] | None:
    if not isinstance(value, dict):
        return None
    context = {
        key: str(value.get(key) or "").strip()[:limit]
        for key, limit in PAGE_CONTEXT_LIMITS.items()
        if str(value.get(key) or "").strip()
    }
    return context or None


def build_page_context_text(context: dict[str, str] | None) -> str:
    if not isinstance(context, dict):
        return ""
    raw_url = str(context.get("url") or "").strip()
    url = redact_url_secrets(raw_url) if raw_url else ""
    title = str(context.get("title") or "").strip()
    selection = str(context.get("selection") or "").strip()
    page_body = str(context.get("content") or context.get("text") or "").strip()[:24_000]
    if not url and not title and not selection and not page_body:
        return ""
    sections: list[str] = ["[Current web page]"]
    if title:
        sections.append(f"Title: {title}")
    if url:
        sections.append(f"URL: {url}")
    if selection:
        sections.append("Selected text:")
        sections.extend(f"> {line}" for line in selection.splitlines() if line.strip())
    if page_body:
        sections.append("Page content:")
        sections.append(page_body)
    return wrap_untrusted_web_page_context("\n".join(sections))


def safe_opaque_id(value: str, label: str) -> str:
    cleaned = value.strip()
    if not cleaned or ".." in cleaned or not SAFE_RESOURCE_ID_RE.match(cleaned):
        raise HTTPException(
            status_code=422, detail={"code": f"invalid_{label}", "message": f"Invalid {label}."}
        )
    return cleaned


def clean_safe_resource_ids(raw: Any, *, limit: int = 12) -> list[str]:
    if not isinstance(raw, list):
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        candidate = item.strip()
        if SAFE_RESOURCE_ID_RE.match(candidate) and candidate not in seen:
            seen.add(candidate)
            cleaned.append(candidate)
        if len(cleaned) >= limit:
            break
    return cleaned


def build_allowlisted_payload(
    workspace_id: str,
    body: dict[str, Any],
    allowed: frozenset[str] | tuple[str, ...],
) -> dict[str, Any]:
    payload: dict[str, Any] = {"workspace_id": workspace_id}
    try:
        for key in allowed:
            if key in body and key not in BROWSER_FORBIDDEN_FIELDS:
                if key in {"page_context", "pageContext"}:
                    cleaned_ctx = clean_page_context(body[key])
                    if cleaned_ctx is not None:
                        payload[key] = cleaned_ctx
                    continue
                payload[key] = bounded_copy(body[key])
    except InvalidBrowserPayload as exc:
        raise HTTPException(
            status_code=413,
            detail={
                "code": "browser_payload_too_large",
                "message": f"The browser request body is too large ({exc}).",
            },
        ) from exc
    for key in BROWSER_FORBIDDEN_FIELDS:
        payload.pop(key, None)
    return payload


def apply_browser_message_fields(
    payload: dict[str, Any],
    body: dict[str, Any],
    *,
    runtime: Any,
    workspace_id: str,
    stream: bool,
) -> dict[str, Any]:
    message = payload.get("message")
    if not isinstance(message, str) or not message.strip():
        raise HTTPException(
            status_code=422, detail={"code": "message_required", "message": "A message is required."}
        )
    if len(message) > MAX_MESSAGE_CHARS:
        raise HTTPException(
            status_code=413,
            detail={"code": "browser_payload_too_large", "message": "The message is too long."},
        )
    payload["message"] = message
    for key in ("session_id", "stream_id", "request_id"):
        val = payload.get(key)
        if isinstance(val, str):
            payload[key] = val.strip()[:MAX_ID_CHARS]
        else:
            payload.pop(key, None)
    language = payload.get("response_language")
    if not (isinstance(language, str) and LANGUAGE_TAG_RE.match(language)):
        payload.pop("response_language", None)
    context = clean_page_context(body.get("page_context") or body.get("pageContext"))
    payload.pop("pageContext", None)
    payload.pop("page_context", None)
    payload["active_view"] = "coach"

    resource_ids = clean_safe_resource_ids(
        body.get("resource_ids") if "resource_ids" in body else body.get("resourceIds")
    )
    if resource_ids:
        payload["resource_ids"] = resource_ids
    raw_intent = (
        body.get("resource_composer_intent")
        if "resource_composer_intent" in body
        else body.get("resourceComposerIntent")
    )
    if isinstance(raw_intent, dict):
        mode = str(raw_intent.get("mode") or "").strip().lower()
        if mode in ALLOWED_RESOURCE_MODES:
            intent_ids = clean_safe_resource_ids(
                raw_intent.get("resource_ids")
                if "resource_ids" in raw_intent
                else raw_intent.get("resourceIds")
            )
            payload["resource_composer_intent"] = {
                "mode": mode,
                **({"resource_ids": intent_ids} if intent_ids else {}),
            }
    if "resource_ids" in payload or "resource_composer_intent" in payload:
        payload["active_view"] = "resources"

    raw_answer_mode = str(body.get("answer_mode") or body.get("answerMode") or "").strip().lower()
    if raw_answer_mode in ALLOWED_ANSWER_MODES:
        payload["answer_mode"] = raw_answer_mode
    raw_chat_intent = str(body.get("intent") or "").strip().lower()
    if raw_chat_intent in ALLOWED_BROWSER_INTENTS:
        payload["intent"] = raw_chat_intent
        if raw_chat_intent in {"plan", "task", "next_task"}:
            payload["mode"] = "turn"
        if (
            raw_chat_intent == "plan"
            and body.get("formal_plan_mutation") is not False
            and body.get("formalPlanMutation") is not False
        ):
            payload["formal_plan_mutation"] = True
    else:
        payload["mode"] = "message"
    if body.get("goal_mode") is True or body.get("goalMode") is True:
        payload["goal_mode"] = True
        goal_text = str(body.get("goal_text") or body.get("goalText") or "").strip()[:300]
        if goal_text:
            payload["goal_text"] = goal_text
    raw_cb = (
        body.get("closed_book_assessment")
        if "closed_book_assessment" in body
        else body.get("closedBookAssessment")
    )
    if isinstance(raw_cb, bool):
        payload["closed_book_assessment"] = raw_cb
    if body.get("assessment_revealed_answer") is True or body.get("assessmentRevealedAnswer") is True:
        payload["assessment_revealed_answer"] = True

    _attach_validated_images(payload, body.get("attachments"))
    if stream:
        payload["stream"] = True
    if "use_agent_loop" not in payload and runtime is not None:
        provider_svc = runtime.workspace_provider_service(workspace_id) or getattr(
            runtime, "provider_service", None
        )
        if provider_svc is not None:
            state = runtime.provider_capability_state_for(provider_svc, "tools")
            from ...llm.provider.capability_resolution import resolve_capability
            supports = getattr(provider_svc, "supports_executable_tools", None)
            if resolve_capability(getattr(provider_svc, "_config", None), "tools", observed_state=state) or (
                state not in {"unsupported", "disabled"}
                and getattr(getattr(getattr(provider_svc, "_config", None), "capabilities", None), "tools_override", None) is not False
                and callable(supports) and bool(supports())
            ):
                payload["use_agent_loop"] = True
    ctx_text = build_page_context_text(context)
    if ctx_text:
        payload["browser_page_context"] = ctx_text
    return payload


def _attach_validated_images(payload: dict[str, Any], raw_attachments: Any) -> None:
    if not isinstance(raw_attachments, list) or not raw_attachments:
        return
    if len(raw_attachments) > 4:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "too_many_attachments",
                "message": "At most 4 image attachments are supported per message.",
            },
        )
    cleaned: list[dict[str, str]] = []
    for idx, item in enumerate(raw_attachments[:4]):
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").strip().lower()
        mime_type = str(item.get("mime_type") or item.get("mimeType") or "").strip().lower()
        data_b64 = str(item.get("data_base64") or item.get("dataBase64") or "").strip()
        if kind != "image" or mime_type not in ALLOWED_IMAGE_MIMES or not data_b64:
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "unsupported_attachment",
                    "message": "Only non-empty PNG, JPEG, WebP, or GIF image attachments are supported.",
                },
            )
        if len(data_b64) > MAX_IMAGE_BASE64_CHARS:
            raise HTTPException(
                status_code=413,
                detail={
                    "code": "attachment_too_large",
                    "message": "Image attachment exceeds the 180 KB browser limit.",
                },
            )
        try:
            decoded = base64.b64decode(data_b64, validate=True)
        except (ValueError, binascii.Error):
            continue
        if not decoded:
            continue
        if len(decoded) > MAX_IMAGE_DECODED_BYTES:
            raise HTTPException(
                status_code=413,
                detail={
                    "code": "attachment_too_large",
                    "message": "Image attachment exceeds the 180 KB browser limit.",
                },
            )
        att: dict[str, str] = {
            "id": str(item.get("id") or f"img-{idx + 1}").strip()[:64],
            "kind": "image",
            "mime_type": mime_type,
            "data_base64": data_b64,
        }
        name = str(item.get("name") or "").strip()[:120]
        if name:
            att["name"] = name
        cleaned.append(att)
    if cleaned:
        payload["attachments"] = cleaned
