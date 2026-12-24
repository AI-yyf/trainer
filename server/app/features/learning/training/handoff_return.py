"""HandoffReturnCoordinator part 3/3: _return_training_handoff_body, return_training_handoff, rebind_training_handoff."""

from __future__ import annotations

import logging
from typing import Any
from uuid import uuid4

from ....core.workspace_plan_chrome import workspace_language
from ....core.workspace_scope_runtime import PLAN_RUNTIME_KEY, stamp_workspace_scope
from .assistance import merge_assistance_level
from .handoff import (
    EvidenceRecord,
    HandoffStatus,
    TrainingHandoffGenerator,
    TrainingPhase,
)
from .handoff_return_payloads import _PHASE_RANK
from .handoff_return_payloads import (
    _build_handoff_and_next_hop_payloads as _build_handoff_and_next_hop_payloads,
)
from .handoff_return_persist_training_handoff import HandoffReturnCoordinatorPersistTrainingHandoff

logger = logging.getLogger(__name__)


class HandoffReturnCoordinator(HandoffReturnCoordinatorPersistTrainingHandoff):

    def _return_training_handoff_body(
        self,
        *,
        workspace_id: str,
        card_id: str,
        handoff_id: str = "",
    ) -> dict[str, Any]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured, card, generator, handoff = self._current_training_handoff(
            resolved_workspace_id, card_id, handoff_id,
        )
        if handoff.verification_state == "self_reported":
            if handoff.phase is not TrainingPhase.REFLECT:
                raise ValueError("Return requires a recorded reflection before completion.")
            returned = generator.return_handoff(handoff.handoff_id, handoff=handoff)
            if returned is None:
                raise LookupError("Training handoff not found.")
            self._memory._training_handoff_records[returned.handoff_id] = returned
            return self._persist_training_handoff_progress(
                workspace_id=resolved_workspace_id,
                structured=structured,
                card=card,
                handoff=returned,
                return_evidence_persisted=True,
            )
        verified_summary, verification_source = self._verified_training_handoff_evidence(handoff)
        handoff_assistance = "independent"
        attempt_store = getattr(self._memory, "_attempt_store", None)
        if attempt_store is not None and callable(getattr(attempt_store, "latest_active_attempt", None)):
            active_attempt = attempt_store.latest_active_attempt(resolved_workspace_id, card.card_id)
            if isinstance(active_attempt, dict) and active_attempt.get("assistance_level"):
                handoff_assistance = merge_assistance_level(
                    handoff_assistance, str(active_attempt["assistance_level"])
                )
        for rec in handoff.evidence:
            rec_level = getattr(rec, "assistance_level", None)
            if rec_level:
                handoff_assistance = merge_assistance_level(handoff_assistance, rec_level)
        already_returned = (
            handoff.phase is TrainingPhase.RETURN and handoff.status is HandoffStatus.COMPLETED
        )
        if already_returned:
            existing = self._training_return_evidence_for_card(resolved_workspace_id, card.card_id)
            if existing is None or not existing.verified:
                try:
                    self._enqueue_training_return_evidence(
                        workspace_id=resolved_workspace_id,
                        card=card,
                        summary=verified_summary,
                        verification_source=verification_source,
                        assistance_level=handoff_assistance,
                    )
                except Exception as exc:
                    logger.warning(
                        "Failed to record card progress for %s, falling back to handoff progress: %s",
                        resolved_workspace_id,
                        exc,
                    )
                    return self._persist_training_handoff_progress(
                        workspace_id=resolved_workspace_id,
                        structured=structured,
                        card=card,
                        handoff=handoff,
                        return_evidence_persisted=False,
                    )
            credited = self._credit_returned_training_card(resolved_workspace_id, card)
            return self._persist_training_handoff_progress(
                workspace_id=resolved_workspace_id,
                structured=structured,
                card=credited,
                handoff=handoff,
                return_evidence_persisted=True,
            )
        if handoff.phase is not TrainingPhase.REFLECT:
            raise ValueError("Return requires Learn, Try, trusted Verify, and Reflect in that order.")
        try:
            self._enqueue_training_return_evidence(
                workspace_id=resolved_workspace_id,
                card=card,
                summary=verified_summary,
                verification_source=verification_source,
                assistance_level=handoff_assistance,
            )
        except Exception as exc:
            logger.warning(
                "Failed to record outcome progress for %s, falling back to handoff progress: %s",
                resolved_workspace_id,
                exc,
            )
            return self._persist_training_handoff_progress(
                workspace_id=resolved_workspace_id,
                structured=structured,
                card=card,
                handoff=handoff,
                return_evidence_persisted=False,
            )
        returned = generator.return_handoff(handoff.handoff_id, handoff=handoff)
        if returned is None:
            raise LookupError("Training handoff not found.")
        credited = self._credit_returned_training_card(resolved_workspace_id, card)
        return self._persist_training_handoff_progress(
            workspace_id=resolved_workspace_id,
            structured=structured,
            card=credited,
            handoff=returned,
            return_evidence_persisted=True,
        )

    def return_training_handoff(
        self,
        *,
        workspace_id: str,
        card_id: str,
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
            command_id="trainer.training.return",
            card_id=card_id,
            handoff_id=handoff_id,
            idempotency_key=idempotency_key,
            revision=revision,
            timeout_ms=timeout_ms,
            cancel=cancel,
            learning_phase="return",
            work=lambda: self._return_training_handoff_body(
                workspace_id=workspace_id,
                card_id=card_id,
                handoff_id=handoff_id,
            ),
        )

    def rebind_training_handoff(self, workspace_id: str, card_id: str) -> dict[str, Any]:
        """Rebind the current training handoff to an existing card."""
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        card = self._memory.get_card(resolved_workspace_id, card_id)
        if card is None:
            raise LookupError("Training card not found.")
        if str(getattr(card, "status", "") or "").strip().lower() in {"implemented", "completed"}:
            raise ValueError("This training card is already finished; there is no handoff to rebind.")

        generator = self._memory._training_handoff_generator(resolved_workspace_id)
        payload = structured._workspace.get("latest_training_handoff")
        current = generator.hydrate_handoff(payload) if isinstance(payload, dict) else None
        own_records = [
            item
            for item in self._memory._training_handoff_records.values()
            if item.card_id == card.card_id and item.status is not HandoffStatus.COMPLETED
        ]
        if current is not None and current.card_id == card.card_id:
            handoff = current
        elif own_records:
            handoff = max(
                own_records,
                key=lambda item: (_PHASE_RANK.get(item.phase, 0), item.handoff_id),
            )
        else:
            handoff = generator.build_handoff_record(
                card, {}, response_language=workspace_language(structured._workspace),
            )
            own_evidence = [
                item
                for item in structured._evidence_items.values()
                if item.source_card_id == card.card_id and str(getattr(item, "summary", "") or "").strip()
            ]
            trusted = [item for item in own_evidence if item.verified]
            self_reported = [
                item for item in own_evidence
                if not item.verified and item.verification_source == "self_reported"
            ]
            supporting = trusted or self_reported
            if supporting:
                now = self._memory._now()
                for item in supporting[-3:]:
                    handoff.evidence.append(
                        EvidenceRecord(
                            id=f"ev-{card.card_id}-{uuid4().hex[:10]}",
                            card_id=card.card_id,
                            concept=handoff.handoff_content.concept_practiced,
                            content=item.summary,
                            source=str(item.source or "learner_return"),
                            created_at=now,
                            verified=bool(item.verified),
                            verification_source=str(item.verification_source or ""),
                            assistance_level=str(getattr(item, "assistance_level", "") or "unknown"),
                        )
                    )
                generator._advance_phase(
                    handoff, TrainingPhase.TRY,
                    detail="Rebind restored this card's own recorded attempt.", recorded_at=now,
                )
                generator._advance_phase(
                    handoff, TrainingPhase.VERIFY,
                    detail="Rebind restored this card's own evidence.", recorded_at=now,
                )
                generator._sync_handoff_verification_state(
                    handoff, "verified" if trusted else "self_reported",
                )
        handoff_payload = TrainingHandoffGenerator._handoff_payload(handoff)
        self._memory._authoritative_training_handoffs[(resolved_workspace_id, card.card_id)] = handoff
        self._memory._training_handoff_records[handoff.handoff_id] = handoff
        workspace_patch: dict[str, Any] = {
            "latest_training_handoff": stamp_workspace_scope(handoff_payload, resolved_workspace_id),
            "selected_card_id": card.card_id,
            "selected_card_status": card.status,
        }
        existing_runtime = structured._workspace.get(PLAN_RUNTIME_KEY)
        if not isinstance(existing_runtime, dict):
            existing_runtime = structured._workspace.get("latestPlanRuntime")
        if isinstance(existing_runtime, dict):
            runtime_record = dict(existing_runtime)
            runtime_record["selected_card_id"] = card.card_id
            scoped_runtime = stamp_workspace_scope(runtime_record, resolved_workspace_id)
            if scoped_runtime is not None:
                workspace_patch[PLAN_RUNTIME_KEY] = scoped_runtime
        structured.update_workspace(**workspace_patch)
        self._memory._persist_structured(resolved_workspace_id)
        return {"handoff": handoff_payload, "card": card.model_dump()}
