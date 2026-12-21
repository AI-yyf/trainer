"""Memory service facade composing personal, semantic, structured, review, and training domains."""

from __future__ import annotations

from functools import cached_property
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ....core.models import (
        EvidenceItem,
    )
    from .models import (
        LearningOutcomeRecord,
    )

from ....core.models import (
    MemorySnapshot,
)
from ....features.learning.training.card_lifecycle import CardLifecycleCoordinator
from ....features.learning.training.drills_and_labs import DrillsAndLabsCoordinator
from ....features.learning.training.handoff_return import HandoffReturnCoordinator
from ....features.learning.training.outcomes import LearningOutcomesCoordinator
from ....features.learning.training.plan_runtime import PlanRuntimeCoordinator
from ....features.learning.training.reliability import TrainingReliabilityCoordinator
from .memory_service_training import MemoryServiceTraining
from .proactive_review import (
    record_chat_demonstrated_concepts,
)
from .semantic import SemanticMemoryService as SemanticMemoryService
from .snapshot_builder import build_memory_snapshot
from .snapshot_derivation import CoachingAdaptation
from .structured_memory_service import StructuredMemoryService as StructuredMemoryService
from .teaching_assets import TeachingAssetCatalog
from .transfer_skills import TransferSkillsCoordinator
from .turn_memory import TurnMemoryCoordinator


class MemoryService(MemoryServiceTraining):

    def _record_training_practice_evaluation_result_body(self, **kwargs: Any) -> dict[str, Any]:
        return self._outcomes._record_training_practice_evaluation_result_body(**kwargs)

    def record_learning_outcome(self, **kwargs: Any) -> LearningOutcomeRecord:
        return self._outcomes.record_learning_outcome(**kwargs)

    def persist_plan_runtime_recovery(self, workspace_id: str, **kwargs: Any) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_recovery(workspace_id, **kwargs)

    def bind_explicit_generated_plan(self, workspace_id: str, plan: Any) -> dict[str, Any] | None:
        return self._plan_runtime.bind_explicit_generated_plan(workspace_id, plan)

    def clear_workspace_plan(
        self,
        workspace_id: str,
        *,
        reason: str = "",
        delete_persisted: bool = True,
    ) -> None:
        return self._plan_runtime.clear_workspace_plan(
            workspace_id,
            reason=reason,
            delete_persisted=delete_persisted,
        )

    def persist_plan_runtime_resume(self, workspace_id: str, **kwargs: Any) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_resume(workspace_id, **kwargs)

    def enqueue_waiting_verify_evidence(
        self,
        workspace_id: str,
        runtime: dict[str, Any] | None,
    ) -> EvidenceItem | None:
        return self._plan_runtime.enqueue_waiting_verify_evidence(workspace_id, runtime)

    def enqueue_waiting_composer_evidence(self, workspace_id: str, submitted_text: str) -> EvidenceItem | None:
        return self._plan_runtime.enqueue_waiting_composer_evidence(workspace_id, submitted_text)

    def persist_plan_runtime_advance_after_adopt(
        self,
        workspace_id: str,
        evidence: Any,
        *,
        request_id: str = "",
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_advance_after_adopt(
            workspace_id, evidence, request_id=request_id,
        )

    def persist_plan_runtime_advance_after_verify(
        self,
        workspace_id: str,
        plan: Any,
        *,
        request_id: str = "",
        replanned_after_failure: bool = False,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_advance_after_verify(
            workspace_id, plan, request_id=request_id, replanned_after_failure=replanned_after_failure,
        )

    def persist_verify_plan_advance_stamp(
        self,
        workspace_id: str,
        advance: dict[str, Any],
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_verify_plan_advance_stamp(workspace_id, advance)

    def _training_handoff_owner_card_id(self, workspace_id: str) -> str:
        return self._plan_runtime._training_handoff_owner_card_id(workspace_id)

    def live_selected_training_card_id(self, workspace_id: str) -> str:
        return self._plan_runtime.live_selected_training_card_id(workspace_id)

    def schedule_live_training_card_fsrs_after_verify(
        self,
        workspace_id: str,
        *,
        training_card_id: str,
        passed: bool,
        require_live: bool = True,
        rating: str | None = None,
        assistance_level: str = "independent",
    ) -> dict[str, Any] | None:
        return self._plan_runtime.schedule_live_training_card_fsrs_after_verify(
            workspace_id,
            training_card_id=training_card_id,
            passed=passed,
            require_live=require_live,
            rating=rating,
            assistance_level=assistance_level,
        )

    def schedule_training_card_recall(
        self,
        workspace_id: str,
        *,
        training_card_id: str,
        passed: bool,
        rating: str | None = None,
        replace_last_review: bool = False,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.schedule_training_card_recall(
            workspace_id,
            training_card_id=training_card_id,
            passed=passed,
            rating=rating,
            replace_last_review=replace_last_review,
        )

    def record_chat_demonstrated_concepts(
        self,
        workspace_id: str,
        *,
        user_message: str,
        reply_content: str,
        turn_key: str,
        scenario: str = "",
        active_focus: str = "",
        closed_book: bool = False,
        response_language: str | None = None,
    ) -> list[dict[str, Any]]:
        return record_chat_demonstrated_concepts(
            self,
            workspace_id,
            user_message=user_message,
            reply_content=reply_content,
            turn_key=turn_key,
            scenario=scenario,
            active_focus=active_focus,
            closed_book=closed_book,
            response_language=response_language,
        )

    @cached_property
    def _adaptation(self) -> CoachingAdaptation:
        return CoachingAdaptation(self)

    @cached_property
    def _catalog(self) -> TeachingAssetCatalog:
        return TeachingAssetCatalog(self)

    @cached_property
    def _turn_memory(self) -> TurnMemoryCoordinator:
        return TurnMemoryCoordinator(self)

    @cached_property
    def _transfer(self) -> TransferSkillsCoordinator:
        return TransferSkillsCoordinator(self)

    @cached_property
    def _reliability(self) -> TrainingReliabilityCoordinator:
        return TrainingReliabilityCoordinator(self)

    @cached_property
    def _cards(self) -> CardLifecycleCoordinator:
        return CardLifecycleCoordinator(self)

    @cached_property
    def _drills(self) -> DrillsAndLabsCoordinator:
        return DrillsAndLabsCoordinator(self)

    @cached_property
    def _handoff(self) -> HandoffReturnCoordinator:
        return HandoffReturnCoordinator(self)

    @cached_property
    def _outcomes(self) -> LearningOutcomesCoordinator:
        return LearningOutcomesCoordinator(self)

    @cached_property
    def _plan_runtime(self) -> PlanRuntimeCoordinator:
        return PlanRuntimeCoordinator(self)

    def snapshot(self, workspace_id: str, *, readonly: bool = False) -> MemorySnapshot:
        return build_memory_snapshot(self, workspace_id, readonly=readonly)
