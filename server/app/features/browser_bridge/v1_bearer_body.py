"""JSON request body sanitization for Bearer-authenticated `/v1/*` browser requests."""

from __future__ import annotations

import base64
import binascii
import re
from typing import Any

from fastapi import HTTPException

from app.features.library.resources.pdf_export import safe_unicode_filename_stem

from .v1_bearer_sanitize import (
    ALLOWED_NON_CODE_LANGUAGES,
    LANGUAGE_TAG_RE,
    MAX_ID_CHARS,
    apply_browser_message_fields,
    build_allowlisted_payload,
    clean_safe_resource_ids,
    safe_opaque_id,
)
from .v1_bearer_tables import (
    ATTEMPT_ACTION_FIELDS,
    CARD_ACTION_FIELDS,
    COACH_SETTINGS_FIELDS,
    CONTROL_FIELDS,
    EVALUATE_FIELDS,
    MESSAGE_FIELDS,
    PLAN_ACTION_FIELDS,
    SEARCH_FIELDS,
    USER_ACTION_FIELDS,
)

SESSION_ITEM_RE = re.compile(r"^/v1/coach/sessions/([^/]+)$")


def sanitize_json_body(
    *,
    method: str,
    path: str,
    body: dict[str, Any],
    workspace_id: str,
    runtime: Any,
) -> dict[str, Any]:
    if path == "/v1/coach/sessions/action":
        if str(body.get("op") or "").strip() != "new":
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_op_forbidden", "message": "Only op='new' is allowed on Bearer lane."},
            )
        return {"op": "new", "workspace_id": workspace_id}
    if path == "/v1/coach/sessions/fork":
        return build_allowlisted_payload(workspace_id, body, ("session_id", "anchor_message_id"))
    if path in {"/v1/coach/messages", "/v1/coach/messages/stream"}:
        payload = build_allowlisted_payload(
            workspace_id, body, MESSAGE_FIELDS + ("page_context", "pageContext")
        )
        return apply_browser_message_fields(
            payload, body, runtime=runtime, workspace_id=workspace_id, stream=path.endswith("/stream")
        )
    if path == "/v1/coach/stream/control":
        op = str(body.get("op") or "").strip()
        if op not in {"cancel", "steer"}:
            raise HTTPException(status_code=422, detail={"code": "unknown_op", "message": "Unknown stream control op."})
        return build_allowlisted_payload(workspace_id, body, CONTROL_FIELDS)
    if SESSION_ITEM_RE.match(path) and method == "PATCH":
        return build_allowlisted_payload(workspace_id, body, ("title", "summary"))
    if path == "/v1/learning/reviews/action":
        return build_allowlisted_payload(
            workspace_id,
            body,
            ("concept", "action", "scope", "focus_area", "task_hint", "note", "batch_limit"),
        )
    if path == "/v1/learning/goal/action":
        if body.get("op") == "signal":
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_op_forbidden", "message": "Learning signal op is forbidden on Bearer lane."},
            )
        return build_allowlisted_payload(workspace_id, body, ("session_id", "action", "title", "goal_id"))
    if path == "/v1/learning/plan/action":
        return _require_op_fields(workspace_id, body, PLAN_ACTION_FIELDS, "Plan")
    if path == "/v1/learning/training/cards":
        return _require_op_fields(workspace_id, body, CARD_ACTION_FIELDS, "Card")
    if path == "/v1/learning/training/attempts":
        return _require_op_fields(workspace_id, body, ATTEMPT_ACTION_FIELDS, "Attempt")
    if path == "/v1/learning/memory/action":
        op = str(body.get("op") or "").strip()
        if op == "telemetry_consent":
            if not isinstance(body.get("opt_in"), bool):
                raise HTTPException(
                    status_code=422,
                    detail={"code": "invalid_opt_in", "message": "opt_in must be a boolean."},
                )
            return build_allowlisted_payload(workspace_id, body, ("op", "opt_in", "source"))
        if op != "settings":
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_op_forbidden", "message": f"Memory op {op!r} is forbidden on Bearer lane."},
            )
        return build_allowlisted_payload(workspace_id, body, COACH_SETTINGS_FIELDS)
    if path == "/v1/learning/user/action":
        return _sanitize_user_action(workspace_id, body)
    if path == "/v1/library/search":
        cleaned = build_allowlisted_payload(workspace_id, body, SEARCH_FIELDS)
        cleaned["workspace_only"] = True
        return cleaned
    if path == "/v1/library/groups":
        return build_allowlisted_payload(workspace_id, body, ("session_id", "path"))
    if path == "/v1/library/groups/rename":
        return build_allowlisted_payload(workspace_id, body, ("session_id", "path", "new_path", "newPath", "from", "to"))
    if path == "/v1/library/resources/upload":
        return sanitize_inline_upload(workspace_id, body)
    if path == "/v1/library/resources/action":
        return sanitize_resource_action(workspace_id, body, runtime)
    if path in {"/v1/library/resources/delete", "/v1/library/resources/restore"}:
        return build_allowlisted_payload(workspace_id, body, ("session_id", "resource_id"))
    if path == "/v1/library/resources/organize":
        return build_allowlisted_payload(
            workspace_id, body, ("session_id", "resource_id", "action", "title", "tags", "group")
        )
    if path == "/v1/library/export/render":
        return body
    if path == "/v1/providers/action":
        if str(body.get("op") or "").strip() != "skill_draft":
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_op_forbidden", "message": "Only op='skill_draft' is allowed on Bearer lane."},
            )
        return build_allowlisted_payload(
            workspace_id, body, ("op", "description", "response_language", "responseLanguage")
        )
    if path == "/v1/verify/evaluate":
        return _sanitize_non_code_eval(workspace_id, body)
    if path == "/v1/browser-bridge/action":
        if str(body.get("op") or "").strip() != "coach_draft":
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_op_forbidden", "message": "Only op='coach_draft' is allowed on Bearer lane."},
            )
        return build_allowlisted_payload(
            workspace_id,
            body,
            (
                "op",
                "selection",
                "url",
                "title",
                "client_id",
                "clientId",
                "question",
                "learner_question",
                "source_kind",
                "sourceKind",
            ),
        )
    return build_allowlisted_payload(workspace_id, body, ())


