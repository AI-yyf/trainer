"""Pydantic v2 contract schemas for `/v1/coach/*`."""

from __future__ import annotations

from pydantic import BaseModel, Field


class CoachHealthResponse(BaseModel):
    status: str = "ok"
    version: str
    canonical_tool_count: int


class CoachSessionSummary(BaseModel):
    """One stored coaching session, projected from the real session-list summarizer."""

    session_id: str
    workspace_id: str
    workspace_name: str = ""
    title: str = ""
    summary: str = ""
    message_count: int = 0
    updated_at: str | None = None


class CoachSessionsResponse(BaseModel):
    workspace_id: str
    sessions: list[CoachSessionSummary] = Field(default_factory=list)


class CoachSessionRenameRequest(BaseModel):
    workspace_id: str | None = None
    title: str
    summary: str | None = None


class CoachSessionRenameResponse(BaseModel):
    ok: bool = True
    session_id: str
    workspace_id: str
    title: str = ""
    summary: str = ""


class CoachSessionDeleteResponse(BaseModel):
    ok: bool = True
    session_id: str
    workspace_id: str
    next_active_session_id: str | None = None
