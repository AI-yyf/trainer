"""Due-review stages fed by the live thread and the active plan stage, plus finalization."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from ....core.models import LearningPlan, ReviewQueueItem
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    live_coach_stage_label,
    select_plan_runtime_for_scope,
)
from .models import MemorySnapshot as LaneMemorySnapshot
from .models import WeaknessRecord
from .proactive_review import (
    curate_review_items,
    derive_review_budget,
)
from .review_item_builder import (
    _localized_text,
)
from .review_scheduler_due_mastery import ReviewSchedulerDueMastery


class ReviewSchedulerDueSources(ReviewSchedulerDueMastery):

    def _due_from_active_thread(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        active_thread_blocker = state.active_thread_blocker
        active_thread_focus = state.active_thread_focus
        active_thread_next_step = state.active_thread_next_step
        active_thread_scenario = state.active_thread_scenario
        active_thread_verified = state.active_thread_verified
        delay_live_thread_reviews = state.delay_live_thread_reviews
        due_items = state.due_items
        language_context = state.language_context
        latest_focus_area = state.latest_focus_area
        latest_next_step = state.latest_next_step
        latest_progress = state.latest_progress
        latest_review_note = state.latest_review_note
        latest_scenario = state.latest_scenario
        mastery_map = state.mastery_map
        now = state.now
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        if not delay_live_thread_reviews and active_thread_focus and active_thread_next_step:
            active_thread_step = self._language_safe_dynamic_value(
                active_thread_next_step,
                language_context,
                fallback_english="the current next step",
                fallback_chinese="当前这一步",
            )
            due_items.append(
                self._make_item(
                    concept=active_thread_focus,
                    reason=_localized_text(
                        f"Stay on the live coaching thread and verify this next move before widening scope: {active_thread_step}",
                        f"先沿着当前这条训练主线把这一步验证掉，再考虑扩范围：{active_thread_step}",
                        language_context or active_thread_next_step or active_thread_focus,
                    ),
                    due_at=now + timedelta(hours=12),
                    source="reflection",
                    severity="high" if active_thread_blocker else "medium",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=self._thread_task_hint(
                        scenario=active_thread_scenario or latest_scenario,
                        focus_area=active_thread_focus,
                        step=active_thread_step,
                        language_context=language_context or active_thread_next_step,
                    ),
                    focus_area=active_thread_focus,
                    linked_context=self._language_safe_context(
                        self._join_context(
                            active_thread_next_step,
                            active_thread_blocker,
                            active_thread_verified,
                        ),
                        language_context,
                    ),
                    interval_days=1,
                    mastery_score=mastery_map.get(active_thread_focus),
                    force_surface_mode="due",
                )
            )
        elif not delay_live_thread_reviews and latest_focus_area and latest_next_step:
            latest_step = self._language_safe_dynamic_value(
                latest_next_step,
                language_context,
                fallback_english="the latest coach move",
                fallback_chinese="最近这一步",
            )
            due_items.append(
                self._make_item(
                    concept=latest_focus_area,
                    reason=_localized_text(
                        f"Re-check the latest coaching move by finishing or verifying: {latest_step}",
                        f"回到上一轮教练已经压好的这一步，先做完或验证它：{latest_step}",
                        language_context or latest_next_step or latest_focus_area,
                    ),
                    due_at=now + timedelta(days=1),
                    source="reflection",
                    severity="high" if latest_review_note else "medium",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=self._thread_task_hint(
                        scenario=latest_scenario,
                        focus_area=latest_focus_area,
                        step=latest_step,
                        language_context=language_context or latest_next_step,
                    ),
                    focus_area=latest_focus_area,
                    linked_context=self._language_safe_context(
                        self._join_context(latest_next_step, latest_review_note),
                        language_context,
                    ),
                    interval_days=1,
                    mastery_score=mastery_map.get(latest_focus_area),
                )
            )
        elif not delay_live_thread_reviews and latest_scenario and latest_next_step:
            scenario_step = self._language_safe_dynamic_value(
                latest_next_step,
                language_context,
                fallback_english="the current thread step",
                fallback_chinese="当前这一步",
            )
            due_items.append(
                self._make_item(
                    concept=latest_scenario.replace("_", "-"),
                    reason=_localized_text(
                        f"Return to the latest coach turn and verify this next move: {scenario_step}",
                        f"回到最近这一轮教练主线，先把这一步验证掉：{scenario_step}",
                        language_context or latest_next_step or latest_scenario,
                    ),
                    due_at=now + timedelta(days=1),
                    source="reflection",
                    severity="medium",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=self._thread_task_hint(
                        scenario=latest_scenario,
                        focus_area=latest_scenario.replace("_", " "),
                        step=scenario_step,
                        language_context=language_context or latest_next_step,
                    ),
                    focus_area=latest_scenario.replace("_", " "),
                    linked_context=latest_next_step,
                    interval_days=1,
                )
            )
        elif not delay_live_thread_reviews and latest_progress and latest_progress.next_step:
            due_items.append(
                self._progress_item(
                    progress=latest_progress,
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    language_context=language_context or latest_progress.next_step,
                    due_at=now + timedelta(days=1),
                    mastery_score=mastery_map.get((latest_progress.focus_area or latest_progress.lane).strip()),
                )
            )

    def _due_from_plan_stage(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        active_stage = state.active_stage
        due_items = state.due_items
        language_context = state.language_context
        now = state.now
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        workspace = state.workspace
        if active_stage and not any(item.source == "plan" for item in due_items):
            cleared_plan_id = str(workspace.get("review_queue_cleared_plan_id") or "").strip()
            active_plan_id = str(getattr(plan, "id", "") or "").strip()
            if cleared_plan_id and active_plan_id and cleared_plan_id == active_plan_id:
                return
            recovered_runtime = select_plan_runtime_for_scope(
                workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
                str(workspace.get("workspace_id") or "").strip(),
            )
            stage_label = live_coach_stage_label(
                plan=plan,
                runtime=recovered_runtime,
                existing=recovered_runtime,
                stage_title=active_stage.title,
            )
            if stage_label:
                due_items.append(
                    self._make_item(
                        concept=stage_label,
                        reason=_localized_text(
                            "After the next thin implementation slice lands, restate why this stage boundary still holds.",
                            "等下一个小切片落地后，回头确认一下这个阶段边界为什么还成立。",
                            language_context or stage_label,
                        ),
                        due_at=now + timedelta(days=2),
                        source="plan",
                        severity="medium",
                        reminder_mode=reminder_mode,
                        review_cadence=review_cadence,
                        task_hint=_localized_text(
                            f"After the patch lands, explain how it still fits inside '{stage_label}'.",
                            f"补丁落地后，再说明它为什么仍然属于「{stage_label}」这一阶段。",
                            language_context or stage_label,
                        ),
                        focus_area=stage_label,
                        linked_context=getattr(active_stage, "goal", "") or "",
                        interval_days=2,
                    )
                )

    def _due_finalize(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> list[ReviewQueueItem]:
        active_thread_focus = state.active_thread_focus
        due_items = state.due_items
        now = state.now
        reminder_mode = state.reminder_mode
        workspace = state.workspace
        ranked = self._dedupe_items(due_items, active_thread_focus)
        # Finalize the existing four-item head first so a plan checkpoint can
        # take its reserved slot; the intervention budget then decides how much
        # of that head may be surfaced this turn.
        finalized = self._finalize_items(
            ranked,
            reminder_mode=reminder_mode,
            active_thread_focus=active_thread_focus,
        )
        budget = derive_review_budget(
            workspace,
            due_count=len(ranked),
            now=now,
        )
        return curate_review_items(finalized, budget)
