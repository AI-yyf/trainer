"""Turn facts and the governance decision shape.

Structured UI/state signals only — the gate never reads natural language,
so behavior is identical across locales.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

TurnMode = Literal["chat", "clarify", "direct_answer", "teach", "practice", "review", "plan"]
TurnSource = Literal[
    "explicit_user",
    "learner_state",
    "goal",
    "evidence",
    "review_due",
    "default",
    "unknown",
]
TurnConfidence = Literal["known", "unknown"]
IntentSource = Literal["explicit", "inferred", "none"]

@dataclass(slots=True)
class TurnFacts:
    """Facts supplied by surrounding runtime services. Makes no policy decisions."""

    message: str
    requested_intent: str = "coach"
    intent_source: IntentSource = "explicit"
    answer_mode: str | None = None
    needs_rescue: bool = False
    needs_review: bool = False
    due_review_count: int = 0
    has_active_goal: bool = False
    has_trusted_evidence: bool = False
    activity_in_progress: bool = False
    intervention_allowed: bool = True
    intervention_reason: str = ""
    onboarding_needed: bool = False
    active_closed_book: bool = False
    assessment_revealed_answer: bool = False


@dataclass(slots=True)
class TurnDecision:
    mode: TurnMode
    source: TurnSource
    confidence: TurnConfidence
    reason: str
    allow_question: bool = False
    allow_formal_task: bool = False
    allow_formal_plan: bool = False
    allow_review: bool = False
    may_interrupt: bool = False
    closed_book_assessment: bool = False
    assessment_revealed_answer: bool = False
    evidence: list[str] = field(default_factory=list)


