"""Converged `/v1/workspace/*` FastAPI routes."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter
from pydantic import BaseModel, Field

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


class WorkspaceRootInfo(BaseModel):
    workspace_id: str
    workspace_path: str = ""
    authority_mode: str = "managed"


class WorkspaceRootsResponse(BaseModel):
    roots: list[WorkspaceRootInfo] = Field(default_factory=list)


def build_workspace_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/workspace", tags=["workspace"])

    @router.get("/roots", response_model=WorkspaceRootsResponse)
    def list_workspace_roots(workspace_id: str = "") -> WorkspaceRootsResponse:
        if not workspace_id:
            return WorkspaceRootsResponse(roots=[])
        canonical_ws = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        resolved_path = runtime.resolve_workspace_path(canonical_ws) or ""
        authority_obj = runtime.workspace_authority(canonical_ws)
        authority_mode = (
            authority_obj.authority_mode
            if authority_obj is not None
            else (runtime.get_workspace_admission_mode(canonical_ws) or "managed")
        )
        return WorkspaceRootsResponse(
            roots=[
                WorkspaceRootInfo(
                    workspace_id=canonical_ws,
                    workspace_path=str(resolved_path),
                    authority_mode=authority_mode,
                )
            ]
        )

    from .v1_actions import register_workspace_action_routes

    register_workspace_action_routes(router, runtime)
    return router
