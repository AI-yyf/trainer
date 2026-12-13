"""Coaching adaptation facade: progress summary, active thread and workspace understanding."""

from __future__ import annotations

import logging

from ....core.models import (
    ActiveThreadSnapshot,
    WorkspaceUnderstandingSnapshot,
)
from .adaptation_summaries import CoachingAdaptationSummaries
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .snapshot_derivation_text import _localized_memory_text as _localized_memory_text
from .snapshot_derivation_text import _memory_language_context as _memory_language_context
from .snapshot_derivation_text import _normalize_text_items as _normalize_text_items
from .snapshot_derivation_text import (
    _strip_visible_next_step_prefix as _strip_visible_next_step_prefix,
)

logger = logging.getLogger(__name__)


class CoachingAdaptation(CoachingAdaptationSummaries):

    def _summarize_progress(self, lane_snapshot: LaneMemorySnapshot) -> str:
        active_thread = lane_snapshot.workspace.get("active_thread")
        if isinstance(active_thread, dict):
            thread_verified = str(active_thread.get("verified_result") or "").strip()
            thread_blocker = str(active_thread.get("blocker") or "").strip()
            thread_focus = str(active_thread.get("focus_area") or "").strip()
            thread_next_step = _strip_visible_next_step_prefix(active_thread.get("next_step") or "")
            language_context = (
                self._workspace_value(lane_snapshot, "summary")
                or thread_verified
                or thread_blocker
                or thread_next_step
                or thread_focus
            )
            if thread_verified and thread_next_step:
                return _localized_memory_text(
                    f"Build from the verified result '{thread_verified}' and continue with: {thread_next_step}",
                    f"基于已经验证过的结果「{thread_verified}」继续推进，下一步是：{thread_next_step}",
                    language_context,
                )
            if thread_blocker and thread_next_step:
                return _localized_memory_text(
                    f"Current blocker is '{thread_blocker}'. Resolve it with: {thread_next_step}",
                    f"当前卡点是「{thread_blocker}」，先用这一步把它解开：{thread_next_step}",
                    language_context,
                )
            if thread_next_step:
                return _localized_memory_text(
                    f"Active thread next step: {thread_next_step}",
                    f"当前主线的下一步是：{thread_next_step}",
                    language_context,
                )
        if not getattr(lane_snapshot, "progress", None):
            return ""
        latest = lane_snapshot.progress[0]
        latest_next_step = _strip_visible_next_step_prefix(latest.next_step)
        language_context = self._workspace_value(lane_snapshot, "summary") or latest.summary or latest_next_step
        if latest_next_step:
            return _localized_memory_text(
                f"Latest saved progress: {latest_next_step}",
                f"最近记录下来的进度下一步是：{latest_next_step}",
                language_context or latest_next_step,
            )
        if latest.summary:
            return _localized_memory_text(
                f"Latest saved progress: {latest.summary}",
                f"最近记录下来的进度摘要是：{latest.summary}",
                language_context,
            )
        return ""

    def _active_thread_snapshot(
        self,
        lane_snapshot: LaneMemorySnapshot | None,
    ) -> ActiveThreadSnapshot | None:
        if lane_snapshot is None:
            return None
        candidate = lane_snapshot.workspace.get("active_thread")
        if not isinstance(candidate, dict):
            return None

        def _normalized(key: str) -> str:
            value = str(candidate.get(key) or "").strip()
            if key == "next_step":
                return _strip_visible_next_step_prefix(value)
            return value

        if not any(
            _normalized(field)
            for field in ("focus_area", "summary", "next_step", "blocker", "verified_result", "decision", "teaching_note", "confidence")
        ):
            return None
        evidence = _normalize_text_items(candidate.get("evidence"), limit=4)
        return ActiveThreadSnapshot(
            scenario=_normalized("scenario"),
            focus_area=_normalized("focus_area"),
            summary=_normalized("summary"),
            next_step=_normalized("next_step"),
            blocker=_normalized("blocker"),
            verified_result=_normalized("verified_result"),
            decision=_normalized("decision"),
            teaching_note=_normalized("teaching_note"),
            confidence=_normalized("confidence"),
            evidence=evidence,
            updated_at=_normalized("updated_at"),
        )

    def _workspace_understanding_snapshot(
        self,
        lane_snapshot: LaneMemorySnapshot | None,
    ) -> WorkspaceUnderstandingSnapshot | None:
        if lane_snapshot is None:
            return None
        candidate = lane_snapshot.workspace.get("workspace_understanding")
        if not isinstance(candidate, dict):
            return None
        try:
            snapshot = WorkspaceUnderstandingSnapshot.model_validate(candidate)
        except Exception as exc:
            logger.debug("Ignoring invalid WorkspaceUnderstandingSnapshot candidate: %s", exc)
            return None
        if not (
            snapshot.repo_summary
            or snapshot.entry_points
            or snapshot.feature_lanes
            or snapshot.risk_zones
            or snapshot.training_opportunities
            or snapshot.resource_brief
            or snapshot.first_look_summary is not None
        ):
            return None
        return snapshot

    def _workspace_value(self, lane_snapshot: LaneMemorySnapshot, field: str) -> str:
        preferred = str(lane_snapshot.workspace.get(f"latest_coach_{field}") or "").strip()
        if preferred:
            return preferred
        return str(lane_snapshot.workspace.get(f"latest_turn_{field}") or "").strip()