def _require_op_fields(
    workspace_id: str,
    body: dict[str, Any],
    table: dict[str, tuple[str, ...]],
    label: str,
) -> dict[str, Any]:
    op = str(body.get("op") or "").strip()
    allowed = table.get(op)
    if not allowed:
        raise HTTPException(
            status_code=403,
            detail={"code": "browser_op_forbidden", "message": f"{label} op {op!r} is forbidden on Bearer lane."},
        )
    return build_allowlisted_payload(workspace_id, body, allowed)


def _sanitize_user_action(workspace_id: str, body: dict[str, Any]) -> dict[str, Any]:
    op = str(body.get("op") or "").strip()
    cleaned = _require_op_fields(workspace_id, body, USER_ACTION_FIELDS, "User")
    if (
        op == "memory_create"
        and not cleaned.get("source_workspace_id")
        and not cleaned.get("sourceWorkspaceId")
    ):
        cleaned["sourceWorkspaceId"] = workspace_id
    if "memory_id" in cleaned and cleaned["memory_id"]:
        cleaned["memory_id"] = safe_opaque_id(str(cleaned["memory_id"]), "memory_id")
    return cleaned


def _sanitize_non_code_eval(workspace_id: str, body: dict[str, Any]) -> dict[str, Any]:
    if str(body.get("target") or "").strip() != "snippet" or body.get("non_code_submission") is not True:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "browser_eval_forbidden",
                "message": "Bearer lane only permits non-code snippet rubric evaluation.",
            },
        )
    lang = str(body.get("language_id") or "markdown").strip().lower()
    if lang not in ALLOWED_NON_CODE_LANGUAGES:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "browser_eval_language_forbidden",
                "message": f"Language {lang!r} is not permitted on the browser evaluation lane.",
            },
        )
    cleaned = build_allowlisted_payload(workspace_id, body, EVALUATE_FIELDS)
    cleaned["target"] = "snippet"
    cleaned["non_code_submission"] = True
    cleaned["language_id"] = lang
    return cleaned


