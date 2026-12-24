"""Memory service core: construction, lazy collaborators, cache invalidation and hooks."""

from __future__ import annotations

import sqlite3
import threading
from datetime import datetime
from functools import cached_property
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from .models import (
        MasteryRecord,
    )

from ....core.event_ledger import EventLedgerService
from ....core.identity import IdentityService
from ....core.models import (
    ResourceRecord,
)
from ....features.learning.training.card_lifecycle import CardLifecycleCoordinator
from ....features.learning.training.drills_and_labs import DrillsAndLabsCoordinator
from ....features.learning.training.handoff_return import HandoffReturnCoordinator
from ....features.learning.training.outcomes import LearningOutcomesCoordinator
from ....features.learning.training.reliability import TrainingReliabilityCoordinator
from ....features.library.resources.asset_library import AssetLibraryService
from ...repository import TrainerRepository
from .models import utc_now
from .personal_memory import PersonalMemoryService
from .proactive_review import (
    REVIEW_INTERVENTION_KEY,
    merge_review_engagement,
    merge_review_refusal,
)
from .review_scheduler import ReviewRating, ReviewScheduler
from .snapshot_derivation import CoachingAdaptation
from .structured_memory_service import StructuredMemoryService as StructuredMemoryService
from .teaching_assets import TeachingAssetCatalog
from .transfer_skills import TransferSkillsCoordinator
from .turn_memory import TurnMemoryCoordinator


