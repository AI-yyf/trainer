from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse, Response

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
        "/resource/search",
        "/resource/export/render",
        "/browser/chat/resource/search",
        "/browser/chat/export/render",
        "/browser/chat/skills/generate-draft",
        # Owner-global user identity, profile, memory, SOUL, and global custom skills.
        "/user/profile",
        "/user/skills",
        "/user/memory",
        "/user/soul",
        "/user/identity-files",
        "/user/capability",
        "/browser/chat/user/profile",
        "/browser/chat/user/skills",
        "/browser/chat/user/memory",
        "/browser/chat/user/soul",
        "/browser/chat/user/identity-files",
        "/browser/chat/user/capability",
        "/memory/global",
        "/memory/settings",
        "/memory/profile",
        "/browser/chat/memory/global",
        "/browser/chat/memory/settings",
        # Ephemeral chat/stream controls that never write project plans, cards, or <ProjectRoot>.
        "/stream/cancel",
        "/session/steer",
        "/browser/chat/steer",
    }
)

BROWSE_SAFE_PREFIXES = (
    "/user/memory/",
    "/user/skills/",
    "/browser/chat/user/memory/",
    "/browser/chat/user/skills/",
)

BROWSE_SESSION_CONTROL_PATHS = frozenset(
    {
        "/session/start",
        "/session/activate",
        "/session/fork",
        "/browser/chat/session/new",
        "/browser/chat/session/select",
        "/browser/chat/session/fork",
    }
)

BROWSE_CHAT_MESSAGE_PATHS = frozenset(
    {
        "/session/message",
        "/session/message/stream",
        "/turn",
        "/turn/stream",
        "/browser/chat/message",
        "/browser/chat/message/stream",
    }
)

BROWSE_CHAT_TURN_PATHS = BROWSE_SESSION_CONTROL_PATHS | BROWSE_CHAT_MESSAGE_PATHS

# The active-card selector writes the chosen routing back to structured
# memory, despite using GET for the transport.
BROWSE_BLOCKED_READ_PATHS = frozenset({"/training/active-card"})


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
        for mode_key in ADMISSION_CONTAINER_MODE_KEYS:
            normalized = _normalized_mode(container.get(mode_key))
            if normalized is not None:
                modes.append(normalized)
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
    if should_inspect_non_json_body:
        raw_content_length = request.headers.get("content-length")
        if raw_content_length:
            try:
                if int(raw_content_length) > 2_097_152:
                    should_inspect_non_json_body = False
            except ValueError:
                pass
    if is_json_ct or should_inspect_non_json_body:
        raw_body = await request.body()
        if is_json_ct or raw_body.lstrip(b" \t\r\n\xef\xbb\xbf").startswith(b"{"):
            try:
                payload = json.loads(raw_body.decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                payload = None
            if isinstance(payload, Mapping):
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
    raw_body = await request.body()
    if not raw_body or not raw_body.strip():
        return True, {}
    try:
        parsed = json.loads(raw_body)
    except (ValueError, UnicodeDecodeError):
        return False, None
    if isinstance(parsed, Mapping):
        return True, parsed
    return False, None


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
        if _is_browse_safe_path(normalized_path):
            return False
        if normalized_method == "POST" and normalized_path in BROWSE_CHAT_TURN_PATHS:
            return _chat_turn_payload_persists_project_state(normalized_path, payload)
        return True
    return False


async def browse_only_rejection(request: Request) -> Response | None:
    """Build a uniform rejection for persistent read-only operations."""

    admission_mode = await request_admission_mode(request)
    if admission_mode not in READ_ONLY_ADMISSION_MODES:
        return None
    normalized_path = _normalize_admission_path(request.url.path)
    payload: Mapping[str, Any] | None = None
    if request.method.upper() == "POST" and normalized_path in BROWSE_CHAT_TURN_PATHS:
        valid_json, parsed_payload = await _parse_request_json_mapping(request)
        if valid_json:
            payload = parsed_payload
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
