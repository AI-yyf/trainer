"""Due-review orchestration: the public entry point and the context/weakness stages."""

from __future__ import annotations

from datetime import datetime
from enum import Enum
from types import SimpleNamespace
from typing import Any

from ....core.models import LearningPlan, ReviewQueueItem
from .models import MasteryRecord, WeaknessRecord, utc_now
from .models import MemorySnapshot as LaneMemorySnapshot
from .review_item_builder import (
    ReviewItemBuilderMixin,
    ReviewQueueSeverity,
)


class ReviewRating(Enum):
    AGAIN = 1
    HARD = 2
    GOOD = 3
    EASY = 4


class ReviewSchedulerDue(ReviewItemBuilderMixin):

    # Implemented by a later link of this split class; declared here so every
    # link type-checks against the same signatures.
    def _active_stage(self, plan: LearningPlan | None) -> Any:
        ...
    def _choose_focus_area(self, *values: str) -> str:
        ...
    def _dedupe_items(
        self,
        items: list[ReviewQueueItem],
        active_thread_focus: str,
    ) -> list[ReviewQueueItem]:
        ...
    def _due_finalize(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> list[ReviewQueueItem]:
        ...
    def _due_from_active_thread(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        ...
    def _due_from_card_fsrs(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        ...
    def _due_from_mastery(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        ...
    def _due_from_pending_concepts(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        ...
    def _due_from_plan_stage(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        ...
    def _due_from_reflection(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        ...
    def _interval_days(
        self,
        *,
        due_at: datetime | None,
        fallback: int,
        now: datetime,
    ) -> int:
        ...
    def _join_context(self, *parts: str) -> str:
        ...
    def _language_context(self, lane_snapshot: LaneMemorySnapshot, *fallbacks: str) -> str:
        ...
    def _language_safe_context(self, value: str, language_context: str) -> str:
        ...
    def _language_safe_dynamic_value(
        self,
        value: str,
        language_context: str,
        *,
        fallback_english: str,
        fallback_chinese: str,
    ) -> str:
        ...
    def _mastery_interval_days(self, score: float) -> int:
        ...
    def _matches_live_thread_focus(
        self,
        *,
        concept: str,
        focus_area: str,
        active_thread_focus: str,
        latest_focus_area: str,
    ) -> bool:
        ...
    def _normalize_rating(self, rating: ReviewRating | str) -> ReviewRating:
        ...
    @staticmethod
    def _parse_iso_datetime(raw: object) -> datetime | None:
        ...
    def _review_horizon_days(self, review_cadence: str, reminder_mode: str) -> int:
        ...
    def _sanitize_context_for_language(self, value: str, language_context: str) -> str:
        ...
    def _severity_label(self, severity: int) -> ReviewQueueSeverity:
        ...
    def _should_delay_live_thread_reviews(
        self,
        *,
        lane_snapshot: LaneMemorySnapshot,
        latest_scenario: str,
        latest_review_note: str,
        active_thread_focus: str,
        active_thread_next_step: str,
        active_thread_blocker: str,
        active_thread_verified: str,
    ) -> bool:
        ...
    def _thread_task_hint(
        self,
        *,
        scenario: str,
        focus_area: str,
        step: str,
        language_context: str,
    ) -> str:
        ...
    def _weakness_interval_days(self, severity: int, recurrence_count: int) -> int:
        ...
    def _within_horizon(
        self,
        due_at: datetime,
        *,
        now: datetime,
        horizon_days: int,
    ) -> bool:
        ...

    _surface_rank = {"due": 0, "ahead": 1, "digest": 2}

    _severity_rank = {"high": 0, "medium": 1, "low": 2}

    _source_rank = {"reflection": 0, "weakness": 1, "mastery": 2, "plan": 3}

    def process_mastery_review(
        self,
        mastery: MasteryRecord,
        rating: ReviewRating | str,
    ) -> MasteryRecord:
        from ....features.learning.training.fsrs_scheduler import (
            FSRSTrainerCardScheduler,
            TrainingRating,
        )

        normalized_rating = self._normalize_rating(rating)
        now = utc_now()
        scheduler = FSRSTrainerCardScheduler(deck_id=f"memory:{mastery.concept}")
        card_id = f"concept:{mastery.concept}"
        state = scheduler.create_card(card_id, mastery.concept)
        state.stability = mastery.fsrs_stability
        state.difficulty = mastery.fsrs_difficulty or scheduler.DEFAULT_EASE_FACTOR
        state.state = mastery.fsrs_state or "new"
        state.step = max(0, int(mastery.fsrs_step or 0))
        state.reps = mastery.fsrs_reps
        state.lapses = mastery.fsrs_lapses
        state.interval = max(0, int(mastery.fsrs_interval or 0))
        state.due = mastery.fsrs_due or mastery.next_review_at or now
        state.next_due_at = state.due
        # Records written before fsrs_last_review_at existed still have the
        # write time of their last FSRS review; using it is exact enough to
        # resume, while a non-FSRS record has no review evidence and stays new.
        state.last_reviewed_at = (
            mastery.fsrs_last_review_at
            or (mastery.updated_at if mastery.review_source == "fsrs" else None)
        )
        result = scheduler.process_review(
            card_id,
            getattr(TrainingRating, normalized_rating.name),
        )
        # A recall rating schedules memory. It does not award capability:
        # score/confidence stay with the evidence projection so one flash
        # answer cannot silently raise the learner's mastery number.
        return MasteryRecord(
            concept=mastery.concept,
            score=mastery.score,
            confidence=mastery.confidence,
            state=result.new_state,
            retrievability=result.retrievability,
            due_date=result.next_due,
            updated_at=now,
            next_review_at=result.next_due,
            review_source="fsrs",
            fsrs_stability=result.new_stability,
            fsrs_difficulty=result.new_difficulty,
            fsrs_reps=result.reps,
            fsrs_lapses=result.lapses,
            fsrs_state=result.new_state,
            fsrs_step=result.step,
            fsrs_last_review_at=result.last_reviewed_at,
            fsrs_due=result.next_due,
            fsrs_interval=result.new_interval,
        )

    def derive_due_reviews(
        self,
        *,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> list[ReviewQueueItem]:
        state = SimpleNamespace()
        self._due_context(state, plan, lane_snapshot, weakness_records)
        self._due_from_weaknesses(state, plan, lane_snapshot, weakness_records)
        self._due_from_mastery(state, plan, lane_snapshot, weakness_records)
        self._due_from_card_fsrs(state, plan, lane_snapshot, weakness_records)
        self._due_from_pending_concepts(state, plan, lane_snapshot, weakness_records)
        self._due_from_reflection(state, plan, lane_snapshot, weakness_records)
        self._due_from_active_thread(state, plan, lane_snapshot, weakness_records)
        self._due_from_plan_stage(state, plan, lane_snapshot, weakness_records)
        return self._due_finalize(state, plan, lane_snapshot, weakness_records)

    def _due_context(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        now = utc_now()
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        review_cadence = str(workspace.get("review_cadence") or "").strip() or "steady"
        reminder_mode = str(workspace.get("review_reminder_mode") or "").strip() or "due"
        horizon_days = self._review_horizon_days(review_cadence, reminder_mode)
        language_context = self._language_context(
            lane_snapshot,
            self._workspace_value(lane_snapshot, "summary"),
            self._workspace_value(lane_snapshot, "focus_area"),
        )
        mastery_map = {item.concept.strip(): item.score for item in lane_snapshot.mastery if item.concept.strip()}
        active_thread = workspace.get("active_thread")
        if not isinstance(active_thread, dict):
            active_thread = {}
        active_thread_scenario = str(active_thread.get("scenario") or "").strip()
        active_thread_focus = str(active_thread.get("focus_area") or "").strip()
        active_thread_next_step = str(active_thread.get("next_step") or "").strip()
        active_thread_blocker = str(active_thread.get("blocker") or "").strip()
        active_thread_verified = str(active_thread.get("verified_result") or "").strip()
        latest_focus_area = self._workspace_value(lane_snapshot, "focus_area")
        latest_next_step = self._workspace_value(lane_snapshot, "next_step")
        latest_review_note = str(workspace.get("latest_coach_review_note") or "").strip()
        latest_scenario = self._workspace_value(lane_snapshot, "scenario")
        latest_progress = lane_snapshot.progress[0] if lane_snapshot.progress else None
        active_stage = self._active_stage(plan)
        delay_live_thread_reviews = self._should_delay_live_thread_reviews(
            lane_snapshot=lane_snapshot,
            latest_scenario=latest_scenario,
            latest_review_note=latest_review_note,
            active_thread_focus=active_thread_focus,
            active_thread_next_step=active_thread_next_step,
            active_thread_blocker=active_thread_blocker,
            active_thread_verified=active_thread_verified,
        )
        state.active_stage = active_stage
        state.active_thread_blocker = active_thread_blocker
        state.active_thread_focus = active_thread_focus
        state.active_thread_next_step = active_thread_next_step
        state.active_thread_scenario = active_thread_scenario
        state.active_thread_verified = active_thread_verified
        state.delay_live_thread_reviews = delay_live_thread_reviews
        state.horizon_days = horizon_days
        state.language_context = language_context
        state.latest_focus_area = latest_focus_area
        state.latest_next_step = latest_next_step
        state.latest_progress = latest_progress
        state.latest_review_note = latest_review_note
        state.latest_scenario = latest_scenario
        state.mastery_map = mastery_map
        state.now = now
        state.reminder_mode = reminder_mode
        state.review_cadence = review_cadence
        state.workspace = workspace

    def _due_from_weaknesses(
        self,
        state: Any,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> None:
        active_thread_focus = state.active_thread_focus
        active_thread_next_step = state.active_thread_next_step
        horizon_days = state.horizon_days
        language_context = state.language_context
        latest_focus_area = state.latest_focus_area
        latest_next_step = state.latest_next_step
        latest_review_note = state.latest_review_note
        mastery_map = state.mastery_map
        now = state.now
        reminder_mode = state.reminder_mode
        review_cadence = state.review_cadence
        due_items: list[ReviewQueueItem] = []

        for weakness in weakness_records:
            if weakness.next_review_at and not self._within_horizon(
                weakness.next_review_at,
                now=now,
                horizon_days=horizon_days + (1 if weakness.severity >= 3 else 0),
            ):
                continue
            focus_area = self._choose_focus_area(
                active_thread_focus,
                latest_focus_area,
                weakness.concept,
            )
            linked_context = self._join_context(
                weakness.last_seen_context,
                weakness.latest_example,
                active_thread_next_step,
                latest_next_step,
                latest_review_note,
            )
            task_hint = self._weakness_task_hint(
                weakness=weakness,
                focus_area=focus_area,
                linked_context=linked_context,
                language_context=language_context or weakness.reason or focus_area,
            )
            interval_days = self._interval_days(
                due_at=weakness.next_review_at,
                fallback=self._weakness_interval_days(weakness.severity, weakness.recurrence_count),
                now=now,
            )
            due_items.append(
                self._make_item(
                    concept=weakness.concept,
                    reason=weakness.reason,
                    due_at=weakness.next_review_at,
                    source="weakness",
                    severity=self._severity_label(weakness.severity),
                    reminder_mode=reminder_mode,
                    review_cadence=review_cadence,
                    task_hint=task_hint,
                    focus_area=focus_area,
                    linked_context=linked_context,
                    interval_days=interval_days,
                    mastery_score=mastery_map.get(weakness.concept.strip()),
                    force_surface_mode="due" if active_thread_focus and focus_area == active_thread_focus else None,
                )
            )
        state.due_items = due_items
