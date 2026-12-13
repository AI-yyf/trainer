"""Structured memory lane: profile, mastery, weakness, reflection and session writes."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from ....core.models import (
    ActiveCardSelectionResult,
    EvidenceItem,
    FlashcardAttempt,
    FlashDeckSnapshot,
    ReviewQueueAction,
    TeachingKnowledgeAsset,
    TrainingCardCandidateSnapshot,
)
from .models import (
    DecisionRecord,
    LearningOutcomeRecord,
    MasteryRecord,
    PreferenceRecord,
    ProgressRecord,
    ReflectionRecord,
    SessionSummary,
    TeachingSignalRecord,
    TeachingStrategyEffectivenessRecord,
    UserFeedbackRecord,
    WeaknessRecord,
    utc_now,
)
from .snapshot_derivation import (
    _normalize_text_items,
)


class StructuredMemoryRecords:

    def __init__(self) -> None:
        self._profile: dict[str, Any] = {}
        self._workspace: dict[str, Any] = {}
        self._mastery: dict[str, MasteryRecord] = {}
        self._dependency_mastery: dict[str, dict[str, Any]] = {}
        self._weaknesses: dict[str, WeaknessRecord] = {}
        self._reflections: list[ReflectionRecord] = []
        self._preferences: dict[str, PreferenceRecord] = {}
        self._decisions: dict[str, DecisionRecord] = {}
        self._progress: dict[str, ProgressRecord] = {}
        self._teaching_signals: dict[str, TeachingSignalRecord] = {}
        self._user_feedback: list[UserFeedbackRecord] = []
        self._learning_outcomes: dict[str, LearningOutcomeRecord] = {}
        self._teaching_strategy_effectiveness: dict[str, TeachingStrategyEffectivenessRecord] = {}
        self._teaching_assets: dict[str, TeachingKnowledgeAsset] = {}
        self._sessions: dict[str, SessionSummary] = {}
        self._training_cards: dict[str, TrainingCardCandidateSnapshot] = {}
        self._card_ledger: list[dict[str, Any]] = []
        self._active_training_card_routing: ActiveCardSelectionResult | None = None
        self._evidence_items: dict[str, EvidenceItem] = {}
        self._flash_deck: FlashDeckSnapshot | None = None
        self._recent_flash_attempts: list[FlashcardAttempt] = []
        self._review_queue_actions: list[ReviewQueueAction] = []
        self._training_event_ledger: list[dict[str, Any]] = []

    def update_profile(self, **profile: Any) -> dict[str, Any]:
        self._profile.update({key: value for key, value in profile.items() if value is not None})
        return dict(self._profile)

    def schedule_mastery_review(
        self,
        concept: str,
        *,
        next_review_at: datetime,
        due_date: datetime | None = None,
        fsrs_state: str | None = None,
        stability: float | None = None,
        difficulty: float | None = None,
        reps: int | None = None,
        lapses: int | None = None,
        step: int | None = None,
        last_reviewed_at: datetime | None = None,
        interval: int | None = None,
        retrievability: float | None = None,
    ) -> MasteryRecord | None:
        """Attach a scheduler's next due date to a mastery record.

        Memory retention (FSRS) and capability evidence stay separate: when no
        mastery record exists yet, initializes an unmastered ``score=0.0``
        record so FSRS schedules are never silently dropped without claiming
        independent mastery.
        """
        cleaned = str(concept or "").strip()
        if not cleaned:
            return None
        current = self._mastery.get(cleaned)
        if current is None:
            current = MasteryRecord(
                concept=cleaned,
                score=0.0,
                confidence=0.0,
                review_source="fsrs",
            )
            self._mastery[cleaned] = current
        current.next_review_at = next_review_at
        current.due_date = due_date or next_review_at
        current.review_source = "fsrs"
        if fsrs_state:
            current.fsrs_state = fsrs_state
        if stability is not None:
            current.fsrs_stability = stability
        if difficulty is not None:
            current.fsrs_difficulty = difficulty
        if reps is not None:
            current.fsrs_reps = reps
        if lapses is not None:
            current.fsrs_lapses = lapses
        if step is not None:
            current.fsrs_step = max(0, step)
        if last_reviewed_at is not None:
            current.fsrs_last_review_at = last_reviewed_at
        if interval is not None:
            current.fsrs_interval = max(0, interval)
        if retrievability is not None:
            current.retrievability = max(0.0, min(1.0, retrievability))
        current.fsrs_due = next_review_at
        current.updated_at = utc_now()
        return current

    def update_workspace(self, **workspace: Any) -> dict[str, Any]:
        self._workspace.update({key: value for key, value in workspace.items() if value is not None})
        return dict(self._workspace)

    def update_mastery(
        self,
        concept: str,
        *,
        delta: float,
        confidence: float = 0.5,
        review_after_days: int = 3,
    ) -> MasteryRecord:
        current = self._mastery.get(concept, MasteryRecord(concept=concept, score=0.0, confidence=confidence))
        now = utc_now()
        fsrs_owns_schedule = (
            current.review_source == "fsrs" and current.next_review_at is not None
        )
        next_review_at = (
            current.next_review_at
            if fsrs_owns_schedule
            else now + timedelta(days=review_after_days)
        )
        updated = MasteryRecord(
            concept=concept,
            score=min(max(current.score + delta, 0.0), 1.0),
            confidence=confidence,
            state=current.state,
            retrievability=current.retrievability,
            due_date=current.due_date if fsrs_owns_schedule else next_review_at,
            updated_at=now,
            next_review_at=next_review_at,
            review_source=current.review_source if fsrs_owns_schedule else "heuristic",
            fsrs_stability=current.fsrs_stability,
            fsrs_difficulty=current.fsrs_difficulty,
            fsrs_reps=current.fsrs_reps,
            fsrs_lapses=current.fsrs_lapses,
            fsrs_state=current.fsrs_state,
            fsrs_step=current.fsrs_step,
            fsrs_last_review_at=current.fsrs_last_review_at,
            fsrs_due=current.fsrs_due,
            fsrs_interval=current.fsrs_interval,
        )
        self._mastery[concept] = updated
        return updated

    def upsert_dependency_mastery(
        self,
        dependency_key: str,
        *,
        dependency_name: str = "",
        apis: list[str] | None = None,
        use_cases: list[str] | None = None,
        scenarios: list[str] | None = None,
        weakest_points: list[str] | None = None,
        evidence: list[str] | None = None,
        mastery_stage: str = "understood",
        mastery_stage_progress: list[str] | None = None,
        latest_transfer_blocked_reason: str = "",
        latest_transfer_evidence_id: str = "",
        latest_transfer_evidence_summary: str = "",
        latest_transfer_source_workspace_id: str = "",
        latest_transfer_target_workspace_id: str = "",
        latest_transfer_source_context: str = "",
        latest_transfer_target_context: str = "",
    ) -> dict[str, Any]:
        cleaned_key = dependency_key.strip().lower()
        if not cleaned_key:
            raise ValueError("dependency_key is required")
        current = dict(self._dependency_mastery.get(cleaned_key) or {})
        progress = list(mastery_stage_progress or current.get("mastery_stage_progress") or [])
        if not progress:
            progress = ["understood"]
        if mastery_stage and mastery_stage not in progress:
            progress.append(mastery_stage)
        snapshot = {
            "dependency_key": cleaned_key,
            "dependency_name": dependency_name or current.get("dependency_name") or dependency_key,
            "apis": [item for item in (apis or current.get("apis") or []) if item],
            "use_cases": [item for item in (use_cases or current.get("use_cases") or []) if item],
            "scenarios": [item for item in (scenarios or current.get("scenarios") or []) if item],
            "weakest_points": [item for item in (weakest_points or current.get("weakest_points") or []) if item],
            "evidence": [item for item in (evidence or current.get("evidence") or []) if item],
            "mastery_stage": mastery_stage or current.get("mastery_stage") or "understood",
            "mastery_stage_progress": progress,
            "latest_transfer_blocked_reason": (
                latest_transfer_blocked_reason
                or current.get("latest_transfer_blocked_reason")
                or ""
            ),
            "latest_transfer_evidence_id": latest_transfer_evidence_id or current.get("latest_transfer_evidence_id") or "",
            "latest_transfer_evidence_summary": (
                latest_transfer_evidence_summary
                or current.get("latest_transfer_evidence_summary")
                or ""
            ),
            "latest_transfer_source_workspace_id": (
                latest_transfer_source_workspace_id
                or current.get("latest_transfer_source_workspace_id")
                or ""
            ),
            "latest_transfer_target_workspace_id": (
                latest_transfer_target_workspace_id
                or current.get("latest_transfer_target_workspace_id")
                or ""
            ),
            "latest_transfer_source_context": (
                latest_transfer_source_context
                or current.get("latest_transfer_source_context")
                or ""
            ),
            "latest_transfer_target_context": (
                latest_transfer_target_context
                or current.get("latest_transfer_target_context")
                or ""
            ),
            "updated_at": utc_now().isoformat(),
        }
        self._dependency_mastery[cleaned_key] = snapshot
        return dict(snapshot)

    def record_weakness(
        self,
        concept: str,
        reason: str,
        *,
        severity: int = 1,
        review_after_days: int = 1,
        context: str = "",
    ) -> WeaknessRecord:
        existing = self._weaknesses.get(concept)
        recurrence_count = (existing.recurrence_count + 1) if existing else 1
        weakness = WeaknessRecord(
            concept=concept,
            reason=reason,
            severity=max(severity, existing.severity) if existing else severity,
            recurrence_count=recurrence_count,
            latest_example=reason,
            last_seen_context=context,
            updated_at=utc_now(),
            next_review_at=utc_now() + timedelta(days=review_after_days),
        )
        self._weaknesses[concept] = weakness
        return weakness

    def resolve_weakness(self, concept: str) -> None:
        """Drop a weakness once verified success proves the gap is closed."""
        key = (concept or "").strip()
        if key:
            self._weaknesses.pop(key, None)

    def add_reflection(self, task_id: str, summary: str, action_items: list[str] | None = None) -> ReflectionRecord:
        reflection = ReflectionRecord(task_id=task_id, summary=summary, action_items=list(action_items or []))
        self._reflections.append(reflection)
        self._reflections = self._reflections[-18:]
        return reflection

    def append_session_message(self, session_id: str, message: str, *, max_messages: int = 12) -> SessionSummary:
        summary = self._sessions.setdefault(session_id, SessionSummary(session_id=session_id))
        summary.recent_messages.append(message)
        summary.recent_messages = summary.recent_messages[-max_messages:]
        summary.rolling_summary = "\n".join(summary.recent_messages[-3:])
        summary.updated_at = utc_now()
        return summary

    def add_session_highlight(self, session_id: str, highlight: str, *, max_highlights: int = 6) -> SessionSummary:
        cleaned = highlight.strip()
        summary = self._sessions.setdefault(session_id, SessionSummary(session_id=session_id))
        if not cleaned:
            return summary
        if cleaned in summary.highlights:
            summary.highlights.remove(cleaned)
        summary.highlights.append(cleaned)
        summary.highlights = summary.highlights[-max_highlights:]
        summary.updated_at = utc_now()
        return summary

    def update_session_thread(
        self,
        session_id: str,
        *,
        focus_area: str = "",
        scenario: str = "",
        next_step: str = "",
        blocker: str = "",
        verified_result: str = "",
        teaching_signal: str = "",
        decision: str = "",
        teaching_note: str = "",
        confidence: str = "",
        evidence: list[str] | None = None,
    ) -> SessionSummary:
        summary = self._sessions.setdefault(session_id, SessionSummary(session_id=session_id))
        if focus_area:
            summary.active_focus_area = focus_area
        if scenario:
            summary.last_scenario = scenario
        if next_step:
            summary.latest_next_step = next_step
        if blocker:
            summary.blocker = blocker
        if verified_result:
            summary.verified_result = verified_result
        if teaching_signal:
            summary.teaching_signal = teaching_signal
        if decision:
            summary.decision = decision
        if teaching_note:
            summary.teaching_note = teaching_note
        if confidence:
            summary.confidence = confidence
        if evidence:
            summary.evidence = _normalize_text_items(evidence, limit=4)
        summary.updated_at = utc_now()
        return summary
