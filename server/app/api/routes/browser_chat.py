"""Browser chat lane: a full conversation client over the paired credential.

The Chrome side panel is a real Trainer client, not a draft form. It needs the
same session/streaming machinery as the VS Code workbench without ever seeing
the per-instance sidecar token or provider credentials. This router is a
narrow, bearer-authenticated proxy:

- every request is scoped to the credential's workspace;
- every proxied body is rebuilt from a per-route *allowlist*: the browser can
  send a message, ground on workspace library resources, manage library items,
  or answer a practice, and nothing else it sends reaches ``/session/*`` — no
  provider overrides or API keys, no ``intent``, no current-file content, no
  workspace path or file snapshot. A paired browser therefore cannot choose
  what local disk files the coach reads, where the workspace root points, or
  whether the evaluator runs;
- the proxy calls the existing sidecar routes in-process, so the coaching and
  library pipelines are shared rather than duplicated.
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
import os
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import urlencode

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

from ...features.browser_bridge.extension_sync import (
    STAGED_EXTENSION_POLL_SECONDS,
    browser_chat_event_frames,
)
from ...features.library.resources.pdf_export import (
    ExportRenderError,
    parse_export_render_payload,
    render_export_bytes_async,
    safe_unicode_filename_stem,
)
from ...platform.http_safe import (
    redact_url_secrets,
    wrap_untrusted_web_page_context,
)
from ..runtime import TrainerRuntime
from .browser import _browser_bridge, _require_browser_credential, sidecar_runtime_metadata
from .provider import generate_skill_draft

logger = logging.getLogger(__name__)

# Kept as documentation of the invariant the allowlist enforces: sensitive
# host/filesystem/provider/evaluator fields (including ``intent="review"``)
# never travel on the browser lane, whatever a caller puts in the body.
_BROWSER_FORBIDDEN_FIELDS = frozenset(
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

_MAX_BODY_BYTES = 1536 * 1024
_MAX_MESSAGE_CHARS = 32_000
_MAX_ID_CHARS = 200
_MAX_NESTING_DEPTH = 4
_MAX_LIST_ITEMS = 50
_MAX_STRING_CHARS = 32_000
_MAX_IMAGE_BASE64_CHARS = 240_000
_MAX_IMAGE_DECODED_BYTES = 180_000
_LANGUAGE_TAG_RE = re.compile(r"^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$")
_SAFE_RESOURCE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@+-]{0,127}$")
_PAGE_CONTEXT_LIMITS = {
    "url": 2048,
    "title": 240,
    "selection": 4000,
    "content": 24_000,
    "text": 24_000,
}
_ALLOWED_RESOURCE_MODES = frozenset({"locate", "analyze", "download", "organize", "cards"})
_ALLOWED_ANSWER_MODES = frozenset({"auto", "guided", "balanced", "direct"})
_ALLOWED_BROWSER_INTENTS = frozenset({"coach", "plan", "task", "next_task"})
_ALLOWED_IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"})

# Exactly what the side panel sends on each lane route. Anything else in the
# request body is dropped before it can reach the shared coaching routes.
_MESSAGE_FIELDS = ("session_id", "message", "response_language", "stream_id", "request_id")
_CANCEL_FIELDS = ("session_id", "stream_id", "request_id")
_STEER_FIELDS = ("session_id", "stream_id", "request_id", "message")
_RESOURCE_SEARCH_FIELDS = (
    "session_id",
    "query",
    "top_k",
    "trust_state",
    "file_type",
    "source_type",
    "kind",
    "index_state",
)
_USER_PROFILE_FIELDS = (
    "session_id",
    "sessionId",
    "name",
    "background",
    "long_term_goals",
    "longTermGoals",
    "weekly_hours",
    "weeklyHours",
    "teaching_style",
    "teachingStyle",
    "answer_policy",
    "answerPolicy",
    "response_language",
    "responseLanguage",
    "learner_instructions",
    "learnerInstructions",
    "preferred_libraries",
    "preferredLibraries",
    "custom_skills",
    "customSkills",
)
_USER_SKILL_LIST_FIELDS = ("session_id", "sessionId", "skills", "customSkills", "custom_skills")
_USER_MEMORY_CREATE_FIELDS = (
    "kind",
    "scope",
    "title",
    "content",
    "evidence_summary",
    "evidenceSummary",
    "provenance",
    "confidence",
    "source_workspace_id",
    "sourceWorkspaceId",
    "source_session_id",
    "sourceSessionId",
)
_USER_MEMORY_UPDATE_FIELDS = (
    "kind",
    "scope",
    "title",
    "content",
    "evidence_summary",
    "evidenceSummary",
    "confidence",
    "session_id",
    "sessionId",
)
_USER_MEMORY_CONFIRM_FIELDS = (
    "confidence",
    "evidence_summary",
    "evidenceSummary",
    "provenance",
    "session_id",
    "sessionId",
)
_USER_SOUL_FIELDS = ("content", "session_id", "sessionId")
_COACH_SETTINGS_FIELDS = (
    "session_id",
    "sessionId",
    "response_language",
    "responseLanguage",
    "answer_mode",
    "answerMode",
    "teaching_style",
    "teachingStyle",
    "coach_defaults",
    "coachDefaults",
    "follow_current_file",
    "followCurrentFile",
    "context_detail",
    "contextDetail",
    "include_current_file",
    "includeCurrentFile",
    "include_selection",
    "includeSelection",
    "include_diagnostics",
    "includeDiagnostics",
    "include_related_files",
    "includeRelatedFiles",
    "resource_search_mode",
    "resourceSearchMode",
)
_SESSION_FORK_FIELDS = ("session_id", "anchor_message_id")
_GOAL_ACTION_FIELDS = ("session_id", "action", "title", "goal_id")
_GENERATE_CARD_FIELDS = (
    "session_id",
    "source",
    "card_type",
    "submode",
    "prompt",
    "context_hint",
    "focus_area",
    "resource_id",
    "expected_resource_version",
    "plan_binding",
    "response_language",
    "request_id",
)
_RESOURCE_ORGANIZE_FIELDS = ("session_id", "resource_id", "action", "title", "tags", "group")
_RESOURCE_ID_ONLY_FIELDS = ("session_id", "resource_id")
# `op` -> (upstream path, allowed fields); `op` is stripped before in-process proxy.
_TRAINING_ATTEMPT_OPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "start": ("/training/attempt/start", ("card_id", "session_id")),
    "update": ("/training/attempt/update", ("attempt_id", "card_id", "answer_draft", "assistance_level", "assistanceLevel")),
    "evidence": ("/training/attempt/evidence", ("attempt_id", "artifact_hash", "result", "runner_version", "execution_location", "limitations")),
    "recover": ("/training/attempt/recover", ("card_id",)), "close": ("/training/attempt/close", ("attempt_id",)),
}
_TRAINING_CARD_OPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "library": ("/training/card/library", ("card_id", "action", "prompt", "acceptance_criteria")), "generate": ("/training/generate-card", _GENERATE_CARD_FIELDS),
    "flashcard_answer": ("/training/flashcard/answer", ("card_id", "learner_answer", "selected_option_index", "selectedOptionIndex", "selected_option_indices", "selectedOptionIndices", "fill_blank_answers", "fillBlankAnswers", "sort_order", "sortOrder", "assistance_level", "assistanceLevel", "rating")),
    "practice_return": ("/training/practice-return", ("card_id", "passed", "summary", "next_step", "focus_area", "evidence_source", "assistance_level", "assistanceLevel")),
    "return": ("/training/return", ("card_id", "handoff_id", "request_id", "idempotency_key", "revision", "timeout_ms", "cancel")), "transition": ("/training/card-status", ("card_id", "new_status", "reason", "request_id", "idempotency_key", "revision", "timeout_ms", "cancel")),
    "reflect": ("/training/reflect", ("card_id", "handoff_id", "reflection", "request_id", "idempotency_key", "revision", "timeout_ms", "cancel")), "review_queue": ("/training/review-queue/action", ("concept", "action", "scope", "focus_area", "task_hint", "note", "batch_limit")),
    "importance": ("/training/card/importance", ("card_id", "important")), "priority": ("/training/card/priority", ("card_id", "priority")),
    "merge": ("/training/cards/merge", ("keepCardId", "keep_card_id", "duplicateCardIds", "duplicate_card_ids")),
}
_RESOURCE_WRITE_OPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "delete": ("/v1/library/resources/delete", _RESOURCE_ID_ONLY_FIELDS), "restore": ("/v1/library/resources/restore", _RESOURCE_ID_ONLY_FIELDS),
    "organize": ("/v1/library/resources/organize", _RESOURCE_ORGANIZE_FIELDS),
}
def _redacted_workspace_provider(runtime: TrainerRuntime, workspace_id: str) -> dict[str, Any]:
    """Secret-free provider readiness summary for the paired workspace."""
    service = runtime.workspace_provider_service(workspace_id) or getattr(runtime, "provider_service", None)
    config = getattr(service, "_config", None) if service is not None else None
    has_key = bool(getattr(service, "has_api_key", False))
    model = str(getattr(config, "model", "") or "").strip() if config is not None else ""
    if not (config is not None and model and has_key):
        return {"configured": False, "api_key_configured": False}
    caps_obj = getattr(config, "capabilities", None)
    model_dump_fn = getattr(caps_obj, "model_dump", None)
    if callable(model_dump_fn):
        dumped = model_dump_fn()
        caps = dict(dumped) if isinstance(dumped, dict) else {}
    elif isinstance(caps_obj, dict):
        caps = dict(caps_obj)
    else:
        caps = {}
    return {
        "configured": True,
        "name": str(getattr(config, "name", "") or "Trainer Host"),
        "model": model,
        "protocol": str(getattr(config, "protocol", "") or "openai_chat_completions_compatible"),
        "api_key_configured": True,
        "capabilities": caps,
    }


class _InvalidPayload(ValueError):
    """A browser-lane body that is too large or too deeply nested."""


def _sidecar_token(request: Request) -> str:
    # This app's own token, not whatever the environment says now: two sidecars
    # in one process must each forward their own.
    own = str(getattr(request.app.state, "instance_token", "") or "").strip()
    return own or os.getenv("TRAINER_SIDECAR_TOKEN", "").strip()


def _encode_query_params(params: dict[str, Any] | None) -> bytes:
    if not params:
        return b""
    pairs: list[tuple[str, str]] = []
    for key, value in params.items():
        if value is None:
            continue
        if isinstance(value, bool):
            pairs.append((key, "true" if value else "false"))
        elif isinstance(value, (list, tuple)):
            for item in value:
                if item is None:
                    continue
                pairs.append(
                    (
                        key,
                        "true" if item is True else "false" if item is False else str(item),
                    )
                )
        else:
            pairs.append((key, str(value)))
    return urlencode(pairs).encode("ascii")


def _build_inprocess_scope(
    request: Request,
    *,
    method: str,
    path: str,
    body: bytes = b"",
    params: dict[str, Any] | None = None,
    accept: bytes | None = None,
    include_content_type: bool = False,
) -> dict[str, Any]:
    """Construct a minimal in-process ASGI HTTP scope for direct app dispatch
    (zero httpx.AsyncClient / ASGITransport self-proxy overhead)."""
    headers: list[tuple[bytes, bytes]] = [(b"host", b"127.0.0.1")]
    if include_content_type:
        headers.append((b"content-type", b"application/json"))
        headers.append((b"content-length", str(len(body)).encode("ascii")))
    if accept is not None:
        headers.append((b"accept", accept))
    token = _sidecar_token(request)
    if token:
        headers.append((b"x-trainer-token", token.encode("utf-8")))
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": request.scope.get("scheme", "http"),
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": _encode_query_params(params),
        "headers": headers,
        "client": request.scope.get("client"),
        "server": request.scope.get("server"),
    }


async def _read_bounded_body(
    request: Request,
    max_bytes: int,
    *,
    code: str,
    message: str,
) -> bytes:
    raw_content_length = request.headers.get("content-length")
    if raw_content_length:
        try:
            if int(raw_content_length) > max_bytes:
                raise HTTPException(status_code=413, detail={"code": code, "message": message})
        except ValueError:
            pass
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        if not chunk:
            continue
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail={"code": code, "message": message})
        chunks.append(chunk)
    return b"".join(chunks)


async def _read_json_object(request: Request) -> dict[str, Any]:
    raw = await _read_bounded_body(
        request,
        _MAX_BODY_BYTES,
        code="browser_payload_too_large",
        message="The browser request body is too large.",
    )
    try:
        body = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        return {}
    return body if isinstance(body, dict) else {}


def _bounded_copy(value: Any, *, depth: int = 0) -> Any:
    """Deep-copy one JSON value within size limits, so a paired browser cannot
    push an unbounded structure into the shared coaching routes."""
    if depth > _MAX_NESTING_DEPTH:
        raise _InvalidPayload("nesting")
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if value == value and value not in (float("inf"), float("-inf")) else None
    if isinstance(value, str):
        if len(value) > _MAX_STRING_CHARS:
            raise _InvalidPayload("string")
        return value
    if isinstance(value, list):
        if len(value) > _MAX_LIST_ITEMS:
            raise _InvalidPayload("list")
        return [_bounded_copy(item, depth=depth + 1) for item in value]
    if isinstance(value, dict):
        if len(value) > _MAX_LIST_ITEMS:
            raise _InvalidPayload("object")
        return {str(key)[:64]: _bounded_copy(item, depth=depth + 1) for key, item in value.items()}
    return None


def _browser_payload(workspace_id: str, body: Any, allowed: tuple[str, ...]) -> dict[str, Any]:
    """Rebuild a lane payload from the allowlist only.

    The credential names the workspace; every other field must be one the route
    declares. Fields outside the list — provider settings, ``intent``,
    ``current_file``, workspace paths and snapshots — are dropped here, before
    the request is proxied in-process with the sidecar's own token.
    """
    payload: dict[str, Any] = {"workspace_id": workspace_id}
    if not isinstance(body, dict):
        return payload
    try:
        for key in allowed:
            if key in body and key not in _BROWSER_FORBIDDEN_FIELDS:
                if key in {"page_context", "pageContext"}:
                    cleaned_ctx = _clean_page_context(body[key])
                    if cleaned_ctx is not None:
                        payload[key] = cleaned_ctx
                    continue
                payload[key] = _bounded_copy(body[key])
    except _InvalidPayload as exc:
        raise HTTPException(
            status_code=413,
            detail={
                "code": "browser_payload_too_large",
                "message": f"The browser request body is too large ({exc}).",
            },
        ) from exc
    for key in _BROWSER_FORBIDDEN_FIELDS:
        payload.pop(key, None)
    return payload


def _clean_page_context(value: Any) -> dict[str, str] | None:
    """The page context is three bounded strings; anything else is dropped."""
    if not isinstance(value, dict):
        return None
    context = {
        key: str(value.get(key) or "").strip()[:limit]
        for key, limit in _PAGE_CONTEXT_LIMITS.items()
        if str(value.get(key) or "").strip()
    }
    return context or None


def _safe_opaque_path_id(
    value: str,
    label: str,
    *,
    pattern: re.Pattern[str] = _SAFE_RESOURCE_ID_RE,
) -> str:
    cleaned = value.strip()
    if not cleaned or ".." in cleaned or not pattern.match(cleaned):
        raise HTTPException(
            status_code=422,
            detail={"code": f"invalid_{label}", "message": f"Invalid {label}."},
        )
    return cleaned


def _clean_safe_resource_ids(raw: Any, *, limit: int = 12) -> list[str]:
    if not isinstance(raw, list):
        return []
    cleaned: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        candidate = item.strip()
        if _SAFE_RESOURCE_ID_RE.match(candidate) and candidate not in seen:
            seen.add(candidate)
            cleaned.append(candidate)
        if len(cleaned) >= limit:
            break
    return cleaned


def _apply_browser_coaching_fields(
    payload: dict[str, Any],
    body: dict[str, Any],
    *,
    strict_attachments: bool = False,
) -> None:
    """Attach strictly validated coaching & library-grounding fields onto a
    browser chat message without permitting ``review`` evaluator execution or
    local filesystem references."""
    raw_ids = body.get("resource_ids") if "resource_ids" in body else body.get("resourceIds")
    resource_ids = _clean_safe_resource_ids(raw_ids)
    if resource_ids:
        payload["resource_ids"] = resource_ids

    raw_intent = (
        body.get("resource_composer_intent")
        if "resource_composer_intent" in body
        else body.get("resourceComposerIntent")
    )
    if isinstance(raw_intent, dict):
        mode = str(raw_intent.get("mode") or "").strip().lower()
        if mode in _ALLOWED_RESOURCE_MODES:
            intent_ids = _clean_safe_resource_ids(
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
    if raw_answer_mode in _ALLOWED_ANSWER_MODES:
        payload["answer_mode"] = raw_answer_mode

    raw_chat_intent = str(body.get("intent") or "").strip().lower()
    if raw_chat_intent in _ALLOWED_BROWSER_INTENTS:
        payload["intent"] = raw_chat_intent

    if body.get("goal_mode") is True or body.get("goalMode") is True:
        payload["goal_mode"] = True
        goal_text = str(body.get("goal_text") or body.get("goalText") or "").strip()[:300]
        if goal_text:
            payload["goal_text"] = goal_text

    raw_closed_book = body.get("closed_book_assessment") if "closed_book_assessment" in body else body.get("closedBookAssessment")
    if isinstance(raw_closed_book, bool):
        payload["closed_book_assessment"] = raw_closed_book
    if body.get("assessment_revealed_answer") is True or body.get("assessmentRevealedAnswer") is True:
        payload["assessment_revealed_answer"] = True

    raw_attachments = body.get("attachments")
    if isinstance(raw_attachments, list) and raw_attachments:
        cleaned_attachments: list[dict[str, str]] = []
        if len(raw_attachments) > 4 and strict_attachments:
            raise HTTPException(status_code=400, detail={"code": "too_many_attachments", "message": "At most 4 image attachments are supported per message."})
        for idx, item in enumerate(raw_attachments[:4]):
            if not isinstance(item, dict):
                continue
            kind = str(item.get("kind") or "").strip().lower()
            mime_type = str(item.get("mime_type") or item.get("mimeType") or "").strip().lower()
            data_b64 = str(item.get("data_base64") or item.get("dataBase64") or "").strip()
            if kind != "image" or mime_type not in _ALLOWED_IMAGE_MIMES or not data_b64:
                if strict_attachments:
                    raise HTTPException(status_code=400, detail={"code": "unsupported_attachment", "message": "Only non-empty PNG, JPEG, WebP, or GIF image attachments are supported."})
                continue
            if len(data_b64) > _MAX_IMAGE_BASE64_CHARS:
                if strict_attachments:
                    raise HTTPException(
                        status_code=413,
                        detail={"code": "attachment_too_large", "message": "Image attachment exceeds the 180 KB browser limit."},
                    )
                continue
            try:
                decoded = base64.b64decode(data_b64, validate=True)
            except (ValueError, binascii.Error):
                continue
            if not decoded:
                continue
            if len(decoded) > _MAX_IMAGE_DECODED_BYTES:
                if strict_attachments:
                    raise HTTPException(
                        status_code=413,
                        detail={"code": "attachment_too_large", "message": "Image attachment exceeds the 180 KB browser limit."},
                    )
                continue
            att: dict[str, str] = {
                "id": str(item.get("id") or f"img-{idx + 1}").strip()[:64],
                "kind": "image",
                "mime_type": mime_type,
                "data_base64": data_b64,
            }
            name = str(item.get("name") or "").strip()[:120]
            if name:
                att["name"] = name
            cleaned_attachments.append(att)
        if cleaned_attachments:
            payload["attachments"] = cleaned_attachments


def _normalize_message_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Type-check the conversation fields a browser may set.

    ``message`` must be text; identifiers are short strings; the language tag
    has to look like one. The browser never chooses the conversation scope:
    ``active_view`` defaults to the coach thread.
    """
    message = payload.get("message")
    if not isinstance(message, str) or not message.strip():
        raise HTTPException(
            status_code=422,
            detail={"code": "message_required", "message": "A message is required."},
        )
    if len(message) > _MAX_MESSAGE_CHARS:
        raise HTTPException(
            status_code=413,
            detail={"code": "browser_payload_too_large", "message": "The message is too long."},
        )
    payload["message"] = message
    for key in ("session_id", "stream_id", "request_id"):
        value = payload.get(key)
        if isinstance(value, str):
            payload[key] = value.strip()[:_MAX_ID_CHARS]
        else:
            payload.pop(key, None)
    language = payload.get("response_language")
    if not (isinstance(language, str) and _LANGUAGE_TAG_RE.match(language)):
        payload.pop("response_language", None)
    context = _clean_page_context(payload.get("page_context") or payload.get("pageContext"))
    payload.pop("pageContext", None)
    if context is None:
        payload.pop("page_context", None)
    else:
        payload["page_context"] = context
    payload["active_view"] = "coach"
    return payload


