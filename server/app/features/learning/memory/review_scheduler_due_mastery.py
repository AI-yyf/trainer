"""Due-review stages fed by mastery, FSRS card state, pending concepts and reflections."""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from ....core.models import LearningPlan
from .models import MemorySnapshot as LaneMemorySnapshot
from .models import WeaknessRecord
from .proactive_review import (
    is_internal_tool_concept,
)
from .review_item_builder import (
    _localized_text,
)
from .review_scheduler_due import ReviewSchedulerDue


class ReviewSchedulerDueMastery(ReviewSchedulerDue):

    def _due_from_mastery(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        active_thread_blocker = state.active_thread_blocker
        active_thread_focus = state.active_thread_focus
        active_thread_next_step = state.active_thread_next_step
        active_thread_verified = state.active_thread_verified
        delay_live_thread_reviews = state.delay_live_thread_reviews
        due_items = state.due_items
        horizon_days = state.horizon_days
        language_context = state.language_context
        latest_focus_area = state.latest_focus_area
        latest_next_step = state.latest_next_step
        now = state.now
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        for mastery in lane_snapshot.mastery:
            # Only FSRS owns due dates. Heuristic mastery has no recall
            # evidence and must not be presented as a scheduled review.
            if mastery.review_source != "fsrs" or mastery.next_review_at is None:
                continue
            if mastery.next_review_at and not self._within_horizon(
                mastery.next_review_at,
                now=now,
                horizon_days=horizon_days + (2 if mastery.score < 0.4 else 0),
            ):
                continue
            if mastery.next_review_at is None and mastery.score >= 0.6:
                continue
            focus_area = self._choose_focus_area(
                active_thread_focus,
                latest_focus_area,
                mastery.concept,
            )
            if delay_live_thread_reviews and self._matches_live_thread_focus(
                concept=mastery.concept,
                focus_area=focus_area,
                active_thread_focus=active_thread_focus,
                latest_focus_area=latest_focus_area,
            ):
                continue
            linked_context = self._language_safe_context(
                self._join_context(
                    active_thread_next_step,
                    latest_next_step,
                    active_thread_verified,
                    active_thread_blocker,
                ),
                language_context,
            )
            task_hint = self._mastery_task_hint(
                mastery=mastery,
                focus_area=focus_area,
                linked_context=linked_context,
                language_context=language_context or mastery.concept,
            )
            interval_days = self._interval_days(
                due_at=mastery.next_review_at,
                fallback=self._mastery_interval_days(mastery.score),
                now=now,
            )
            due_items.append(
                self._make_item(
                    concept=mastery.concept,
                    reason=_localized_text(
                        "Revisit this concept through one small implementation move, not only explanation.",
                        "把这个概念放回一小段真实实现里再过一遍，不要只停留在解释层面。",
                        language_context or mastery.concept,
                    ),
                    due_at=mastery.next_review_at,
                    source="mastery",
                    severity="high" if mastery.score < 0.35 else "medium" if mastery.score < 0.55 else "low",
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=task_hint,
                    focus_area=focus_area,
                    linked_context=linked_context,
                    interval_days=interval_days,
                    mastery_score=mastery.score,
                    evidence_basis="fsrs_recall",
                )
            )

    def _due_from_card_fsrs(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        active_thread_focus = state.active_thread_focus
        due_items = state.due_items
        horizon_days = state.horizon_days
        language_context = state.language_context
        latest_focus_area = state.latest_focus_area
        mastery_map = state.mastery_map
        now = state.now
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        workspace = state.workspace
        raw_card_fsrs = workspace.get("latest_training_fsrs_states") or workspace.get(
            "latestTrainingFsrsStates"
        )
        if isinstance(raw_card_fsrs, dict):
            for card_id, payload in raw_card_fsrs.items():
                if not isinstance(payload, dict):
                    continue
                due_raw = (
                    payload.get("next_due_at")
                    or payload.get("next_due")
                    or payload.get("nextDueAt")
                    or payload.get("due")
                )
                due_dt = self._parse_iso_datetime(due_raw)
                if due_dt is None or not self._within_horizon(
                    due_dt,
                    now=now,
                    horizon_days=horizon_days,
                ):
                    continue
                concept = str(
                    payload.get("concept_id")
                    or payload.get("concept")
                    or payload.get("focus_area")
                    or card_id
                ).strip()
                if not concept or is_internal_tool_concept(concept):
                    continue
                focus_area = self._choose_focus_area(
                    active_thread_focus,
                    latest_focus_area,
                    str(payload.get("focus_area") or concept).strip(),
                )
                interval_days = self._interval_days(due_at=due_dt, fallback=1, now=now)
                due_items.append(
                    self._make_item(
                        concept=concept,
                        reason=_localized_text(
                            "Due for independent FSRS recall from your previous practice.",
                            "根据间隔记忆调度，该概念已到独立回顾窗口。",
                            language_context or concept,
                        ),
                        due_at=due_dt,
                        source="mastery",
                        severity="medium",
                        reminder_mode=reminder_mode,
                        review_cadence=review_cadence,
                        task_hint=_localized_text(
                            f"Recall and solve '{concept}' independently without checking earlier notes.",
                            f"不看先前的答案或笔记，独立把「{concept}」再做/讲一遍。",
                            language_context or concept,
                        ),
                        focus_area=focus_area,
                        linked_context=str(card_id or ""),
                        interval_days=interval_days,
                        mastery_score=mastery_map.get(concept),
                        evidence_basis="fsrs_recall",
                    )
                )

    def _due_from_pending_concepts(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        due_items = state.due_items
        horizon_days = state.horizon_days
        language_context = state.language_context
        mastery_map = state.mastery_map
        now = state.now
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        workspace = state.workspace
        raw_pending_concepts = workspace.get("pending_verification_concepts")
        if isinstance(raw_pending_concepts, dict):
            for entry in raw_pending_concepts.values():
                if not isinstance(entry, dict) or entry.get("independent_verified") is True:
                    continue
                concept = str(entry.get("concept") or "").strip()
                if not concept or is_internal_tool_concept(concept):
                    continue
                due_dt = self._parse_iso_datetime(entry.get("next_review_at"))
                if due_dt is not None and not self._within_horizon(
                    due_dt,
                    now=now,
                    horizon_days=horizon_days,
                ):
                    continue
                interval_days = self._interval_days(due_at=due_dt, fallback=1, now=now)
                due_items.append(
                    self._make_item(
                        concept=concept,
                        reason=_localized_text(
                            "Explained or demonstrated earlier in chat — verify you can solve it independently.",
                            "之前在对话中演示/讲解过，需要一次不看答案的独立验证。",
                            language_context or concept,
                        ),
                        due_at=due_dt or (now + timedelta(hours=12)),
                        source="reflection",
                        severity="medium",
                        reminder_mode=reminder_mode,
                        review_cadence=review_cadence,
                        task_hint=str(entry.get("task_hint") or "").strip()
                        or _localized_text(
                            f"Explain or solve '{concept}' from memory without notes.",
                            f"不看答案，用自己的话讲清或独立复现「{concept}」。",
                            language_context or concept,
                        ),
                        focus_area=concept,
                        linked_context=str(entry.get("domain_kind") or "general_study"),
                        interval_days=interval_days,
                        mastery_score=mastery_map.get(concept, 0.0),
                        evidence_basis="no_recall_evidence",
                    )
                )

    def _due_from_reflection(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        active_thread_focus = state.active_thread_focus
        active_thread_next_step = state.active_thread_next_step
        delay_live_thread_reviews = state.delay_live_thread_reviews
        due_items = state.due_items
        language_context = state.language_context
        latest_focus_area = state.latest_focus_area
        latest_next_step = state.latest_next_step
        latest_review_note = state.latest_review_note
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        latest_reflection = lane_snapshot.reflections[-1] if lane_snapshot.reflections else None
        if latest_reflection and not delay_live_thread_reviews:
            due_items.append(
                self._reflection_item(
                    reflection=latest_reflection,
                    fallback_focus_area=latest_focus_area or active_thread_focus or "recent-reflection",
                    linked_context=self._join_context(
                        latest_next_step,
                        active_thread_next_step,
                        latest_review_note,
                    ),
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    language_context=language_context or latest_reflection.summary,
                    due_at=latest_reflection.created_at + timedelta(days=2),
                    severity="low",
                )
            )
