"""LearningOutcomesCoordinator part 7/7: _apply_preferred_strategy_bias, _strategy_preference_evidence."""

from __future__ import annotations

from typing import TYPE_CHECKING

from ....core.workspace_plan_chrome import (
    localized_memory_text,
)
from .outcomes_outcome_evidence import LearningOutcomesCoordinatorOutcomeEvidence

if TYPE_CHECKING:
    from ....features.learning.memory.models import (
        TeachingStrategyEffectivenessRecord,
    )


class LearningOutcomesCoordinator(LearningOutcomesCoordinatorOutcomeEvidence):

    def _apply_preferred_strategy_bias(
        self,
        *,
        preferred_record: TeachingStrategyEffectivenessRecord,
        challenge_level: str,
        hint_depth: str,
        review_urgency: str,
        explanation_mode: str,
        next_step_bias: str,
        repeated_failure: bool,
        abandoned: bool,
    ) -> tuple[tuple[str, str, str, str, str], bool]:
        safety_locked = repeated_failure or abandoned or next_step_bias == "shrink"

        def apply_value(current: str, preferred: str, *, blocked: set[str]) -> str:
            return current if (safety_locked and preferred in blocked) else preferred

        blended = (
            apply_value(challenge_level, preferred_record.challenge_level, blocked={"raise"}),
            apply_value(hint_depth, preferred_record.hint_depth, blocked={"lighter"}),
            apply_value(review_urgency, preferred_record.review_urgency, blocked={"low"}),
            apply_value(explanation_mode, preferred_record.explanation_mode, blocked={"transfer"}),
            apply_value(next_step_bias, preferred_record.next_step_bias, blocked={"widen"}),
        )
        return blended, blended != (
            challenge_level,
            hint_depth,
            review_urgency,
            explanation_mode,
            next_step_bias,
        )

    def _strategy_preference_evidence(
        self,
        preferred_record: TeachingStrategyEffectivenessRecord,
        *,
        language_context: str,
    ) -> str:
        focus_label = preferred_record.focus_area.strip() or preferred_record.scenario.strip() or "current lane"
        strategy_label = (
            f"{preferred_record.challenge_level}/{preferred_record.hint_depth}/"
            f"{preferred_record.explanation_mode}/{preferred_record.next_step_bias}"
        )
        return localized_memory_text(
            f"Evidence-backed coaching preference for {focus_label}: {preferred_record.success_count}/{preferred_record.total_count} useful outcomes with {strategy_label}.",
            f"证据支持的教学偏好：在「{focus_label}」这类训练里，{preferred_record.success_count}/{preferred_record.total_count} 次更有效，策略组合是 {strategy_label}。",
            language_context or focus_label,
        )
