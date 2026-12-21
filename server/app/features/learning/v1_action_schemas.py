"""Pydantic v2 contract schemas for converged `/v1/learning/*` action endpoints."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict

LearningMemoryView = Literal["isolated", "summary", "global"]
LearningPlanOp = Literal[
    "generate",
    "update",
    "clear",
    "global_get",
    "global_create",
    "global_patch",
    "global_projects",
    "stage_material_generate",
]
LearningStateKind = Literal[
    "goal_current",
    "goal_list",
    "active_card",
    "evidence_queue",
    "evidence_records",
    "insights_local_usage",
    "telemetry_status",
    "telemetry_export",
    "skill_list",
    "skill_status",
]
LearningCardOp = Literal[
    "generate",
    "library",
    "card_status",
    "transition",
    "importance",
    "priority",
    "merge",
    "flashcard_answer",
    "reflect",
    "return",
    "practice_return",
    "reset",
    "reset_training",
    "reliability_control",
    "clear_reviews",
]
LearningAttemptOp = Literal[
    "start",
    "update",
    "close",
    "recover",
    "evidence",
    "evidence_enqueue",
    "evidence_adopt",
    "evidence_defer",
    "evidence_reject",
]
LearningMemoryActionOp = Literal[
    "settings",
    "global_create",
    "global_update",
    "transfer_exclude",
    "transfer_include",
    "telemetry_consent",
    "skill_register",
    "skill_activate",
    "skill_deactivate",
    "skill_import",
    "skill_review",
]
LearningUserSection = Literal["profile", "capability", "identity_files", "memory", "skills", "soul"]
LearningUserActionOp = Literal[
    "profile_put",
    "profile_patch",
    "memory_create",
    "memory_update",
    "memory_patch",
    "memory_delete",
    "memory_confirm",
    "memory_supersede",
    "skills_create",
    "skills_put",
    "skills_delete",
    "soul_put",
]


class LearningActionResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    op: str = ""
    workspace_id: str | None = None


class LearningStateResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    kind: str = ""
    workspace_id: str | None = None


class LearningPlanActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LearningPlanOp
    workspace_id: str | None = None
    session_id: str | None = None
    plan_id: str | None = None
    stage_id: str | None = None


class LearningGoalActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: str | None = None
    action: str | None = None
    workspace_id: str | None = None
    session_id: str | None = None


class LearningCardActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LearningCardOp
    workspace_id: str | None = None
    session_id: str | None = None
    card_id: str | None = None


class LearningCardStreamRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    workspace_id: str | None = None
    session_id: str | None = None


class LearningAttemptActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LearningAttemptOp
    workspace_id: str | None = None
    session_id: str | None = None
    attempt_id: str | None = None
    card_id: str | None = None


class LearningMemoryActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LearningMemoryActionOp
    workspace_id: str | None = None
    session_id: str | None = None


class LearningUserResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True
    section: str = ""
    workspace_id: str | None = None


class LearningUserActionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    op: LearningUserActionOp
    workspace_id: str | None = None
    session_id: str | None = None
    memory_id: str | None = None
    skill_id: str | None = None
    reason: str | None = None