class MemoryServiceCore:

    """Unified facade over human-centric personal memory, workspace lanes, and training coordination."""

    # Implemented by a later link of this split class; declared here so every
    # link type-checks against the same signatures.
    @cached_property
    def _adaptation(self) -> CoachingAdaptation:
        ...
    @cached_property
    def _cards(self) -> CardLifecycleCoordinator:
        ...
    @cached_property
    def _catalog(self) -> TeachingAssetCatalog:
        ...
    @staticmethod
    def _coach_defaults_from_workspace(workspace: dict[str, Any]) -> dict[str, Any]:
        ...
    @cached_property
    def _drills(self) -> DrillsAndLabsCoordinator:
        ...
    @cached_property
    def _handoff(self) -> HandoffReturnCoordinator:
        ...
    @cached_property
    def _outcomes(self) -> LearningOutcomesCoordinator:
        ...
    @cached_property
    def _reliability(self) -> TrainingReliabilityCoordinator:
        ...
    def _structured_for(self, workspace_id: str) -> StructuredMemoryService:
        ...
    @cached_property
    def _transfer(self) -> TransferSkillsCoordinator:
        ...
    @cached_property
    def _turn_memory(self) -> TurnMemoryCoordinator:
        ...

    _GLOBAL_PROMOTABLE_OUTCOMES = TransferSkillsCoordinator._GLOBAL_PROMOTABLE_OUTCOMES

    _GLOBAL_FAILURE_OUTCOMES = TransferSkillsCoordinator._GLOBAL_FAILURE_OUTCOMES

    def __init__(
        self,
        repository: TrainerRepository,
        structured: StructuredMemoryService | None = None,
        *,
        event_ledger: EventLedgerService | None = None,
    ) -> None:
        self.repository = repository
        self._event_ledger = event_ledger
        self._attempt_store: Any | None = None
        self._asset_library = AssetLibraryService(repository)
        self.identity_service = IdentityService(
            repository,
            ledger=event_ledger,
            fallback_data_dir=repository.database_path.parent,
        )
        self.personal_memory_service = PersonalMemoryService(
            repository,
            ledger=event_ledger,
            identity_service=self.identity_service,
        )
        self.personal_memory_service.set_on_mutated_hook(self._on_personal_memory_mutated)
        self._structured_by_workspace: dict[str, StructuredMemoryService] = {}
        self._structured_revisions: dict[str, int] = {}
        self._structured_baselines: dict[str, dict[str, Any]] = {}
        self._structured_db_tokens: dict[str, tuple[int, int, int]] = {}
        self._default_structured = structured
        self._review_scheduler = ReviewScheduler()
        self._resource_dedupe_hook: Callable[[list[ResourceRecord]], list[ResourceRecord]] | None = None
        self._card_ledger: list[dict[str, Any]] = []
        self._authoritative_training_handoffs: dict[tuple[str, str], Any] = {}
        self._training_handoff_records: dict[str, Any] = {}
        self._persist_generation = 0
        self._snapshot_cache: dict[str, list[Any]] = {}
        self._deferred_write_depth: dict[str, int] = {}
        self._deferred_write_dirty: set[str] = set()
        self._deferred_tx_callbacks: dict[str, list[Callable[[sqlite3.Connection | None], None]]] = {}
        self._structured_locks: dict[str, threading.RLock] = {}
        self._structured_locks_guard = threading.Lock()

    @staticmethod
    def _now() -> datetime:
        return utc_now()

    def _process_mastery_again(self, mastery: MasteryRecord) -> MasteryRecord:
        return self._review_scheduler.process_mastery_review(mastery, ReviewRating.AGAIN)

    def _apply_review_queue_intervention(
        self,
        structured: StructuredMemoryService,
        *,
        action: str,
        now: datetime,
    ) -> None:
        current = structured._workspace.get(REVIEW_INTERVENTION_KEY)
        if action in {"snooze", "skip"}:
            state = merge_review_refusal(current, now=now, reason=f"queue_{action}")
        elif action in {"accept", "reset", "done"}:
            state = merge_review_engagement(current, now=now)
        else:
            return
        structured.update_workspace(review_intervention=state, last_active_at=now.isoformat())

    def exclude_workspaces_from_transfer_promotion(self, workspace_ids: list[str]) -> list[str]:
        return self._transfer.exclude_workspaces_from_transfer_promotion(workspace_ids)

    def include_workspaces_in_transfer_promotion(self, workspace_ids: list[str]) -> list[str]:
        return self._transfer.include_workspaces_in_transfer_promotion(workspace_ids)

    def _should_promote_verified_outcome_to_global(self, **kwargs: Any) -> bool:
        return self._transfer._should_promote_verified_outcome_to_global(**kwargs)

    def set_resource_dedupe_hook(
        self,
        hook: Callable[[list[ResourceRecord]], list[ResourceRecord]],
    ) -> None:
        self._resource_dedupe_hook = hook

    def set_library_root_resolver(
        self,
        resolver: Callable[[str | None], Path | None] | None,
    ) -> None:
        self.identity_service.set_library_root_resolver(resolver)

    def _invalidate_snapshot_cache(self) -> None:
        self._persist_generation += 1
        self._snapshot_cache.clear()

    def _on_personal_memory_mutated(
        self, *, scope: str = "global", workspace_id: str = "", deleted_text: str = ""
    ) -> None:
        """Invalidate caches and scrub matching legacy preference mirrors on forget/delete."""
        self._invalidate_snapshot_cache()
        norm_deleted = " ".join(str(deleted_text or "").casefold().split())
        if not norm_deleted:
            return
        if scope == "global":
            gm = self.repository.ensure_default_global_memory()
            kept_prefs = {
                k: v for k, v in gm.preferences.items()
                if " ".join(str(v or "").casefold().split()) != norm_deleted
                and " ".join(str(k or "").casefold().split()) != norm_deleted
            }
            if len(kept_prefs) != len(gm.preferences):
                self.repository.save_global_memory(
                    gm.model_copy(update={"preferences": kept_prefs, "updated_at": utc_now().isoformat()})
                )
        target_workspaces = (
            list(self._structured_by_workspace.keys())
            if (scope == "global" or scope.startswith("domain:"))
            else ([workspace_id] if workspace_id else [])
        )
        for ws in target_workspaces:
            structured = self._structured_by_workspace.get(ws)
            if structured is None:
                continue
            prefs = getattr(structured, "_preferences", None)
            if isinstance(prefs, dict):
                stale_keys = [
                    k for k, v in prefs.items()
                    if norm_deleted in " ".join(str(getattr(v, "note", "") or getattr(v, "value", "") or "").casefold().split())
                ]
                for sk in stale_keys:
                    prefs.pop(sk, None)
                if stale_keys:
                    persist_fn = getattr(self, "_persist_structured", None)
                    if callable(persist_fn):
                        persist_fn(ws)
