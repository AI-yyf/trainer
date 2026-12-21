"""Pydantic v2 contract schemas for `/v1/providers/*`."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

ProviderActionOp = Literal["test", "models", "skill_draft"]


class ProviderActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: ProviderActionOp
    workspace_id: str | None = None
    description: str | None = None
    response_language: str | None = None


class ProviderActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
