"""TrainingPlannerRecommend — next-task recommendation.

Scores due reviews, tracked weaknesses and phase progression into one
deterministic recommendation, with the reason and verification hints the
coach needs to explain it.
"""

from __future__ import annotations

from datetime import datetime
from uuid import uuid4

from ....core.models import (
    ReviewQueueItem,
)
from ....features.learning.memory.models import WeaknessRecord, utc_now
from .models import (
    NextTaskContext,
    NextTaskRecommendation,
    TaskDifficulty,
)
from .training_progression import TrainingPlannerProgression


class TrainingPlannerRecommend(TrainingPlannerProgression):
    """Next-task selection on top of the generated plan."""

    def recommend_next_task(self, context: NextTaskContext) -> NextTaskRecommendation:
        if due_review := self._pick_due_review(context.due_reviews, focus_override=context.focus_override):
            return self._review_recommendation_from_due_review(due_review, context)
        if due_weakness := self._pick_due_weakness(context.weaknesses, focus_override=context.focus_override):
            return self._review_recommendation_from_weakness(due_weakness, context)

        active_phase = self._active_phase(context.plan, context.mastery)
        targets = self._phase_targets(active_phase, context.mastery, weekly_hours=context.plan.weekly_hours, focus_override=context.focus_override)
        difficulty = self._choose_difficulty(context.recent_attempts, target_concepts=targets, mastery=context.mastery, weekly_hours=context.plan.weekly_hours)
        title = active_phase.title if active_phase else "Next exercise"
        verification_hints = self._verification_hints_for_progression(targets)
        return NextTaskRecommendation(
            task_id=f"task_{uuid4().hex}",
            title=f"{title}: {' / '.join(targets[:2])}",
            prompt=(
                f"You are in the '{title}' phase. Write one small, reviewable change that practices "
                f"{', '.join(targets)}. Stay inside the current project context, keep the slice narrow, "
                f"and match the teaching style '{context.plan.teaching_style}'."
            ),
            concepts=targets,
            acceptance_criteria=self._acceptance_criteria_for_progression(title=title, concepts=targets, difficulty=difficulty),
            verification_hints=verification_hints,
            difficulty=difficulty,
            reason=self._progression_reason(active_phase, context, targets),
            review=False,
            metadata={
                "source": "phase_progression",
                "phase_id": active_phase.id if active_phase else None,
                "pace": self._pace_label(context.plan.weekly_hours, len(context.due_reviews)),
                "focus_override": context.focus_override,
                "phase_ready_to_advance": self._phase_is_complete(active_phase, context.mastery),
                "current_step": self._current_step_for_phase(active_phase, targets, difficulty),
                "why_now": self._why_now(active_phase, context, targets),
                "verify_method": verification_hints,
                "blocked_reason": self._blocked_reason(context),
                "next_after_current": self._next_after_current(active_phase, context, targets),
            },
        )


    def _pick_due_review(
        self,
        due_reviews: list[ReviewQueueItem],
        *,
        focus_override: str | None = None,
    ) -> ReviewQueueItem | None:
        eligible = [
            item
            for item in due_reviews
            if (
                item.source in {"weakness", "mastery", "reflection"}
                or item.severity == "high"
                or item.surface_mode == "due"
            )
            and not (
                item.severity == "low"
                and item.concept in {"plan-discipline", "new-workspace", "resource-grounding"}
            )
            and not (
                focus_override is not None
                and item.concept in {"new-workspace", "plan-discipline", "resource-grounding"}
            )
        ]
        if not eligible:
            return None

        def sort_key(item: ReviewQueueItem) -> tuple[int, int, datetime, float]:
            surface_rank = {"due": 0, "ahead": 1, "digest": 2}.get(item.surface_mode, 1)
            severity_rank = {"high": 0, "medium": 1, "low": 2}[item.severity]
            due_at = self._parse_due_at(item.due_at)
            mastery_score = item.mastery_score if item.mastery_score is not None else 1.0
            return surface_rank, severity_rank, due_at, mastery_score

        return sorted(eligible, key=sort_key)[0]


    def _pick_due_weakness(
        self,
        weaknesses: list[WeaknessRecord],
        *,
        focus_override: str | None = None,
    ) -> WeaknessRecord | None:
        due = [
            item
            for item in weaknesses
            if (item.next_review_at is None or item.next_review_at <= utc_now())
            and not (focus_override is not None and item.concept in {"new-workspace", "plan-discipline", "resource-grounding"})
        ]
        due.sort(key=lambda item: (item.severity, item.updated_at), reverse=True)
        return due[0] if due else None


    def _review_recommendation_from_due_review(
        self,
        due_review: ReviewQueueItem,
        context: NextTaskContext,
    ) -> NextTaskRecommendation:
        concept = due_review.focus_area or due_review.concept
        surface_mode = due_review.surface_mode
        task_hint = due_review.task_hint.strip()
        linked_context = due_review.linked_context.strip()
        review_pressure = due_review.reason.strip()
        if task_hint:
            prompt = (
                f"Return to '{concept}' through one very small implementation move. "
                f"Use this exact next review move: {task_hint}"
            )
        else:
            prompt = (
                f"Return to '{concept}' through one very small implementation move. Focus on this specific review pressure: "
                f"{review_pressure}"
            )
        if linked_context:
            prompt += f" Keep it attached to this nearby context: {linked_context}"
        if surface_mode == "ahead":
            prompt = f"Surface this review before the learner fully changes lanes: {prompt}"
        elif surface_mode == "digest":
            prompt = f"Keep this review bundled with adjacent follow-ups instead of interrupting too often: {prompt}"

        acceptance = [
            f"Make one focused patch that proves '{concept}' in code.",
            "Keep the change narrow enough to review in one pass.",
            "Write one short note explaining what changed and why it now holds.",
        ]
        if task_hint:
            acceptance[0] = f"Land the specific review move around '{concept}': {task_hint}"
        if due_review.linked_context.strip():
            acceptance.append("Point at the exact nearby code path, branch, or file context this review is tied to.")
        if surface_mode == "digest":
            acceptance.append("Keep the patch small enough that nearby review items could still be bundled after this one.")

        verification_hints = [
            "Run the smallest relevant check or manual verification.",
            "Confirm the specific review reason is now resolved, not merely discussed.",
        ]
        if due_review.linked_context.strip():
            verification_hints.insert(0, "Verify the nearby linked context directly, not just the easiest happy path.")
        if due_review.mastery_score is not None and due_review.mastery_score < 0.45:
            verification_hints.append("Repeat the weak branch once more after the first pass so the concept sticks.")

        return NextTaskRecommendation(
            task_id=f"task_{uuid4().hex}",
            title=f"Review: {concept}",
            prompt=prompt,
            concepts=[concept],
            acceptance_criteria=acceptance,
            verification_hints=verification_hints,
            difficulty=TaskDifficulty.EASY,
            reason=(
                "A real review item is applying training pressure, so the coach should reinforce it before opening a new lane."
                if surface_mode == "due"
                else "The coach should surface this review pressure before the learner drifts too far from the current lane."
                if surface_mode == "ahead"
                else "The coach should keep this bundled review pressure alive while preserving the readability of the main thread."
            ),
            review=True,
            metadata={
                "source": "due_review",
                "review_source": due_review.source,
                "review_severity": due_review.severity,
                "review_surface_mode": due_review.surface_mode,
                "review_task_hint": due_review.task_hint,
                "review_focus_area": due_review.focus_area,
                "review_linked_context": due_review.linked_context,
                "review_interval_days": due_review.interval_days,
                "review_mastery_score": due_review.mastery_score,
                "pace": self._pace_label(context.plan.weekly_hours, len(context.due_reviews)),
            },
        )


    def _review_recommendation_from_weakness(
        self,
        weakness: WeaknessRecord,
        context: NextTaskContext,
    ) -> NextTaskRecommendation:
        return NextTaskRecommendation(
            task_id=f"task_{uuid4().hex}",
            title=f"Review: {weakness.concept}",
            prompt=(
                f"Re-implement a focused exercise on '{weakness.concept}' and explicitly avoid this failure mode: "
                f"{weakness.reason}."
            ),
            concepts=[weakness.concept],
            acceptance_criteria=[
                f"Land one small patch that exercises '{weakness.concept}'.",
                "Show the exact edge, branch, or boundary that used to fail.",
                "Explain how the new patch avoids repeating the same mistake.",
            ],
            verification_hints=[
                "Verify the previously weak path directly.",
                "Keep the patch smaller than a refactor.",
            ],
            difficulty=TaskDifficulty.EASY,
            reason="A weakness is due for review.",
            review=True,
            metadata={
                "source": "weakness_review",
                "pace": self._pace_label(context.plan.weekly_hours, len(context.due_reviews)),
            },
        )

