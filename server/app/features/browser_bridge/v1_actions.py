"""Additional converged `/v1/browser-bridge/*` routes for pairing, drafts, state, and SSE."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, Response

from app.features.v1_dispatch import get_v1_dispatch, strip_action_keys, unknown_op_error

from .extension_sync import STAGED_EXTENSION_POLL_SECONDS
from .v1_action_schemas import (
    BrowserBridgeActionRequest,
    BrowserBridgeActionResponse,
    BrowserBridgeEventChannel,
    BrowserBridgePairRequest,
    BrowserBridgePairResponse,
    BrowserBridgeStateKind,
    BrowserBridgeStateResponse,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def register_browser_bridge_action_routes(router: APIRouter, runtime: TrainerRuntime) -> None:
    @router.get("/state", response_model=BrowserBridgeStateResponse)
    async def get_browser_bridge_state(
        request: Request,
        kind: BrowserBridgeStateKind,
        workspace_id: str | None = None,
        session_id: str | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        path_map = {
            "library_revision": "/browser/library-revision",
            "pending_drafts": "/browser/pending-drafts",
        }
        params = {k: v for k, v in (("workspace_id", workspace_id), ("session_id", session_id)) if v is not None}
        return await dispatch.call_json(request, method="GET", path=path_map[kind], params=params or None)

    @router.post("/pair", response_model=BrowserBridgePairResponse)
    async def browser_bridge_pair(
        request: Request,
        body: BrowserBridgePairRequest | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        req_body = body or BrowserBridgePairRequest(op="pair")
        raw = req_body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "op")
        if req_body.op == "pair":
            return await dispatch.call_json(request, method="POST", path="/browser/pair", payload=payload)
        if req_body.op == "auto_pair":
            return await dispatch.call_json(request, method="POST", path="/browser/auto-pair", payload=payload)
        if req_body.op == "auto_pair_candidates":
            params = {"workspace_id": req_body.workspace_id} if req_body.workspace_id else None
            return await dispatch.call_json(
                request, method="POST", path="/browser/auto-pair/candidates", params=params
            )
        raise unknown_op_error("/v1/browser-bridge/pair", req_body.op)

    @router.delete("/pair", response_model=BrowserBridgePairResponse)
    async def browser_bridge_unpair(request: Request) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        return await dispatch.call_json(request, method="DELETE", path="/browser/pair")

    @router.post("/action", response_model=BrowserBridgeActionResponse)
    async def browser_bridge_action(
        request: Request,
        body: BrowserBridgeActionRequest,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        route_map = {
            "pair_code": "/browser/pair-code",
            "coach_draft": "/browser/coach-draft",
            "extension_staged": "/browser/extension-staged",
            "host_focus": "/browser/host-focus",
            "pending_drafts_ack": "/browser/pending-drafts/ack",
        }
        target = route_map.get(body.op)
        if not target:
            raise unknown_op_error("/v1/browser-bridge/action", body.op)
        payload = strip_action_keys(body.model_dump(exclude_none=True), "op")
        return await dispatch.call_json(request, method="POST", path=target, payload=payload)

    @router.get("/events/stream")
    async def browser_bridge_events_stream(
        request: Request,
        channel: BrowserBridgeEventChannel = "host",
        workspace_id: str | None = None,
        session_id: str | None = None,
        once: bool = False,
        max_events: int | None = None,
        staged_poll_seconds: float = STAGED_EXTENSION_POLL_SECONDS,
    ) -> Response:
        dispatch = get_v1_dispatch(runtime)
        if channel == "chat":
            from fastapi import HTTPException
            from fastapi.responses import StreamingResponse

            from .extension_sync import browser_chat_event_frames

            auth_header = str(request.headers.get("authorization") or "").strip()
            scheme, _, token = auth_header.partition(" ")
            bridge = runtime.browser_bridge
            cred = (
                bridge.credential_for_token(token.strip())
                if bridge is not None and scheme.lower() == "bearer" and token.strip()
                else None
            )
            if cred is None or bridge is None:
                raise HTTPException(
                    status_code=401,
                    detail={
                        "code": "invalid_credential",
                        "message": "Pair the Trainer Capture extension again — this credential is missing, invalid or revoked.",
                    },
                )
            return StreamingResponse(
                browser_chat_event_frames(
                    bridge=bridge,
                    scope=cred.workspace_id,
                    is_disconnected=request.is_disconnected,
                    once=once,
                    max_events=max_events,
                    poll_interval_seconds=staged_poll_seconds,
                ),
                media_type="text/event-stream",
                headers={
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                    "X-Accel-Buffering": "no",
                },
            )
        params = {
            k: v
            for k, v in (
                ("workspace_id", workspace_id),
                ("session_id", session_id),
                ("once", once),
                ("max_events", max_events),
            )
            if v is not None
        }
        return await dispatch.call_stream(
            request, method="GET", path="/browser/events/stream", params=params
        )