def _page_context_text(payload: dict[str, Any]) -> str:
    context = payload.get("page_context")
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


def build_browser_chat_router(runtime: TrainerRuntime, deps: object = None) -> APIRouter:
    del deps
    router = APIRouter(prefix="/browser/chat", tags=["browser-chat"])

    async def dispatch_json(
        request: Request,
        *,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
    ) -> JSONResponse:
        raw_body = json.dumps(payload).encode("utf-8") if payload is not None else b""
        scope = _build_inprocess_scope(
            request,
            method=method,
            path=path,
            body=raw_body,
            params=params,
            include_content_type=payload is not None,
        )
        status_code = 500
        chunks: list[bytes] = []
        body_sent = False

        async def receive() -> dict[str, Any]:
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            nonlocal status_code
            msg_type = message.get("type")
            if msg_type == "http.response.start":
                status_code = int(message.get("status", 200))
            elif msg_type == "http.response.body":
                chunk = message.get("body") or b""
                if chunk:
                    chunks.append(bytes(chunk))

        await request.app(scope, receive, send)
        raw_response = b"".join(chunks)
        try:
            body = json.loads(raw_response.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise HTTPException(
                status_code=502,
                detail={"code": "browser_chat_bad_upstream", "message": str(exc)},
            ) from exc
        return JSONResponse(body, status_code=status_code)

    async def dispatch_with_provider(
        request: Request,
        *,
        path: str,
        workspace_id: str,
        payload: dict[str, Any],
    ) -> JSONResponse:
        upstream = await dispatch_json(request, method="POST", path=path, payload=payload)
        if upstream.status_code == 200:
            try:
                data = json.loads(bytes(upstream.body).decode("utf-8"))
                if isinstance(data, dict):
                    data["workspace_provider"] = _redacted_workspace_provider(runtime, workspace_id)
                    data.update(sidecar_runtime_metadata(request.app))
                    return JSONResponse(data, status_code=200)
            except ValueError:
                pass
        return upstream

    def add_routes(
        browser_path: str,
        handler: Callable[..., Any],
        methods: list[str],
        name: str,
    ) -> None:
        if len(methods) == 1:
            router.add_api_route(browser_path, handler, methods=methods, name=name)
            return
        # A single multi-method route emits the same operation id once per method,
        # which collides in the OpenAPI schema; register one route per method.
        for method in methods:
            router.add_api_route(
                browser_path,
                handler,
                methods=[method],
                name=name,
                operation_id=f"{name}_{method.lower()}",
            )

    def prepare_message_payload(workspace_id: str, body: dict[str, Any], *, stream: bool) -> dict[str, Any]:
        payload = _normalize_message_payload(
            _browser_payload(workspace_id, body, _MESSAGE_FIELDS + ("page_context", "pageContext"))
        )
        _apply_browser_coaching_fields(payload, body, strict_attachments=True)
        if stream:
            payload["stream"] = True
        if "use_agent_loop" not in payload:
            provider_svc = runtime.workspace_provider_service(workspace_id) or runtime.provider_service
            if provider_svc is not None:
                from ..router_support import _provider_can_attempt_autonomous_tools

                state = runtime.provider_capability_state_for(provider_svc, "tools")
                tools_override = getattr(
                    getattr(getattr(provider_svc, "_config", None), "capabilities", None),
                    "tools_override",
                    None,
                )
                if tools_override is True or (
                    tools_override is not False
                    and state not in {"unsupported", "disabled"}
                    and (
                        provider_svc.supports_executable_tools()
                        or _provider_can_attempt_autonomous_tools(provider_svc)
                    )
                ):
                    payload["use_agent_loop"] = True
        context = _page_context_text(payload)
        payload.pop("page_context", None)
        if context:
            payload["browser_page_context"] = context
        return payload

    def register_simple_get(
        browser_path: str,
        upstream_path: str,
        *,
        pass_workspace_param: bool,
        name: str,
    ) -> None:
        async def handler(request: Request) -> JSONResponse:
            credential = _require_browser_credential(runtime, request)
            params = {"workspace_id": credential.workspace_id} if pass_workspace_param else None
            return await dispatch_json(request, method="GET", path=upstream_path, params=params)

        router.add_api_route(browser_path, handler, methods=["GET"], name=name)

    def register_simple_body(
        browser_path: str,
        methods: list[str],
        upstream_path: str,
        allowed: tuple[str, ...],
        *,
        name: str,
    ) -> None:
        async def handler(request: Request) -> JSONResponse:
            credential = _require_browser_credential(runtime, request)
            body = await _read_json_object(request)
            payload = _browser_payload(credential.workspace_id, body, allowed)
            return await dispatch_json(
                request, method=request.method.upper(), path=upstream_path, payload=payload
            )

        add_routes(browser_path, handler, methods, name)

    def register_action_body(
        browser_path: str,
        operations: dict[str, tuple[str, tuple[str, ...]]],
        *,
        name: str,
    ) -> None:
        """One POST route that dispatches on a body ``op`` to a per-op upstream lane.

        The credential is checked before ``op``, so an unauthenticated call is a
        401 rather than a 422 about the op. An unknown ``op`` is rejected here
        instead of being forwarded, and every op keeps its own field allowlist.
        """

        async def handler(request: Request) -> JSONResponse:
            credential = _require_browser_credential(runtime, request)
            body = await _read_json_object(request)
            op = str(body.get("op") or "").strip() if isinstance(body, dict) else ""
            target = operations.get(op)
            if target is None:
                detail = {"code": "unknown_op", "message": f"Unknown op for {browser_path}."}
                return JSONResponse({"detail": detail}, status_code=422)
            upstream_path, allowed = target
            payload = _browser_payload(credential.workspace_id, body, allowed)
            return await dispatch_json(request, method="POST", path=upstream_path, payload=payload)

        router.add_api_route(browser_path, handler, methods=["POST"], name=name)

    register_action_body("/training/attempts", _TRAINING_ATTEMPT_OPS, name="browser_chat_training_attempts")
    register_action_body("/training/cards", _TRAINING_CARD_OPS, name="browser_chat_training_cards")
    register_action_body("/resource/write", _RESOURCE_WRITE_OPS, name="browser_chat_resource_write")

    @router.get("/bootstrap")
    async def browser_chat_bootstrap(
        request: Request,
        session_id: str = "",
    ) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        payload: dict[str, Any] = {
            "workspace_id": credential.workspace_id,
            "workspace_name": credential.workspace_name or credential.workspace_id,
        }
        if session_id:
            payload["session_id"] = session_id
        return await dispatch_with_provider(
            request,
            path="/session/start",
            workspace_id=credential.workspace_id,
            payload=payload,
        )

    @router.get("/session/blobs/{blob_id}")
    async def browser_chat_session_blob(request: Request, blob_id: str) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        safe_id = _safe_opaque_path_id(blob_id, "blob_id")
        return await dispatch_json(
            request, method="GET", path=f"/session/blobs/{safe_id}", params={"workspace_id": credential.workspace_id}
        )

    @router.post("/session/fork")
    async def browser_chat_fork_session(request: Request) -> JSONResponse:
        """Branch the conversation for a side question (see /session/fork)."""
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        payload = _browser_payload(credential.workspace_id, body, _SESSION_FORK_FIELDS)
        return await dispatch_with_provider(
            request,
            path="/session/fork",
            workspace_id=credential.workspace_id,
            payload=payload,
        )

    @router.post("/session/new")
    async def browser_chat_new_session(request: Request) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        return await dispatch_with_provider(
            request,
            path="/session/start",
            workspace_id=credential.workspace_id,
            payload={
                "workspace_id": credential.workspace_id,
                "workspace_name": credential.workspace_name or credential.workspace_id,
                "force_new": True,
                "force_new_session": True,
                "new_session": True,
            },
        )

    @router.patch("/session/{session_id}")
    async def browser_chat_rename_session(request: Request, session_id: str) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        safe_id = _safe_opaque_path_id(session_id, "session_id")
        body = await _read_json_object(request)
        payload = _browser_payload(credential.workspace_id, body, ("title", "summary"))
        return await dispatch_json(request, method="PATCH", path=f"/session/{safe_id}", payload=payload)

    @router.delete("/session/{session_id}")
    async def browser_chat_delete_session(
        request: Request,
        session_id: str,
        active_session_id: str | None = None,
    ) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        safe_id = _safe_opaque_path_id(session_id, "session_id")
        params: dict[str, Any] = {"workspace_id": credential.workspace_id}
        if isinstance(active_session_id, str) and active_session_id.strip():
            params["active_session_id"] = _safe_opaque_path_id(
                active_session_id, "active_session_id"
            )
        return await dispatch_json(request, method="DELETE", path=f"/session/{safe_id}", params=params)

    @router.post("/resource/upload")
    async def browser_chat_resource_upload(request: Request) -> JSONResponse:
        """Save an inline Markdown note (e.g. 'Save reply to library') without
        accepting local filesystem paths from the browser."""
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        raw_uploads = body.get("uploads")
        first = raw_uploads[0] if isinstance(raw_uploads, list) and raw_uploads and isinstance(raw_uploads[0], dict) else body
        name = str(first.get("name") or "").strip()[:160]
        content = first.get("content")
        if not name or not isinstance(content, str) or not content.strip():
            raise HTTPException(
                status_code=422,
                detail={"code": "inline_markdown_required", "message": "Name and inline Markdown content are required."},
            )
        if len(content) > 160_000:
            raise HTTPException(
                status_code=413,
                detail={"code": "browser_payload_too_large", "message": "Inline note content is too large."},
            )
        safe_stem = safe_unicode_filename_stem(name, fallback="coach-note", max_len=80)
        if not safe_stem.lower().endswith(".md"):
            safe_stem = f"{safe_stem}.md"
        raw_tags = first.get("tags")
        tags = [str(tag).strip()[:64] for tag in raw_tags[:16] if isinstance(tag, str) and tag.strip()] if isinstance(raw_tags, list) else []
        session_id = str(body.get("session_id") or "").strip()[:_MAX_ID_CHARS]
        upload_payload: dict[str, Any] = {
            "workspace_id": credential.workspace_id,
            **({"session_id": session_id} if session_id else {}),
            "kind": "markdown",
            "name": name,
            "source": f"notes/{safe_stem}",
            "source_type": "file",
            "content": content,
            "content_encoding": "utf-8",
            "tags": tags,
        }
        uploaded = await dispatch_json(request, method="POST", path="/resource/upload", payload=upload_payload)
        if uploaded.status_code == 200:
            try:
                record = json.loads(bytes(uploaded.body).decode("utf-8"))
                resource_id = str(record.get("id") or "").strip() if isinstance(record, dict) else ""
                if resource_id:
                    indexed = await dispatch_json(
                        request,
                        method="POST",
                        path="/resource/index",
                        payload={
                            "workspace_id": credential.workspace_id,
                            **({"session_id": session_id} if session_id else {}),
                            "resource_id": resource_id,
                            "enable_network": False,
                        },
                    )
                    if indexed.status_code == 200:
                        return indexed
            except ValueError:
                pass
        return uploaded

    @router.post("/resource/research-brief/draft")
    async def browser_chat_research_brief_draft(request: Request) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        goal = str(body.get("researchGoal") or body.get("research_goal") or "").strip()[:300]
        reply = str(body.get("reply") or "").strip()[:12_000]
        if not goal or not reply:
            raise HTTPException(
                status_code=422,
                detail={"code": "brief_fields_required", "message": "Research goal and reply are required."},
            )
        resource_ids = _clean_safe_resource_ids(
            body.get("resourceIds") if "resourceIds" in body else body.get("resource_ids"),
            limit=4,
        )
        language = str(body.get("responseLanguage") or body.get("response_language") or "").strip()
        resolved_ctx = runtime.repository.resolve_context_id(credential.workspace_id)
        draft_payload: dict[str, Any] = {
            "researchGoal": goal,
            "reply": reply,
            "resourceIds": resource_ids,
            "save": body.get("save") is not False,
            "scope": "project" if resolved_ctx else "personal",
            **({"contextId": resolved_ctx} if resolved_ctx else {}),
            **({"responseLanguage": language} if _LANGUAGE_TAG_RE.match(language) else {}),
        }
        return await dispatch_json(
            request,
            method="POST",
            path="/resource/research-brief/draft",
            payload=draft_payload,
        )

    for browser_path, upstream_path, pass_ws, name in (
        ("/library/groups", "/v1/library/groups", True, "browser_chat_library_groups"),
        ("/sessions", "/session/list", True, "browser_chat_sessions"),
        ("/user/profile", "/user/profile", False, "browser_chat_user_profile"),
    ):
        register_simple_get(
            browser_path,
            upstream_path,
            pass_workspace_param=pass_ws,
            name=name,
        )

    @router.post("/resource/search")
    async def browser_chat_resource_search(request: Request) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        payload = _browser_payload(credential.workspace_id, body, _RESOURCE_SEARCH_FIELDS)
        payload["workspace_only"] = True
        return await dispatch_json(request, method="POST", path="/v1/library/search", payload=payload)

    for browser_path, methods, upstream_path, allowed, name in (
        ("/goal/action", ["POST"], "/goal/action", _GOAL_ACTION_FIELDS, "browser_chat_goal_action"),
        (
            "/library/groups",
            ["POST"],
            "/v1/library/groups",
            ("session_id", "path"),
            "browser_chat_library_create_group",
        ),
        (
            "/library/groups/rename",
            ["POST"],
            "/v1/library/groups/rename",
            ("session_id", "path", "new_path", "newPath", "from", "to"),
            "browser_chat_library_rename_group",
        ),
        (
            "/library/groups",
            ["DELETE"],
            "/v1/library/groups",
            ("session_id", "path"),
            "browser_chat_library_delete_group",
        ),
        ("/cancel", ["POST"], "/stream/cancel", _CANCEL_FIELDS, "browser_chat_cancel"),
        ("/steer", ["POST"], "/session/steer", _STEER_FIELDS, "browser_chat_steer"),
        (
            "/user/profile",
            ["PUT"],
            "/user/profile",
            _USER_PROFILE_FIELDS,
            "browser_chat_update_user_profile",
        ),
        (
            "/user/skills",
            ["PUT"],
            "/user/skills",
            _USER_SKILL_LIST_FIELDS,
            "browser_chat_put_user_skills",
        ),
        ("/user/soul", ["PUT"], "/user/soul", _USER_SOUL_FIELDS, "browser_chat_update_user_soul"),
        (
            "/memory/settings",
            ["POST"],
            "/memory/settings",
            _COACH_SETTINGS_FIELDS,
            "browser_chat_memory_settings",
        ),
    ):
        register_simple_body(
            browser_path,
            methods,
            upstream_path,
            allowed,
            name=name or f"browser_chat_{upstream_path.strip('/').replace('/', '_').replace('-', '_')}",
        )

    @router.get("/events/stream")
    async def browser_chat_events_stream(
        request: Request,
        once: bool = False,
        max_events: int | None = None,
        staged_poll_seconds: float = STAGED_EXTENSION_POLL_SECONDS,
    ) -> StreamingResponse:
        """Bearer-authenticated workspace SSE push for the paired browser extension & side panel.

        Emits the initial workspace snapshot (including staged extension metadata),
        pushes workspace mutations in real time, and broadcasts `staged_extension_updated`
        as soon as VS Code signals `/browser/extension-staged` or disk metadata changes.
        """
        credential = _require_browser_credential(runtime, request)
        scope = credential.workspace_id
        bridge = _browser_bridge(runtime)

        return StreamingResponse(
            browser_chat_event_frames(
                bridge=bridge,
                scope=scope,
                is_disconnected=request.is_disconnected,
                once=once,
                max_events=max_events,
                poll_interval_seconds=staged_poll_seconds,
            ),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @router.post("/message")
    async def browser_chat_message(request: Request) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        payload = prepare_message_payload(credential.workspace_id, body, stream=False)
        return await dispatch_json(request, method="POST", path="/session/message", payload=payload)

    @router.post("/message/stream")
    async def browser_chat_message_stream(request: Request) -> Any:
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        payload = prepare_message_payload(credential.workspace_id, body, stream=True)

        raw_body = json.dumps(payload).encode("utf-8")
        scope = _build_inprocess_scope(
            request,
            method="POST",
            path="/session/message/stream",
            body=raw_body,
            accept=b"text/event-stream",
            include_content_type=True,
        )

        queue: asyncio.Queue[dict[str, Any] | Exception | None] = asyncio.Queue()
        disconnect_event = asyncio.Event()
        body_sent = False

        async def receive() -> dict[str, Any]:
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {"type": "http.request", "body": raw_body, "more_body": False}
            await disconnect_event.wait()
            return {"type": "http.disconnect"}

        async def send(message: dict[str, Any]) -> None:
            await queue.put(message)

        async def run_upstream() -> None:
            try:
                await request.app(scope, receive, send)
            except Exception as exc:  # noqa: BLE001
                logger.warning("Browser chat upstream task failed: %s", exc)
                await queue.put(exc)
            finally:
                await queue.put(None)

        upstream_task = asyncio.create_task(run_upstream())

        async def _cleanup_upstream() -> None:
            disconnect_event.set()
            if not upstream_task.done():
                upstream_task.cancel()
                try:
                    await upstream_task
                except asyncio.CancelledError:
                    pass
                except Exception as exc:
                    logger.debug("Browser chat upstream task cleanup failed: %s", exc)

        status_code = 500
        try:
            first = await queue.get()
            if isinstance(first, Exception):
                await _cleanup_upstream()
                return JSONResponse({"detail": "Browser chat stream failed."}, status_code=500)
            if isinstance(first, dict) and first.get("type") == "http.response.start":
                status_code = int(first.get("status", 200))
            elif first is None:
                await _cleanup_upstream()
                return JSONResponse({"detail": "Browser chat stream ended unexpectedly."}, status_code=502)

            if status_code >= 400:
                error_chunks: list[bytes] = []
                try:
                    while True:
                        item = await queue.get()
                        if item is None or isinstance(item, Exception):
                            break
                        if item.get("type") == "http.response.body":
                            chunk = item.get("body") or b""
                            if chunk:
                                error_chunks.append(bytes(chunk))
                            if not item.get("more_body", False):
                                break
                finally:
                    await _cleanup_upstream()
                raw_error_text = b"".join(error_chunks).decode("utf-8", errors="replace").strip()
                if raw_error_text:
                    try:
                        parsed_error = json.loads(raw_error_text)
                        if isinstance(parsed_error, dict):
                            return JSONResponse(parsed_error, status_code=status_code)
                    except ValueError:
                        pass
                return JSONResponse(
                    {"detail": raw_error_text or "Browser chat stream failed."},
                    status_code=status_code,
                )
        except BaseException:
            await _cleanup_upstream()
            raise

        async def body_stream():
            try:
                while True:
                    item = await queue.get()
                    if item is None:
                        break
                    if isinstance(item, Exception):
                        raise item
                    if item.get("type") == "http.response.body":
                        chunk = item.get("body") or b""
                        if chunk:
                            yield bytes(chunk)
                        if not item.get("more_body", False):
                            break
            finally:
                await _cleanup_upstream()

        return StreamingResponse(
            body_stream(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    def register_memory_id_body(
        browser_path: str,
        methods: list[str],
        suffix: str,
        allowed: tuple[str, ...],
        *,
        name: str,
    ) -> None:
        async def handler(request: Request, memory_id: str) -> JSONResponse:
            credential = _require_browser_credential(runtime, request)
            safe_id = _safe_opaque_path_id(memory_id, "memory_id")
            body = await _read_json_object(request)
            payload = _browser_payload(credential.workspace_id, body, allowed)
            return await dispatch_json(
                request,
                method=request.method.upper(),
                path=f"/user/memory/{safe_id}{suffix}",
                payload=payload,
            )

        add_routes(browser_path, handler, methods, name)

    @router.get("/user/memory")
    async def browser_chat_list_user_memory(
        request: Request,
        q: str | None = None,
        query: str | None = None,
        kind: str | None = None,
        scope: str | None = None,
        status: str | None = "active",
        include_inactive: bool = False,
        limit: int = 200,
    ) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        params: dict[str, Any] = {
            "workspace_id": credential.workspace_id,
            "include_inactive": include_inactive,
            "limit": limit,
            **{
                k: v
                for k, v in (("q", q), ("query", query), ("kind", kind), ("scope", scope), ("status", status))
                if v is not None
            },
        }
        return await dispatch_json(request, method="GET", path="/user/memory", params=params)

    @router.post("/user/memory")
    async def browser_chat_create_user_memory(request: Request) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        payload = _browser_payload(credential.workspace_id, body, _USER_MEMORY_CREATE_FIELDS)
        if not payload.get("source_workspace_id") and not payload.get("sourceWorkspaceId"):
            payload["sourceWorkspaceId"] = credential.workspace_id
        return await dispatch_json(request, method="POST", path="/user/memory", payload=payload)

    for b_path, b_methods, suffix, allowed, b_name in (
        ("/user/memory/{memory_id}", ["PATCH"], "", _USER_MEMORY_UPDATE_FIELDS, "browser_chat_update_user_memory"),
        ("/user/memory/{memory_id}/confirm", ["POST"], "/confirm", _USER_MEMORY_CONFIRM_FIELDS, "browser_chat_confirm_user_memory"),
    ):
        register_memory_id_body(b_path, b_methods, suffix, allowed, name=b_name)

    @router.delete("/user/memory/{memory_id}")
    async def browser_chat_delete_user_memory(
        request: Request,
        memory_id: str,
        reason: str = "",
    ) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        safe_id = _safe_opaque_path_id(memory_id, "memory_id")
        return await dispatch_json(
            request,
            method="DELETE",
            path=f"/user/memory/{safe_id}",
            params={"reason": reason, "workspace_id": credential.workspace_id},
        )

    @router.get("/user/identity-files")
    async def browser_chat_user_identity_files(
        request: Request,
        include_content: bool = True,
    ) -> JSONResponse:
        credential = _require_browser_credential(runtime, request)
        return await dispatch_json(
            request,
            method="GET",
            path="/user/identity-files",
            params={"workspace_id": credential.workspace_id, "include_content": include_content},
        )

    @router.get("/user/capability")
    async def browser_chat_user_capability(
        request: Request,
        domain: str | None = None,
        limit: int = 50,
    ) -> JSONResponse:
        _require_browser_credential(runtime, request)
        params: dict[str, Any] = {"limit": limit, **({"domain": domain} if domain is not None else {})}
        return await dispatch_json(request, method="GET", path="/user/capability", params=params)

    @router.get("/resource/export")
    async def browser_chat_resource_export(
        request: Request,
        resource_id: str,
        format: str = "markdown",
    ) -> FileResponse:
        """Export a workspace library resource as Markdown or PDF for the paired Side Panel."""
        credential = _require_browser_credential(runtime, request)
        safe_id = _safe_opaque_path_id(resource_id, "resource_id")
        normalized_format = str(format or "markdown").strip().lower()
        if normalized_format not in {"markdown", "md", "pdf"}:
            raise HTTPException(
                status_code=422,
                detail={"code": "unsupported_format", "message": f"Unsupported export format: {format}"},
            )
        try:
            export = runtime.resource_service.export_resource(
                credential.workspace_id,
                safe_id,
                export_format=normalized_format,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="Resource not found.") from exc
        except ValueError as exc:
            raise HTTPException(
                status_code=409,
                detail={"code": "no_local_snapshot", "message": str(exc)},
            ) from exc
        return FileResponse(
            export["path"],
            media_type=str(export["media_type"]),
            filename=str(export["filename"]),
        )

    @router.post("/export/render")
    async def browser_chat_export_render(request: Request) -> Response:
        """Render a coach reply or conversation session to Markdown or PDF for the paired Side Panel."""
        _require_browser_credential(runtime, request)
        raw = await _read_bounded_body(
            request,
            2 * 1024 * 1024,
            code="browser_payload_too_large",
            message="Export payload exceeds 2 MiB.",
        )
        try:
            body = json.loads(raw.decode("utf-8"))
        except ValueError as exc:
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_json", "message": "Request body must be valid JSON."},
            ) from exc
        try:
            parsed = parse_export_render_payload(body)
            content_bytes, media_type = await render_export_bytes_async(parsed)
        except ExportRenderError as exc:
            raise HTTPException(
                status_code=exc.status_code,
                detail={"code": exc.code, "message": exc.message},
            ) from exc
        return Response(
            content=content_bytes,
            media_type=media_type,
            headers={"Content-Disposition": parsed.disposition},
        )

    @router.get("/snapshot")
    async def browser_chat_snapshot(request: Request, session_id: str = "") -> JSONResponse:
        """Read-only snapshot lookup for exporting an inactive session without switching active state."""
        credential = _require_browser_credential(runtime, request)
        params: dict[str, Any] = {"workspace_id": credential.workspace_id, "fields": "full"}
        if session_id.strip():
            params["session_id"] = _safe_opaque_path_id(session_id, "session_id")
        return await dispatch_json(request, method="GET", path="/snapshot", params=params)

    @router.get("/insights/local-usage")
    async def browser_chat_local_usage(
        request: Request,
        window_days: int = Query(default=30, ge=1, le=365),
    ) -> JSONResponse:
        """Read-only local usage insights for the paired Side Panel."""
        _require_browser_credential(runtime, request)
        return await dispatch_json(
            request,
            method="GET",
            path="/insights/local-usage",
            params={"window_days": window_days},
        )

    @router.post("/skills/generate-draft")
    async def browser_chat_generate_skill_draft(request: Request) -> JSONResponse:
        """Generate a reusable skill draft using the paired workspace's configured provider."""
        credential = _require_browser_credential(runtime, request)
        body = await _read_json_object(request)
        description = body.get("description")
        if not isinstance(description, str) or not 2 <= len(description.strip()) <= 2000:
            raise HTTPException(
                status_code=422,
                detail="Describe the skill in 2-2000 characters.",
            )
        service = (
            runtime.workspace_provider_service(credential.workspace_id)
            or getattr(runtime, "provider_service", None)
        )
        if service is None or not service.has_usable_credential():
            raise HTTPException(status_code=409, detail="Save a provider connection first.")
        raw_language = str(
            body.get("response_language") or body.get("responseLanguage") or "en-US"
        ).strip()
        language = raw_language if _LANGUAGE_TAG_RE.match(raw_language) else "en-US"
        try:
            draft = await generate_skill_draft(service, description.strip(), language)
        except Exception as exc:
            raise HTTPException(
                status_code=502,
                detail="Skill generation failed. Try again.",
            ) from exc
        return JSONResponse(draft, status_code=200)

    return router


__all__ = ["build_browser_chat_router"]
