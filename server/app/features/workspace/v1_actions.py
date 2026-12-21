"""Additional converged `/v1/workspace/*` routes for state inspection and actions."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from app.features.v1_dispatch import get_v1_dispatch, strip_action_keys, unknown_op_error

from .v1_action_schemas import (
    WorkspaceActionRequest,
    WorkspaceActionResponse,
    WorkspaceStateKind,
    WorkspaceStateResponse,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

_STATE_KIND_PATHS: dict[str, str] = {
    "authority": "/workspace/authority",
    "identity": "/workspace/identity",
    "adoption_job": "/workspace/adoption-job",
    "project_provisioning": "/workspace/project-provisioning",
    "project_summary": "/project/summary",
}


def _safe_id(raw: str | None, label: str) -> str:
    cleaned = str(raw or "").strip()
    if not cleaned or "/" in cleaned or ".." in cleaned:
        raise HTTPException(
            status_code=422, detail={"code": f"invalid_{label}", "message": f"Invalid {label}."}
        )
    return cleaned


def register_workspace_action_routes(router: APIRouter, runtime: TrainerRuntime) -> None:
    @router.get("/state", response_model=WorkspaceStateResponse)
    async def get_workspace_state(
        request: Request,
        kind: WorkspaceStateKind,
        workspace_id: str | None = None,
        context_id: str | None = None,
        session_id: str | None = None,
        job_id: str | None = None,
        root_path: str | None = None,
        resource_id: str | None = None,
        path: str | None = None,
        workspace_trusted: bool | None = None,
        remote_name: str | None = None,
        trusted: bool | None = None,
        remoteName: str | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        target = _STATE_KIND_PATHS.get(kind)
        if not target:
            raise unknown_op_error("/v1/workspace/state", kind)
        raw_params: dict[str, Any] = {
            "workspace_id": workspace_id,
            "context_id": context_id,
            "session_id": session_id,
            "job_id": job_id,
            "root_path": root_path,
            "resource_id": resource_id,
            "path": path,
            "workspace_trusted": workspace_trusted,
            "remote_name": remote_name,
            "trusted": trusted,
            "remoteName": remoteName,
        }
        params = {k: v for k, v in raw_params.items() if v is not None}
        return await dispatch.call_json(request, method="GET", path=target, params=params or None)

    @router.post("/action", response_model=WorkspaceActionResponse)
    async def workspace_action(request: Request, body: WorkspaceActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "op", "project_id", "root_id")
        if body.op == "project_reconcile":
            pid = _safe_id(body.project_id, "project_id")
            return await dispatch.call_json(
                request, method="POST", path=f"/workspace/projects/{pid}/reconcile", payload=payload
            )
        if body.op == "root_reconcile":
            rid = _safe_id(body.root_id, "root_id")
            return await dispatch.call_json(
                request, method="POST", path=f"/workspace/roots/{rid}/reconcile", payload=payload
            )
        simple = {
            "classify": "/workspace/classify",
            "discovery_decision": "/workspace/discovery/decision",
            "remote_adopt": "/workspace/remote/adopt",
            "study_adopt": "/workspace/study/adopt",
            "project_overview": "/project/overview",
        }
        target = simple.get(body.op)
        if not target:
            raise unknown_op_error("/v1/workspace/action", body.op)
        return await dispatch.call_json(request, method="POST", path=target, payload=payload)
