"""handoff helpers: FILE_REFERENCE_PATTERN, _prefers_chinese, _localized_text, HandoffStatus, TrainingPhase, TrainingHandoffContent, EvidenceRecord, TrainingPhaseEvent."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any

FILE_REFERENCE_PATTERN = re.compile(
    r"(?<![\w/\\])"
    r"(?:[A-Za-z]:[\\/])?"
    r"(?:[\w.-]+[\\/])*"
    r"[\w.-]+\.(?:py|js|ts|tsx|jsx|md|yaml|yml|json|html|css)\b"
)


def _prefers_chinese(language: str | None) -> bool:
    return bool((language or "").strip().lower().startswith("zh"))


def _localized_text(english: str, chinese: str, language: str | None) -> str:
    """Learner-facing handoff template pick.

    Same convention as ``training.card_generator._localized_text``: zh requests
    get the zh sentence, every other (or unknown) locale falls back to English.
    The evidence-honesty semantics of each sentence are identical in both.
    """
    return chinese if _prefers_chinese(language) else english


class HandoffStatus(Enum):
    PENDING = "pending"
    GENERATED = "generated"
    WRITTEN = "written"
    COMPLETED = "completed"
    FAILED = "failed"


class TrainingPhase(Enum):
    """The irreversible learning sequence for one handoff."""

    LEARN = "learn"
    TRY = "try"
    VERIFY = "verify"
    REFLECT = "reflect"
    RETURN = "return"


@dataclass
class TrainingHandoffContent:
    """Structured, evidence-first content generated from a training card attempt."""
    card_id: str
    card_title: str
    card_type: str
    concept_practiced: str
    key_takeaway: str
    scenario_pack: str
    next_after_completion: str
    next_steps: list[str]
    files_to_touch: list[str]
    verification_checklist: list[str]
    success_signal: str
    project_scope: str
    evidence_location: str
    status: HandoffStatus = HandoffStatus.PENDING
    verification_state: str = "evidence_required"
    completion_claim: str = "No completion claim has been established."
    reflection_prompt: str = ""
    return_with: str = ""
    resume_action: str = ""


@dataclass
class EvidenceRecord:
    """A piece of evidence submitted from training."""
    id: str
    card_id: str
    concept: str
    content: str
    source: str
    created_at: datetime
    project_scope: str | None = None
    verified: bool = False
    verification_source: str = ""
    verified_at: datetime | None = None
    # Unified Evidence contract (schema 1). Optional with defaults so every
    # existing constructor remains valid.
    schema_version: int = 1
    trust_level: str = ""
    result: str = ""
    artifact_hash: str = ""
    resource_id: str = ""
    resource_version_id: str = ""
    resource_content_hash: str = ""
    resource_location: dict[str, Any] = field(default_factory=dict)
    resource_git_sha: str | None = None
    attempt_evidence_id: str = ""
    assistance_level: str = "unknown"


@dataclass
class TrainingPhaseEvent:
    """A persisted audit event for one completed learning phase."""

    phase: TrainingPhase
    recorded_at: datetime
    detail: str = ""


@dataclass
class ProjectHandoff:
    """Complete handoff record linking training to project."""
    handoff_id: str
    card_id: str
    card_title: str
    evidence: list[EvidenceRecord]
    handoff_content: TrainingHandoffContent
    status: HandoffStatus
    written_to_workspace: bool = False
    workspace_path: str | None = None
    verification_state: str = "evidence_required"
    return_state: str = "resume_training"
    resume_token: str = ""
    reflected_at: datetime | None = None
    reflection: str = ""
    phase: TrainingPhase = TrainingPhase.LEARN
    phase_history: list[TrainingPhaseEvent] = field(default_factory=list)
    returned_at: datetime | None = None
