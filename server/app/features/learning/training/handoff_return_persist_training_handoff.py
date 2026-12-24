"""HandoffReturnCoordinator part 2/3: _current_training_handoff, _persist_training_handoff_progress, _record_training_handoff_reflection_body, record_training_handoff_reflection."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ....core.event_ledger import EVENT_PRACTICE_SUBMISSION_RECORDED
from ....core.models import TrainingCardCandidateSnapshot
from .card_lifecycle import _record_persisted_card_activity, _record_training_event
from .handoff import (
    HandoffStatus,
    ProjectHandoff,
    TrainingHandoffGenerator,
    TrainingPhase,
)
from .handoff_return_core import HandoffReturnCoordinatorCore
from .handoff_return_payloads import _build_handoff_and_next_hop_payloads

if TYPE_CHECKING:
    from ....features.learning.memory.structured_memory_service import StructuredMemoryService


class HandoffReturnCoordinatorPersistTrainingHandoff(HandoffReturnCoordinatorCore):

    def _current_training_handoff(
        self,
        workspace_id: str,
        card_id: str,
        handoff_id: str = "",
    ) -> tuple[StructuredMemoryService, TrainingCardCandidateSnapshot, TrainingHandoffGenerator, ProjectHandoff]:
        structured = self._memory._structured_for(workspace_id)
        card = self._memory.get_card(workspace_id, card_id)
        if card is None:
            raise LookupError("Training card not found.")
        authoritative = getattr(self._memory, "_authoritative_training_handoffs", {}).get(
            (workspace_id, card.card_id)
        )
        live_payload = structured._workspace.get("latest_training_handoff")
        live_card_id = (
            str(
                (live_payload or {}).get("card_id")
                or (live_payload or {}).get("candidate_id")
                or (live_payload or {}).get("target_id")
                or ""
            ).strip()
            if isinstance(live_payload, dict)
            else ""
        )
        if (
            authoritative is not None
            and authoritative.card_id == card.card_id
            and live_card_id == card.card_id
        ):
            generator = self._memory._training_handoff_generator(workspace_id)
            generator._handoff_cache[authoritative.handoff_id] = authoritative
            return structured, card, generator, authoritative
        if not isinstance(live_payload, dict):
            raise LookupError("No training handoff is available for this card.")
        generator = self._memory._training_handoff_generator(workspace_id)
        handoff = generator.hydrate_handoff(live_payload)
        if handoff is None or not handoff.handoff_id:
            raise ValueError("The current training handoff is invalid.")
        if handoff.card_id != card.card_id:
            raise ValueError("The current training handoff belongs to a different card.")
        requested_handoff_id = handoff_id.strip()
        if requested_handoff_id and requested_handoff_id != handoff.handoff_id:
            raise ValueError("The requested training handoff is no longer current.")
        return structured, card, generator, handoff

    def _persist_training_handoff_progress(
        self,
        *,
        workspace_id: str,
        structured: StructuredMemoryService,
        card: TrainingCardCandidateSnapshot,
        handoff: ProjectHandoff,
        return_evidence_persisted: bool | None = None,
    ) -> dict[str, Any]:
        verified_summary, verification_source = self._verified_training_handoff_evidence(handoff)
        queued_return = self._training_return_evidence_for_card(workspace_id, card.card_id)
        evidence_persisted = (
            return_evidence_persisted
            if return_evidence_persisted is not None
            else bool(queued_return is not None and queued_return.verified)
        )
        evidence_failed = return_evidence_persisted is False or (
            handoff.phase is TrainingPhase.RETURN
            and handoff.status is HandoffStatus.COMPLETED
            and not evidence_persisted
        )
        self_reported = handoff.verification_state == "self_reported"
        returned = (
            handoff.phase is TrainingPhase.RETURN
            and handoff.status is HandoffStatus.COMPLETED
            and (evidence_persisted or self_reported)
        )
        return_mode = "result" if returned else "return_required"
        next_hop_status = (
            "continued_in_chat"
            if returned
            else "evidence_unverified"
            if evidence_failed
            else "return_required"
        )
        continue_in = "chat" if returned else "training"
        accepted_into = "coach" if returned else "training"
        handoff_status = (
            "self_reported"
            if self_reported and returned
            else "verified" if returned else "unverified" if evidence_failed else "ready_to_return"
        )
        default_next = (
            "Return to Coach with the self-reported result; it is not host-verified."
            if self_reported and returned
            else "Return to Coach with the verified result, then route the next card."
            if returned
            else "Retry Return so the verified result is persisted as plan evidence."
            if evidence_failed
            else "Complete Return to persist the verified result and credit this card."
        )
        fallback_action = (
            "Ask Coach for the next training card."
            if returned
            else "Retry Return. The last evidence write did not persist."
            if evidence_failed
            else "Complete Return when the recorded reflection is accurate."
        )
        why_now = (
            "This card returned a self-reported result; it is not host-verified."
            if self_reported and returned
            else "This card completed Learn, Try, Verify, Reflect, and Return with trusted evidence."
            if returned
            else "Return evidence was not persisted, so this card is not credited."
            if evidence_failed
            else "The reflection is recorded. Complete Return to persist the verified result."
        )
        card = self._memory._cards._apply_card_learning_phase(workspace_id, card, handoff.phase.value)
        live_card_title = self._memory._live_training_persist_chrome(
            workspace_id,
            card_title=card.title,
        )["selected_card_title"]
        handoff_payload = TrainingHandoffGenerator._handoff_payload(handoff)
        latest = structured._workspace.get("latest_training_verification")
        if isinstance(latest, dict) and latest.get("card_id") == card.card_id:
            handoff_payload["verification_artifact"] = latest.get("verification_artifact")
        now_iso = self._memory._now().isoformat()
        source_chain = ["training", verification_source, "training_handoff"]
        next_after = card.next_after_completion or default_next
        handoff_state, next_hop = _build_handoff_and_next_hop_payloads(
            card_id=card.card_id,
            card_type=card.card_type,
            card_title=live_card_title,
            scenario_pack=card.scenario_pack,
            handoff=handoff,
            handoff_payload=handoff_payload,
            continue_in=continue_in,
            accepted_into=accepted_into,
            handoff_status=handoff_status,
            next_hop_status=next_hop_status,
            summary=verified_summary,
            why_now=why_now,
            blocked_by="",
            verification_steps=[] if returned else ["Complete Return after reviewing the reflection."],
            success_signal="" if self_reported else verified_summary if returned else "",
            return_with=verified_summary,
            next_after_completion=next_after,
            fallback_action=fallback_action,
            return_mode=return_mode,
            return_summary=verified_summary,
            judged_at=now_iso,
            source_chain=source_chain,
        )
        workspace_update = structured.update_workspace(
            workspace_id=workspace_id,
            latest_training_submode="practice",
            latest_training_handoff=handoff_state,
            latest_training_next_hop=next_hop,
            latest_learning_focus_area=card.focus_area or card.target_skill,
            latest_learning_followup=next_after,
            latest_learning_verified_result=verified_summary if returned and not self_reported else "",
            latest_learning_blocker="",
            latest_learning_partial_progress=(
                verified_summary if self_reported and returned else "" if returned else handoff.reflection
            ),
            latest_learning_outcome=(
                "self_reported"
                if self_reported and returned
                else "tests_passed" if returned else "unverified" if evidence_failed else "return_required"
            ),
            selected_card_id=card.card_id,
            selected_card_type=card.card_type,
            selected_card_title=live_card_title,
            selected_card_status=card.status,
        )
        _record_training_event(
            structured,
            event_type="training_handoff_returned" if returned else "training_handoff_reflection_recorded",
            created_at=now_iso,
            payload={
                "selected_card_id": card.card_id,
                "candidate_status": card.status,
                "handoff_id": handoff.handoff_id,
                "learning_phase": handoff.phase.value,
                "return_mode": return_mode,
                "source_chain": source_chain,
            },
        )
        self._memory._persist_structured(workspace_id)
        return dict(workspace_update)

    def _record_training_handoff_reflection_body(
        self,
        *,
        workspace_id: str,
        card_id: str,
        reflection: str,
        handoff_id: str = "",
    ) -> dict[str, Any]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured, card, generator, handoff = self._current_training_handoff(
            resolved_workspace_id, card_id, handoff_id,
        )
        generator._handoff_cache[handoff.handoff_id] = handoff
        now = self._memory._now()
        if handoff.verification_state == "self_reported" and handoff.phase is TrainingPhase.TRY:
            generator._advance_phase(
                handoff,
                TrainingPhase.VERIFY,
                detail="Migrated self-reported manual result before reflection.",
                recorded_at=now,
            )
            generator._sync_handoff_verification_state(handoff, "self_reported")
        if handoff.phase is TrainingPhase.REFLECT and handoff.reflection.strip():
            return dict(structured._workspace)
        if handoff.phase is TrainingPhase.RETURN:
            raise ValueError("A completed training handoff cannot be reflected again.")
        reflected = generator.record_reflection(handoff.handoff_id, reflection, handoff=handoff)
        if reflected is None:
            raise LookupError("Training handoff not found.")
        self._memory._training_handoff_records[reflected.handoff_id] = reflected
        self._memory.record_reflection(
            card.card_id,
            reflected.reflection,
            ["Complete Return to persist the verified result."],
            workspace_id=resolved_workspace_id,
        )
        persisted = self._persist_training_handoff_progress(
            workspace_id=resolved_workspace_id,
            structured=structured,
            card=card,
            handoff=reflected,
        )
        _record_persisted_card_activity(
            self._memory,
            resolved_workspace_id,
            card,
            EVENT_PRACTICE_SUBMISSION_RECORDED,
            reflected.handoff_id,
            verification_state=str(reflected.verification_state or ""),
        )
        return persisted

    def record_training_handoff_reflection(
        self,
        *,
        workspace_id: str,
        card_id: str,
        reflection: str,
        handoff_id: str = "",
        request_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
    ) -> dict[str, Any]:
        return self._memory.run_training_reliability(
            workspace_id,
            request_id=request_id,
            command_id="trainer.training.reflect",
            card_id=card_id,
            handoff_id=handoff_id,
            idempotency_key=idempotency_key,
            revision=revision,
            timeout_ms=timeout_ms,
            cancel=cancel,
            learning_phase="reflect",
            work=lambda: self._record_training_handoff_reflection_body(
                workspace_id=workspace_id,
                card_id=card_id,
                reflection=reflection,
                handoff_id=handoff_id,
            ),
        )
