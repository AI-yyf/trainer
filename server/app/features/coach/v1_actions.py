"""Additional converged `/v1/coach/*` routes for snapshot, sessions, messaging, streaming, and tasks."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from app.features.v1_dispatch import (
    attach_response_workspace_provider,
    get_v1_dispatch,
    sidecar_runtime_meta,
    strip_action_keys,
    unknown_op_error,
)

from .v1_action_schemas import (
    CoachMessageRequest,
    CoachMessageResponse,
    CoachSessionActionRequest,
    CoachSessionActionResponse,
    CoachSnapshotResponse,
    CoachSnapshotView,
    CoachStreamControlRequest,
    CoachStreamControlResponse,
    CoachTaskActionRequest,
    CoachTaskActionResponse,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def _resolve_workspace_name(runtime: Any, workspace_id: str) -> str:
    bridge = getattr(runtime, "browser_bridge", None)
    if bridge is not None:
        creds_fn = getattr(bridge, "list_credentials", None)
        if callable(creds_fn):
            creds = creds_fn()
            if isinstance(creds, list):
                for item in creds:
                    if str(getattr(item, "workspace_id", "") or "") == workspace_id:
                        name = str(getattr(item, "workspace_name", "") or "").strip()
                        if name:
                            return name
    stored = runtime.repository.load_latest_session_for_workspace(workspace_id)
    if isinstance(stored, dict):
        name = str(stored.get("workspace_name") or "").strip()
        if name:
            return name
    return workspace_id


def register_coach_action_routes(router: APIRouter, runtime: TrainerRuntime) -> None:
    @router.get("/snapshot", response_model=CoachSnapshotResponse)
    async def get_coach_snapshot(
        request: Request,
        session_id: str | None = None,
        workspace_id: str | None = None,
        view: CoachSnapshotView = "snapshot",
        fields: str | None = None,
        limit: int | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        if view == "bootstrap":
            payload: dict[str, Any] = {}
            if workspace_id:
                payload["workspace_id"] = workspace_id
                payload["workspace_name"] = _resolve_workspace_name(runtime, workspace_id)
            if session_id:
                payload["session_id"] = session_id
            res = await dispatch.call_json(request, method="POST", path="/session/start", payload=payload)
            return attach_response_workspace_provider(
                res, runtime, workspace_id or "", sidecar_runtime_meta(request.app)
            )
        if view == "history":
            params = {k: v for k, v in (("session_id", session_id), ("workspace_id", workspace_id), ("limit", limit)) if v is not None}
            return await dispatch.call_json(request, method="GET", path="/session/history", params=params)
        if view == "checkpoints":
            params = {
                k: v
                for k, v in (("session_id", session_id), ("workspace_id", workspace_id), ("limit", limit))
                if v is not None
            }
            return await dispatch.call_json(request, method="GET", path="/session/checkpoints", params=params)
        params = {
            k: v
            for k, v in (("session_id", session_id), ("workspace_id", workspace_id), ("fields", fields))
            if v is not None
        }
        return await dispatch.call_json(request, method="GET", path="/snapshot", params=params)

    @router.post("/sessions/action", response_model=CoachSessionActionResponse)
    async def coach_session_action(request: Request, body: CoachSessionActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        op = body.op
        payload = strip_action_keys(raw, "op", "checkpoint_id")
        if op == "start":
            return await dispatch.call_json(request, method="POST", path="/session/start", payload=payload)
        if op == "activate":
            return await dispatch.call_json(request, method="POST", path="/session/activate", payload=payload)
        if op == "new":
            ws_id = str(payload.get("workspace_id") or "")
            if ws_id and not payload.get("workspace_name"):
                payload["workspace_name"] = _resolve_workspace_name(runtime, ws_id)
            payload.update({"force_new": True, "force_new_session": True, "new_session": True})
            res = await dispatch.call_json(request, method="POST", path="/session/start", payload=payload)
            return attach_response_workspace_provider(
                res,
                runtime,
                ws_id,
                sidecar_runtime_meta(request.app),
            )
        if op in {"checkpoint_replay", "checkpoint_resume"}:
            cid = str(body.checkpoint_id or "").strip()
            if not cid or "/" in cid or ".." in cid:
                raise HTTPException(
                    status_code=422,
                    detail={"code": "invalid_checkpoint_id", "message": "A valid checkpoint_id is required."},
                )
            suffix = "replay" if op == "checkpoint_replay" else "resume"
            return await dispatch.call_json(
                request, method="POST", path=f"/session/checkpoints/{cid}/{suffix}", payload=payload
            )
        raise unknown_op_error("/v1/coach/sessions/action", op)

    @router.post("/messages", response_model=CoachMessageResponse)
    async def post_coach_message(request: Request, body: CoachMessageRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "mode")
        upstream = "/turn" if body.mode == "turn" else "/session/message"
        return await dispatch.call_json(request, method="POST", path=upstream, payload=payload)

    @router.post("/messages/stream")
    async def stream_coach_message(request: Request, body: CoachMessageRequest) -> Response:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "mode")
        payload["stream"] = True
        upstream = "/turn/stream" if body.mode == "turn" else "/session/message/stream"
        return await dispatch.call_stream(request, method="POST", path=upstream, payload=payload)

    @router.post("/stream/control", response_model=CoachStreamControlResponse)
    async def control_coach_stream(request: Request, body: CoachStreamControlRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "op")
        if body.op == "cancel":
            return await dispatch.call_json(request, method="POST", path="/stream/cancel", payload=payload)
        if body.op == "steer":
            return await dispatch.call_json(request, method="POST", path="/session/steer", payload=payload)
        raise unknown_op_error("/v1/coach/stream/control", body.op)

    @router.post("/tasks/action", response_model=CoachTaskActionResponse)
    async def coach_task_action(request: Request, body: CoachTaskActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "op")
        routes = {
            "next": "/task/next",
            "specify": "/task/specify",
            "proactive_evaluate": "/proactive/evaluate",
        }
        target = routes.get(body.op)
        if not target:
            raise unknown_op_error("/v1/coach/tasks/action", body.op)
        return await dispatch.call_json(request, method="POST", path=target, payload=payload)
