from __future__ import annotations

import json
import logging
from collections.abc import Mapping
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse, Response

logger = logging.getLogger(__name__)

# The extension can send either JSON aliases or this header. Treat every
# explicit read-only marker as restrictive so stale managed data cannot widen
# a project request.
ADMISSION_MODE_HEADER = "x-trainer-admission-mode"
ADMISSION_MODE_KEYS = (
    "admission_mode",
    "admissionMode",
    "workspace_admission_mode",
    "workspaceAdmissionMode",
    "project_admission_mode",
    "projectAdmissionMode",
)
ADMISSION_CONTAINER_KEYS = (
    "admission",
    "workspace_admission",
    "workspaceAdmission",
    "trainer_workspace_admission",
    "trainerWorkspaceAdmission",
    "trainer_workspace",
    "trainerWorkspace",
)
ADMISSION_CONTAINER_MODE_KEYS = (
    "mode",
    "status",
    "admission_mode",
    "admissionMode",
)

BROWSE_ONLY_MODE = "browse"
IGNORED_MODE = "ignored"
READ_ONLY_ADMISSION_MODES = frozenset({BROWSE_ONLY_MODE, IGNORED_MODE})
READ_ONLY_ADMISSION_MODE_PRIORITY = (BROWSE_ONLY_MODE, IGNORED_MODE)
BROWSE_ONLY_BLOCK_CODE = "browse_only_persistence_blocked"

# These POST routes only inspect remote provider capabilities or existing
# indexed data. Every other mutating route is denied by default so new stateful
# endpoints cannot accidentally bypass browse-only admission.
BROWSE_SAFE_POST_PATHS = frozenset(
    {
        "/provider/test",
        "/provider/models",
        "/v1/providers/action",
        "/v1/library/search",
        "/v1/library/export/render",
        "/v1/library/organization/cancel",
        "/v1/learning/user/action",
        "/v1/learning/memory/action",
        "/v1/coach/stream/control",
        # Owner-global user identity, profile, memory, SOUL, and global custom skills.
        "/user/profile",
        "/user/skills",
        "/user/memory",
        "/user/soul",
        "/user/identity-files",
        "/user/capability",
        "/memory/global",
        "/memory/settings",
        # Ephemeral chat/stream controls that never write project plans, cards, or <ProjectRoot>.
        "/stream/cancel",
        "/session/steer",
    }
)

BROWSE_SAFE_PREFIXES = (
    "/user/memory/",
    "/user/skills/",
)

BROWSE_SESSION_CONTROL_PATHS = frozenset(
    {
        "/session/start",
        "/session/activate",
        "/v1/coach/sessions/fork",
        "/v1/coach/sessions/action",
    }
)

BROWSE_CHAT_MESSAGE_PATHS = frozenset(
    {
        "/session/message",
        "/session/message/stream",
        "/turn",
        "/turn/stream",
        "/v1/coach/messages",
        "/v1/coach/messages/stream",
    }
)

BROWSE_CHAT_TURN_PATHS = BROWSE_SESSION_CONTROL_PATHS | BROWSE_CHAT_MESSAGE_PATHS

# The active-card selector writes the chosen routing back to structured
# memory, despite using GET for the transport.
BROWSE_BLOCKED_READ_PATHS = frozenset({"/training/active-card"})
_MAX_ADMISSION_INSPECT_BYTES = 2_097_152


async def _read_limited_body(request: Request) -> bytes | None:
    """Read request bytes up to ``_MAX_ADMISSION_INSPECT_BYTES`` without unbounded buffering."""
    state = getattr(request, "state", None)
    if state is not None and getattr(state, "_trainer_admission_body_checked", False):
        return getattr(state, "_trainer_admission_raw_body", None)

    raw_content_length = request.headers.get("content-length")
    if raw_content_length:
        try:
            if int(raw_content_length) > _MAX_ADMISSION_INSPECT_BYTES:
                if state is not None:
                    state._trainer_admission_body_checked = True
                    state._trainer_admission_raw_body = None
                return None
        except ValueError:
            pass

    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        if not chunk:
            continue
        total += len(chunk)
        if total > _MAX_ADMISSION_INSPECT_BYTES:
            if state is not None:
                state._trainer_admission_body_checked = True
                state._trainer_admission_raw_body = None
            return None
        chunks.append(chunk)
    raw = b"".join(chunks)
    if state is not None:
        state._trainer_admission_body_checked = True
        state._trainer_admission_raw_body = raw
    return raw


