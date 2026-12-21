"""Pydantic v2 contract schemas for additional converged `/v1/library/*` routes."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

LibraryResourceActionOp = Literal[
    "index",
    "capture",
    "check_versions",
    "link_learning",
    "research_brief",
    "research_brief_draft",
    "write",
]
LibrarySandboxActionOp = Literal["root", "mkdir", "write", "rename", "delete", "restore"]


class LibraryUploadRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    workspace_id: str | None = None
    session_id: str | None = None
    kind: str | None = None
    name: str | None = None
    content: str | None = None


class LibraryActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    workspace_id: str | None = None


class LibraryResourceActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LibraryResourceActionOp
    workspace_id: str | None = None
    session_id: str | None = None
    resource_id: str | None = None


class LibrarySandboxStateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    workspace_id: str | None = None


class LibrarySandboxActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LibrarySandboxActionOp
    workspace_id: str | None = None
    session_id: str | None = None
    path: str | None = None
