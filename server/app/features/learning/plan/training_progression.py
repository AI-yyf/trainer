"""TrainingPlannerProgression — phase arithmetic and progression reasoning.

Decides which phase is active, whether it is complete, what difficulty to
choose and why now is the right moment. Pure phase logic: no review or
weakness scoring lives here.
"""

from __future__ import annotations

from ....features.learning.memory.models import MasteryRecord
from .models import (
    LearningPlan,
    NextTaskContext,
    PlanPhase,
    TaskDifficulty,
)
from .training_store import TrainingPlannerStore


class TrainingPlannerProgression(TrainingPlannerStore):
    """Phase progression reasoning."""

    def _active_phase(self, plan: LearningPlan, mastery: list[MasteryRecord]) -> PlanPhase | None:
        if not plan.phases:
            return None

        current_index = 0
        for index, phase in enumerate(plan.phases):
            if phase.id == plan.current_phase_id:
                current_index = index
                break

        current_phase = plan.phases[current_index]
        if (
            self._phase_is_complete(current_phase, mastery)
            and current_index + 1 < len(plan.phases)
        ):
            return plan.phases[current_index + 1]
        return current_phase


    def _phase_targets(
        self,
        phase: PlanPhase | None,
        mastery: list[MasteryRecord],
        *,
        weekly_hours: int,
        focus_override: str | None = None,
    ) -> list[str]:
        if phase is None:
            return [focus_override] if focus_override else ["implementation"]

        mastery_map = {item.concept: item.score for item in mastery}
        ranked = sorted(phase.concepts, key=lambda concept: mastery_map.get(concept, 0.0))
        if focus_override:
            ranked = [focus_override, *[concept for concept in ranked if concept != focus_override]]
        target_budget = 1 if weekly_hours <= 3 else 2
        return ranked[:target_budget] or [focus_override or "implementation"]


    def _choose_difficulty(
        self,
        attempts: list[dict[str, object]],
        *,
        target_concepts: list[str],
        mastery: list[MasteryRecord],
        weekly_hours: int,
    ) -> TaskDifficulty:
        streak = 0
        for attempt in reversed(attempts):
            if bool(attempt.get("passed")):
                streak += 1
            else:
                break

        mastery_map = {item.concept: item.score for item in mastery}
        target_scores = [mastery_map.get(concept, 0.0) for concept in target_concepts]
        average_target_score = sum(target_scores) / len(target_scores) if target_scores else 0.0

        if streak >= 3:
            return TaskDifficulty.HARD
        if streak >= 1 or average_target_score >= 0.45:
            return TaskDifficulty.MEDIUM
        return TaskDifficulty.EASY


    def _acceptance_criteria_for_progression(
        self,
        *,
        title: str,
        concepts: list[str],
        difficulty: TaskDifficulty,
    ) -> list[str]:
        criteria = [
            f"Implement one narrow patch centered on {concepts[0]}.",
            "Add or run one check that proves the change, not only a happy path read-through.",
        ]
        if difficulty != TaskDifficulty.EASY and len(concepts) > 1:
            criteria.append(f"Connect {concepts[1]} without losing the narrow slice boundary.")
        if title == "Integration":
            criteria.append("State which existing file, feature boundary, or workflow this integrates with.")
        else:
            criteria.append("Write one short reflection about why this is the right next move now.")
        return criteria


    def _verification_hints_for_progression(self, concepts: list[str]) -> list[str]:
        return [
            f"Check the concrete behavior around {concepts[0]} first.",
            "Confirm the patch is still reviewable in one pass.",
        ]


    def _progression_reason(
        self,
        active_phase: PlanPhase | None,
        context: NextTaskContext,
        target_concepts: list[str],
    ) -> str:
        if context.focus_override:
            return (
                f"Stay inside the current phase while following the learner's requested focus on {context.focus_override}."
            )
        if active_phase and self._phase_is_complete(active_phase, context.mastery):
            return (
                f"The previous phase is strong enough to step forward, so the coach can now shift into '{active_phase.title}' "
                f"around {', '.join(target_concepts)}."
            )
        return (
            f"Advance the current learning phase through {', '.join(target_concepts)} while keeping the slice narrow and verifiable."
        )


    def _current_step_for_phase(
        self,
        phase: PlanPhase | None,
        target_concepts: list[str],
        difficulty: TaskDifficulty,
    ) -> str:
        if phase is None:
            return f"Implement one narrow slice around {target_concepts[0]}."
        if difficulty == TaskDifficulty.HARD and len(target_concepts) > 1:
            return f"Implement {target_concepts[0]} first, then connect {target_concepts[1]} without widening scope."
        return f"Implement one narrow slice around {target_concepts[0]} in the '{phase.title}' phase."


    def _why_now(
        self,
        phase: PlanPhase | None,
        context: NextTaskContext,
        target_concepts: list[str],
    ) -> str:
        if context.focus_override:
            return f"The learner explicitly asked to stay on {context.focus_override}, so keep the next move aligned."
        if phase and self._phase_is_complete(phase, context.mastery):
            return f"The current phase is strong enough to step forward through {', '.join(target_concepts)}."
        if context.due_reviews:
            return "A review item is already due, so keep the next move close to the live pressure point."
        return f"This is the smallest visible move that advances {', '.join(target_concepts)} without broadening the project."


    def _blocked_reason(self, context: NextTaskContext) -> str:
        if context.due_reviews:
            return "Due reviews are still active, so avoid widening the scope before the review loop is handled."
        if context.session_summary:
            summary = context.session_summary.strip()
            if summary:
                return f"Recent session context is still fresh: {summary}"
        return ""


    def _next_after_current(
        self,
        phase: PlanPhase | None,
        context: NextTaskContext,
        target_concepts: list[str],
    ) -> str:
        if phase is None:
            return f"Verify {target_concepts[0]} and then decide whether to broaden the slice."
        if self._phase_is_complete(phase, context.mastery):
            return f"Move into the next phase after confirming {', '.join(target_concepts)} still holds in code."
        if len(target_concepts) > 1:
            return f"Once {target_concepts[0]} is stable, connect {target_concepts[1]} and re-check the boundary."
        return "After this slice, verify it and decide whether to widen scope or repeat once more."

