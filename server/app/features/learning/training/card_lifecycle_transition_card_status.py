"""CardLifecycleCoordinator part 2/5: transition_card_status, persist_active_card_selection."""

from __future__ import annotations

from typing import Any

from ....core.event_ledger import (
    EVENT_ACTIVE_CARD_SELECTED,
    EVENT_CARD_STATUS_TRANSITIONED,
)
from ....core.models import (
    ActiveCardSelectionResult,
    CardStatusTransitionResponse,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    stamp_workspace_scope,
)
from .card_lifecycle_core import CardLifecycleCoordinatorCore
from .card_lifecycle_rules import (
    _ALLOWED_STATUS_TRANSITIONS,
    _record_persisted_card_activity,
    _record_training_event,
)


class CardLifecycleCoordinatorTransitionCardStatus(CardLifecycleCoordinatorCore):

    def transition_card_status(
        self,
        workspace_id: str,
        card_id: str,
        new_status: str,
        reason: str = "",
        *,
        verified_by_evaluator: bool = False,
        archive_from_library: bool = False,
    ) -> CardStatusTransitionResponse:
        structured = self._memory._structured_for(workspace_id)
        now_iso = self._memory._now().isoformat()
        card = self.get_card(workspace_id, card_id)
        if card is None:
            raise ValueError(f"Card {card_id!r} not found")
        if card.review_state != "saved":
            raise ValueError("Save this card to the library before changing its practice status.")
        if (
            new_status == "active"
            and card.status == "active"
            and str(getattr(card, "learning_phase", "") or "").strip().lower() == "learn"
            and reason == "start_step"
        ):
            updated = card.model_copy(update={"learning_phase": "try", "updated_at": now_iso})
            structured._training_cards[card_id] = updated
            event = _record_training_event(
                structured,
                event_type="training_card_started",
                created_at=now_iso,
                payload={
                    "selected_card_id": card_id,
                    "candidate_status": card.status,
                    "learning_phase": "try",
                },
            )
            self._memory._persist_structured(workspace_id)
            _record_persisted_card_activity(
                self._memory,
                workspace_id,
                updated,
                EVENT_CARD_STATUS_TRANSITIONED,
                event["event_id"],
                "started",
            )
            return CardStatusTransitionResponse(card=updated)
        archive = archive_from_library and new_status == "archived" and card.status != "archived"
        if not archive and new_status not in _ALLOWED_STATUS_TRANSITIONS.get(card.status, set()):
            raise ValueError(f"Invalid transition from {card.status} to {new_status}")
        if new_status in {"implemented", "completed"} and not verified_by_evaluator:
            raise ValueError(
                "A training card can only be marked implemented or completed after server-side verification."
            )
        if card.card_type == "practice" and not archive and new_status in {"reviewed", "fed_back", "archived"}:
            has_verified_evidence = any(
                evidence.verified and evidence.source_card_id == card_id
                for evidence in structured._evidence_items.values()
            )
            if not has_verified_evidence:
                raise ValueError(
                    "A practice card needs server-side evidence before it can be reviewed, fed back, or archived."
                )
        update_fields: dict[str, Any] = {
            "status": new_status,
            "learning_phase": self._learning_phase_for_card_status(
                new_status,
                getattr(card, "learning_phase", None),
            ),
            "updated_at": now_iso,
        }
        if card.card_type == "flash" and new_status == "active" and card.status in {"answered", "needs_primer"}:
            update_fields.update(
                {
                    "learner_answer": None,
                    "learner_selected_option_indices": [],
                    "learner_fill_blank_answers": {},
                    "learner_sort_order": [],
                }
            )
        updated = card.model_copy(update=update_fields)
        structured._training_cards[card_id] = updated
        routing = structured._active_training_card_routing
        if routing is not None and routing.selected_card_id == card_id:
            structured._active_training_card_routing = routing.model_copy(
                update={"selected_card": updated, "selected_card_id": updated.card_id}
            )
        ledger_entry = {
            "card_id": card_id,
            "workspace_id": workspace_id,
            "previous_status": card.status,
            "new_status": new_status,
            "reason": reason,
            "transitioned_at": now_iso,
        }
        structured._card_ledger.append(ledger_entry)
        self._memory._card_ledger.append(dict(ledger_entry))
        if new_status in {"skipped", "archived"} and str(structured._workspace.get("selected_card_id") or "").strip() == card_id:
            live_handoff = structured._workspace.get("latest_training_handoff")
            handoff_belongs_to_card = isinstance(live_handoff, dict) and card_id in {
                str(live_handoff.get("card_id") or "").strip(),
                str(live_handoff.get("candidate_id") or "").strip(),
                str(live_handoff.get("target_id") or "").strip(),
            }
            structured.update_workspace(
                selected_card_id="",
                selected_card_status="",
                latest_training_next_hop={},
                live_training_selection={},
                latest_training_handoff={} if handoff_belongs_to_card else None,
            )
            if (
                structured._active_training_card_routing is not None
                and structured._active_training_card_routing.selected_card_id == card_id
            ):
                structured._active_training_card_routing = None
            existing_runtime = structured._workspace.get(PLAN_RUNTIME_KEY)
            if not isinstance(existing_runtime, dict):
                existing_runtime = structured._workspace.get("latestPlanRuntime")
            if isinstance(existing_runtime, dict):
                runtime_record = dict(existing_runtime)
                if str(runtime_record.get("selected_card_id") or "") == card_id:
                    runtime_record["selected_card_id"] = ""
                    scoped = stamp_workspace_scope(runtime_record, workspace_id)
                    if scoped is not None:
                        structured.update_workspace(**{PLAN_RUNTIME_KEY: scoped})
        elif str(structured._workspace.get("selected_card_id") or "").strip() == card_id:
            structured.update_workspace(
                selected_card_status=new_status,
                selected_card_type=updated.card_type,
            )
        event = _record_training_event(
            structured,
            event_type="training_card_status_changed",
            created_at=now_iso,
            payload={
                "candidate_id": card_id,
                "candidate_status": new_status,
                "candidate_status_reason": reason,
            },
        )

        def _record_transition(tx: Any) -> None:
            if new_status in {"active", "completed", "implemented", "skipped", "archived"}:
                _record_persisted_card_activity(
                    self._memory,
                    workspace_id,
                    updated,
                    EVENT_CARD_STATUS_TRANSITIONED,
                    event["event_id"],
                    "started" if new_status == "active" else new_status,
                    transaction=tx,
                )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_transition if self._memory._event_ledger is not None else None,
        )
        return CardStatusTransitionResponse(card=updated, ledger_entry=ledger_entry)

    def persist_active_card_selection(
        self,
        workspace_id: str,
        selection: ActiveCardSelectionResult,
    ) -> ActiveCardSelectionResult:
        structured = self._memory._structured_for(workspace_id)
        now_iso = self._memory._now().isoformat()
        selected_card = selection.selected_card
        selected_card_scenario_pack = (getattr(selected_card, "scenario_pack", "") or "").strip()
        if selected_card is not None:
            existing = self.get_card(workspace_id, selected_card.card_id)
            if (existing or selected_card).review_state != "saved":
                raise ValueError("Save this card to the library before starting practice.")
            if existing is None:
                existing = self.upsert_card(workspace_id, selected_card)
            target_status = (
                "needs_primer"
                if (selected_card.status == "needs_primer" or existing.status == "needs_primer")
                else "active"
            )
            if existing.status != target_status:
                selected_card = self.transition_card_status(
                    workspace_id,
                    existing.card_id,
                    target_status,
                    reason="Persist active training card selection.",
                ).card
            else:
                selected_card = existing
            selected_card_id = selected_card.card_id
            for other_card_id, other_card in list(structured._training_cards.items()):
                if other_card_id == selected_card_id or other_card.status != "active":
                    continue
                structured._training_cards[other_card_id] = other_card.model_copy(
                    update={"status": "candidate", "updated_at": now_iso}
                )
                _record_training_event(
                    structured,
                    event_type="training_card_deactivated",
                    created_at=now_iso,
                    payload={
                        "card_candidate_id": other_card_id,
                        "previous_status": "active",
                        "new_status": "candidate",
                        "reason": "Single-card-first active routing selected another card.",
                    },
                )
            if selected_card_scenario_pack and not getattr(selected_card, "scenario_pack", "").strip():
                selected_card = selected_card.model_copy(update={"scenario_pack": selected_card_scenario_pack})
                structured._training_cards[selected_card.card_id] = selected_card
            selection = selection.model_copy(
                update={"selected_card": selected_card, "selected_card_id": selected_card.card_id}
            )
        structured._active_training_card_routing = selection
        existing_next_hop = structured._workspace.get("latest_training_next_hop")
        next_hop = {
            **(existing_next_hop if isinstance(existing_next_hop, dict) else {}),
            "selected_card_id": selection.selected_card_id,
            "scenario_pack": selected_card_scenario_pack,
            "next_after_completion": selection.next_after_completion,
            "fallback_action": selection.fallback_action,
        }
        workspace_patch: dict[str, Any] = {
            "selected_card_id": selection.selected_card_id or "",
            "selected_card_status": selection.selected_card.status if selection.selected_card else "",
            "latest_training_next_hop": next_hop,
            "live_training_selection": {
                "workspace_id": workspace_id,
                "card_id": selection.selected_card_id or "",
                "selected_at": now_iso,
            },
        }
        if selection.selected_card is not None:
            workspace_patch["latest_training_submode"] = selection.selected_card.card_type
            workspace_patch["selected_card_type"] = selection.selected_card.card_type
        existing_runtime = structured._workspace.get(PLAN_RUNTIME_KEY)
        if not isinstance(existing_runtime, dict):
            existing_runtime = structured._workspace.get("latestPlanRuntime")
        if isinstance(existing_runtime, dict):
            runtime_record = dict(existing_runtime)
            runtime_record["selected_card_id"] = selection.selected_card_id or ""
            scoped = stamp_workspace_scope(runtime_record, workspace_id)
            if scoped is not None:
                workspace_patch[PLAN_RUNTIME_KEY] = scoped
        structured.update_workspace(**workspace_patch)
        _record_training_event(
            structured,
            event_type="active_training_card_persisted",
            created_at=now_iso,
            payload={
                "selected_card_id": selection.selected_card_id or "",
                "why_this_card": selection.why_this_card,
                "candidate_count": selection.candidate_count,
                "eligible_count": selection.eligible_count,
            },
        )

        def _record_selected(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_ACTIVE_CARD_SELECTED,
                actor="learner",
                scope="training",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"card_id": selection.selected_card_id or ""},
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_selected if self._memory._event_ledger is not None else None,
        )
        return selection
