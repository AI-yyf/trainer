"""Coaching adaptation: current focus, review rhythm and the visible-record filters."""

from __future__ import annotations

from ....core.models import (
    LearningPlan,
    ReviewQueueItem,
)
from ....core.workspace_plan_chrome import (
    live_coach_focus_area,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    select_plan_runtime_for_scope,
)
from ....core.workspace_snapshot_overlay import live_plan_snapshot_persist_chrome
from .adaptation_observations import CoachingAdaptationObservations
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .models import WeaknessRecord
from .snapshot_derivation_text import (
    _SYNTHETIC_BOOTSTRAP_CONCEPTS,
    _admissible_anchor_value,
    _display_focus_label,
    _focus_looks_like_request_sentence,
    _guided_lane_focus_label,
    _localized_memory_text,
    _memory_language_context,
    _strip_user_message_echo,
    _strip_visible_next_step_prefix,
)


class CoachingAdaptationFocus(CoachingAdaptationObservations):

    def _derive_current_focus(
        self,
        plan: LearningPlan | None,
        recent_summary: str,
        lane_snapshot: LaneMemorySnapshot | None = None,
        *,
        language_context: str | None = None,
    ) -> str:
        recent_summary = _strip_user_message_echo(recent_summary)
        language_context = language_context or _memory_language_context(
            lane_snapshot.workspace if lane_snapshot else {},
            recent_summary,
        )
        active_thread = lane_snapshot.workspace.get("active_thread") if lane_snapshot else None
        if isinstance(active_thread, dict):
            thread_focus = _admissible_anchor_value(
                lane_snapshot,
                str(active_thread.get("focus_area") or "").strip(),
            )
            thread_scenario = str(active_thread.get("scenario") or "").strip()
            thread_next_step = _strip_visible_next_step_prefix(active_thread.get("next_step") or "")
            thread_blocker = str(active_thread.get("blocker") or "").strip()
            thread_verified = str(active_thread.get("verified_result") or "").strip()
            if thread_focus:
                if _focus_looks_like_request_sentence(thread_focus):
                    guided_lane_focus = _guided_lane_focus_label(
                        thread_scenario,
                        language_context or thread_focus or thread_next_step or thread_blocker,
                    )
                    if guided_lane_focus:
                        thread_focus = guided_lane_focus
                visible_thread_focus = _display_focus_label(
                    thread_focus,
                    language_context or thread_focus or thread_next_step or thread_blocker,
                )
                if self._is_provider_recovery_thread(active_thread):
                    return _localized_memory_text(
                        f"Current coaching focus: keep '{visible_thread_focus}' parked until the provider path preserves the original sentence. Next step: {thread_next_step}"
                        if thread_next_step
                        else f"Current coaching focus: keep '{visible_thread_focus}' parked until the provider path preserves the original sentence.",
                        f"当前聚焦：先把「{visible_thread_focus}」这条主线稳住，等 provider 链路恢复后再继续。下一步：{thread_next_step}"
                        if thread_next_step
                        else f"当前聚焦：先把「{visible_thread_focus}」这条主线稳住，等 provider 链路恢复后再继续。",
                        language_context or visible_thread_focus or thread_next_step or thread_blocker,
                    )
                focus_line = _localized_memory_text(
                    f"Current coaching focus: continue '{visible_thread_focus}' and do not open a new lane before this next move lands: {thread_next_step}"
                    if thread_next_step
                    else f"Current coaching focus: continue '{visible_thread_focus}' before widening scope.",
                    f"当前聚焦：先沿着「{visible_thread_focus}」这条主线继续推进，在这一步落地前先不要新开分支。下一步是：{thread_next_step}"
                    if thread_next_step
                    else f"当前聚焦：先沿着「{visible_thread_focus}」继续推进，再考虑扩展范围。",
                    language_context or visible_thread_focus or thread_next_step,
                )
                if thread_blocker:
                    focus_line += _localized_memory_text(
                        f" Current blocker: {thread_blocker}",
                        f" 当前卡点：{thread_blocker}",
                        language_context or thread_blocker,
                    )
                elif thread_verified:
                    focus_line += _localized_memory_text(
                        f" Last verified result: {thread_verified}",
                        f" 上一次已验证结果：{thread_verified}",
                        language_context or thread_verified,
                    )
                return focus_line
        workspace = lane_snapshot.workspace if lane_snapshot and isinstance(lane_snapshot.workspace, dict) else {}
        recovered = select_plan_runtime_for_scope(
            workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
            str(workspace.get("workspace_id") or "").strip(),
        )
        persist_chrome = live_plan_snapshot_persist_chrome(
            plan=plan,
            runtime=recovered,
            existing=recovered,
        )
        latest_focus_area = self._workspace_value(lane_snapshot, "focus_area") if lane_snapshot else ""
        latest_focus_area = live_coach_focus_area(
            plan=plan,
            runtime=recovered,
            existing=recovered,
            candidate=latest_focus_area,
        )
        latest_focus_area = _admissible_anchor_value(lane_snapshot, latest_focus_area)
        latest_next_step = (
            _strip_visible_next_step_prefix(self._workspace_value(lane_snapshot, "next_step"))
            if lane_snapshot
            else ""
        )
        latest_summary = self._workspace_value(lane_snapshot, "summary") if lane_snapshot else ""
        latest_progress = lane_snapshot.progress[0] if lane_snapshot and lane_snapshot.progress else None
        progress_anchor = (
            _admissible_anchor_value(
                lane_snapshot,
                latest_progress.focus_area or latest_progress.lane,
            )
            if latest_progress
            else ""
        )
        if latest_focus_area:
            visible_latest_focus = _display_focus_label(
                latest_focus_area,
                language_context or latest_focus_area or latest_next_step or latest_summary or recent_summary,
            )
            detail = latest_next_step or latest_summary or recent_summary
            if detail:
                return _localized_memory_text(
                    f"Current coaching focus: stay with '{visible_latest_focus}' and keep the next loop attached to this latest move: {detail}",
                    f"当前聚焦：继续围绕「{visible_latest_focus}」推进，下一轮也先贴着这一步来做：{detail}",
                    language_context or visible_latest_focus or detail,
                )
            return _localized_memory_text(
                f"Current coaching focus: stay with '{visible_latest_focus}' until the learner lands one visible, verifiable step.",
                f"当前聚焦：继续围绕「{visible_latest_focus}」推进，先落下一个明确可验证的小结果。",
                language_context or visible_latest_focus,
            )
        if latest_progress and progress_anchor:
            detail = latest_progress.next_step or latest_progress.summary
            visible_anchor = _display_focus_label(
                progress_anchor,
                language_context or progress_anchor or detail,
            )
            return _localized_memory_text(
                f"Current coaching focus: continue the tracked {latest_progress.lane} lane around "
                f"'{visible_anchor}' and keep the next loop attached to: {detail}",
                f"当前聚焦：继续沿着已跟踪的「{visible_anchor}」主线推进，下一轮先接着这一步来做：{detail}",
                language_context or visible_anchor or detail,
            )

        live_focus = persist_chrome["focus"] or persist_chrome["stage_title"]
        if live_focus:
            return _localized_memory_text(
                f"Current coaching focus: stay inside '{live_focus}', land one visible slice, "
                "and keep the next reply tied to the exact patch you can verify.",
                f"当前聚焦：先在「{live_focus}」这个阶段里落下一个清楚的小切片，下一轮继续贴着你能验证的那段改动来推进。",
                language_context or live_focus,
            )
        if recent_summary:
            return _localized_memory_text(
                "Current coaching focus: keep following the learner's latest concrete thread, "
                f"especially this signal from the recent loop: {recent_summary}",
                f"当前聚焦：继续顺着你最近这条最具体的主线往前走，特别注意这条信号：{recent_summary}",
                language_context,
            )
        # No thread, no progress, no plan focus, no recent summary: this
        # workspace has no real focus to report. Fabricating an imperative
        # stance line here reads like a ready-made next step and the model
        # quotes it back verbatim as a fake `next_step` (observed on real
        # relay samples). Honest empty beats synthetic memory.
        return ""

    def _derive_review_rhythm(
        self,
        due_reviews: list[ReviewQueueItem],
        lane_snapshot: LaneMemorySnapshot,
    ) -> str:
        return self._memory._review_scheduler.derive_review_rhythm(
            due_reviews=due_reviews,
            lane_snapshot=lane_snapshot,
        )

    def _is_synthetic_bootstrap_concept(self, concept: str | None) -> bool:
        return str(concept or "").strip().lower() in _SYNTHETIC_BOOTSTRAP_CONCEPTS

    def _is_synthetic_bootstrap_review_text(self, text: str | None) -> bool:
        normalized = str(text or "").strip().lower()
        return bool(normalized) and any(
            token in normalized for token in _SYNTHETIC_BOOTSTRAP_CONCEPTS
        )

    def _visible_weakness_records(
        self,
        weakness_records: list[WeaknessRecord],
    ) -> list[WeaknessRecord]:
        return [
            record
            for record in weakness_records
            if not self._is_synthetic_bootstrap_concept(record.concept)
        ]

    def _visible_due_reviews(
        self,
        due_reviews: list[ReviewQueueItem],
    ) -> list[ReviewQueueItem]:
        return [
            item
            for item in due_reviews
            if not self._is_synthetic_bootstrap_concept(item.concept)
        ]

    def _active_stage(self, plan: LearningPlan | None):
        if not plan:
            return None
        for stage in plan.stages:
            if stage.id == plan.current_stage_id or stage.status == "active":
                return stage
        return plan.stages[0] if plan.stages else None
