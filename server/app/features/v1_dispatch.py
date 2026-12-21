"""Zero-coupling dispatch protocol bridging converged `/v1/*` routes to runtime handlers.

Feature slices import only this module (never `app.api`), preserving strict
vertical-slice layer boundaries while Stage 4A/4B migrate clients onto `/v1/`.
Stage 4C moves the underlying handlers directly into each feature slice and
retires this bridge entirely.
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Protocol
from urllib.parse import urlencode

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse

from .v1_provider_meta import (
    attach_response_workspace_provider as attach_response_workspace_provider,
)
from .v1_provider_meta import (
    redacted_workspace_provider_summary as redacted_workspace_provider_summary,
)
from .v1_provider_meta import (
    sidecar_runtime_meta as sidecar_runtime_meta,
)

logger = logging.getLogger(__name__)


class V1DispatchPort(Protocol):
    async def call_json(
        self,
        request: Request,
        *,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> JSONResponse: ...

    async def call_raw(
        self,
        request: Request,
        *,
        method: str,
        path: str,
        body: bytes = b"",
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Response: ...

    async def call_stream(
        self,
        request: Request,
        *,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Response: ...


def get_v1_dispatch(runtime: Any) -> V1DispatchPort:
    dispatch = getattr(runtime, "_v1_dispatch", None)
    if dispatch is None:
        raise HTTPException(
            status_code=503,
            detail={"code": "v1_dispatch_unavailable", "message": "Sidecar dispatch is not initialized."},
        )
    return dispatch


def encode_query(params: dict[str, Any] | None) -> bytes:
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
                if item is not None:
                    pairs.append(
                        (key, "true" if item is True else "false" if item is False else str(item))
                    )
        else:
            pairs.append((key, str(value)))
    return urlencode(pairs).encode("ascii")


def build_internal_scope(
    request: Request,
    *,
    method: str,
    path: str,
    body: bytes = b"",
    params: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
    content_type: str | None = None,
    accept: str | None = None,
    instance_token: str = "",
) -> dict[str, Any]:
    raw_headers: list[tuple[bytes, bytes]] = [(b"host", b"127.0.0.1")]
    if content_type:
        raw_headers.append((b"content-type", content_type.encode("latin-1")))
        raw_headers.append((b"content-length", str(len(body)).encode("ascii")))
    if accept:
        raw_headers.append((b"accept", accept.encode("latin-1")))
    del instance_token
    forward_names = (
        "authorization",
        "x-trainer-token",
        "x-trainer-binding-secret",
        "x-trainer-request-id",
        "x-trainer-admission-mode",
        "x-trainer-workspace-id",
        "origin",
        "last-event-id",
    )
    existing_lower = {k.lower() for k in (headers or {})}
    for name in forward_names:
        if name in existing_lower:
            continue
        value = request.headers.get(name)
        if value:
            raw_headers.append((name.encode("latin-1"), value.encode("latin-1")))
    for key, value in (headers or {}).items():
        if value is not None:
            raw_headers.append((key.lower().encode("latin-1"), str(value).encode("latin-1")))
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": method.upper(),
        "scheme": request.scope.get("scheme", "http"),
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": encode_query(params),
        "headers": raw_headers,
        "client": request.scope.get("client"),
        "server": request.scope.get("server"),
    }


async def run_asgi_json(
    asgi_app: Any,
    scope: dict[str, Any],
    raw_body: bytes,
) -> JSONResponse:
    status_code = 500
    chunks: list[bytes] = []
    resp_headers: dict[str, str] = {}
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
            for k, v in message.get("headers") or ():
                lk = k.decode("latin-1").lower()
                if lk in {"retry-after", "x-trainer-request-id"}:
                    resp_headers[lk] = v.decode("latin-1")
        elif msg_type == "http.response.body":
            chunk = message.get("body") or b""
            if chunk:
                chunks.append(bytes(chunk))

    await asgi_app(scope, receive, send)
    raw_response = b"".join(chunks)
    if not raw_response:
        return JSONResponse({}, status_code=status_code, headers=resp_headers)
    try:
        parsed = json.loads(raw_response.decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise HTTPException(
            status_code=502,
            detail={"code": "v1_bad_upstream", "message": str(exc)},
        ) from exc
    return JSONResponse(parsed, status_code=status_code, headers=resp_headers)


async def run_asgi_raw(
    asgi_app: Any,
    scope: dict[str, Any],
    raw_body: bytes,
) -> Response:
    status_code = 500
    chunks: list[bytes] = []
    resp_headers: dict[str, str] = {}
    media_type = "application/octet-stream"
    body_sent = False

    async def receive() -> dict[str, Any]:
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code, media_type
        msg_type = message.get("type")
        if msg_type == "http.response.start":
            status_code = int(message.get("status", 200))
            for k, v in message.get("headers") or ():
                lk = k.decode("latin-1").lower()
                dv = v.decode("latin-1")
                if lk == "content-type":
                    media_type = dv
                elif lk not in {"content-length", "transfer-encoding"}:
                    resp_headers[lk] = dv
        elif msg_type == "http.response.body":
            chunk = message.get("body") or b""
            if chunk:
                chunks.append(bytes(chunk))

    await asgi_app(scope, receive, send)
    return Response(
        content=b"".join(chunks),
        status_code=status_code,
        media_type=media_type,
        headers=resp_headers,
    )


async def run_asgi_stream(
    asgi_app: Any,
    scope: dict[str, Any],
    raw_body: bytes,
) -> Response:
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
            await asgi_app(scope, receive, send)
        except Exception as exc:  # noqa: BLE001
            logger.warning("v1 upstream stream task failed: %s", exc)
            await queue.put(exc)
        finally:
            await queue.put(None)

    upstream_task = asyncio.create_task(run_upstream())

    async def _cleanup() -> None:
        disconnect_event.set()
        if not upstream_task.done():
            upstream_task.cancel()
            try:
                await upstream_task
            except asyncio.CancelledError:
                pass
            except Exception as exc:
                logger.debug("v1 upstream stream cleanup ignored: %s", exc)

    status_code = 500
    try:
        first = await queue.get()
        if isinstance(first, Exception):
            await _cleanup()
            return JSONResponse({"detail": "Stream failed."}, status_code=500)
        if isinstance(first, dict) and first.get("type") == "http.response.start":
            status_code = int(first.get("status", 200))
        elif first is None:
            await _cleanup()
            return JSONResponse({"detail": "Stream ended unexpectedly."}, status_code=502)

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
                await _cleanup()
            raw_err = b"".join(error_chunks).decode("utf-8", errors="replace").strip()
            if raw_err:
                try:
                    parsed = json.loads(raw_err)
                    if isinstance(parsed, dict):
                        return JSONResponse(parsed, status_code=status_code)
                except ValueError:
                    pass
            return JSONResponse({"detail": raw_err or "Stream failed."}, status_code=status_code)
    except BaseException:
        await _cleanup()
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
            await _cleanup()

    return StreamingResponse(
        body_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def strip_action_keys(body: dict[str, Any], *keys: str) -> dict[str, Any]:
    return {k: v for k, v in body.items() if k not in keys}


def unknown_op_error(label: str, op: str) -> HTTPException:
    return HTTPException(
        status_code=422,
        detail={"code": "unknown_op", "message": f"Unknown op {op!r} for {label}."},
    )
