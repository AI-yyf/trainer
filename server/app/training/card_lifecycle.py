"""Training card CRUD, active selection, status transitions, candidate merge, and evidence queue."""

from __future__ import annotations

import logging
import re
import sqlite3
from typing import TYPE_CHECKING, Any, Literal
from uuid import uuid4

from fastapi import HTTPException

from ..core.event_ledger import (
    EVENT_ACTIVE_CARD_SELECTED,
    EVENT_CARD_MARKED_IMPORTANT,
    EVENT_CARD_MERGED,
    EVENT_CARD_PRIORITY_ADJUSTED,
    EVENT_CARD_STATUS_TRANSITIONED,
    EVENT_EVALUATION_FEEDBACK_RECORDED,
    EVENT_EVIDENCE_ADOPTED,
    EVENT_EVIDENCE_ENQUEUED,
    EVENT_EVIDENCE_REJECTED,
    EVENT_PLAN_EVIDENCE_CREATED,
    EVENT_WORKSPACE_RESET,
)
from ..core.models import (
    ActiveCardSelectionResult,
    CardStatusTransitionResponse,
    EvidenceAdoptResponse,
    EvidenceItem,
    EvidenceQueueSnapshot,
    TrainingCardCandidateSnapshot,
)
from ..core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ..core.workspace_plan_chrome import (
    TRAINING_CHROME_KEY,
    bound_plan_leftover_training_live_identity_updates,
    resolve_skill_scene_key,
)
from ..core.workspace_runtime_records import attest_waiting_verify_on_adopt
from ..core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    is_current_for_workspace,
    leftover_formal_training_labels,
    live_coach_stage_label,
    normalize_plan_runtime_recovery,
    select_plan_runtime_for_scope,
    stamp_workspace_scope,
)
from ..core.workspace_snapshot_overlay import live_memory_snapshot_overlay
from .assistance import is_independent_mastery_eligible
from .evidence import build_evidence_queue_snapshot
from .handoff import TrainingPhase
from .plan_revision import save_plan_advancing_revision

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from ..memory.service import MemoryService
    from ..memory.structured_memory_service import StructuredMemoryService

_DEPENDENCY_KEY_ALIASES = {
    "react.js": "react",
    "reactjs": "react",
    "fast api": "fastapi",
    "python decorators": "python-decorators",
    "css flexbox": "css-flexbox",
    "depends": "fastapi",
    "fastapi depends": "fastapi",
}
_LEARNING_PHASE_ORDER = {phase.value: index for index, phase in enumerate(TrainingPhase)}
_CARD_PRIORITY = {
    "needs_primer": 0,
    "active": 1,
    "candidate": 2,
    "answered": 3,
    "implemented": 4,
    "reviewed": 5,
    "fed_back": 6,
    "blocked": 7,
    "skipped": 8,
    "archived": 9,
}
_ALLOWED_STATUS_TRANSITIONS = {
    "candidate": {"active", "needs_primer", "skipped", "blocked"},
    "active": {"needs_primer", "answered", "implemented", "completed", "skipped", "blocked"},
    "needs_primer": {"active", "skipped", "blocked"},
    "answered": {"implemented", "completed", "reviewed"},
    "implemented": {"reviewed", "completed"},
    "completed": {"reviewed"},
    "reviewed": {"fed_back", "archived"},
    "fed_back": {"archived"},
    "blocked": {"active"},
    "skipped": {"active"},
    "archived": set(),
}


def _normalize_dependency_key(value: str) -> str:
    lowered = value.strip().lower()
    if lowered in _DEPENDENCY_KEY_ALIASES:
        return _DEPENDENCY_KEY_ALIASES[lowered]
    return re.sub(r"[^a-z0-9]+", "-", lowered).strip("-")


def _record_training_event(
    structured: StructuredMemoryService,
    *,
    event_type: str,
    payload: dict[str, Any],
    created_at: str,
) -> dict[str, Any]:
    entry = {
        "event_id": f"evt-{uuid4().hex[:10]}",
        "event_type": event_type,
        "created_at": created_at,
        **payload,
    }
    structured._training_event_ledger.append(entry)
    structured._training_event_ledger = structured._training_event_ledger[-80:]
    return entry


