"""Converged `/v1/coach/*` FastAPI routes.

The session list reuses the single session summarizer the host already uses, so the
converged surface cannot drift from the legacy one it is replacing.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, HTTPException, Request

from app.core.workspace_state_projector import resolve_and_apply_workspace_projection
from app.features.v1_dispatch import redacted_workspace_provider_summary, sidecar_runtime_meta
from app.features.workspace.runtime_helpers import (
    current_workspace_id,
    summarize_session_list_payload,
)
from app.llm.tool_schemas import ORTHOGONAL_PRIMITIVE_NAMES
from app.platform.version import SIDECAR_VERSION

from .branching import fork_session
from .schemas import (
    CoachHealthResponse,
    CoachSessionBlobResponse,
    CoachSessionDeleteResponse,
    CoachSessionForkRequest,
    CoachSessionForkResponse,
    CoachSessionRenameRequest,
    CoachSessionRenameResponse,
    CoachSessionsResponse,
    CoachSessionSummary,
    CoachSessionTreeNode,
    CoachSessionTreeResponse,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def _as_str(value: object) -> str:
    return value if isinstance(value, str) else ""


def _as_int(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def _list_session_summaries(
    runtime: TrainerRuntime,
    canonical_ws: str,
    *,
    active_session_id: str | None = None,
) -> list[CoachSessionSummary]:
    payloads = runtime.repository.list_sessions_for_workspace(canonical_ws)
    sessions: list[CoachSessionSummary] = []
    for index, payload in enumerate(payloads):
        summarized = summarize_session_list_payload(payload)
        if summarized is None:
            continue
        sid = _as_str(summarized.get("session_id"))
        updated_at = summarized.get("updated_at")
        parent_id = summarized.get("parent_session_id")
        anchor_id = summarized.get("branch_anchor_message_id")
        is_active = bool(sid == active_session_id) if active_session_id else index == 0
        sessions.append(
            CoachSessionSummary(
                session_id=sid,
                workspace_id=_as_str(summarized.get("workspace_id")) or canonical_ws,
                workspace_name=_as_str(summarized.get("workspace_name")),
                title=_as_str(summarized.get("title")),
                summary=_as_str(summarized.get("summary")),
                message_count=_as_int(summarized.get("message_count")),
                updated_at=updated_at if isinstance(updated_at, str) else None,
                is_active=is_active,
                parent_session_id=parent_id if isinstance(parent_id, str) else None,
                branch_anchor_message_id=anchor_id if isinstance(anchor_id, str) else None,
            )
        )
    return sessions


def build_coach_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/coach", tags=["coach"])

    @router.get("/health", response_model=CoachHealthResponse)
    def coach_health() -> CoachHealthResponse:
        return CoachHealthResponse(
            status="ok",
            version=SIDECAR_VERSION,
            canonical_tool_count=len(ORTHOGONAL_PRIMITIVE_NAMES),
        )

    @router.get("/sessions", response_model=CoachSessionsResponse, response_model_exclude_none=True)
    def list_coach_sessions(
        workspace_id: str,
        session_id: str | None = None,
    ) -> CoachSessionsResponse:
        canonical_ws = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        return CoachSessionsResponse(
            workspace_id=canonical_ws,
            sessions=_list_session_summaries(
                runtime, canonical_ws, active_session_id=session_id
            ),
        )

    @router.post("/sessions/fork", response_model=CoachSessionForkResponse)
    async def fork_coach_session(request: Request, body: CoachSessionForkRequest) -> CoachSessionForkResponse:
        requested_session_id = str(body.session_id or "").strip()
        if not requested_session_id:
            raise HTTPException(
                status_code=422, detail="session_id is required to branch a conversation."
            )
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=requested_session_id,
            workspace_id=str(body.workspace_id or "").strip() or None,
        )
        resolved_workspace_id = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        if runtime.is_turn_in_flight(requested_session_id):
            raise HTTPException(
                status_code=409,
                detail="Wait for the reply to finish before branching the conversation.",
            )
        anchor = str(body.anchor_message_id or "").strip() or None
        state = fork_session(
            runtime,
            session_id=requested_session_id,
            workspace_id=resolved_workspace_id,
            anchor_message_id=anchor,
        )
        if state is None:
            raise HTTPException(
                status_code=404,
                detail="The conversation or the message to branch from was not found.",
            )
        snapshot_builder = getattr(runtime, "_snapshot_builder", None)
        snapshot_obj: Any = (
            snapshot_builder(state.session_id, resolved_workspace_id)
            if callable(snapshot_builder)
            else state.snapshot
        )
        snapshot_dict = snapshot_obj.model_dump(mode="json")
        projection_dict = resolve_and_apply_workspace_projection(
            runtime.event_ledger,
            resolved_workspace_id,
            snapshot_dict,
        )
        extra_meta: dict[str, Any] = {}
        auth_header = str(request.headers.get("authorization") or "").strip().lower()
        if auth_header.startswith("bearer "):
            extra_meta["workspace_provider"] = redacted_workspace_provider_summary(runtime, resolved_workspace_id)
            extra_meta.update(sidecar_runtime_meta(request.app))
        return CoachSessionForkResponse(
            session_id=state.session_id,
            workspace_id=resolved_workspace_id,
            snapshot=snapshot_dict,
            workspace_projection=projection_dict,
            **extra_meta,
        )

    @router.get("/blobs/{blob_id}", response_model=CoachSessionBlobResponse)
    async def get_coach_blob(blob_id: str, workspace_id: str | None = None) -> CoachSessionBlobResponse:
        raw_ws = str(workspace_id or "").strip()
        if not raw_ws:
            raise HTTPException(status_code=404, detail="Blob not found.")
        canonical_ws = runtime.repository.resolve_context_id(raw_ws) or raw_ws
        raw_content = runtime.repository.load_turn_blob(blob_id, workspace_id=canonical_ws)
        if not isinstance(raw_content, str):
            raise HTTPException(status_code=404, detail="Blob not found.")
        return CoachSessionBlobResponse(
            blob_id=blob_id.strip().lower(),
            content=raw_content,
            byte_size=len(raw_content.encode("utf-8")),
        )

    @router.get("/sessions/{session_id}/tree", response_model=CoachSessionTreeResponse)
    def get_coach_session_tree(
        session_id: str,
        workspace_id: str | None = None,
    ) -> CoachSessionTreeResponse:
        cleaned_session_id = str(session_id or "").strip()
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=cleaned_session_id,
            workspace_id=str(workspace_id or "").strip() or None,
        )
        canonical_ws = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        in_mem = runtime.get_session(cleaned_session_id)
        if in_mem is not None and in_mem.workspace_id != canonical_ws:
            raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
        if in_mem is None:
            stored = runtime.repository.load_session(cleaned_session_id)
            if not stored or str(stored.get("workspace_id") or "") != canonical_ws:
                raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
        raw_nodes = runtime.repository.list_session_tree_nodes(cleaned_session_id)
        leaf_fn = getattr(runtime.repository, "get_session_active_leaf_id", None)
        active_leaf_id = leaf_fn(cleaned_session_id) if callable(leaf_fn) else None
        nodes = [
            CoachSessionTreeNode.model_validate(node)
            for node in raw_nodes
            if isinstance(node, dict) and str(node.get("workspace_id") or canonical_ws) == canonical_ws
        ]
        return CoachSessionTreeResponse(
            session_id=cleaned_session_id,
            workspace_id=canonical_ws,
            active_leaf_id=active_leaf_id if isinstance(active_leaf_id, str) else None,
            nodes=nodes,
        )

    @router.patch("/sessions/{session_id}", response_model=CoachSessionRenameResponse)
    async def rename_coach_session(
        session_id: str,
        body: CoachSessionRenameRequest,
        workspace_id: str | None = None,
    ) -> CoachSessionRenameResponse:
        cleaned_session_id = str(session_id or "").strip()
        resolved_ws = str(body.workspace_id or workspace_id or "").strip() or None
        async with runtime.acquire_session_lock(cleaned_session_id):
            try:
                state = await asyncio.to_thread(
                    runtime.rename_session,
                    cleaned_session_id,
                    workspace_id=resolved_ws,
                    title=body.title,
                    summary=body.summary,
                )
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            if state is None:
                raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
            sessions = await asyncio.to_thread(
                _list_session_summaries,
                runtime,
                state.workspace_id,
                active_session_id=state.session_id,
            )
            current_item = next(
                (item for item in sessions if item.session_id == state.session_id),
                CoachSessionSummary(
                    session_id=state.session_id,
                    workspace_id=state.workspace_id,
                    workspace_name=state.workspace_name,
                    title=state.title,
                    summary=state.summary,
                    message_count=len(state.snapshot.messages),
                    is_active=True,
                ),
            )
            return CoachSessionRenameResponse(
                ok=True,
                session_id=state.session_id,
                workspace_id=state.workspace_id,
                title=state.title,
                summary=state.summary,
                session=current_item,
                sessions=sessions,
            )

    @router.delete("/sessions/{session_id}", response_model=CoachSessionDeleteResponse)
    async def delete_coach_session(
        session_id: str,
        workspace_id: str | None = None,
        active_session_id: str | None = None,
    ) -> CoachSessionDeleteResponse:
        cleaned_session_id = str(session_id or "").strip()
        if runtime.is_turn_in_flight(cleaned_session_id):
            raise HTTPException(
                status_code=409,
                detail="Cannot delete a session while a turn is currently running.",
            )
        async with runtime.acquire_session_lock(cleaned_session_id):
            try:
                deleted, resolved_ws, next_active = await asyncio.to_thread(
                    runtime.delete_session,
                    cleaned_session_id,
                    workspace_id=workspace_id,
                    active_session_id=active_session_id,
                    lock_held=True,
                )
            except RuntimeError as exc:
                if str(exc) == "session_in_flight":
                    raise HTTPException(
                        status_code=409,
                        detail="Cannot delete a session while a turn is currently running.",
                    ) from exc
                raise
            if not deleted or not resolved_ws:
                raise HTTPException(status_code=404, detail="Session was not found for this workspace.")
            sessions = await asyncio.to_thread(
                _list_session_summaries,
                runtime,
                resolved_ws,
                active_session_id=next_active,
            )
            return CoachSessionDeleteResponse(
                ok=True,
                session_id=cleaned_session_id,
                workspace_id=resolved_ws,
                deleted_session_id=cleaned_session_id,
                active_session_id=next_active,
                next_active_session_id=next_active,
                sessions=sessions,
            )

    from .v1_actions import register_coach_action_routes

    register_coach_action_routes(router, runtime)
    return router
