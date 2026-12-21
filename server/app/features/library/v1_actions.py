"""Additional converged `/v1/library/*` routes for upload, actions, and sandbox."""

from __future__ import annotations

import json
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.features.v1_dispatch import get_v1_dispatch, strip_action_keys, unknown_op_error

from .v1_action_schemas import (
    LibraryActionResponse,
    LibraryResourceActionRequest,
    LibrarySandboxActionRequest,
    LibrarySandboxStateResponse,
    LibraryUploadRequest,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

_RESOURCE_ACTION_PATHS: dict[str, str] = {
    "index": "/resource/index",
    "capture": "/resources/capture",
    "check_versions": "/resources/check-versions",
    "link_learning": "/resources/link-learning",
    "research_brief": "/resource/research-brief",
    "research_brief_draft": "/resource/research-brief/draft",
}

_SANDBOX_ACTION_PATHS: dict[str, str] = {
    "root": "/sandbox/root",
    "mkdir": "/sandbox/mkdir",
    "write": "/sandbox/write",
    "rename": "/sandbox/rename",
    "delete": "/sandbox/delete",
    "restore": "/sandbox/restore",
}


def register_library_action_routes(router: APIRouter, runtime: TrainerRuntime) -> None:
    @router.post("/resources/upload", response_model=LibraryActionResponse)
    async def upload_library_resource(request: Request, body: LibraryUploadRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        payload = body.model_dump(exclude_none=True)
        auto_index = bool(payload.pop("auto_index", False))
        group = str(payload.pop("group", "") or "").strip()
        uploaded = await dispatch.call_json(request, method="POST", path="/resource/upload", payload=payload)
        result_response = uploaded
        if uploaded.status_code == 200:
            try:
                record = json.loads(bytes(uploaded.body).decode("utf-8"))
            except ValueError:
                return uploaded
            resource_id = str(record.get("id") or "").strip() if isinstance(record, dict) else ""
            if auto_index and resource_id:
                index_payload: dict[str, Any] = {
                    "workspace_id": payload.get("workspace_id"),
                    "resource_id": resource_id,
                    "enable_network": False,
                }
                if payload.get("session_id"):
                    index_payload["session_id"] = payload["session_id"]
                indexed = await dispatch.call_json(
                    request, method="POST", path="/resource/index", payload=index_payload
                )
                if indexed.status_code == 200:
                    result_response = indexed
            if group and resource_id:
                from app.core.models import ResourceOrganizeRequest

                from .write_service import organize_library_resource

                try:
                    organized = organize_library_resource(
                        runtime,
                        ResourceOrganizeRequest(
                            workspace_id=payload.get("workspace_id"),
                            session_id=payload.get("session_id"),
                            resource_id=resource_id,
                            action="set_group",
                            group=group,
                        ),
                    )
                    return JSONResponse(organized.model_dump(mode="json"))
                except ValueError as exc:
                    return JSONResponse(
                        status_code=422,
                        content={"detail": {"code": "invalid_group", "message": str(exc)}},
                    )
        return result_response

    @router.post("/resources/action", response_model=LibraryActionResponse)
    async def library_resource_action(
        request: Request, body: LibraryResourceActionRequest
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        if body.op == "write":
            from app.core.models import (
                ResourceDeleteRequest,
                ResourceOrganizeRequest,
                ResourceRestoreRequest,
            )

            from .write_service import (
                delete_library_resource,
                organize_library_resource,
                restore_library_resource,
            )

            nested_op = str(raw.get("write_op") or raw.get("action") or "").strip()
            payload = strip_action_keys(raw, "op", "write_op")
            if nested_op == "delete":
                return JSONResponse(delete_library_resource(runtime, ResourceDeleteRequest.model_validate(payload)))
            if nested_op == "restore":
                return JSONResponse(restore_library_resource(runtime, ResourceRestoreRequest.model_validate(payload)))
            if nested_op == "organize":
                rec = organize_library_resource(runtime, ResourceOrganizeRequest.model_validate(payload))
                return JSONResponse(rec.model_dump(mode="json"))
            raise unknown_op_error("/v1/library/resources/action:write", nested_op)
        target = _RESOURCE_ACTION_PATHS.get(body.op)
        if not target:
            raise unknown_op_error("/v1/library/resources/action", body.op)
        return await dispatch.call_json(
            request, method="POST", path=target, payload=strip_action_keys(raw, "op")
        )

    @router.get("/sandbox", response_model=LibrarySandboxStateResponse)
    async def get_library_sandbox_state(
        request: Request,
        workspace_id: str | None = None,
        session_id: str | None = None,
        selected_path: str | None = None,
        preview_path: str | None = None,
        workspace_trusted: bool | None = None,
        remote_name: str | None = None,
        trusted: bool | None = None,
        remoteName: str | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw_params: dict[str, Any] = {
            "workspace_id": workspace_id,
            "session_id": session_id,
            "selected_path": selected_path,
            "preview_path": preview_path,
            "workspace_trusted": workspace_trusted,
            "remote_name": remote_name,
            "trusted": trusted,
            "remoteName": remoteName,
        }
        params = {k: v for k, v in raw_params.items() if v is not None}
        return await dispatch.call_json(request, method="GET", path="/sandbox/state", params=params or None)

    @router.post("/sandbox/action", response_model=LibraryActionResponse)
    async def library_sandbox_action(
        request: Request, body: LibrarySandboxActionRequest
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        target = _SANDBOX_ACTION_PATHS.get(body.op)
        if not target:
            raise unknown_op_error("/v1/library/sandbox/action", body.op)
        return await dispatch.call_json(
            request,
            method="POST",
            path=target,
            payload=strip_action_keys(body.model_dump(exclude_none=True), "op"),
        )
