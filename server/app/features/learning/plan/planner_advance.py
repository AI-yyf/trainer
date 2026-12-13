"""PlannerAdvance — plan progression after a success or failure.

Advances or re-plans the active stage from a verified outcome or a learning
signal; never promotes competency on its own.
"""

from __future__ import annotations

from typing import Any

from ....core.models import (
    LearningPlan as ApiLearningPlan,
)
from ....core.models import (
    TaskSpec as ApiTaskSpec,
)
from ....core.workspace_plan_chrome import live_plan_blocked_reason
from ....core.workspace_scope_runtime import (
    leftover_formal_plan_is_live_for_fill,
    live_coach_stage_label,
)
from ....features.learning.memory.models import utc_now
from .planner_tasks import PlannerTasks


class PlannerAdvance(PlannerTasks):
    """Stage progression and re-planning."""

    def advance_plan_after_success(
        self,
        current: ApiLearningPlan | None,
        task: ApiTaskSpec | None,
        *,
        passed: bool,
        verified_result: str | None = None,
        summary: str | None = None,
        next_step: str | None = None,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> ApiLearningPlan | None:
        if current is None or not passed or not current.stages:
            return current

        updated = current.model_copy(deep=True)
        current_index = self._active_stage_index(updated)
        cleaned_summary = (summary or "").strip()
        cleaned_next_step = (next_step or "").strip()
        current_stage = updated.stages[current_index]
        recovered_step = self._live_recovered_step(runtime=runtime, existing=existing)
        live_plan = self._formal_plan_is_live(plan=current, runtime=runtime, existing=existing)

        for index, stage in enumerate(updated.stages):
            stage.status = "completed" if index <= current_index else "pending"

        if current_index < len(updated.stages) - 1:
            next_stage = updated.stages[current_index + 1]
            next_stage.status = "active"
            updated.current_stage_id = next_stage.id
            next_label = live_coach_stage_label(
                plan=current, runtime=runtime, existing=existing, stage_title=next_stage.title,
            )
            updated.current_step = (
                cleaned_next_step
                or (next_stage.goal if live_plan else (recovered_step or next_stage.goal))
                or (updated.current_step if live_plan else "")
            )
            updated.why_now = cleaned_summary or (
                f"The previous slice passed, so move into '{next_label}' through one narrow, reviewable step."
                if next_label
                else "The previous slice passed, so move into the recovered next step through one narrow, reviewable step."
            )
            updated.verify_method = self._stage_verify_method(next_stage, fallback=current.verify_method)
            updated.next_after_current = self._default_next_after_current(
                current, stage_index=current_index + 1, runtime=runtime, existing=existing,
            )
        else:
            updated.current_stage_id = current_stage.id
            updated.current_step = (
                cleaned_next_step
                or "Preserve the verified result, then decide whether to widen scope or open a new training loop."
            )
            updated.why_now = cleaned_summary or (
                "The active stage passed, so preserve the verified result before widening the work."
            )
            updated.verify_method = self._stage_verify_method(current_stage, fallback=current.verify_method)
            updated.next_after_current = "Review the verified result and decide whether the learner is ready for a fresh stage."
        updated.blocked_reason = ""
        if task and not cleaned_next_step and not updated.current_step:
            updated.current_step = task.title
        updated.current_step = self._live_chrome_text(plan=current, text=updated.current_step, runtime=runtime, existing=existing)
        updated.why_now = self._live_chrome_text(plan=current, text=updated.why_now, runtime=runtime, existing=existing)
        updated.updated_at = utc_now().isoformat()
        return updated


    def replan_after_failure(
        self,
        current: ApiLearningPlan | None,
        task: ApiTaskSpec | None,
        *,
        blocker: str | None = None,
        summary: str | None = None,
        next_step: str | None = None,
        repeated_failure: bool = False,
        focus_area: str | None = None,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> ApiLearningPlan | None:
        if current is None:
            return current

        updated = current.model_copy(deep=True)
        current_index = self._active_stage_index(updated)
        current_stage = updated.stages[current_index] if updated.stages else None
        stage_label = live_coach_stage_label(
            plan=current, runtime=runtime, existing=existing, stage_title=current_stage.title if current_stage else "",
        )
        previous_step = self._live_chrome_text(
            plan=current,
            text=(
                current.current_step.strip()
                or (current_stage.goal.strip() if current_stage and current_stage.goal else "")
                or (task.title.strip() if task else "")
                or (focus_area or "").strip()
                or current.summary
                or current.title
            ),
            runtime=runtime,
            existing=existing,
        )
        blocker_text = (blocker or "").strip() or (summary or "").strip() or "The current slice is blocked."
        narrowed_seed = self._live_chrome_text(
            plan=current,
            text=(
                (next_step or "").strip()
                or (focus_area or "").strip()
                or (task.title.strip() if task else "")
                or (current_stage.goal.strip() if current_stage and current_stage.goal else "")
                or previous_step
            ),
            runtime=runtime,
            existing=existing,
        )
        if repeated_failure:
            recovery_step = (
                f"Shrink the slice to one boundary: {narrowed_seed}"
                if narrowed_seed
                else "Shrink the slice to one boundary and re-run the smallest relevant check."
            )
        elif (next_step or "").strip():
            recovery_step = (next_step or "").strip()
        elif stage_label:
            recovery_step = f"Recover the smallest failing boundary inside '{stage_label}'."
        elif narrowed_seed:
            recovery_step = f"Recover the smallest failing boundary around {narrowed_seed}."
        else:
            recovery_step = "Recover the smallest failing boundary first."

        if current_stage:
            current_stage.status = "active"
            updated.current_stage_id = current_stage.id

        leftover_live = leftover_formal_plan_is_live_for_fill(plan=current, runtime=runtime, existing=existing)
        leftover_formal_block = str(current.blocked_reason or "").strip()
        if leftover_live or (blocker_text and blocker_text != leftover_formal_block):
            updated.blocked_reason = blocker_text
        else:
            updated.blocked_reason = live_plan_blocked_reason(
                plan=current, runtime=runtime, existing=existing, blocked_reason="",
            )
        updated.current_step = self._live_chrome_text(plan=current, text=recovery_step, runtime=runtime, existing=existing)
        why_now_text = (
            "Repeated failure means the plan should shrink the live move before widening again."
            if repeated_failure
            else (summary or "").strip()
            or (f"Stay inside '{stage_label}' and recover the smallest failing boundary first." if stage_label else "Recover the smallest failing boundary first.")
        )
        updated.why_now = self._live_chrome_text(plan=current, text=why_now_text, runtime=runtime, existing=existing)
        updated.verify_method = self._recovery_verify_method(
            blocker=blocker_text, fallback=list(current.verify_method), repeated_failure=repeated_failure,
        )
        next_after = (
            f"After this recovery step passes, return to: {previous_step}"
            if previous_step and updated.current_step.strip() != previous_step.strip()
            else current.next_after_current or self._default_next_after_current(
                current, stage_index=current_index, runtime=runtime, existing=existing,
            )
        )
        updated.next_after_current = self._live_chrome_text(plan=current, text=next_after, runtime=runtime, existing=existing)
        updated.updated_at = utc_now().isoformat()
        return updated


    def advance_plan_from_learning_signal(
        self,
        current: ApiLearningPlan | None,
        task: ApiTaskSpec | None,
        *,
        outcome: str,
        summary: str | None = None,
        verified_result: str | None = None,
        blocked_reason: str | None = None,
        abandoned_reason: str | None = None,
        repetition_count: int | None = None,
        focus_area: str | None = None,
        next_step_bias: str | None = None,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> ApiLearningPlan | None:
        if current is None:
            return current
        normalized_outcome = outcome.strip().lower()
        cleaned_summary = (summary or "").strip()
        cleaned_verified = (verified_result or "").strip()
        blocker = (blocked_reason or "").strip() or (abandoned_reason or "").strip()
        repeated_failure = (
            normalized_outcome in {"repeated_error", "task_abandoned", "blocked"}
            or (repetition_count or 0) >= 2
            or (next_step_bias or "").strip().lower() == "shrink"
        )
        if normalized_outcome in {"code_landed", "tests_passed"}:
            return self.advance_plan_after_success(
                current, task, passed=True, verified_result=cleaned_verified,
                summary=cleaned_summary or cleaned_verified, runtime=runtime, existing=existing,
            )
        if normalized_outcome == "concept_answered_correctly":
            updated = current.model_copy(deep=True)
            updated.blocked_reason = ""
            if cleaned_summary:
                updated.why_now = cleaned_summary
            updated.next_after_current = "Apply this understanding in the next implementation slice, then verify it in code."
            updated.updated_at = utc_now().isoformat()
            return updated
        if normalized_outcome in {"repeated_error", "task_abandoned", "evaluation", "blocked"} or blocker:
            return self.replan_after_failure(
                current, task, blocker=blocker or cleaned_summary, summary=cleaned_summary,
                next_step=None, repeated_failure=repeated_failure, focus_area=focus_area,
                runtime=runtime, existing=existing,
            )
        return current
