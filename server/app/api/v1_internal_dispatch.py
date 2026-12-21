"""In-process ASGI dispatcher and browser-lane wiring for the single-track `/v1/` API."""

from __future__ import annotations

import json
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

from app.features.browser_bridge.v1_bearer_policy import is_v1_browser_lane_request
from app.features.v1_dispatch import (
    build_internal_scope,
    run_asgi_json,
    run_asgi_raw,
    run_asgi_stream,
)


def is_browser_lane_request(request: Request) -> bool:
    """Allow paired Bearer browser requests and public pairing routes past X-Trainer-Token."""
    path = request.url.path.rstrip("/") or "/"
    return is_v1_browser_lane_request(request) if path.startswith("/v1/") else False


def mount_transitional_routers(
    app: FastAPI,
    runtime: Any,
    settings: Any,
    *,
    instance_token: str,
    version: str,
    legacy_routers: tuple[Any, ...],
) -> None:
    """Mount internal handler routers solely on the private middleware-free ASGI dispatcher."""
    internal_api_app = FastAPI(title="Trainer Sidecar Internal", version=version)
    internal_api_app.state.runtime = runtime
    internal_api_app.state.settings = settings
    internal_api_app.state.instance_token = instance_token
    for router in legacy_routers:
        internal_api_app.include_router(router)
    runtime._v1_dispatch = ApiV1Dispatch(internal_api_app, instance_token=instance_token)


class ApiV1Dispatch:
    """Zero-network ASGI dispatcher targeting an internal router-only FastAPI app."""

    def __init__(self, internal_app: FastAPI, *, instance_token: str = "") -> None:
        self._app = internal_app
        self._instance_token = instance_token

    async def call_json(
        self,
        request: Request,
        *,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> JSONResponse:
        raw_body = json.dumps(payload).encode("utf-8") if payload is not None else b""
        scope = build_internal_scope(
            request,
            method=method,
            path=path,
            body=raw_body,
            params=params,
            headers=headers,
            content_type="application/json" if payload is not None else None,
            instance_token=self._instance_token,
        )
        return await run_asgi_json(self._app, scope, raw_body)

    async def call_raw(
        self,
        request: Request,
        *,
        method: str,
        path: str,
        body: bytes = b"",
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Response:
        scope = build_internal_scope(
            request,
            method=method,
            path=path,
            body=body,
            params=params,
            headers=headers,
            instance_token=self._instance_token,
        )
        return await run_asgi_raw(self._app, scope, body)

    async def call_stream(
        self,
        request: Request,
        *,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> Response:
        raw_body = json.dumps(payload).encode("utf-8") if payload is not None else b""
        scope = build_internal_scope(
            request,
            method=method,
            path=path,
            body=raw_body,
            params=params,
            headers=headers,
            content_type="application/json" if payload is not None else None,
            accept="text/event-stream",
            instance_token=self._instance_token,
        )
        return await run_asgi_stream(self._app, scope, raw_body)