def _record_persisted_card_activity(
    memory: MemoryService,
    workspace_id: str,
    card: TrainingCardCandidateSnapshot,
    event_type: str,
    event_key: str,
    result: str = "",
    *,
    transaction: sqlite3.Connection | None = None,
) -> None:
    if memory._event_ledger is None:
        return
    binding = card.plan_binding
    try:
        canonical_ws = memory._canonical_workspace_id(workspace_id)
        memory._event_ledger.record_event(
            event_type,
            project_id=canonical_ws,
            workspace_id=canonical_ws,
            scope="training",
            actor="system" if event_type == EVENT_EVALUATION_FEEDBACK_RECORDED else "learner",
            idempotency_key=f"{event_type}:{card.card_id}:{event_key}",
            payload_ref={
                "card_id": card.card_id,
                "title": card.title,
                "status": card.status,
                "result": result,
                "plan_id": binding.plan_id if binding else "",
                "stage_id": binding.stage_id if binding else "",
                "resource_id": card.resource_id,
                "resource_version_id": card.resource_version_id,
                "resource_content_hash": card.resource_content_hash,
            },
            transaction=transaction,
        )
    except Exception:
        if transaction is not None:
            raise
        logger.exception("Could not record persisted training activity in the event ledger")


class CardLifecycleCoordinator:
    """Hosts training card CRUD, active routing, candidate review, merge, and evidence queue."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def clear_workspace_memory(self, workspace_id: str) -> None:
        self._memory._structured_by_workspace.pop(workspace_id, None)

    def reset_workspace_training_state(self, workspace_id: str) -> dict[str, Any]:
        structured = self._memory._structured_for(workspace_id)
        structured._training_cards = {}
        structured._card_ledger = []
        structured._active_training_card_routing = None
        structured._evidence_items = {}
        structured._dependency_skill_map_history = []
        structured._flash_deck = None
        structured._recent_flash_attempts = []
        structured._theory_drill = None
        structured._theory_drill_history = []
        structured._scenario_lab = None
        structured._scenario_lab_history = []
        structured._review_queue_actions = []
        structured._review_artifact = None
        structured._review_artifact_history = []
        structured._training_event_ledger = []
        structured.update_workspace(
            selected_card_id="",
            selected_card_status="",
            latest_training_submode="",
            latest_training_next_hop={},
            latest_flashcard_recovery_mode="",
        )

        def _record_reset(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_WORKSPACE_RESET,
                actor="learner",
                scope="workspace",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"workspace_id": canonical_ws, "retain_resources": True},
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_reset if self._memory._event_ledger is not None else None,
        )
        self._memory._card_ledger = [
            entry for entry in self._memory._card_ledger if entry.get("workspace_id") != workspace_id
        ]
        return {"workspace_id": workspace_id, "ok": True}

    @staticmethod
    def _normalize_learning_phase(value: object | None) -> str:
        phase = str(value or "").strip().lower()
        return phase if phase in _LEARNING_PHASE_ORDER else "learn"

    @classmethod
    def _learning_phase_for_card_status(cls, status: str, current_phase: str | None = None) -> str:
        current = cls._normalize_learning_phase(current_phase) if current_phase else "learn"
        if status in {"candidate", "needs_primer"}:
            return "learn"
        if status in {"active", "answered"}:
            return "try"
        if status in {"implemented", "completed"}:
            return "verify"
        if status == "reviewed":
            return "reflect"
        if status in {"fed_back", "archived"}:
            return "return"
        return current

    def _apply_card_learning_phase(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        phase: str,
    ) -> TrainingCardCandidateSnapshot:
        requested = str(phase or "").strip().lower()
        if requested not in _LEARNING_PHASE_ORDER:
            # An unknown phase must never reset a card that already advanced. Normalizing
            # it to "learn" would turn a renamed or newly added phase into a silent
            # regression on every card that reached it. Callers pass `TrainingPhase.value`,
            # so this only fires for a persisted value the enum no longer knows.
            logger.warning(
                "Ignoring unknown learning phase %r for card %s; keeping %r.",
                phase,
                card.card_id,
                card.learning_phase,
            )
            return card
        next_phase = requested
        if card.learning_phase == next_phase:
            return card
        updated = card.model_copy(
            update={"learning_phase": next_phase, "updated_at": self._memory._now().isoformat()}
        )
        structured = self._memory._structured_for(workspace_id)
        structured._training_cards[updated.card_id] = updated
        return updated

    def upsert_card(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        persist: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        structured = self._memory._structured_for(workspace_id)
        now_iso = self._memory._now().isoformat()
        normalized = card.model_copy(
            update={
                "card_id": card.card_id or str(uuid4()),
                "learning_phase": self._normalize_learning_phase(
                    getattr(card, "learning_phase", None) or self._learning_phase_for_card_status(card.status)
                ),
                "updated_at": now_iso,
            }
        )
        structured._training_cards[normalized.card_id] = normalized
        _record_training_event(
            structured,
            event_type="training_card_upserted",
            created_at=now_iso,
            payload={
                "card_candidate_id": normalized.card_id,
                "card_candidate_type": normalized.card_type,
                "card_candidate_title": normalized.title,
            },
        )
        if persist:
            self._memory._persist_structured(workspace_id)
        return normalized

    def get_card(
        self,
        workspace_id: str,
        card_id: str,
    ) -> TrainingCardCandidateSnapshot | None:
        structured = self._memory._structured_for(workspace_id)
        card = structured._training_cards.get(card_id)
        if card is not None:
            return card
        if structured._flash_deck is not None:
            return next((item for item in structured._flash_deck.cards if item.card_id == card_id), None)
        return None

    def get_cards(self, workspace_id: str) -> list[TrainingCardCandidateSnapshot]:
        structured = self._memory._structured_for(workspace_id)
        cards = [
            item
            for item in structured._training_cards.values()
            if item.status != "archived" and item.review_state != "rejected"
        ]
        return sorted(
            cards,
            key=lambda item: (_CARD_PRIORITY.get(item.status, 9), item.updated_at, item.card_id),
        )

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
        updated = card.model_copy(
            update={
                "status": new_status,
                "learning_phase": self._learning_phase_for_card_status(
                    new_status,
                    getattr(card, "learning_phase", None),
                ),
                "updated_at": now_iso,
            }
        )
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

    def _adopted_return_transfer_concepts(self, workspace_id: str, evidence: EvidenceItem) -> list[str]:
        leftover_plan, leftover_runtime, leftover_task = self._memory._leftover_persist_context(workspace_id)
        recovered_step = str(
            (leftover_runtime or {}).get("current_step") or (leftover_runtime or {}).get("currentStep") or ""
        ).strip()
        live_plan = formal_plan_is_live_runtime_identity(
            plan=leftover_plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            current_step=recovered_step,
        )
        leftover_labels = leftover_formal_training_labels(
            plan=leftover_plan,
            task_title=leftover_task,
            live_plan=live_plan,
            live_task=False,
        )
        concepts: list[str] = []
        for item in evidence.concepts:
            text = str(item or "").strip()
            if text and text not in leftover_labels and text not in concepts:
                concepts.append(text)
        return concepts

    def _record_adopted_return_transfer(self, workspace_id: str, evidence: EvidenceItem) -> None:
        """Project-scoped until a second distinct workspace proves the same skill."""
        if (
            evidence.source != "training_handoff_return"
            or not evidence.verified
            or evidence.outcome != "pass"
            or not (evidence.summary or "").strip()
        ):
            return
        raw_assistance = getattr(evidence, "assistance_level", None)
        assistance = (
            raw_assistance
            if str(raw_assistance or "").strip() not in {"", "unknown"}
            else "independent"
        )
        if not is_independent_mastery_eligible(assistance):
            return
        concepts = self._adopted_return_transfer_concepts(workspace_id, evidence)
        if not concepts:
            return
        concept = concepts[0]
        self._memory._transfer._record_verified_skill_scene(
            workspace_id=workspace_id,
            concept=concept,
            scene_key=resolve_skill_scene_key(scenario=evidence.source),
        )
        structured = self._memory._structured_for(workspace_id)
        structured.remember_learning_outcome(
            concept,
            "tests_passed",
            summary=evidence.summary,
            action_type="training_handoff_return",
            verified_by_evaluator=True,
            verified_result=evidence.summary,
        )
        should_promote = self._memory._should_promote_verified_outcome_to_global(
            concepts=[concept],
            workspace_id=workspace_id,
        )
        self._memory._transfer._persist_transfer_skill_state(
            workspace_id=workspace_id,
            concept=concept,
            language=str(structured._workspace.get("response_language") or ""),
            schedule_review=should_promote,
        )
        if should_promote and (evidence.summary or "").strip():
            scenes = self._memory._transfer._verified_scenes_for_concept(concept)
            self._memory._transfer._record_global_verified_outcome(
                [concept],
                "tests_passed",
                workspace_id=workspace_id,
                scene_count=len(scenes),
            )

    def adopt_evidence(self, workspace_id: str, evidence_id: str) -> EvidenceAdoptResponse:
        structured = self._memory._structured_for(workspace_id)
        evidence = structured._evidence_items.get(evidence_id)
        if evidence is None or evidence.adopted or evidence.rejected_at:
            raise HTTPException(status_code=404, detail="Evidence item not found.")
        queue = self.evidence_queue(workspace_id)
        if any(item.id == evidence_id for item in queue.history):
            raise HTTPException(
                status_code=409,
                detail="Historical evidence does not belong to the current step. Verify the current task before adopting evidence.",
            )
        independent_evidence = any(item.id == evidence_id for item in queue.unscoped)
        adopted = evidence.model_copy(
            update={
                "adopted": True,
                "adopted_at": self._memory._now().isoformat(),
                **attest_waiting_verify_on_adopt(evidence),
            }
        )
        structured._evidence_items[evidence_id] = adopted

        if independent_evidence:
            self._record_adopted_return_transfer(workspace_id, adopted)

            def _record_adopted_indep(tx: Any) -> None:
                if self._memory._event_ledger is None:
                    return
                canonical_ws = self._memory._canonical_workspace_id(workspace_id)
                self._memory._event_ledger.record_event(
                    EVENT_EVIDENCE_ADOPTED,
                    actor="learner",
                    scope="training",
                    project_id=canonical_ws,
                    workspace_id=canonical_ws,
                    payload_ref={"evidence_id": adopted.id, "independent": True},
                    idempotency_key=f"evidence_adopted:{adopted.id}",
                    transaction=tx,
                )

            self._memory._persist_structured(
                workspace_id,
                in_tx=_record_adopted_indep if self._memory._event_ledger is not None else None,
            )
            return EvidenceAdoptResponse(
                evidence=adopted,
                plan_updated=False,
                plan_change_summary="Independent evidence adopted without plan or training context changes.",
            )

        plan_updated = False
        plan_change_summary = ""
        plan = self._memory.repository.get_latest_plan(workspace_id)
        recovered_runtime = select_plan_runtime_for_scope(
            structured._workspace.get(PLAN_RUNTIME_KEY),
            workspace_id,
        )
        leftover_plan_is_live = formal_plan_is_live_runtime_identity(
            plan=plan,
            runtime=recovered_runtime,
            existing=recovered_runtime,
        )
        if (
            leftover_plan_is_live
            and plan
            and not plan.frozen
            and adopted.outcome == "pass"
            and adopted.verified
        ):
            active_index = next(
                (
                    index
                    for index, stage in enumerate(plan.stages)
                    if stage.id == (adopted.target_plan_stage_id or plan.current_stage_id) or stage.status == "active"
                ),
                0,
            )
            if 0 <= active_index < len(plan.stages):
                active_stage = plan.stages[active_index]
                concept_set = {_normalize_dependency_key(item) for item in adopted.concepts}
                outcome_set = {_normalize_dependency_key(item) for item in active_stage.outcomes}
                if adopted.target_plan_stage_id == active_stage.id or concept_set & outcome_set:
                    active_stage.status = "completed"
                    next_stage = plan.stages[active_index + 1] if active_index + 1 < len(plan.stages) else None
                    if next_stage is not None:
                        next_stage.status = "active"
                        plan.current_stage_id = next_stage.id
                        plan.current_step = next_stage.goal or next_stage.title
                        plan.verify_method = list(next_stage.outcomes)
                        following_stage = plan.stages[active_index + 2] if active_index + 2 < len(plan.stages) else None
                        plan.next_after_current = following_stage.goal if following_stage else ""
                        plan_change_summary = f"Advanced from {active_stage.title} to {next_stage.title}."
                    else:
                        plan.current_stage_id = active_stage.id
                        plan_change_summary = f"Completed {active_stage.title}."
                    plan.blocked_reason = ""
                    plan.why_now = adopted.summary
                    plan.updated_at = self._memory._now().isoformat()
                    from_label = live_coach_stage_label(
                        plan=plan,
                        runtime=recovered_runtime,
                        existing=recovered_runtime,
                        stage_title=active_stage.title,
                    )
                    to_label = (
                        live_coach_stage_label(
                            plan=plan,
                            runtime=recovered_runtime,
                            existing=recovered_runtime,
                            stage_title=next_stage.title,
                        )
                        if next_stage is not None
                        else ""
                    )
                    if from_label and to_label:
                        plan_change_summary = f"Advanced from {from_label} to {to_label}."
                    elif from_label:
                        plan_change_summary = f"Completed {from_label}."
                    else:
                        plan_change_summary = live_memory_snapshot_overlay(
                            plan=plan,
                            runtime=recovered_runtime,
                            existing=recovered_runtime,
                            plan_change_summary=plan_change_summary,
                        )["plan_change_summary"]
                    plan_updated = True
                    save_plan_advancing_revision(self._memory.repository, workspace_id, plan)
        advanced = (
            self._memory.persist_plan_runtime_advance_after_verify(workspace_id, plan, request_id=adopted.id)
            if plan_updated
            else self._memory.persist_plan_runtime_advance_after_adopt(workspace_id, adopted)
        )
        if advanced and leftover_plan_is_live and plan and not plan.frozen:
            plan_updated = True
        self._memory._plan_runtime._refresh_training_next_challenge_after_runtime_advance(
            workspace_id,
            advanced or recovered_runtime,
        )
        if not isinstance(advanced, dict) or not str(advanced.get("current_step") or "").strip():
            leftover_training = bound_plan_leftover_training_live_identity_updates(
                workspace_id=workspace_id,
                generated_step="",
                workspace=structured._workspace if isinstance(structured._workspace, dict) else {},
            )
            if leftover_training:
                structured.update_workspace(**leftover_training)
        self._record_adopted_return_transfer(workspace_id, adopted)
        self._memory._plan_runtime._sync_live_evidence_binding(workspace_id)
        refreshed_runtime = advanced or recovered_runtime
        if isinstance(refreshed_runtime, dict) and str(refreshed_runtime.get("current_step") or "").strip():
            structured = self._memory._structured_for(workspace_id)
            current_title = str(refreshed_runtime["current_step"]).strip()
            current_hop = structured._workspace.get("latest_training_next_hop")
            if isinstance(current_hop, dict):
                structured.update_workspace(
                    latest_training_next_hop=stamp_workspace_scope(
                        {**current_hop, "title": current_title, "card_title": current_title},
                        workspace_id,
                    ),
                    selected_card_title=current_title,
                    **{
                        TRAINING_CHROME_KEY: stamp_workspace_scope(
                            {"selected_card_title": current_title},
                            workspace_id,
                        )
                    },
                )

        def _record_adopted(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_EVIDENCE_ADOPTED,
                actor="learner",
                scope="training",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"evidence_id": adopted.id, "plan_updated": plan_updated},
                idempotency_key=f"evidence_adopted:{adopted.id}",
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_adopted if self._memory._event_ledger is not None else None,
        )
        return EvidenceAdoptResponse(
            evidence=adopted,
            plan_updated=plan_updated,
            plan_change_summary=plan_change_summary or "Evidence adopted without plan stage changes.",
        )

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
