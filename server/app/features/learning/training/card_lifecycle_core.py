"""CardLifecycleCoordinator part 1/5: __init__, clear_workspace_memory, reset_workspace_training_state, _normalize_learning_phase, _learning_phase_for_card_status, _apply_card_learning_phase, upsert_card, get_card."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from ....core.event_ledger import (
    EVENT_WORKSPACE_RESET,
)
from ....core.models import (
    TrainingCardCandidateSnapshot,
)
from .card_lifecycle_rules import (
    _CARD_PRIORITY,
    _LEARNING_PHASE_ORDER,
    _record_training_event,
)

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService

logger = logging.getLogger(__name__)


class CardLifecycleCoordinatorCore:

    """Hosts training card CRUD, active routing, candidate review, merge, and evidence queue."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def clear_workspace_memory(self, workspace_id: str) -> None:
        self._memory._structured_by_workspace.pop(workspace_id, None)

    def reset_workspace_training_state(self, workspace_id: str) -> dict[str, Any]:
        structured = self._memory._structured_for(workspace_id)
        previous_cards = len(structured._training_cards)
        structured._training_cards = {}
        structured._card_ledger = []
        structured._active_training_card_routing = None
        structured._evidence_items = {}
        structured._flash_deck = None
        structured._recent_flash_attempts = []
        structured._review_queue_actions = []
        structured._training_event_ledger = []
        structured.update_workspace(
            selected_card_id="",
            selected_card_status="",
            latest_training_submode="",
            latest_training_next_hop={},
            latest_flashcard_recovery_mode="",
            latest_training_fsrs_states={},
            latestTrainingFsrsStates={},
            pending_verification_concepts={},
            latest_training_handoff={},
            live_training_selection={},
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
        self._memory._invalidate_snapshot_cache()
        return {"workspace_id": workspace_id, "ok": True, "cleared_cards": previous_cards}

    def clear_workspace_due_reviews(
        self,
        workspace_id: str,
        *,
        reason: str = "",
    ) -> dict[str, Any]:
        """Clear scheduled due-review queue items without deleting mastery scores or resources."""
        before_count = len(self._memory.snapshot(workspace_id).due_reviews)
        structured = self._memory._structured_for(workspace_id)
        now_iso = self._memory._now().isoformat()
        latest_plan = self._memory.repository.get_latest_plan(workspace_id)
        active_plan_id = str(getattr(latest_plan, "id", "") or "").strip() if latest_plan else ""

        structured._weaknesses.clear()
        structured._reflections.clear()
        structured._review_queue_actions.clear()
        for mastery in structured._mastery.values():
            mastery.next_review_at = None
            mastery.fsrs_due = None
            mastery.due_date = None
        for progress in structured._progress.values():
            progress.next_step = ""
        structured.update_workspace(
            latest_training_fsrs_states={},
            latestTrainingFsrsStates={},
            pending_verification_concepts={},
            active_thread={},
            focus_area="",
            next_step="",
            latest_coach_review_note="",
            scenario="",
            review_queue_cleared_at=now_iso,
            review_queue_cleared_reason=str(reason or "").strip(),
            review_queue_cleared_plan_id=active_plan_id,
        )
        self._memory._persist_structured(workspace_id)
        self._memory._invalidate_snapshot_cache()
        return {
            "workspace_id": workspace_id,
            "ok": True,
            "cleared_reviews": before_count,
        }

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
