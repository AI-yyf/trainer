"""Converged `/v1/coach/*` FastAPI routes.

The session list reuses the single session summarizer the host already uses, so the
converged surface cannot drift from the legacy one it is replacing.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.api.domains.workspace import summarize_session_list_payload
from app.api.runtime import TrainerRuntime
from app.llm.tool_schemas import ORTHOGONAL_PRIMITIVE_NAMES
from app.platform.version import SIDECAR_VERSION

from .schemas import (
    CoachHealthResponse,
    CoachSessionsResponse,
    CoachSessionSummary,
)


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
        payloads = runtime.repository.list_sessions_for_workspace(workspace_id)
        sessions: list[CoachSessionSummary] = []
        for payload in payloads:
            summarized = summarize_session_list_payload(payload)
            if summarized is None:
                continue
            updated_at = summarized.get("updated_at")
            sessions.append(
                CoachSessionSummary(
                    session_id=_as_str(summarized.get("session_id")),
                    workspace_id=_as_str(summarized.get("workspace_id")) or workspace_id,
                    workspace_name=_as_str(summarized.get("workspace_name")),
                    title=_as_str(summarized.get("title")),
                    summary=_as_str(summarized.get("summary")),
                    message_count=_as_int(summarized.get("message_count")),
                    updated_at=updated_at if isinstance(updated_at, str) else None,
                )
            )
        return CoachSessionsResponse(workspace_id=workspace_id, sessions=sessions)

    return router