def sanitize_inline_upload(workspace_id: str, body: dict[str, Any]) -> dict[str, Any]:
    raw_uploads = body.get("uploads")
    if isinstance(raw_uploads, list) and len(raw_uploads) > 1:
        raise HTTPException(
            status_code=422,
            detail={"code": "multi_upload_not_supported", "message": "Submit one upload item per request."},
        )
    first = (
        raw_uploads[0]
        if isinstance(raw_uploads, list) and raw_uploads and isinstance(raw_uploads[0], dict)
        else body
    )
    name = str(first.get("name") or "").strip()[:160]
    content = first.get("content")
    encoding = str(first.get("content_encoding") or first.get("contentEncoding") or "utf-8").strip().lower()
    kind = str(first.get("kind") or "").strip().lower()
    raw_tags = first.get("tags")
    tags = (
        [str(tag).strip()[:64] for tag in raw_tags[:16] if isinstance(tag, str) and tag.strip()]
        if isinstance(raw_tags, list)
        else []
    )
    sid = str(body.get("session_id") or "").strip()[:MAX_ID_CHARS]
    group = str(first.get("group") or first.get("target_dir") or first.get("targetDir") or "").strip()[:160]
    if kind == "pdf" and encoding == "base64":
        if not name or not isinstance(content, str) or not content.strip():
            raise HTTPException(
                status_code=422,
                detail={"code": "pdf_upload_required", "message": "PDF filename and base64 content are required."},
            )
        try:
            decoded = base64.b64decode(content.strip(), validate=True)
        except (ValueError, binascii.Error) as exc:
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_pdf_base64", "message": "PDF upload must be valid base64."},
            ) from exc
        if len(decoded) > 15 * 1024 * 1024:
            raise HTTPException(
                status_code=413,
                detail={"code": "browser_payload_too_large", "message": "Uploaded PDF exceeds the 15 MB browser limit."},
            )
        if not decoded.startswith(b"%PDF-"):
            raise HTTPException(
                status_code=422,
                detail={"code": "invalid_pdf_magic", "message": "Uploaded file is not a valid PDF document."},
            )
        safe_stem = safe_unicode_filename_stem(name, fallback="uploaded-paper", max_len=80)
        if not safe_stem.lower().endswith(".pdf"):
            safe_stem = f"{safe_stem}.pdf"
        return {
            "workspace_id": workspace_id,
            **({"session_id": sid} if sid else {}),
            **({"group": group} if group and ".." not in group and not group.startswith("/") else {}),
            "kind": "pdf",
            "name": name,
            "source": f"uploads/{safe_stem}",
            "source_type": "file",
            "content": content.strip(),
            "content_encoding": "base64",
            "tags": tags,
            "auto_index": True,
        }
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
    return {
        "workspace_id": workspace_id,
        **({"session_id": sid} if sid else {}),
        "kind": "markdown",
        "name": name,
        "source": f"notes/{safe_stem}",
        "source_type": "file",
        "content": content,
        "content_encoding": "utf-8",
        "tags": tags,
        "auto_index": True,
    }


def sanitize_resource_action(workspace_id: str, body: dict[str, Any], runtime: Any) -> dict[str, Any]:
    op = str(body.get("op") or "").strip()
    if op == "capture":
        return build_allowlisted_payload(
            workspace_id,
            body,
            (
                "op",
                "session_id",
                "url",
                "kind",
                "title",
                "capture_mode",
                "selection",
                "bind_focus_id",
                "bind_plan_id",
                "bind_plan_revision",
                "client_capture_id",
                "include_docs",
                "download",
                "target_dir",
                "targetDir",
                "content",
                "html",
                "tags",
                "group",
                "source_kind",
                "sourceKind",
                "client_id",
                "clientId",
                "page_context",
                "pageContext",
            ),
        )
    if op == "write":
        nested = str(body.get("write_op") or body.get("action") or "").strip()
        if nested not in {"delete", "restore", "organize"}:
            raise HTTPException(
                status_code=422, detail={"code": "unknown_op", "message": "Unknown resource write op."}
            )
        allowed = ("op", "write_op", "session_id", "resource_id", "action", "title", "tags", "group")
        return build_allowlisted_payload(workspace_id, body, allowed)
    if op == "research_brief_draft":
        goal = str(body.get("researchGoal") or body.get("research_goal") or "").strip()[:300]
        reply = str(body.get("reply") or "").strip()[:12_000]
        if not goal or not reply:
            raise HTTPException(
                status_code=422,
                detail={"code": "brief_fields_required", "message": "Research goal and reply are required."},
            )
        resource_ids = clean_safe_resource_ids(
            body.get("resourceIds") if "resourceIds" in body else body.get("resource_ids"), limit=4
        )
        language = str(body.get("responseLanguage") or body.get("response_language") or "").strip()
        resolved_ctx = runtime.repository.resolve_context_id(workspace_id) if runtime is not None else None
        return {
            "op": "research_brief_draft",
            "researchGoal": goal,
            "reply": reply,
            "resourceIds": resource_ids,
            "save": body.get("save") is not False,
            "scope": "project" if resolved_ctx else "personal",
            **({"contextId": resolved_ctx} if resolved_ctx else {}),
            **({"responseLanguage": language} if LANGUAGE_TAG_RE.match(language) else {}),
        }
    raise HTTPException(
        status_code=403,
        detail={"code": "browser_op_forbidden", "message": f"Resource op {op!r} is forbidden on Bearer lane."},
    )
