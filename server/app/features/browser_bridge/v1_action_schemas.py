"""Pydantic v2 contract schemas for converged `/v1/browser-bridge/*` routes."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

BrowserBridgeStateKind = Literal["library_revision", "pending_drafts"]
BrowserBridgePairOp = Literal["pair", "auto_pair", "auto_pair_candidates"]
BrowserBridgeActionOp = Literal[
    "pair_code",
    "coach_draft",
    "extension_staged",
    "host_focus",
    "pending_drafts_ack",
]
BrowserBridgeEventChannel = Literal["host", "chat"]


class BrowserBridgeStateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    kind: str = ""
    workspace_id: str | None = None


class BrowserBridgePairRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: BrowserBridgePairOp = "pair"
    code: str | None = None
    workspace_id: str | None = None


class BrowserBridgePairResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    workspace_id: str | None = None


class BrowserBridgeActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: BrowserBridgeActionOp
    workspace_id: str | None = None
    session_id: str | None = None


class BrowserBridgeActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    workspace_id: str | None = None
