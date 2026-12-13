"""LearningOutcomesCoordinator part 1/7: __init__, _practice_eval_context, _practice_eval_early_return, _practice_eval_manual_pass."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import HTTPException

from ....core.workspace_plan_chrome import (
    workspace_language,
)
from .assistance import (
    merge_assistance_level,
    normalize_assistance_level,
)
from .handoff import (
    EvidenceRecord,
    HandoffStatus,
    TrainingHandoffGenerator,
    TrainingPhase,
)
from .outcomes_pending_verification_markers import _PENDING_VERIFICATION_MARKERS

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService


class LearningOutcomesCoordinatorCore:

    """Hosts practice evaluation persistence, learning outcome recording, and strategy bias."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def _practice_eval_context(
        self,
        state: Any,
        evaluation_started_at: str,
        workspace_id: str | None,
        card_id: str | None,
        card_title: str | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None,
        missing_requirements: list[str] | None,
        evidence_source: str,
        verified_by_evaluator: bool,
        manual_verification: bool,
        verification_artifact: dict[str, str] | None,
        assistance_level: str | None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        canonical_assistance = (
            normalize_assistance_level(assistance_level) if assistance_level is not None else "independent"
        )
        cleaned_card_id = (card_id or "").strip()
        attempt_store = getattr(self._memory, "_attempt_store", None)
        if attempt_store is not None and cleaned_card_id:
            active_attempt = attempt_store.find_active_attempt(resolved_workspace_id, cleaned_card_id)
            if active_attempt is not None:
                canonical_assistance = merge_assistance_level(
                    active_attempt.get("assistance_level"),
                    canonical_assistance,
                )
        structured = self._memory._structured_for(resolved_workspace_id)
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_focus = focus_area.strip() or "practice verification"
        normalized_failed_checks = [item.strip() for item in (failed_checks or []) if item and item.strip()]
        normalized_missing = [item.strip() for item in (missing_requirements or []) if item and item.strip()]
        cleaned_evidence_source = evidence_source.strip() or "ide_current_file"

        if not cleaned_card_id:
            raise ValueError("A training card is required for practice verification.")
        card = self._memory.get_card(resolved_workspace_id, cleaned_card_id)
        if card is None:
            raise ValueError(f"Training card {cleaned_card_id!r} not found")
        if card.review_state != "saved" or card.status == "archived":
            raise HTTPException(status_code=409, detail="Select an available card from your library.")
        if card.reviewed_at and card.status == "candidate":
            raise HTTPException(status_code=409, detail="Open this card for practice before verifying.")

        selection_moved_at = str(structured._workspace.get("selected_card_updated_at") or "")
        historical_result = bool(
            selection_moved_at and evaluation_started_at and selection_moved_at > evaluation_started_at
        )

        recovered_handoff = None
        live_open_handoff = None
        previous_handoff = structured._workspace.get("latest_training_handoff")
        if isinstance(previous_handoff, dict):
            candidate_handoff = TrainingHandoffGenerator._handoff_from_payload(previous_handoff)
            if candidate_handoff is not None and candidate_handoff.card_id == card.card_id:
                if (
                    candidate_handoff.phase is TrainingPhase.RETURN
                    and candidate_handoff.status is HandoffStatus.COMPLETED
                    and candidate_handoff.verification_state == "verified"
                    and candidate_handoff.reflection.strip()
                ):
                    recovered_handoff = candidate_handoff
                else:
                    live_open_handoff = candidate_handoff

        handoff_generator = self._memory._training_handoff_generator(resolved_workspace_id)
        state.canonical_assistance = canonical_assistance
        state.card = card
        state.cleaned_card_id = cleaned_card_id
        state.cleaned_evidence_source = cleaned_evidence_source
        state.cleaned_focus = cleaned_focus
        state.cleaned_next_step = cleaned_next_step
        state.cleaned_summary = cleaned_summary
        state.handoff_generator = handoff_generator
        state.historical_result = historical_result
        state.live_open_handoff = live_open_handoff
        state.normalized_failed_checks = normalized_failed_checks
        state.normalized_missing = normalized_missing
        state.recovered_handoff = recovered_handoff
        state.resolved_workspace_id = resolved_workspace_id
        state.structured = structured

    def _practice_eval_early_return(
        self,
        state: Any,
        evaluation_started_at: str,
        workspace_id: str | None,
        card_id: str | None,
        card_title: str | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None,
        missing_requirements: list[str] | None,
        evidence_source: str,
        verified_by_evaluator: bool,
        manual_verification: bool,
        verification_artifact: dict[str, str] | None,
        assistance_level: str | None,
    ) -> dict[str, Any] | None:
        recovered_handoff = state.recovered_handoff
        structured = state.structured
        if recovered_handoff is not None and passed and not verified_by_evaluator:
            return dict(structured._workspace)

    def _practice_eval_manual_pass(
        self,
        state: Any,
        evaluation_started_at: str,
        workspace_id: str | None,
        card_id: str | None,
        card_title: str | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None,
        missing_requirements: list[str] | None,
        evidence_source: str,
        verified_by_evaluator: bool,
        manual_verification: bool,
        verification_artifact: dict[str, str] | None,
        assistance_level: str | None,
    ) -> None:
        canonical_assistance = state.canonical_assistance
        card = state.card
        cleaned_evidence_source = state.cleaned_evidence_source
        cleaned_next_step = state.cleaned_next_step
        cleaned_summary = state.cleaned_summary
        handoff_generator = state.handoff_generator
        live_open_handoff = state.live_open_handoff
        recovered_handoff = state.recovered_handoff
        resolved_workspace_id = state.resolved_workspace_id
        structured = state.structured
        if recovered_handoff is not None and passed:
            handoff_record = recovered_handoff
        elif live_open_handoff is not None and passed and verified_by_evaluator:
            handoff_generator._handoff_cache[live_open_handoff.handoff_id] = live_open_handoff
            advanced = live_open_handoff
            if advanced.phase is TrainingPhase.LEARN:
                advanced = (
                    handoff_generator.record_try(
                        advanced.handoff_id,
                        [cleaned_summary or "practice attempt submitted"],
                        source=cleaned_evidence_source,
                    )
                    or advanced
                )
            handoff_record = (
                handoff_generator.record_verification(
                    advanced.handoff_id,
                    [cleaned_summary] if cleaned_summary else [],
                    evidence_source=cleaned_evidence_source,
                    verified_by_evaluator=True,
                )
                or advanced
            )
            structured._workspace["latest_training_handoff"] = TrainingHandoffGenerator._handoff_payload(
                handoff_record
            )
            self._memory._persist_structured(resolved_workspace_id)
        else:
            handoff_record = handoff_generator.build_handoff_record(
                card,
                {
                    "correct": passed,
                    "evidence": [cleaned_summary] if passed and cleaned_summary else [],
                    "evidence_source": cleaned_evidence_source,
                    "verified_by_evaluator": verified_by_evaluator,
                },
                response_language=workspace_language(structured._workspace),
            )

        summary_next_step_text = " ".join([cleaned_summary, cleaned_next_step]).lower()
        if not passed and not verified_by_evaluator and any(m in summary_next_step_text for m in _PENDING_VERIFICATION_MARKERS):
            handoff_generator._sync_handoff_verification_state(handoff_record, "verification_required")
        now = self._memory._now()
        manual_pass = bool(manual_verification and passed and not verified_by_evaluator)
        if manual_pass:
            if handoff_record.phase is TrainingPhase.LEARN:
                handoff_generator._advance_phase(
                    handoff_record, TrainingPhase.TRY,
                    detail="Self-reported manual attempt recorded.", recorded_at=now,
                )
            if handoff_record.phase is TrainingPhase.TRY:
                handoff_generator._advance_phase(
                    handoff_record, TrainingPhase.VERIFY,
                    detail="Self-reported manual result recorded; reflection required.", recorded_at=now,
                )
            handoff_generator._sync_handoff_verification_state(handoff_record, "self_reported")
            if cleaned_summary and not any(
                record.content.strip() == cleaned_summary and not record.verified
                for record in handoff_record.evidence
            ):
                handoff_record.evidence.append(
                    EvidenceRecord(
                        id=f"ev-{handoff_record.card_id}-{uuid4().hex[:10]}",
                        card_id=handoff_record.card_id,
                        concept=handoff_record.handoff_content.concept_practiced,
                        content=cleaned_summary,
                        source="learner_return",
                        created_at=now,
                        verified=False,
                        verification_source="self_reported",
                        assistance_level=canonical_assistance,
                    )
                )
        state.handoff_record = handoff_record
        state.manual_pass = manual_pass
