"""Coaching adaptation: preference, decision, goal, turn, signal and pattern summaries."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    ActiveThreadSnapshot,
)
from .adaptation_profile import CoachingAdaptationProfileDerivation
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .snapshot_derivation_text import (
    _localized_memory_text,
    _strip_visible_next_step_prefix,
)


class CoachingAdaptationSummaries(CoachingAdaptationProfileDerivation):

    def _summarize_preferences(self, lane_snapshot: LaneMemorySnapshot) -> str:
        latest = self._preferred_preference(lane_snapshot)
        if latest is None:
            return ""
        language_context = self._workspace_value(lane_snapshot, "summary") or latest.value
        return _localized_memory_text(
            f"Keep honoring the remembered preference {latest.key} = {latest.value}.",
            f"继续遵守已经记住的偏好：{latest.key} = {latest.value}。",
            language_context,
        )

    def _summarize_decisions(self, lane_snapshot: LaneMemorySnapshot) -> str:
        if not getattr(lane_snapshot, "decisions", None):
            return ""
        latest = lane_snapshot.decisions[0]
        language_context = self._workspace_value(lane_snapshot, "summary") or latest.decision
        return _localized_memory_text(
            f"Trainer retained a reusable coaching decision on {latest.topic}.",
            f"教练已经保留了一条可复用的判断，主题是：{latest.topic}。",
            language_context,
        )

    def _summarize_goal(self, goal: str, lane_snapshot: LaneMemorySnapshot) -> str:
        cleaned_goal = goal.strip()
        if not cleaned_goal:
            return ""
        language_context = self._workspace_value(lane_snapshot, "summary") or cleaned_goal
        return _localized_memory_text(
            f"Long-term goal still in view: {cleaned_goal}.",
            f"长期目标仍然在前面：{cleaned_goal}。",
            language_context,
        )

    def _summarize_latest_turn(self, lane_snapshot: LaneMemorySnapshot) -> str:
        latest_review_note = str(lane_snapshot.workspace.get("latest_coach_review_note") or "").strip()
        latest_next_step = _strip_visible_next_step_prefix(
            self._workspace_value(lane_snapshot, "next_step")
        )
        latest_focus_area = self._workspace_value(lane_snapshot, "focus_area")
        latest_scenario = self._workspace_value(lane_snapshot, "scenario")
        language_context = (
            self._workspace_value(lane_snapshot, "summary")
            or latest_review_note
            or latest_next_step
            or latest_focus_area
            or latest_scenario
        )
        if latest_review_note:
            return _localized_memory_text(
                f"Recent coaching friction to preserve: {latest_review_note}",
                f"最近需要继续盯住的训练摩擦点：{latest_review_note}",
                language_context,
            )
        if latest_focus_area and latest_next_step:
            return _localized_memory_text(
                f"The last coach turn already narrowed the work to '{latest_focus_area}'. Keep going on that same line and continue with: {latest_next_step}",
                f"上一轮已经把范围压到「{latest_focus_area}」，这一轮就沿着同一条主线继续：{latest_next_step}",
                language_context,
            )
        if latest_scenario and latest_next_step:
            return _localized_memory_text(
                f"Latest {latest_scenario.replace('_', ' ')} turn already has a concrete next move; keep following it before expanding scope.",
                "最近这一轮已经有了一个清楚的下一步，在它落地前先不要扩范围。",
                language_context,
            )
        return ""

    def _onboarding_blocker_summary(self, lane_snapshot: LaneMemorySnapshot) -> str:
        blocker = ""
        for key in ("current_blocker", "project_context"):
            candidate = next(
                (
                    item.value
                    for item in getattr(lane_snapshot, "preferences", [])
                    if item.key == key and str(item.value).strip()
                ),
                "",
            )
            if candidate:
                blocker = str(candidate).strip()
                break
        if not blocker:
            return ""
        language_context = self._workspace_value(lane_snapshot, "summary") or blocker
        return _localized_memory_text(
            f"Onboarding anchor still matters: {blocker}",
            f"首轮建联里提到的关键锚点仍然重要：{blocker}",
            language_context,
        )

    def _summarize_teaching_signal(self, lane_snapshot: LaneMemorySnapshot) -> str:
        if not getattr(lane_snapshot, "teaching_signals", None):
            return ""
        latest = lane_snapshot.teaching_signals[0]
        signal = latest.signal.strip()
        if not signal:
            return ""
        language_context = self._workspace_value(lane_snapshot, "summary") or signal
        focus = latest.source_focus.strip()
        if focus:
            return _localized_memory_text(
                f"Reusable teaching signal from '{focus}': {signal}",
                f"从「{focus}」这条主线里沉淀出一条可迁移的教学信号：{signal}",
                language_context,
            )
        return _localized_memory_text(
            f"Reusable teaching signal: {signal}",
            f"可迁移的教学信号：{signal}",
            language_context,
        )

    def _summarize_weakness_patterns(self, lane_snapshot: LaneMemorySnapshot) -> str:
        recurring = [
            item
            for item in getattr(lane_snapshot, "weaknesses", [])
            if item.recurrence_count >= 2
            and not self._is_synthetic_bootstrap_concept(item.concept)
        ]
        if not recurring:
            return ""
        recurring.sort(
            key=lambda item: (
                -item.recurrence_count,
                -item.severity,
                item.updated_at,
            ),
            reverse=False,
        )
        top = recurring[0]
        language_context = self._workspace_value(lane_snapshot, "summary") or top.reason or top.concept
        return _localized_memory_text(
            f"Recurring blocker pattern: {top.concept} has surfaced {top.recurrence_count} times. Latest example: {top.latest_example or top.reason}",
            f"稳定错误模式：{top.concept} 已经反复出现 {top.recurrence_count} 次。最近一次表现是：{top.latest_example or top.reason}",
            language_context,
        )

    @staticmethod
    def _is_provider_recovery_thread(
        active_thread: ActiveThreadSnapshot | dict[str, Any] | None,
    ) -> bool:
        if active_thread is None:
            return False
        if isinstance(active_thread, dict):
            recovery_state = str(active_thread.get("recovery_state") or "").strip().lower()
            blocker = str(active_thread.get("blocker") or "").strip().lower()
            next_step = str(active_thread.get("next_step") or "").strip().lower()
            teaching_note = str(active_thread.get("teaching_note") or "").strip().lower()
        else:
            recovery_state = ""
            blocker = str(active_thread.blocker or "").strip().lower()
            next_step = str(active_thread.next_step or "").strip().lower()
            teaching_note = str(active_thread.teaching_note or "").strip().lower()
        if recovery_state == "provider_or_local":
            return True
        combined = " ".join(part for part in (blocker, next_step, teaching_note) if part)
        return "provider" in combined and (
            "gateway" in combined
            or "question mark" in combined
            or "question marks" in combined
            or "english" in combined
            or "问号" in combined
            or "原句" in combined
        )
