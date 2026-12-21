"""Pydantic v2 contract schemas for converged `/v1/verify/*` action endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

VerifyEvaluateTarget = Literal["current_file", "snippet"]


class VerifyEvaluateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    target: VerifyEvaluateTarget = "snippet"
    workspace_id: str | None = None
    session_id: str | None = None
    file_path: str | None = None
    language_id: str = "markdown"
    content: str = ""
    non_code_submission: bool = False


class VerifyEvaluateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    passed: bool | None = None
    summary: str = ""


class VerifyAttestRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    workspace_id: str | None = None
    session_id: str | None = None
    card_id: str | None = None


class VerifyAttestResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
