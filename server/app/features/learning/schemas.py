"""Pydantic v2 contract schemas for `/v1/learning/*`."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field


class LearningPlanSummary(BaseModel):
    workspace_id: str
    active_plan_id: str | None = None
    goal: str = ""
    milestone_count: int = 0


class LearningReviewItem(BaseModel):
    """One due review, projected 1:1 from the FSRS-backed ``ReviewQueueItem``."""

    concept: str
    reason: str
    due_at: str | None = None
    source: str
    severity: str
    surface_mode: str
    task_hint: str = ""
    focus_area: str = ""
    interval_days: int | None = None
    evidence_basis: str


class LearningReviewQueueResponse(BaseModel):
    workspace_id: str
    due_count: int = 0
    items: list[LearningReviewItem] = Field(default_factory=list)


class LearningMemoryResponse(BaseModel):
    workspace_id: str
    memory_scope: str = "personal"
    isolated: bool = False
    workspace_memory: dict[str, Any] = Field(default_factory=dict)


class LearningReviewActionResponse(BaseModel):
    ok: bool = True
    detail: str
    actions: list[dict[str, Any]] = Field(default_factory=list)
