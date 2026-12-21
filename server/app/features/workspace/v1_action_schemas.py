"""Pydantic v2 contract schemas for converged `/v1/workspace/*` action endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

WorkspaceStateKind = Literal[
    "authority",
    "identity",
    "adoption_job",
    "project_provisioning",
    "project_summary",
]
WorkspaceActionOp = Literal[
    "classify",
    "discovery_decision",
    "remote_adopt",
    "study_adopt",
    "project_reconcile",
    "root_reconcile",
    "project_overview",
]


class WorkspaceStateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    kind: str = ""
    workspace_id: str | None = None


class WorkspaceActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: WorkspaceActionOp
    workspace_id: str | None = None
    session_id: str | None = None
    project_id: str | None = None
    root_id: str | None = None


class WorkspaceActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    workspace_id: str | None = None
