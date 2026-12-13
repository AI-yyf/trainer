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
        resolved_path = runtime.resolve_workspace_path(workspace_id) or ""
        authority = str(runtime.workspace_authority(workspace_id) or "managed")
        return WorkspaceRootsResponse(
            roots=[
                WorkspaceRootInfo(
                    workspace_id=workspace_id,
                    workspace_path=str(resolved_path),
                    authority_mode=authority,
                )
            ]
        )

    return router
