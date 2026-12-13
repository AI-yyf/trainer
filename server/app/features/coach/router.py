"""Converged `/v1/coach/*` FastAPI routes.

The session list reuses the single session summarizer the host already uses, so the
converged surface cannot drift from the legacy one it is replacing.
"""

from __future__ import annotations

import asyncio
from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException

from app.features.workspace.runtime_helpers import summarize_session_list_payload
from app.llm.tool_schemas import ORTHOGONAL_PRIMITIVE_NAMES
from app.platform.version import SIDECAR_VERSION

from .schemas import (
    CoachHealthResponse,
    CoachSessionDeleteResponse,
    CoachSessionRenameRequest,
    CoachSessionRenameResponse,
    CoachSessionsResponse,
    CoachSessionSummary,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def _as_str(value: object) -> str:
    return value if isinstance(value, str) else ""


def _as_int(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else 0


def build_coach_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/coach", tags=["coach"])

    @router.get("/health", response_model=CoachHealthResponse)
    def coach_health() -> CoachHealthResponse:
        return CoachHealthResponse(
            status="ok",
            version=SIDECAR_VERSION,
            canonical_tool_count=len(ORTHOGONAL_PRIMITIVE_NAMES),
        )

    @router.get("/sessions", response_model=CoachSessionsResponse)
    def list_coach_sessions(workspace_id: str) -> CoachSessionsResponse:
        canonical_ws = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        payloads = runtime.repository.list_sessions_for_workspace(canonical_ws)
        sessions: list[CoachSessionSummary] = []
        for payload in payloads:
            summarized = summarize_session_list_payload(payload)
            if summarized is None:
                continue
            updated_at = summarized.get("updated_at")
            sessions.append(
                CoachSessionSummary(
                    session_id=_as_str(summarized.get("session_id")),
                    workspace_id=_as_str(summarized.get("workspace_id")) or canonical_ws,
                    workspace_name=_as_str(summarized.get("workspace_name")),
                    title=_as_str(summarized.get("title")),
                    summary=_as_str(summarized.get("summary")),
                    message_count=_as_int(summarized.get("message_count")),
                    updated_at=updated_at if isinstance(updated_at, str) else None,
                )
            )
        return CoachSessionsResponse(workspace_id=canonical_ws, sessions=sessions)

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
            return CoachSessionRenameResponse(
                ok=True,
                session_id=state.session_id,
                workspace_id=state.workspace_id,
                title=state.title,
                summary=state.summary,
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
            return CoachSessionDeleteResponse(
                ok=True,
                session_id=cleaned_session_id,
                workspace_id=resolved_ws,
                next_active_session_id=next_active,
            )

    return router
