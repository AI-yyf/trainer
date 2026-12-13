"""CardLifecycleCoordinator part 5/5: reject_evidence, defer_evidence."""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from ....core.event_ledger import (
    EVENT_EVIDENCE_REJECTED,
)
from ....core.models import (
    EvidenceItem,
)
from .card_lifecycle_adopt_evidence import CardLifecycleCoordinatorAdoptEvidence
from .card_lifecycle_rules import _LEARNING_PHASE_ORDER as _LEARNING_PHASE_ORDER
from .card_lifecycle_rules import _normalize_dependency_key as _normalize_dependency_key
from .card_lifecycle_rules import _record_persisted_card_activity as _record_persisted_card_activity
from .card_lifecycle_rules import _record_training_event as _record_training_event


class CardLifecycleCoordinator(CardLifecycleCoordinatorAdoptEvidence):

    def reject_evidence(self, workspace_id: str, evidence_id: str, reason: str = "") -> EvidenceItem:
        structured = self._memory._structured_for(workspace_id)
        evidence = structured._evidence_items.get(evidence_id)
        if evidence is None or evidence.adopted or evidence.rejected_at:
            raise HTTPException(status_code=404, detail="Evidence item not found.")
        rejected = evidence.model_copy(
            update={"rejected_at": self._memory._now().isoformat(), "rejection_reason": reason}
        )
        structured._evidence_items[evidence_id] = rejected

        def _record_rejected(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_EVIDENCE_REJECTED,
                actor="learner",
                scope="training",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"evidence_id": rejected.id, "reason": reason},
                idempotency_key=f"evidence_rejected:{rejected.id}",
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_rejected if self._memory._event_ledger is not None else None,
        )
        self._memory._plan_runtime._sync_live_evidence_binding(workspace_id)
        return rejected

    def defer_evidence(self, workspace_id: str, evidence_id: str, reason: str = "") -> EvidenceItem:
        structured = self._memory._structured_for(workspace_id)
        evidence = structured._evidence_items.get(evidence_id)
        if evidence is None or evidence.adopted or evidence.rejected_at:
            raise HTTPException(status_code=404, detail="Evidence item not found.")
        deferred = evidence.model_copy(
            update={"deferred_at": self._memory._now().isoformat(), "deferral_reason": reason}
        )
        structured._evidence_items[evidence_id] = deferred
        self._memory._persist_structured(workspace_id)
        self._memory._plan_runtime._sync_live_evidence_binding(workspace_id)
        return deferred
