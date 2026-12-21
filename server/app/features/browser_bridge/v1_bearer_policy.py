"""Pure ASGI Bearer authorization and allowlist enforcement middleware for `/v1/*`.

Replaces the 59 duplicate `/browser/chat/*` proxy routes with one unified gate
directly on `/v1/*` whenever a caller authenticates with a paired Bearer token
instead of the host `X-Trainer-Token`.
"""

from __future__ import annotations

import asyncio
import json
import re
from typing import Any
from urllib.parse import urlencode

from fastapi import HTTPException, Request
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .pdf_context import enrich_browser_pdf_page_context
from .v1_bearer_body import SESSION_ITEM_RE, sanitize_json_body
from .v1_bearer_sanitize import MAX_BODY_BYTES, safe_opaque_id
from .v1_bearer_tables import EXACT_BROWSER_ROUTES

_BLOB_ITEM_RE = re.compile(r"^/v1/coach/blobs/([^/]+)$")
_EXPORT_RENDER_MAX_BYTES = 2 * 1024 * 1024
_UPLOAD_MAX_BYTES = 22 * 1024 * 1024
_PUBLIC_PAIR_METHODS = frozenset({("GET", "/v1/browser-bridge/status"), ("POST", "/v1/browser-bridge/pair")})
_ALLOWED_STATE_KINDS = frozenset({"insights_local_usage", "telemetry_status"})
_ALLOWED_USER_SECTIONS = frozenset({"profile", "capability", "identity_files", "memory", "skills", "soul"})
_ALLOWED_SNAPSHOT_VIEWS = frozenset({"snapshot", "bootstrap"})


def _normalize_path(path: str) -> str:
    return path.rstrip("/") or "/"


def _bearer_token(headers: Any) -> str:
    raw = str(headers.get("authorization") or "").strip()
    scheme, _, token = raw.partition(" ")
    return token.strip() if scheme.lower() == "bearer" and token.strip() else ""


def is_v1_browser_lane_request(request: Request) -> bool:
    """Return True when `/v1/*` request is eligible to bypass host `X-Trainer-Token`."""
    method = request.method.upper()
    path = _normalize_path(request.url.path)
    if (method, path) in _PUBLIC_PAIR_METHODS:
        return True
    if not _bearer_token(request.headers):
        return False
    if (method, path) in EXACT_BROWSER_ROUTES:
        return True
    if method in {"PATCH", "DELETE"} and SESSION_ITEM_RE.match(path):
        return True
    if method == "GET" and _BLOB_ITEM_RE.match(path):
        return True
    return False


def _error_response(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"detail": {"code": code, "message": message}})


def _enforce_query(method: str, path: str, params: dict[str, str], workspace_id: str) -> dict[str, str]:
    pinned = dict(params)
    if path == "/v1/browser-bridge/events/stream":
        if pinned.get("channel") != "chat":
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_channel_forbidden", "message": "Only channel='chat' is available with Bearer auth."},
            )
    elif path == "/v1/coach/snapshot":
        view = pinned.get("view", "snapshot")
        if view not in _ALLOWED_SNAPSHOT_VIEWS:
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_view_forbidden", "message": f"Snapshot view {view!r} is forbidden on Bearer lane."},
            )
        if pinned.get("session_id"):
            pinned["session_id"] = safe_opaque_id(pinned["session_id"], "session_id")
        if view == "snapshot":
            pinned["fields"] = "full"
    elif path == "/v1/learning/state":
        kind = pinned.get("kind", "")
        if kind not in _ALLOWED_STATE_KINDS:
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_state_forbidden", "message": f"Learning state {kind!r} is forbidden on Bearer lane."},
            )
    elif path == "/v1/learning/user":
        section = pinned.get("section", "")
        if section not in _ALLOWED_USER_SECTIONS:
            raise HTTPException(
                status_code=403,
                detail={"code": "browser_section_forbidden", "message": f"User section {section!r} is forbidden on Bearer lane."},
            )
    elif path == "/v1/library/resources/export":
        pinned["resource_id"] = safe_opaque_id(pinned.get("resource_id", ""), "resource_id")
        fmt = (pinned.get("format") or "markdown").strip().lower()
        if fmt not in {"markdown", "md", "pdf"}:
            raise HTTPException(
                status_code=422,
                detail={"code": "unsupported_format", "message": f"Unsupported export format: {fmt}"},
            )
        disp = (pinned.get("disposition") or "attachment").strip().lower()
        if disp not in {"attachment", "inline"}:
            raise HTTPException(
                status_code=422,
                detail={"code": "unsupported_disposition", "message": f"Unsupported disposition: {disp}"},
            )
        pinned["disposition"] = disp
    elif path == "/v1/browser-bridge/state":
        raise HTTPException(
            status_code=403,
            detail={"code": "host_token_required", "message": "Bridge state reads require the host token."},
        )
    if method == "DELETE" and SESSION_ITEM_RE.match(path) and pinned.get("active_session_id"):
        pinned["active_session_id"] = safe_opaque_id(pinned["active_session_id"], "active_session_id")
    pinned["workspace_id"] = workspace_id
    return pinned


