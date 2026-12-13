"""PlanRuntimeCoordinator part 2/4: enqueue_waiting_composer_evidence, persist_verify_plan_advance_stamp, _training_handoff_owner_card_id, live_selected_training_card_id, _stamp_live_selected_card_id_on_advance."""

from __future__ import annotations

from typing import Any

from ....core.models import EvidenceItem
from ....core.workspace_plan_chrome import (
    formal_card_is_live_runtime_identity,
)
from ....core.workspace_runtime_checkpoints import (
    build_plan_runtime_recovery,
)
from ....core.workspace_runtime_records import (
    build_waiting_composer_evidence,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    leftover_formal_plan_is_live_for_fill,
    normalize_plan_runtime_recovery,
    stamp_workspace_scope,
)
from .plan_runtime_core import PlanRuntimeCoordinatorCore


class PlanRuntimeCoordinatorEnqueueWaitingComposer(PlanRuntimeCoordinatorCore):

    def enqueue_waiting_composer_evidence(
        self,
        workspace_id: str,
        submitted_text: str,
    ) -> EvidenceItem | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        current = normalize_plan_runtime_recovery(existing)
        payload = build_waiting_composer_evidence(
            runtime=current,
            workspace_id=workspace_id,
            submitted_text=submitted_text,
            pending_count=len(self._memory.evidence_queue(workspace_id).pending),
        )
        if payload is None or current is None:
            return None
        item = self._enqueue_waiting_verify_payload(workspace_id, current, payload)
        if item is None:
            return None
        stamped = build_plan_runtime_recovery(
            plan=None,
            plan_runtime={
                "current_step": current.get("current_step"),
                "current_stage_id": current.get("current_stage_id"),
                "blocked_reason": current.get("blocked_reason"),
                "why_now": current.get("why_now"),
                "verify_method": [payload["summary"]],
                "next_after_current": current.get("next_after_current") or "",
                "next_why_now": current.get("next_why_now") or "",
                "next_blocked_reason": current.get("next_blocked_reason") or "",
                "next_verify_method": list(current.get("next_verify_method") or []),
                "resume_state": "waiting",
            },
            existing=current,
            evidence_binding=item.id,
            request_id=str(current.get("request_id") or item.id),
            workspace_id=workspace_id,
        )
        stamped = stamp_workspace_scope(stamped, workspace_id)
        if stamped is None:
            return item
        structured.update_workspace(**{PLAN_RUNTIME_KEY: stamped})
        self._memory._persist_structured(workspace_id)
        return item

    def persist_verify_plan_advance_stamp(
        self,
        workspace_id: str,
        advance: dict[str, Any],
    ) -> dict[str, Any] | None:
        """Persist explainable verify advance onto live plan_runtime so hydrate can resurface it."""
        payload = dict(advance) if isinstance(advance, dict) else {}
        if not payload:
            return None
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        if not isinstance(existing, dict) or not existing:
            return None
        plan_id = str(payload.get("plan_id") or payload.get("planId") or "").strip()
        existing_plan_id = str(existing.get("plan_id") or existing.get("planId") or "").strip()
        if plan_id and existing_plan_id and plan_id != existing_plan_id:
            return None
        record = dict(existing)
        record["verify_plan_advance"] = {
            "advanced": bool(payload.get("advanced")),
            "what": str(payload.get("what") or "").strip(),
            "why": str(payload.get("why") or "").strip(),
            "next": str(payload.get("next") or "").strip(),
            "plan_id": plan_id or existing_plan_id or None,
        }
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._memory._persist_structured(workspace_id)
        return record["verify_plan_advance"]

    def _training_handoff_owner_card_id(self, workspace_id: str) -> str:
        structured = self._memory._structured_for(workspace_id)
        payload = structured._workspace.get("latest_training_handoff")
        if not isinstance(payload, dict):
            return ""
        owner_id = str(payload.get("card_id") or payload.get("candidate_id") or "").strip()
        if not owner_id:
            return ""
        learning_phase = str(payload.get("learning_phase") or "").strip().lower()
        handoff_status = str(payload.get("status") or "").strip().lower()
        if learning_phase == "return" and handoff_status == "completed":
            return ""
        card = self._memory.get_card(workspace_id, owner_id)
        if card is None:
            return ""
        card_status = str(getattr(card, "status", "") or "").strip().lower()
        if card_status in {"implemented", "completed", "archived", "skipped"}:
            return ""
        return owner_id

    def live_selected_training_card_id(self, workspace_id: str) -> str:
        """Return the live selected training card id, or empty when none is live."""
        structured = self._memory._structured_for(workspace_id)
        workspace = structured._workspace if isinstance(structured._workspace, dict) else {}
        selected = str(workspace.get("selected_card_id") or workspace.get("selectedCardId") or "").strip()
        routing_selected = ""
        if structured._active_training_card_routing is not None:
            routing_selected = str(structured._active_training_card_routing.selected_card_id or "").strip()
        candidate = selected or routing_selected
        handoff_owner = self._training_handoff_owner_card_id(workspace_id)
        if not candidate:
            return handoff_owner
        card = self._memory.get_card(workspace_id, candidate)
        if card is None:
            return handoff_owner
        if str(getattr(card, "status", "") or "").strip().lower() in {"skipped", "archived"}:
            return ""
        leftover_plan, leftover_runtime, _leftover_task = self._memory._leftover_persist_context(workspace_id)
        if leftover_runtime:
            carried = str(
                leftover_runtime.get("selected_card_id") or leftover_runtime.get("selectedCardId") or ""
            ).strip()
            if not carried and leftover_formal_plan_is_live_for_fill(
                plan=leftover_plan,
                runtime=leftover_runtime,
                existing=leftover_runtime,
            ):
                carried = candidate
            if not formal_card_is_live_runtime_identity(
                card=card,
                card_id=candidate,
                selected_card_id=carried,
            ):
                return handoff_owner if handoff_owner == candidate else ""
            return candidate
        return candidate

    def _stamp_live_selected_card_id_on_advance(
        self,
        workspace_id: str,
        record: dict[str, Any],
        *,
        live_id: str | None = None,
    ) -> dict[str, Any]:
        """Fail-closed: stamp only live selected_card_id; never leftover title invent."""
        resolved = live_id if live_id is not None else self.live_selected_training_card_id(workspace_id)
        return {**record, "selected_card_id": (resolved or None)}
