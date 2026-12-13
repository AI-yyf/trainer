"""Converged `/v1/browser-bridge/*` FastAPI routes."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter

from .schemas import BrowserBridgeStatusResponse

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def build_browser_bridge_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/browser-bridge", tags=["browser_bridge"])

    @router.get("/status", response_model=BrowserBridgeStatusResponse)
    def browser_bridge_status() -> BrowserBridgeStatusResponse:
        bridge = runtime.browser_bridge
        if bridge is None:
            return BrowserBridgeStatusResponse()
        workspace_id, _ = bridge.focused_workspace_id()
        paired = bool(workspace_id and bridge.has_credential_for_workspace(workspace_id))
        return BrowserBridgeStatusResponse(paired=paired, workspace_id=workspace_id or None)

    return router
