"""CardLifecycleCoordinator part 3/5: review_card_candidate, _update_card_flag, set_card_importance, set_card_priority, merge_training_cards, enqueue_evidence, latest_handoff_evidence, evidence_queue."""

from __future__ import annotations

from typing import Any, Literal
from uuid import uuid4

from ....core.event_ledger import (
    EVENT_CARD_MARKED_IMPORTANT,
    EVENT_CARD_MERGED,
    EVENT_CARD_PRIORITY_ADJUSTED,
    EVENT_EVIDENCE_ENQUEUED,
    EVENT_PLAN_EVIDENCE_CREATED,
)
from ....core.models import (
    CardStatusTransitionResponse,
    EvidenceItem,
    EvidenceQueueSnapshot,
    TrainingCardCandidateSnapshot,
)
from ....core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    is_current_for_workspace,
    normalize_plan_runtime_recovery,
    select_plan_runtime_for_scope,
)
from .card_lifecycle_rules import (
    _record_persisted_card_activity,
    _record_training_event,
)
from .card_lifecycle_transition_card_status import CardLifecycleCoordinatorTransitionCardStatus
from .evidence import build_evidence_queue_snapshot


class CardLifecycleCoordinatorMergeTrainingCards(CardLifecycleCoordinatorTransitionCardStatus):

    def review_card_candidate(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        state: Literal["saved", "deferred", "rejected"],
        prompt: str | None = None,
        acceptance_criteria: list[str] | None = None,
    ) -> TrainingCardCandidateSnapshot:
        if card.review_state == state:
            return card
        if card.status not in {"candidate", "needs_primer"} or card.review_state not in {"pending", "deferred"}:
            raise ValueError("Only candidates awaiting review can be updated.")
        now_iso = self._memory._now().isoformat()
        updates: dict[str, object] = {"review_state": state, "updated_at": now_iso}
        if state == "saved":
            updates["reviewed_at"] = now_iso
        if prompt is not None:
            if not prompt.strip() or (card.card_type == "flash" and card.answer_mode != "text"):
                raise ValueError("Only a nonempty text prompt can be saved.")
            updates["question" if card.card_type == "flash" else "problem_statement"] = prompt.strip()
        if acceptance_criteria is not None:
            criteria = [item.strip() for item in acceptance_criteria if item.strip()]
            if not criteria:
                raise ValueError("Keep at least one acceptance criterion.")
            updates["acceptance_criteria"] = criteria
            updates["grading_rubric"] = criteria
            if card.card_type == "flash":
                updates["rubric"] = criteria
        updated = card.model_copy(update=updates)
        structured = self._memory._structured_for(workspace_id)
        structured._training_cards[card.card_id] = updated
        _record_training_event(
            structured,
            event_type=f"training_candidate_{state}",
            created_at=now_iso,
            payload={"candidate_id": card.card_id, "card_candidate_title": card.title},
        )
        self._memory._persist_structured(workspace_id)
        return updated

    def _update_card_flag(
        self,
        workspace_id: str,
        card_id: str,
        *,
        updates: dict[str, Any],
        training_event_type: str,
        training_payload: dict[str, Any],
        ledger_event_type: str,
        ledger_result: str,
    ) -> CardStatusTransitionResponse:
        structured = self._memory._structured_for(workspace_id)
        now_iso = self._memory._now().isoformat()
        card = self.get_card(workspace_id, card_id)
        if card is None:
            raise ValueError(f"Card {card_id!r} not found")
        updated = card.model_copy(update={**updates, "updated_at": now_iso})
        structured._training_cards[card_id] = updated
        event = _record_training_event(
            structured,
            event_type=training_event_type,
            created_at=now_iso,
            payload={"candidate_id": card_id, **training_payload},
        )
        self._memory._persist_structured(workspace_id)
        _record_persisted_card_activity(
            self._memory,
            workspace_id,
            updated,
            ledger_event_type,
            event["event_id"],
            ledger_result,
        )
        return CardStatusTransitionResponse(card=updated)

    def set_card_importance(self, workspace_id: str, card_id: str, important: bool) -> CardStatusTransitionResponse:
        return self._update_card_flag(
            workspace_id,
            card_id,
            updates={"important": bool(important)},
            training_event_type="training_card_importance_changed",
            training_payload={"important": bool(important)},
            ledger_event_type=EVENT_CARD_MARKED_IMPORTANT,
            ledger_result="important" if important else "unimportant",
        )

    def set_card_priority(self, workspace_id: str, card_id: str, priority: int) -> CardStatusTransitionResponse:
        try:
            normalized = int(priority)
        except (TypeError, ValueError) as exc:
            raise ValueError("card priority must be an integer") from exc
        normalized = max(-5, min(5, normalized))
        return self._update_card_flag(
            workspace_id,
            card_id,
            updates={"card_priority": normalized},
            training_event_type="training_card_priority_changed",
            training_payload={"priority": normalized},
            ledger_event_type=EVENT_CARD_PRIORITY_ADJUSTED,
            ledger_result=f"priority:{normalized}",
        )

    def merge_training_cards(
        self,
        workspace_id: str,
        keep_card_id: str,
        duplicate_card_ids: list[str],
    ) -> CardStatusTransitionResponse:
        structured = self._memory._structured_for(workspace_id)
        now_iso = self._memory._now().isoformat()
        keeper = self.get_card(workspace_id, keep_card_id)
        if keeper is None:
            raise ValueError(f"Card {keep_card_id!r} not found")
        wanted: list[str] = []
        for duplicate_id in duplicate_card_ids:
            normalized = str(duplicate_id or "").strip()
            if normalized and normalized != keep_card_id and normalized not in wanted:
                wanted.append(normalized)
        if not wanted:
            raise ValueError("Merging requires at least one other duplicate card")
        merged_sources = list(keeper.source_chain)
        merged_criteria = list(keeper.acceptance_criteria)
        merged_mistakes = list(keeper.common_mistakes)
        merged_plan_links = list(keeper.plan_links)
        merged_hint_ladder = list(keeper.hint_ladder)
        duplicates = []
        for duplicate_id in wanted:
            duplicate = self.get_card(workspace_id, duplicate_id)
            if duplicate is None:
                raise ValueError(f"Card {duplicate_id!r} not found")
            if duplicate.status != "candidate":
                raise ValueError(
                    f"Only candidate cards can be merged; {duplicate_id!r} is {duplicate.status!r}"
                )
            duplicates.append(duplicate)
        archived_count = 0
        for duplicate in duplicates:
            merged_sources.extend(source for source in duplicate.source_chain if source not in merged_sources)
            merged_criteria.extend(item for item in duplicate.acceptance_criteria if item not in merged_criteria)
            merged_mistakes.extend(item for item in duplicate.common_mistakes if item not in merged_mistakes)
            merged_plan_links.extend(link for link in duplicate.plan_links if link not in merged_plan_links)
            merged_hint_ladder.extend(hint for hint in duplicate.hint_ladder if hint not in merged_hint_ladder)
            structured._training_cards[duplicate.card_id] = duplicate.model_copy(
                update={"status": "archived", "merged_into": keep_card_id, "updated_at": now_iso}
            )
            archived_count += 1
        updated = keeper.model_copy(
            update={
                "source_chain": merged_sources,
                "acceptance_criteria": merged_criteria,
                "common_mistakes": merged_mistakes,
                "plan_links": merged_plan_links,
                "hint_ladder": merged_hint_ladder,
                "updated_at": now_iso,
            }
        )
        structured._training_cards[keep_card_id] = updated
        routing = structured._active_training_card_routing
        if routing is not None and routing.selected_card_id == keep_card_id:
            structured._active_training_card_routing = routing.model_copy(
                update={"selected_card": updated, "selected_card_id": updated.card_id}
            )
        event = _record_training_event(
            structured,
            event_type="training_cards_merged",
            created_at=now_iso,
            payload={"keep_card_id": keep_card_id, "merged_card_ids": wanted},
        )
        self._memory._persist_structured(workspace_id)
        _record_persisted_card_activity(
            self._memory,
            workspace_id,
            updated,
            EVENT_CARD_MERGED,
            event["event_id"],
            f"merged:{archived_count}",
        )
        return CardStatusTransitionResponse(card=updated)

    def enqueue_evidence(
        self,
        workspace_id: str,
        item: EvidenceItem,
        *,
        verified: bool = False,
        verification_source: str = "",
        auto_bind_current_plan: bool = True,
        bound_plan_step: str = "",
    ) -> EvidenceItem:
        structured = self._memory._structured_for(workspace_id)
        normalized = item.model_copy(
            update={
                "id": item.id or f"ev-{uuid4().hex[:10]}",
                "workspace_id": workspace_id,
                "timestamp": item.timestamp or self._memory._now().isoformat(),
                "verified": verified,
                "verification_source": (
                    verification_source.strip()
                    if verified or verification_source.strip() == "self_reported"
                    else ""
                ),
                "trust_level": "controlled_check" if verified else "self_reported",
                "target_plan_step": bound_plan_step.strip(),
            }
        )
        recovered = select_plan_runtime_for_scope(structured._workspace.get(PLAN_RUNTIME_KEY), workspace_id)
        if auto_bind_current_plan and recovered and normalized.target_plan_stage_id:
            plan = self._memory.repository.get_latest_plan(workspace_id)
            if (
                plan
                and normalized.target_plan_stage_id == plan.current_stage_id
                and formal_plan_is_live_runtime_identity(plan=plan, runtime=recovered, existing=recovered)
            ):
                normalized = normalized.model_copy(
                    update={"target_plan_step": str(recovered.get("current_step") or "").strip()}
                )
        if auto_bind_current_plan and not str(normalized.target_plan_stage_id or "").strip():
            recovered = normalize_plan_runtime_recovery(structured._workspace.get(PLAN_RUNTIME_KEY))
            if recovered is not None and is_current_for_workspace(recovered, workspace_id):
                current_step = str(recovered.get("current_step") or "").strip()
                if current_step:
                    normalized = normalized.model_copy(update={"target_plan_stage_id": current_step})
        structured._evidence_items[normalized.id] = normalized
        evidence_event_type = (
            EVENT_PLAN_EVIDENCE_CREATED
            if str(normalized.target_plan_stage_id or "").strip()
            or str(normalized.target_plan_step or "").strip()
            else EVENT_EVIDENCE_ENQUEUED
        )

        def _record_enqueued(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                evidence_event_type,
                actor="system" if verified else "learner",
                scope="training",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"evidence_id": normalized.id, "verified": verified},
                idempotency_key=f"evidence_enqueued:{normalized.id}",
                transaction=tx,
            )

        try:
            self._memory._persist_structured(
                workspace_id,
                in_tx=_record_enqueued if self._memory._event_ledger is not None else None,
            )
        except Exception:
            structured._evidence_items.pop(normalized.id, None)
            raise
        return normalized

    def latest_handoff_evidence(self, workspace_id: str) -> tuple[str, list[Any]]:
        scope = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(scope)
        payload = structured._workspace.get("latest_training_handoff")
        if not isinstance(payload, dict):
            return "", []
        generator = self._memory._training_handoff_generator(scope)
        handoff = generator.hydrate_handoff(payload)
        if handoff is None:
            return "", []
        return handoff.handoff_id, list(handoff.evidence)

    def evidence_queue(self, workspace_id: str) -> EvidenceQueueSnapshot:
        structured = self._memory._structured_for(workspace_id)
        items = list(structured._evidence_items.values())
        recovered = normalize_plan_runtime_recovery(structured._workspace.get(PLAN_RUNTIME_KEY))
        recovered_runtime = bool(recovered) and is_current_for_workspace(recovered, workspace_id)
        return build_evidence_queue_snapshot(
            items=items,
            workspace_id=workspace_id,
            recovered=recovered,
            recovered_runtime=recovered_runtime,
            current_plan_id=str((recovered or {}).get("plan_id") or ""),
            current_stage_id=str((recovered or {}).get("current_stage_id") or ""),
            current_step=str((recovered or {}).get("current_step") or ""),
        )