class V1BearerPolicyMiddleware:
    """Enforce paired-Bearer auth, allowlists, workspace pinning, and size limits on `/v1/*`."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        path = _normalize_path(request.url.path)
        method = request.method.upper()
        if not path.startswith("/v1/") or (method, path) in _PUBLIC_PAIR_METHODS:
            await self.app(scope, receive, send)
            return
        token = _bearer_token(request.headers)
        if not token:
            await self.app(scope, receive, send)
            return
        app_state = getattr(getattr(request, "app", None), "state", None)
        runtime = getattr(app_state, "runtime", None) if app_state is not None else None
        bridge = getattr(runtime, "browser_bridge", None) if runtime is not None else None
        cred = bridge.credential_for_token(token) if bridge is not None else None
        if cred is None:
            resp = _error_response(
                401,
                "invalid_credential",
                "Pair the Trainer Capture extension again — this credential is missing, invalid or revoked.",
            )
            await resp(scope, receive, send)
            return
        if not is_v1_browser_lane_request(request):
            await _error_response(
                403, "browser_route_forbidden", "This route is not permitted on the paired browser lane."
            )(scope, receive, send)
            return
        try:
            q_params = _enforce_query(method, path, dict(request.query_params), cred.workspace_id)
        except HTTPException as exc:
            await JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})(scope, receive, send)
            return
        new_scope = dict(scope)
        new_scope["query_string"] = urlencode(q_params).encode("ascii")
        if method in {"GET", "HEAD", "OPTIONS"} or (method == "DELETE" and path != "/v1/library/groups"):
            await self.app(new_scope, receive, send)
            return
        limit = (
            _UPLOAD_MAX_BYTES
            if path == "/v1/library/resources/upload"
            else _EXPORT_RENDER_MAX_BYTES
            if path == "/v1/library/export/render"
            else MAX_BODY_BYTES
        )
        raw_cl = request.headers.get("content-length")
        if raw_cl:
            try:
                if int(raw_cl) > limit:
                    await _error_response(413, "browser_payload_too_large", "The browser request body is too large.")(scope, receive, send)
                    return
            except ValueError:
                pass
        chunks: list[bytes] = []
        total = 0
        async for chunk in request.stream():
            if not chunk:
                continue
            total += len(chunk)
            if total > limit:
                await _error_response(413, "browser_payload_too_large", "The browser request body is too large.")(scope, receive, send)
                return
            chunks.append(chunk)
        raw = b"".join(chunks)
        parsed: dict[str, Any] = {}
        if raw.strip():
            try:
                loaded = json.loads(raw.decode("utf-8"))
                parsed = loaded if isinstance(loaded, dict) else {}
            except (ValueError, UnicodeDecodeError):
                if path == "/v1/library/export/render":
                    await _error_response(422, "invalid_json", "Request body must be valid JSON.")(scope, receive, send)
                    return
                parsed = {}
        try:
            sanitized = sanitize_json_body(
                method=method, path=path, body=parsed, workspace_id=cred.workspace_id, runtime=runtime
            )
        except HTTPException as exc:
            await JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})(scope, receive, send)
            return
        if path in {"/v1/coach/messages", "/v1/coach/messages/stream"}:
            await asyncio.to_thread(
                enrich_browser_pdf_page_context,
                sanitized,
                raw_body=parsed,
                workspace_id=cred.workspace_id,
                runtime=runtime,
            )
        new_body = json.dumps(sanitized).encode("utf-8")
        new_headers = [
            (k, v)
            for k, v in scope.get("headers", ())
            if k.lower() not in {b"content-length", b"content-type"}
        ]
        new_headers.append((b"content-type", b"application/json"))
        new_headers.append((b"content-length", str(len(new_body)).encode("ascii")))
        new_scope["headers"] = new_headers
        sent = False

        async def _replay() -> Message:
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": new_body, "more_body": False}
            return await receive()

        await self.app(new_scope, _replay, send)
