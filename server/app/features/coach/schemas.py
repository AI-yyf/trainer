"""Pydantic v2 contract schemas for `/v1/coach/*`."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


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
    is_active: bool = False
    parent_session_id: str | None = None
    branch_anchor_message_id: str | None = None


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
    session: CoachSessionSummary | None = None
    sessions: list[CoachSessionSummary] = Field(default_factory=list)


class CoachSessionDeleteResponse(BaseModel):
    ok: bool = True
    session_id: str
    workspace_id: str
    deleted_session_id: str = ""
    active_session_id: str | None = None
    next_active_session_id: str | None = None
    sessions: list[CoachSessionSummary] = Field(default_factory=list)


class CoachSessionForkRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    session_id: str = Field(default="", alias="sessionId")
    workspace_id: str | None = Field(default=None, alias="workspaceId")
    anchor_message_id: str | None = Field(default=None, alias="anchorMessageId")


class CoachSessionForkResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    session_id: str
    workspace_id: str
    snapshot: dict[str, Any]
    workspace_projection: dict[str, Any] | None = None
    workspace_provider: dict[str, Any] | None = None


class CoachSessionBlobResponse(BaseModel):
    blob_id: str
    content: str
    byte_size: int


class CoachSessionTreeNode(BaseModel):
    node_id: str
    parent_id: str | None = None
    session_id: str
    workspace_id: str
    kind: str
    seq: int
    created_at: str
    payload: dict[str, Any] | None = None


class CoachSessionTreeResponse(BaseModel):
    session_id: str
    workspace_id: str
    active_leaf_id: str | None = None
    nodes: list[CoachSessionTreeNode] = Field(default_factory=list)
