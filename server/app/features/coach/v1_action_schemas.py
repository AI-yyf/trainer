"""Pydantic v2 contract schemas for converged `/v1/coach/*` action endpoints."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

CoachSnapshotView = Literal["snapshot", "history", "bootstrap", "checkpoints"]
CoachSessionActionOp = Literal["start", "activate", "new", "checkpoint_replay", "checkpoint_resume"]
CoachMessageMode = Literal["message", "turn"]
CoachStreamControlOp = Literal["cancel", "steer"]
CoachTaskActionOp = Literal["next", "specify", "proactive_evaluate"]


class CoachSnapshotResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    view: str = "snapshot"
    session_id: str | None = None
    workspace_id: str | None = None
    snapshot: dict[str, Any] | None = None


class CoachSessionActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: CoachSessionActionOp
    session_id: str | None = None
    workspace_id: str | None = None
    workspace_name: str | None = None
    checkpoint_id: str | None = None


class CoachSessionActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    session_id: str | None = None
    workspace_id: str | None = None
    snapshot: dict[str, Any] | None = None


class CoachMessageRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    mode: CoachMessageMode = "message"
    session_id: str | None = None
    workspace_id: str | None = None
    message: str = ""
    intent: str | None = None


class CoachMessageResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    session_id: str | None = None
    workspace_id: str | None = None
    reply: dict[str, Any] | None = None
    snapshot: dict[str, Any] | None = None


class CoachStreamControlRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: CoachStreamControlOp
    session_id: str | None = None
    workspace_id: str | None = None
    stream_id: str | None = None
    request_id: str | None = None
    message: str | None = None


class CoachStreamControlResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    session_id: str | None = None


class CoachTaskActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: CoachTaskActionOp
    session_id: str | None = None
    workspace_id: str | None = None
    focus_area: str | None = None
    natural_language_goal: str | None = None
    response_language: str | None = None


class CoachTaskActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    workspace_id: str | None = None
    tasks: list[dict[str, Any]] = Field(default_factory=list)