def _normalized_mode(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    return normalized or None


def _payload_admission_modes(payload: Mapping[str, Any]) -> list[str]:
    modes: list[str] = []
    for key in ADMISSION_MODE_KEYS:
        normalized = _normalized_mode(payload.get(key))
        if normalized is not None:
            modes.append(normalized)

    for key in ADMISSION_CONTAINER_KEYS:
        container = payload.get(key)
        if not isinstance(container, Mapping):
            continue
        modes.extend(n for mk in ADMISSION_CONTAINER_MODE_KEYS if (n := _normalized_mode(container.get(mk))) is not None)
    return modes


async def request_admission_mode(request: Request) -> str | None:
    """Return the most restrictive explicit admission mode on a request.

    A read-only mode wins when supported carriers disagree. This keeps a stale
    managed value from widening a browse-only or ignored project request.
    """

    modes: list[str] = []
    header_mode = _normalized_mode(request.headers.get(ADMISSION_MODE_HEADER))
    if header_mode is not None:
        modes.append(header_mode)

    for key in ADMISSION_MODE_KEYS:
        query_mode = _normalized_mode(request.query_params.get(key))
        if query_mode is not None:
            modes.append(query_mode)

    content_type = request.headers.get("content-type", "").lower()
    method = request.method.upper()
    is_json_ct = "application/json" in content_type or "+json" in content_type
    should_inspect_non_json_body = (
        not is_json_ct
        and method in {"POST", "PUT", "PATCH", "DELETE"}
        and "multipart/form-data" not in content_type
    )
    if is_json_ct or should_inspect_non_json_body:
        raw_body = await _read_limited_body(request)
        if raw_body is not None and (is_json_ct or raw_body.lstrip(b" \t\r\n\xef\xbb\xbf").startswith(b"{")):
            try:
                payload = json.loads(raw_body.decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                payload = None
            if isinstance(payload, Mapping):
                state = getattr(request, "state", None)
                if state is not None:
                    state._trainer_admission_json_payload = payload
                modes.extend(_payload_admission_modes(payload))

    for read_only_mode in READ_ONLY_ADMISSION_MODE_PRIORITY:
        if read_only_mode in modes:
            return read_only_mode
    return modes[0] if modes else None


def _normalize_admission_path(path: str) -> str:
    stripped = str(path or "").strip()
    if not stripped or stripped == "/":
        return "/"
    return stripped.rstrip("/") or "/"


def _is_browse_safe_path(normalized_path: str) -> bool:
    if normalized_path in BROWSE_SAFE_POST_PATHS:
        return True
    return any(
        normalized_path.startswith(prefix) and len(normalized_path) > len(prefix)
        for prefix in BROWSE_SAFE_PREFIXES
    )


def _chat_turn_payload_persists_project_state(
    normalized_path: str,
    payload: Mapping[str, Any] | None,
) -> bool:
    """Keep project plan/card/resource mutations blocked while allowing natural coaching chat."""
    if payload is None:
        return True
    if bool(payload.get("formal_plan_mutation") or payload.get("formalPlanMutation")):
        return True
    if bool(payload.get("goal_mode") or payload.get("goalMode")):
        return True
    if payload.get("plan_runtime_recovery") or payload.get("planRuntimeRecovery"):
        return True
    if bool(
        payload.get("resource_organization_confirmed")
        or payload.get("resourceOrganizationConfirmed")
    ):
        return True
    if payload.get("resource_composer_intent") or payload.get("resourceComposerIntent"):
        return True
    if normalized_path in BROWSE_SESSION_CONTROL_PATHS:
        return False
    raw_intent = payload.get("intent")
    if raw_intent is not None:
        normalized_intent = str(raw_intent).strip().lower()
        if normalized_intent and normalized_intent != "coach":
            return True
    return False


async def _parse_request_json_mapping(request: Request) -> tuple[bool, Mapping[str, Any] | None]:
    state = getattr(request, "state", None)
    cached_payload = getattr(state, "_trainer_admission_json_payload", None) if state is not None else None
    if isinstance(cached_payload, Mapping):
        return True, cached_payload
    raw_body = await _read_limited_body(request)
    if raw_body is None:
        return False, None
    if not raw_body or not raw_body.strip():
        return True, {}
    try:
        parsed = json.loads(raw_body.decode("utf-8-sig"))
    except (ValueError, UnicodeDecodeError):
        return False, None
    if isinstance(parsed, Mapping):
        return True, parsed
    return False, None


def _authoritative_server_admission_mode(
    request: Request,
    *,
    normalized_path: str,
    payload: Mapping[str, Any] | None,
) -> str | None:
    if normalized_path.startswith("/workspace/discovery") or normalized_path == "/workspace/classify":
        return None
    if normalized_path == "/v1/workspace/action" and isinstance(payload, Mapping) and str(payload.get("op") or "").strip() in {"classify", "discovery_decision"}:
        return None
    app_state = getattr(getattr(request, "app", None), "state", None)
    runtime = getattr(app_state, "runtime", None) if app_state is not None else None
    getter = getattr(runtime, "get_workspace_admission_mode", None) if runtime is not None else None
    if not callable(getter):
        return None
    candidates: list[str] = []
    p_map = payload if isinstance(payload, Mapping) else {}
    for raw_ws in (
        request.headers.get("x-trainer-workspace-id"),
        request.query_params.get("workspace_id"),
        request.query_params.get("workspaceId"),
        p_map.get("workspace_id"),
        p_map.get("workspaceId"),
    ):
        ws = str(raw_ws or "").strip()
        if ws and ws not in candidates:
            candidates.append(ws)
    get_session = getattr(runtime, "get_session", None)
    if callable(get_session):
        for raw_sid in (request.query_params.get("session_id"), request.query_params.get("sessionId"), p_map.get("session_id"), p_map.get("sessionId")):
            sid = str(raw_sid or "").strip()
            if sid:
                try:
                    sess = get_session(sid)
                    s_ws = str(getattr(sess, "workspace_id", "") or "").strip() if sess is not None else ""
                    if s_ws and s_ws not in candidates:
                        candidates.append(s_ws)
                except (OSError, ValueError, RuntimeError) as exc:
                    logger.debug("Authoritative admission session lookup skipped: %s", exc)
    auth_header = str(request.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        bridge = getattr(runtime, "browser_bridge", None)
        cred_fn = getattr(bridge, "credential_for_token", None) if bridge is not None else None
        if token and callable(cred_fn):
            try:
                cred = cred_fn(token, touch=False)
                cred_ws = str(getattr(cred, "workspace_id", "") or "").strip() if cred is not None else ""
                if cred_ws and cred_ws not in candidates:
                    candidates.append(cred_ws)
            except (OSError, ValueError, RuntimeError) as exc:
                logger.debug("Authoritative admission credential lookup skipped: %s", exc)
    resolved_modes: list[str] = []
    for ws in candidates:
        mode = getter(ws)
        if isinstance(mode, str) and mode in READ_ONLY_ADMISSION_MODES:
            resolved_modes.append(mode)
    return [mode for read_only_mode in READ_ONLY_ADMISSION_MODE_PRIORITY if (mode := read_only_mode) in resolved_modes][0] if any(m in resolved_modes for m in READ_ONLY_ADMISSION_MODE_PRIORITY) else None


def request_would_persist_browse_state(
    method: str,
    path: str,
    payload: Mapping[str, Any] | None = None,
) -> bool:
    """Whether a read-only request must be rejected before its handler runs."""

    normalized_method = method.upper()
    normalized_path = _normalize_admission_path(path)
    if normalized_method in {"GET", "HEAD", "OPTIONS"}:
        return normalized_path in BROWSE_BLOCKED_READ_PATHS
    if normalized_method in {"POST", "PUT", "PATCH", "DELETE"}:
        if normalized_path == "/v1/learning/memory/action" and isinstance(payload, Mapping):
            op = str(payload.get("op") or "").strip()
            if op and op not in {"settings", "global_create", "global_update"}:
                return True
        if _is_browse_safe_path(normalized_path):
            return False
        if normalized_method == "POST" and normalized_path in BROWSE_CHAT_TURN_PATHS:
            return _chat_turn_payload_persists_project_state(normalized_path, payload)
        return True
    return False


async def browse_only_rejection(request: Request) -> Response | None:
    """Build a uniform rejection for persistent read-only operations."""

    admission_mode = await request_admission_mode(request)
    normalized_path = _normalize_admission_path(request.url.path)
    state = getattr(request, "state", None)
    cached_payload = getattr(state, "_trainer_admission_json_payload", None) if state is not None else None
    payload: Mapping[str, Any] | None = cached_payload if isinstance(cached_payload, Mapping) else None
    server_mode = _authoritative_server_admission_mode(
        request,
        normalized_path=normalized_path,
        payload=payload,
    )
    if server_mode in READ_ONLY_ADMISSION_MODES:
        for read_only_mode in READ_ONLY_ADMISSION_MODE_PRIORITY:
            if read_only_mode == server_mode or read_only_mode == admission_mode:
                admission_mode = read_only_mode
                break
    if admission_mode not in READ_ONLY_ADMISSION_MODES:
        return None
    if payload is None and request.method.upper() == "POST" and normalized_path in BROWSE_CHAT_TURN_PATHS:
        valid_json, parsed_payload = await _parse_request_json_mapping(request)
        if valid_json:
            payload = parsed_payload
    if request.method.upper() in {"GET", "HEAD"} and normalized_path == "/v1/learning/state" and request.query_params.get("kind") == "active_card":
        return JSONResponse(status_code=409, content={"detail": "Browse-only admission does not allow persistent Trainer operations.", "code": BROWSE_ONLY_BLOCK_CODE, "admission_mode": admission_mode})
    if not request_would_persist_browse_state(request.method, normalized_path, payload):
        return None
    return JSONResponse(
        status_code=409,
        content={
            "detail": "Browse-only admission does not allow persistent Trainer operations.",
            "code": BROWSE_ONLY_BLOCK_CODE,
            "admission_mode": admission_mode,
        },
    )
