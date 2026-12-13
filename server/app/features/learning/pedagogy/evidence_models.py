"""Evidence signal and pedagogy-control data shapes.

The outcome vocabularies, the control type aliases and the two dataclasses
every later module scores against.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from .context_pressure import (
    PREFERENCE_HINT_KINDS,
    PREFERENCE_RAISE_KINDS,
)

SUCCESS_OUTCOMES = frozenset({"code_landed", "tests_passed", "concept_answered_correctly"})
FAILURE_OUTCOMES = frozenset({"repeated_error", "evaluation", "task_abandoned", "blocked"})
DEGRADE_PREFERENCES = PREFERENCE_HINT_KINDS
RAISE_PREFERENCES = PREFERENCE_RAISE_KINDS


Difficulty = Literal["easy", "medium", "hard"]
HintDepth = Literal["direct", "guided", "lighter"]
ChallengeLevel = Literal["lower", "steady", "raise"]
ExplanationMode = Literal["rebuild", "grounded", "transfer"]
ExplanationDepth = Literal["rebuild", "grounded", "transfer"]
CodeReveal = Literal["full", "scaffold", "withhold"]
PracticeType = Literal["recover", "focused", "stretch"]
ReviewFrequency = Literal["sooner", "normal", "later"]
MaterialRecommendation = Literal["simpler", "current", "transfer"]
NextPlanStep = Literal["shrink", "hold", "widen"]
PedagogyMode = Literal["socratic", "direct", "debug_guide"]


@dataclass(frozen=True, slots=True)
class LearningEvidenceSignals:
    success_streak: int = 0
    failure_streak: int = 0
    success_count: int = 0
    failure_count: int = 0
    repeated_failure: bool = False
    concept_success: bool = False
    abandoned: bool = False
    blocked: bool = False
    verified_success: bool = False
    historical_error_count: int = 0
    evidence: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class PedagogyControls:
    difficulty: Difficulty = "medium"
    hint_count: int = 2
    explanation_depth: ExplanationDepth = "grounded"
    code_reveal: CodeReveal = "scaffold"
    practice_type: PracticeType = "focused"
    review_frequency: ReviewFrequency = "normal"
    material_recommendation: MaterialRecommendation = "current"
    next_plan_step: NextPlanStep = "hold"
    should_reveal_code: bool = False
    challenge_level: ChallengeLevel = "steady"
    hint_depth: HintDepth = "guided"
    review_urgency: Literal["high", "normal", "low"] = "normal"
    explanation_mode: ExplanationMode = "grounded"
    next_step_bias: Literal["shrink", "steady", "widen"] = "steady"
    pedagogy_mode: PedagogyMode = "direct"
    success_streak: int = 0
    failure_streak: int = 0
    transfer_scene_count: int = 0
    transferable: bool = False
    time_budget: Literal["tight", "normal", "ample"] = "normal"
    project_complexity: Literal["simple", "moderate", "complex"] = "moderate"
    task_urgency: Literal["low", "medium", "high"] = "medium"


