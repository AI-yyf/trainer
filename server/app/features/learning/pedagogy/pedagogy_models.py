"""Learner state, teaching decision and artifact shapes.

The three dataclasses every pedagogy layer produces or consumes.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Literal

from ....core.models import (
    TeachingKnowledgeAsset,
)

GENERIC_FOCUS_LABEL = "current task"

TeachingMode = Literal[
    "onboarding",
    "idea_implementation",
    "project_idea_mining",
    "project_adaptation",
    "planning",
    "concept_teaching",
    "engineering_challenge",
    "review_reflection",
    "project_sourcing",
    "principle_explanation",
    "guided",
    "scaffold",
    "balanced",
    "direct_rescue",
    "challenge",
    "reflection",
]


@dataclass(slots=True)
class LearnerState:
    current_confidence: float
    frustration_level: float
    attempt_count_recent: int
    needs_rescue: bool
    needs_review: bool
    preferred_hint_depth: str
    learner_signal: str
    active_focus: str
    evidence: list[str] = field(default_factory=list)


@dataclass(slots=True)
class TeachingDecision:
    mode: TeachingMode = "guided"
    reason: str = ""
    primary_goal: str = ""
    lesson_shape: str = ""
    exercise_shape: str = ""
    teaching_strategy: str = ""
    closing_move: str = ""
    artifact_priority: list[str] = field(default_factory=list)
    should_end_with_question: bool = False
    should_generate_exercise: bool = False
    should_reveal_code: bool = False
    should_produce_plan_artifact: bool = False
    should_trigger_deep_analysis: bool = False
    should_focus_on_implementation_steps: bool = False
    tone_profile: str = "steady"
    scenario: str = "guided"
    focus_area: str = ""
    depth_level: int = 1
    depth_label: str = ""
    direct_answer_override: bool = False
    offer_light_practice: bool = False
    turn_mode: str = "chat"
    turn_source: str = "unknown"
    turn_confidence: str = "unknown"
    turn_allow_question: bool = False
    turn_allow_formal_task: bool = False
    turn_allow_formal_plan: bool = False
    turn_allow_review: bool = False
    turn_may_interrupt: bool = False
    closed_book_assessment: bool = False
    assessment_revealed_answer: bool = False
    evidence: list[str] = field(default_factory=list)


@dataclass(slots=True)
class PedagogyArtifacts:
    selected_teaching_assets: list[TeachingKnowledgeAsset] = field(default_factory=list)

    def to_payload(self) -> dict[str, Any]:
        if not self.selected_teaching_assets:
            return {}
        return {
            "selected_teaching_assets": [
                item.model_dump() for item in self.selected_teaching_assets
            ],
        }

_EXPLICIT_SCENARIO_MAP: dict[str, TeachingMode] = {
    "project_sourcing": "project_sourcing",
    "project_idea": "project_idea_mining",
    "project_idea_mining": "project_idea_mining",
    "project_adaptation": "project_adaptation",
    "idea_implementation": "idea_implementation",
}

_SYNTHETIC_DUE_CONCEPTS = frozenset({"new-workspace", "plan-discipline", "resource-grounding"})
_SYNTHETIC_FOCUS_MARKERS = (
    "current coaching focus:",
    "当前聚焦：先沿着「implementation」",
    "当前聚焦：先把事情压成一个可验证的小动作",
    "当前聚焦：继续围绕「implementation」",
)
_RELATIONSHIP_OPENERS = (
    "how do we start",
    "where should we start",
    "help me get started",
    "before we start",
    "want to practice with you",
    "coach me through",
    "先聊聊",
    "先对齐",
    "怎么开始",
    "先帮我看看怎么开始",
    "一步一步带我",
    "先陪我看看",
    "先一起定一下",
)


