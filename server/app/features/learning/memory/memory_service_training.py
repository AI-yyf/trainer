"""Memory service training surface: reliability, cards, evidence queue, drills and handoff."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal

if TYPE_CHECKING:
    from ....core.models import (
        ActiveCardSelectionResult,
        CardStatusTransitionResponse,
        EvidenceAdoptResponse,
        EvidenceItem,
        EvidenceQueueSnapshot,
        FlashcardAttempt,
        FlashDeckSnapshot,
        ReviewQueueAction,
    )

from ....core.models import (
    TrainingCardCandidateSnapshot,
)
from ..training.coach_card_service import (
    create_and_activate_practice_card as _create_and_activate_practice_card,
)
from ..training.coach_card_service import (
    create_and_activate_review_card as _create_and_activate_review_card,
)
from ..training.coach_card_service import (
    materialize_review_card_for_concept as _materialize_review_card_for_concept,
)
from .memory_service_turn import MemoryServiceTurn
from .structured_memory_service import StructuredMemoryService as StructuredMemoryService


class MemoryServiceTraining(MemoryServiceTurn):

    def _save_training_reliability(
        self,
        workspace_id: str,
        structured: StructuredMemoryService,
        record: dict[str, Any],
        dedupe: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return self._reliability._save_training_reliability(workspace_id, structured, record, dedupe)

    def latest_training_reliability(self, workspace_id: str) -> dict[str, Any] | None:
        return self._reliability.latest_training_reliability(workspace_id)

    def cancel_training_reliability(
        self,
        workspace_id: str,
        *,
        request_id: str,
        command_id: str = "",
        card_id: str = "",
    ) -> dict[str, Any]:
        return self._reliability.cancel_training_reliability(
            workspace_id, request_id=request_id, command_id=command_id, card_id=card_id,
        )

    def recover_training_reliability(
        self,
        workspace_id: str,
        *,
        request_id: str,
        revision: int = 0,
        timeout_ms: int = 30_000,
    ) -> dict[str, Any]:
        return self._reliability.recover_training_reliability(
            workspace_id, request_id=request_id, revision=revision, timeout_ms=timeout_ms,
        )

    def expire_training_reliability(self, workspace_id: str) -> dict[str, Any]:
        return self._reliability.expire_training_reliability(workspace_id)

    def expire_in_flight_training_reliability_at_startup(self) -> list[str]:
        return self._reliability.expire_in_flight_training_reliability_at_startup()

    def run_training_reliability(self, workspace_id: str | None, **kwargs: Any) -> dict[str, Any]:
        return self._reliability.run_training_reliability(workspace_id, **kwargs)

    def clear_workspace_memory(self, workspace_id: str) -> None:
        return self._cards.clear_workspace_memory(workspace_id)

    def reset_workspace_training_state(self, workspace_id: str) -> dict[str, Any]:
        return self._cards.reset_workspace_training_state(workspace_id)

    def clear_workspace_due_reviews(
        self,
        workspace_id: str,
        *,
        reason: str = "",
    ) -> dict[str, Any]:
        return self._cards.clear_workspace_due_reviews(workspace_id, reason=reason)

    def upsert_card(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        persist: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        return self._cards.upsert_card(workspace_id, card, persist=persist)

    def get_card(self, workspace_id: str, card_id: str) -> TrainingCardCandidateSnapshot | None:
        return self._cards.get_card(workspace_id, card_id)

    def get_cards(self, workspace_id: str) -> list[TrainingCardCandidateSnapshot]:
        return self._cards.get_cards(workspace_id)

    def persist_active_card_selection(
        self,
        workspace_id: str,
        selection: ActiveCardSelectionResult,
    ) -> ActiveCardSelectionResult:
        return self._cards.persist_active_card_selection(workspace_id, selection)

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
        return self._cards.transition_card_status(
            workspace_id,
            card_id,
            new_status,
            reason,
            verified_by_evaluator=verified_by_evaluator,
            archive_from_library=archive_from_library,
        )

    def review_card_candidate(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        state: Literal["saved", "deferred", "rejected"],
        prompt: str | None = None,
        acceptance_criteria: list[str] | None = None,
    ) -> TrainingCardCandidateSnapshot:
        return self._cards.review_card_candidate(
            workspace_id, card, state=state, prompt=prompt, acceptance_criteria=acceptance_criteria,
        )

    def set_card_importance(self, workspace_id: str, card_id: str, important: bool) -> CardStatusTransitionResponse:
        return self._cards.set_card_importance(workspace_id, card_id, important)

    def set_card_priority(self, workspace_id: str, card_id: str, priority: int) -> CardStatusTransitionResponse:
        return self._cards.set_card_priority(workspace_id, card_id, priority)

    def merge_training_cards(
        self,
        workspace_id: str,
        keep_card_id: str,
        duplicate_card_ids: list[str],
    ) -> CardStatusTransitionResponse:
        return self._cards.merge_training_cards(workspace_id, keep_card_id, duplicate_card_ids)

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
        return self._cards.enqueue_evidence(
            workspace_id,
            item,
            verified=verified,
            verification_source=verification_source,
            auto_bind_current_plan=auto_bind_current_plan,
            bound_plan_step=bound_plan_step,
        )

    def latest_handoff_evidence(self, workspace_id: str) -> tuple[str, list[Any]]:
        return self._cards.latest_handoff_evidence(workspace_id)

    def evidence_queue(self, workspace_id: str) -> EvidenceQueueSnapshot:
        return self._cards.evidence_queue(workspace_id)

    def adopt_evidence(self, workspace_id: str, evidence_id: str) -> EvidenceAdoptResponse:
        return self._cards.adopt_evidence(workspace_id, evidence_id)

    def reject_evidence(self, workspace_id: str, evidence_id: str, reason: str = "") -> EvidenceItem:
        return self._cards.reject_evidence(workspace_id, evidence_id, reason)

    def defer_evidence(self, workspace_id: str, evidence_id: str, reason: str = "") -> EvidenceItem:
        return self._cards.defer_evidence(workspace_id, evidence_id, reason)

    def build_flash_deck(self, workspace_id: str) -> FlashDeckSnapshot:
        return self._drills.build_flash_deck(workspace_id)

    def submit_flashcard_answer(
        self,
        workspace_id: str,
        card_id: str,
        learner_answer: str = "",
        selected_option_index: int | None = None,
        selected_option_indices: list[int] | None = None,
        fill_blank_answers: dict[str, str] | None = None,
        sort_order: list[int] | None = None,
        assistance_level: str | None = None,
    ) -> FlashcardAttempt:
        return self._drills.submit_flashcard_answer(
            workspace_id,
            card_id,
            learner_answer=learner_answer,
            selected_option_index=selected_option_index,
            selected_option_indices=selected_option_indices,
            fill_blank_answers=fill_blank_answers,
            sort_order=sort_order,
            assistance_level=assistance_level,
        )

    def apply_review_queue_action(
        self,
        workspace_id: str,
        concept: str,
        action: str,
        *,
        scope: str = "single",
        focus_area: str = "",
        task_hint: str = "",
        note: str = "",
        batch_limit: int = 4,
        verified_recall: bool = False,
        rating: str | None = None,
        skip_card_fsrs: bool = False,
        idempotency_key: str = "",
    ) -> list[ReviewQueueAction]:
        return self._drills.apply_review_queue_action(
            workspace_id,
            concept,
            action,
            scope=scope,
            focus_area=focus_area,
            task_hint=task_hint,
            note=note,
            batch_limit=batch_limit,
            verified_recall=verified_recall,
            rating=rating,
            skip_card_fsrs=skip_card_fsrs,
            idempotency_key=idempotency_key,
        )

    def record_training_handoff_reflection(self, **kwargs: Any) -> dict[str, Any]:
        return self._handoff.record_training_handoff_reflection(**kwargs)

    def return_training_handoff(self, **kwargs: Any) -> dict[str, Any]:
        return self._handoff.return_training_handoff(**kwargs)

    def rebind_training_handoff(self, workspace_id: str, card_id: str) -> dict[str, Any]:
        return self._handoff.rebind_training_handoff(workspace_id, card_id)

    def record_training_practice_evaluation_result(self, **kwargs: Any) -> dict[str, Any]:
        return self._outcomes.record_training_practice_evaluation_result(**kwargs)

    def create_and_activate_review_card(
        self,
        workspace_id: str,
        **kwargs: Any,
    ) -> dict[str, Any]:
        return _create_and_activate_review_card(self, workspace_id, **kwargs)

    def create_and_activate_practice_card(
        self,
        workspace_id: str,
        **kwargs: Any,
    ) -> dict[str, Any]:
        return _create_and_activate_practice_card(self, workspace_id, **kwargs)

    def materialize_review_card_for_concept(
        self,
        workspace_id: str,
        *,
        concept: str,
        focus_area: str = "",
        task_hint: str = "",
        response_language: str | None = None,
        card_generator: Any | None = None,
    ) -> TrainingCardCandidateSnapshot:
        return _materialize_review_card_for_concept(
            self,
            workspace_id,
            concept=concept,
            focus_area=focus_area,
            task_hint=task_hint,
            response_language=response_language,
            card_generator=card_generator,
        )
