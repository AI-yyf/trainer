"""Converged `/v1/browser-bridge/*` FastAPI routes."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.features.v1_dispatch import get_v1_dispatch

from .schemas import BrowserBridgeStatusResponse
from .v1_actions import register_browser_bridge_action_routes

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def build_browser_bridge_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/browser-bridge", tags=["browser_bridge"])

    @router.get("/status", response_model=BrowserBridgeStatusResponse)
    async def browser_bridge_status(request: Request) -> BrowserBridgeStatusResponse | JSONResponse:
        auth_header = str(request.headers.get("authorization") or "").strip()
        if auth_header.lower().startswith("bearer "):
            dispatch = get_v1_dispatch(runtime)
            return await dispatch.call_json(request, method="GET", path="/browser/status")
        bridge = runtime.browser_bridge
        if bridge is None:
            return BrowserBridgeStatusResponse()
        workspace_id, _ = bridge.focused_workspace_id()
        paired = bool(workspace_id and bridge.has_credential_for_workspace(workspace_id))
        return BrowserBridgeStatusResponse(paired=paired, workspace_id=workspace_id or None)

    register_browser_bridge_action_routes(router, runtime)
    return router
