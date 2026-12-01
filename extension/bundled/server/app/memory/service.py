from __future__ import annotations

import logging
import sqlite3
from collections.abc import Mapping
from contextlib import contextmanager
from datetime import datetime
from functools import cached_property
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Literal

if TYPE_CHECKING:
    from ..core.models import (
        ActiveCardSelectionResult,
        CardStatusTransitionResponse,
        DependencySkillMapHistoryEntry,
        EvidenceAdoptResponse,
        EvidenceItem,
        EvidenceQueueSnapshot,
        FlashcardAttempt,
        FlashDeckSnapshot,
        LearningPlan,
        ReviewArtifactHistoryEntry,
        ReviewArtifactSnapshot,
        ReviewQueueAction,
        ReviewQueueItem,
        ScenarioLab,
        ScenarioLabHistoryEntry,
        TheoryDrillHistoryEntry,
        TheoryDrillSnapshot,
        WorkspaceUnderstandingSnapshot,
    )
    from ..pedagogy.material_recommendation import MaterialRoutingDecision
    from .models import (
        LearningOutcomeRecord,
        PreferenceRecord,
        UserFeedbackRecord,
        WeaknessRecord,
    )
    from .models import (
        MemorySnapshot as LaneMemorySnapshot,
    )

from ..core.event_ledger import (
    EventLedgerService,
)
from ..core.identity import IdentityService
from ..core.models import (
    CoachDefaults,
    DependencySkillMapSnapshot,
    GlobalMemory,
    GlobalUserProfile,
    GlobalUserProfileUpdateRequest,
    MemorySnapshot,
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemoryProvenance,
    PersonalMemorySearchHit,
    PersonalMemoryStatus,
    ProjectProfileOverride,
    ResourceRecord,
    TeachingKnowledgeAsset,
    TrainingCardCandidateSnapshot,
    UserIdentityFileInfo,
    UserIdentityFilesSnapshot,
    UserProfile,
    UserRelationshipMaturity,
)
from ..core.workspace_plan_chrome import CURRENT_TASK_KEY
from ..core.workspace_runtime_records import normalize_latest_current_task
from ..core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    select_plan_runtime_for_scope,
)
from ..core.workspace_snapshot_overlay import live_training_persist_chrome
from ..db.repository import TrainerRepository
from ..resources.asset_library import AssetLibraryService
from ..training.handoff import (
    TrainingHandoffGenerator,
)
from .cards_and_evidence import CardsAndEvidenceCoordinator
from .dependency_skills import DependencySkillsCoordinator
from .drills_and_reflection import DrillsAndReflectionCoordinator
from .learning_outcomes import LearningOutcomesCoordinator
from .models import (
    utc_now,
)
from .personal_memory import PersonalMemoryService
from .plan_runtime_coordinator import PlanRuntimeCoordinator
from .review_scheduler import ReviewScheduler
from .semantic_helpers import SemanticMemoryService as SemanticMemoryService
from .snapshot_builder import build_memory_snapshot
from .snapshot_derivation import (
    CoachingAdaptation,
)
from .structured_memory_service import StructuredMemoryService as StructuredMemoryService
from .teaching_asset_catalog import TeachingAssetCatalog
from .training_handoff_return import TrainingHandoffReturnCoordinator
from .training_reliability import TrainingReliabilityCoordinator
from .transfer_skills import TransferSkillsCoordinator
from .workspace_state_coordinator import WorkspaceStateCoordinator

logger = logging.getLogger(__name__)


class MemoryService:
    def __init__(self, repository: TrainerRepository, structured: StructuredMemoryService | None = None,
                 *, event_ledger: EventLedgerService | None = None) -> None:
        self.repository = repository
        self._event_ledger = event_ledger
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
        self._structured_by_workspace: dict[str, StructuredMemoryService] = {}
        # The revision this process loaded, and the payload it loaded it from.
        # They let a write tell "the stored record changed under me" from
        # "nothing else touched it", so two sidecars on one LibraryRoot do not
        # erase each other's keys.
        self._structured_revisions: dict[str, int] = {}
        self._structured_baselines: dict[str, dict[str, Any]] = {}
        self._default_structured = structured
        self._review_scheduler = ReviewScheduler()
        self._resource_dedupe_hook: Callable[[list[ResourceRecord]], list[ResourceRecord]] | None = None
        self._card_ledger: list[dict[str, Any]] = []
        self._authoritative_training_handoffs: dict[tuple[str, str], Any] = {}
        self._training_handoff_records: dict[str, Any] = {}
        # Per-workspace memoization of snapshot(): every lane/repository mutation
        # funnels through _persist_structured (MemoryService-owned counter) or a
        # direct TrainerRepository write (write_generation), so a cache entry is
        # reused only while both counters are unchanged. A 1s wall-clock bucket
        # keeps clock-derived derivations (FSRS due reviews) effectively fresh.
        self._persist_generation = 0
        self._snapshot_cache: dict[str, list[Any]] = {}
        # One training event fans out into memory, card, mastery and review
        # writes. A batch defers those individual structured-memory writes so
        # the event lands as one revision instead of a chain of partial ones.
        self._deferred_write_depth: dict[str, int] = {}
        self._deferred_write_dirty: set[str] = set()
        self._deferred_tx_callbacks: dict[str, list[Callable[[sqlite3.Connection | None], None]]] = {}


    @cached_property
    def _adaptation(self) -> CoachingAdaptation:
        return CoachingAdaptation(self)

    @cached_property
    def _catalog(self) -> TeachingAssetCatalog:
        return TeachingAssetCatalog(self)

    @cached_property
    def _handoff_return(self) -> TrainingHandoffReturnCoordinator:
        return TrainingHandoffReturnCoordinator(self)

    @cached_property
    def _reliability(self) -> TrainingReliabilityCoordinator:
        return TrainingReliabilityCoordinator(self)

    @cached_property
    def _cards(self) -> CardsAndEvidenceCoordinator:
        return CardsAndEvidenceCoordinator(self)

    @cached_property
    def _drills(self) -> DrillsAndReflectionCoordinator:
        return DrillsAndReflectionCoordinator(self)

    @cached_property
    def _outcomes(self) -> LearningOutcomesCoordinator:
        return LearningOutcomesCoordinator(self)

    @cached_property
    def _workspace_recovery(self) -> WorkspaceStateCoordinator:
        return WorkspaceStateCoordinator(self)

    @cached_property
    def _plan_runtime(self) -> PlanRuntimeCoordinator:
        return PlanRuntimeCoordinator(self)

    @cached_property
    def _dependency_skills(self) -> DependencySkillsCoordinator:
        return DependencySkillsCoordinator(self)

    @cached_property
    def _transfer(self) -> TransferSkillsCoordinator:
        return TransferSkillsCoordinator(self)

    _GLOBAL_PROMOTABLE_OUTCOMES = TransferSkillsCoordinator._GLOBAL_PROMOTABLE_OUTCOMES
    _GLOBAL_FAILURE_OUTCOMES = TransferSkillsCoordinator._GLOBAL_FAILURE_OUTCOMES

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

    # -- Human-centric personal identity & memory facades --------------------

    def global_user_profile(self, *, owner_id: str | None = None) -> GlobalUserProfile:
        return self.personal_memory_service.get_profile(owner_id=owner_id)

    def update_global_user_profile(
        self,
        request: GlobalUserProfileUpdateRequest | dict[str, Any] | None = None,
        *,
        owner_id: str | None = None,
        workspace_id: str | None = None,
        session_id: str | None = None,
        actor: str = "user",
        **fields: Any,
    ) -> GlobalUserProfile:
        updated = self.personal_memory_service.update_profile(
            request,
            owner_id=owner_id,
            workspace_id=workspace_id,
            session_id=session_id,
            actor=actor,
            **fields,
        )
        self._invalidate_snapshot_cache()
        return updated

    def project_profile_override(
        self,
        workspace_id: str,
    ) -> ProjectProfileOverride | None:
        return self.personal_memory_service.get_project_override(workspace_id)

    def effective_profile(self, workspace_id: str | None = None) -> UserProfile | None:
        return self.personal_memory_service.effective_user_profile(workspace_id)

    def list_personal_memories(
        self,
        *,
        kind: PersonalMemoryKind | None = None,
        scope: str | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
        limit: int = 200,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        return self.personal_memory_service.list_items(
            kind=kind,
            scope=scope,
            status=status,
            include_inactive=include_inactive,
            limit=limit,
            owner_id=owner_id,
        )

    def search_personal_memories(
        self,
        query: str,
        *,
        kind: PersonalMemoryKind | None = None,
        scope: str | None = None,
        workspace_id: str = "",
        limit: int = 12,
        owner_id: str | None = None,
    ) -> list[PersonalMemorySearchHit]:
        return self.personal_memory_service.search(
            query,
            kind=kind,
            scope=scope,
            workspace_id=workspace_id,
            limit=limit,
            owner_id=owner_id,
        )

    def remember_personal_memory(
        self,
        *,
        kind: PersonalMemoryKind,
        content: str,
        title: str = "",
        scope: str = "global",
        evidence_summary: str = "",
        provenance: PersonalMemoryProvenance = "explicit_user",
        confidence: float = 1.0,
        source_workspace_id: str = "",
        source_session_id: str = "",
        supersede_id: str | None = None,
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> PersonalMemoryItem:
        saved = self.personal_memory_service.remember(
            kind=kind,
            content=content,
            title=title,
            scope=scope,
            evidence_summary=evidence_summary,
            provenance=provenance,
            confidence=confidence,
            source_workspace_id=source_workspace_id,
            source_session_id=source_session_id,
            supersede_id=supersede_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return saved

    def confirm_personal_memory(
        self,
        memory_id: str,
        *,
        confidence: float | None = None,
        evidence_summary: str | None = None,
        provenance: PersonalMemoryProvenance | None = None,
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> PersonalMemoryItem:
        saved = self.personal_memory_service.confirm(
            memory_id,
            confidence=confidence,
            evidence_summary=evidence_summary,
            provenance=provenance,
            workspace_id=workspace_id,
            session_id=session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return saved

    def update_personal_memory(
        self,
        memory_id: str,
        *,
        kind: PersonalMemoryKind | None = None,
        scope: str | None = None,
        title: str | None = None,
        content: str | None = None,
        evidence_summary: str | None = None,
        confidence: float | None = None,
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        saved = self.personal_memory_service.update(
            memory_id,
            kind=kind,
            scope=scope,
            title=title,
            content=content,
            evidence_summary=evidence_summary,
            confidence=confidence,
            workspace_id=workspace_id,
            session_id=session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return saved

    def supersede_personal_memory(
        self,
        old_memory_id: str,
        *,
        content: str,
        kind: PersonalMemoryKind | None = None,
        title: str | None = None,
        scope: str | None = None,
        evidence_summary: str = "",
        provenance: PersonalMemoryProvenance = "explicit_user",
        confidence: float = 1.0,
        source_workspace_id: str = "",
        source_session_id: str = "",
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> tuple[PersonalMemoryItem, PersonalMemoryItem]:
        result = self.personal_memory_service.supersede(
            old_memory_id,
            content=content,
            kind=kind,
            title=title,
            scope=scope,
            evidence_summary=evidence_summary,
            provenance=provenance,
            confidence=confidence,
            source_workspace_id=source_workspace_id,
            source_session_id=source_session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return result

    def delete_personal_memory(
        self,
        memory_id: str,
        *,
        reason: str = "",
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        deleted = self.personal_memory_service.delete(
            memory_id,
            reason=reason,
            workspace_id=workspace_id,
            session_id=session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return deleted

    def list_teaching_insights(
        self,
        *,
        domain: str | None = None,
        workspace_id: str | None = None,
        limit: int = 50,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        return self.personal_memory_service.list_teaching_insights(
            domain=domain,
            workspace_id=workspace_id,
            limit=limit,
            owner_id=owner_id,
        )

    def user_relationship_maturity(
        self,
        *,
        owner_id: str | None = None,
    ) -> UserRelationshipMaturity:
        return self.personal_memory_service.relationship_maturity(owner_id=owner_id)

    def get_soul(self, workspace_id: str | None = None) -> str:
        return self.identity_service.get_soul(workspace_id)

    def update_soul(
        self,
        content: str,
        *,
        workspace_id: str | None = None,
        session_id: str | None = None,
        actor: str = "user",
        owner_id: str | None = None,
    ) -> UserIdentityFileInfo:
        info = self.identity_service.update_soul(
            content,
            workspace_id=workspace_id,
            session_id=session_id,
            actor=actor,
            owner_id=owner_id,
        )
        self._invalidate_snapshot_cache()
        return info

    def identity_files(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
        include_content: bool = True,
    ) -> UserIdentityFilesSnapshot:
        return self.identity_service.snapshot(
            workspace_id,
            owner_id=owner_id,
            materialize_if_missing=True,
            include_content=include_content,
        )

    def global_memory(self) -> GlobalMemory:
        return self.repository.ensure_default_global_memory()

    def update_global_memory(
        self,
        *,
        preferences: dict[str, str] | None = None,
        long_term_goals: list[str] | None = None,
    ) -> GlobalMemory:
        current = self.global_memory()
        next_preferences = (
            {
                str(key).strip(): str(value).strip()
                for key, value in preferences.items()
                if str(key).strip()
            }
            if preferences is not None
            else dict(current.preferences)
        )
        next_goals = list(long_term_goals) if long_term_goals is not None else list(current.long_term_goals)
        updated = GlobalMemory(
            ownerId=current.owner_id,
            preferences=next_preferences,
            longTermGoals=next_goals,
            capabilityProfile=current.capability_profile,
            growthHistory=current.growth_history,
            createdAt=current.created_at,
            updatedAt=utc_now().isoformat(),
        )
        self.repository.save_global_memory(updated)
        if long_term_goals is not None:
            self.personal_memory_service.update_profile(
                owner_id=current.owner_id,
                long_term_goals=next_goals,
            )
        if preferences is not None:
            for key, value in next_preferences.items():
                if key and value:
                    self.personal_memory_service.remember(
                        kind="preference",
                        title=key,
                        content=value,
                        scope="global",
                        evidence_summary="Updated via global_memory preferences",
                        provenance="explicit_user",
                        confidence=0.95,
                        owner_id=current.owner_id,
                        actor="user",
                    )
        self._invalidate_snapshot_cache()
        return updated



    def _iter_structured_workspaces(self) -> list[tuple[str, StructuredMemoryService]]:
        loaded: dict[str, StructuredMemoryService] = {}
        for workspace_id, structured in self._structured_by_workspace.items():
            loaded[workspace_id] = structured
        for workspace_id, payload in self.repository.list_structured_memory():
            if workspace_id in loaded:
                continue
            loaded[workspace_id] = StructuredMemoryService.from_state(payload)
        return list(loaded.items())















    def _canonical_workspace_id(self, workspace_id: str) -> str:
        """Resolve a legacy workspace path to its provisioned project context.

        The same project can be addressed by its folder path (the visible
        session) or by its provisioned context id (training/plan writes). Both
        must read and persist one structured-memory row, otherwise review
        queues and mastery written by training are invisible to the chat
        session that started from the folder path.
        """
        resolved = self.repository.resolve_context_id(workspace_id)
        return resolved or workspace_id

    def _structured_for(self, workspace_id: str) -> StructuredMemoryService:
        workspace_id = self._canonical_workspace_id(workspace_id)
        existing = self._structured_by_workspace.get(workspace_id)
        if existing is not None:
            return existing

        if self._default_structured is not None and not self._structured_by_workspace:
            structured = self._default_structured
            self._default_structured = None
            self._structured_baselines[workspace_id] = structured.export_state()
        else:
            entry = self.repository.load_structured_memory_entry(workspace_id)
            payload, revision = entry if entry is not None else (None, 0)
            structured = StructuredMemoryService.from_state(payload)
            self._structured_revisions[workspace_id] = revision
            # The baseline is the raw row, not the normalized export: fields
            # ``from_state`` repairs while loading (for example a stripped
            # verification artifact restored from trusted persistence) must
            # count as this process's changes and survive the next merge.
            self._structured_baselines[workspace_id] = (
                payload if payload is not None else structured.export_state()
            )
        self._structured_by_workspace[workspace_id] = structured
        return structured

    @contextmanager
    def structured_write_batch(self, workspace_id: str):
        """Land every structured-memory mutation in this block as one write.

        Nested ``_persist_structured`` calls only mark the workspace dirty; the
        outermost successful block writes once. An exception discards the
        pending write so a half-finished cross-domain event is not persisted.
        The snapshot generation still advances per mutation, so in-memory
        readers inside the block never see a stale cache.
        """
        key = self._canonical_workspace_id(workspace_id)
        depth = self._deferred_write_depth.get(key, 0)
        self._deferred_write_depth[key] = depth + 1
        try:
            yield
        except BaseException:
            if depth == 0:
                self._deferred_write_depth.pop(key, None)
                self._deferred_write_dirty.discard(key)
                self._deferred_tx_callbacks.pop(key, None)
            else:
                self._deferred_write_depth[key] = depth
            raise
        else:
            if depth == 0:
                self._deferred_write_depth.pop(key, None)
                if key in self._deferred_write_dirty:
                    self._deferred_write_dirty.remove(key)
                    self._persist_structured(key)
                else:
                    self._deferred_tx_callbacks.pop(key, None)
            else:
                self._deferred_write_depth[key] = depth

    def _persist_structured(
        self,
        workspace_id: str,
        *,
        in_tx: Callable[[sqlite3.Connection | None], None] | None = None,
        skip_if_unchanged: bool = False,
    ) -> None:
        workspace_id = self._canonical_workspace_id(workspace_id)
        if self._deferred_write_depth.get(workspace_id, 0) > 0:
            self._persist_generation += 1
            self._deferred_write_dirty.add(workspace_id)
            if in_tx is not None:
                self._deferred_tx_callbacks.setdefault(workspace_id, []).append(in_tx)
            return
        callbacks = self._deferred_tx_callbacks.pop(workspace_id, [])
        if in_tx is not None:
            callbacks = [*callbacks, in_tx]
        structured = self._structured_for(workspace_id)
        state = structured.export_state()
        if (
            skip_if_unchanged
            and not callbacks
            and self._structured_revisions.get(workspace_id, 0) > 0
            and workspace_id in self._structured_baselines
            and self._structured_baselines[workspace_id] == state
        ):
            return
        self._persist_generation += 1
        expected_revision = self._structured_revisions.get(workspace_id)
        persistent_ledger = (
            self._event_ledger is not None and self._event_ledger.has_persistent_store
        )

        def _run_callbacks(connection: sqlite3.Connection | None) -> None:
            for callback in callbacks:
                callback(connection)

        revision, stored = self.repository.save_structured_memory(
            workspace_id,
            state,
            expected_revision=expected_revision,
            base_payload=self._structured_baselines.get(workspace_id),
            on_commit_in_tx=_run_callbacks if callbacks and persistent_ledger else None,
        )
        if callbacks and not persistent_ledger:
            _run_callbacks(None)
        if expected_revision is not None and revision != expected_revision + 1:
            # Another sidecar wrote this workspace since our last write; only
            # the parts of our state that changed were applied over its copy.
            logger.warning(
                "Structured memory for %s advanced from revision %s to %s while "
                "another sidecar was writing; merged our changes into it.",
                workspace_id,
                expected_revision,
                revision,
            )
        self._structured_revisions[workspace_id] = revision
        # The baseline is what *this* process last exported, not what was
        # stored: the cache still lacks the other sidecar's additions, so the
        # next write must keep merging instead of reading those additions as
        # deletions. See TrainerRepository._merge_structured_state.
        self._structured_baselines[workspace_id] = state



    @staticmethod
    def _coach_defaults_from_workspace(workspace: dict[str, Any]) -> dict[str, Any]:
        defaults = workspace.get("coach_defaults")
        return defaults if isinstance(defaults, dict) else {}

    def _coach_defaults_workspace_patch(
        self,
        structured: "StructuredMemoryService",
        coach_defaults: CoachDefaults,
    ) -> dict[str, Any]:
        """Merge incoming coach defaults into the stored record.

        Turn/settings payloads may carry a partial CoachDefaults (older clients,
        or lanes that only touch a subset of fields). Storing a bare model_dump
        would silently reset untouched fields — including custom_skills — back
        to defaults, so only explicitly provided fields overwrite the snapshot.
        """
        dumped = coach_defaults.model_dump(exclude_unset=True)
        existing = self._coach_defaults_from_workspace(structured.snapshot().workspace)
        existing_toggles = existing.get("workspace_memory_toggles")
        incoming_toggles = dumped.get("workspace_memory_toggles")
        if isinstance(existing_toggles, dict) and isinstance(incoming_toggles, dict):
            dumped["workspace_memory_toggles"] = {**existing_toggles, **incoming_toggles}
        patch: dict[str, Any] = {"coach_defaults": {**existing, **dumped}}
        for key in (
            "memory_scope",
            "working_set_mode",
            "review_cadence",
            "review_reminder_mode",
            "workspace_memory_toggles",
        ):
            if key in dumped:
                patch[key] = dumped[key]
        return patch

    @staticmethod
    def _workspace_memory_toggles(workspace: dict[str, Any]) -> dict[str, bool]:
        toggles = workspace.get("workspace_memory_toggles")
        if not isinstance(toggles, dict):
            return {"decisions": True, "patterns": True, "resources": True}
        return {
            "decisions": bool(toggles.get("decisions", True)),
            "patterns": bool(toggles.get("patterns", True)),
            "resources": bool(toggles.get("resources", True)),
        }

    @staticmethod
    def _memory_scope(workspace: dict[str, Any]) -> str:
        scope = str(workspace.get("memory_scope") or "").strip()
        return scope or "personal"

    def _resolve_workspace_for_write(self, workspace_id: str | None) -> str:
        if workspace_id:
            return workspace_id
        if self._structured_by_workspace:
            return next(reversed(self._structured_by_workspace))
        if self._default_structured is not None:
            workspace_id = "workspace-default"
            self._structured_by_workspace[workspace_id] = self._default_structured
            self._default_structured = None
            return workspace_id
        return "workspace-default"

    def latest_session_id_for_workspace(self, workspace_id: str) -> str | None:
        structured = self._structured_for(workspace_id)
        snapshot = structured.snapshot()
        candidate_ids: list[str] = []
        if snapshot.session and snapshot.session.session_id:
            candidate_ids.append(snapshot.session.session_id)
        candidate_ids.extend(
            [
                session_id
                for session_id, session in sorted(
                    structured._sessions.items(),
                    key=lambda item: item[1].updated_at,
                    reverse=True,
                )
                if session_id not in candidate_ids
            ]
        )
        restored = self.repository.load_latest_session_by_ids(workspace_id, candidate_ids)
        if restored and isinstance(restored.get("session_id"), str):
            return str(restored["session_id"])
        latest = self.repository.load_latest_session_for_workspace(workspace_id)
        if latest and isinstance(latest.get("session_id"), str):
            return str(latest["session_id"])
        return None









    def _leftover_persist_context(
        self,
        workspace_id: str,
    ) -> tuple[Any, dict[str, Any], str]:
        plan = self.repository.get_latest_plan(workspace_id) if self.repository is not None else None
        structured = self._structured_for(workspace_id)
        workspace = structured._workspace if isinstance(getattr(structured, "_workspace", None), dict) else {}
        recovered = select_plan_runtime_for_scope(
            workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
            workspace_id,
        )
        runtime = recovered if isinstance(recovered, dict) else {}
        task = normalize_latest_current_task(
            workspace.get(CURRENT_TASK_KEY)
            or workspace.get("current_task")
            or workspace.get("currentTask"),
            workspace_id,
        ) or {}
        return plan, runtime, str(task.get("title") or "").strip()

    def _training_handoff_generator(self, workspace_id: str) -> TrainingHandoffGenerator:
        leftover_plan, leftover_runtime, leftover_task_title = self._leftover_persist_context(
            workspace_id
        )
        return TrainingHandoffGenerator(
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )

    def _live_training_persist_chrome(
        self,
        workspace_id: str,
        *,
        card_title: str,
        summary: str = "",
    ) -> dict[str, str]:
        plan, runtime, task_title = self._leftover_persist_context(workspace_id)
        return live_training_persist_chrome(
            plan=plan,
            runtime=runtime,
            existing=runtime,
            task_title=task_title,
            card_title=card_title,
            summary=summary,
        )

    @property
    def structured(self) -> StructuredMemoryService:
        workspace_id = self._resolve_workspace_for_write(None)
        return self._structured_for(workspace_id)

    def snapshot(self, workspace_id: str, *, readonly: bool = False) -> MemorySnapshot:
        return build_memory_snapshot(self, workspace_id, readonly=readonly)

    # -- Composed domain coordinator facades -----------------------------








    def _derive_due_reviews(
        self,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> list[ReviewQueueItem]:
        return self._adaptation._derive_due_reviews(plan, lane_snapshot, weakness_records)


    def _preferred_preference(self, lane_snapshot: LaneMemorySnapshot) -> PreferenceRecord | None:
        return self._adaptation._preferred_preference(lane_snapshot)

    def memory_evidence(self, workspace_id: str, *, limit: int = 5) -> list[str]:
        return self._adaptation.memory_evidence(workspace_id, limit=limit)

    def _build_memory_evidence(self, snapshot: MemorySnapshot, *, limit: int) -> list[str]:
        return self._adaptation._build_memory_evidence(snapshot, limit=limit)






    def teaching_knowledge_catalog(
        self,
        workspace_id: str,
        *,
        snapshot: MemorySnapshot | None = None,
        limit_per_group: int = 3,
    ) -> dict[str, Any]:
        return self._catalog.teaching_knowledge_catalog(workspace_id, snapshot=snapshot, limit_per_group=limit_per_group)



    def _teaching_asset_tokens(self, value: str) -> set[str]:
        return self._catalog._teaching_asset_tokens(value)



    def _teaching_asset_rank(
        self,
        asset: TeachingKnowledgeAsset,
        *,
        workspace_id: str,
        scenario: str,
        normalized_focus: str,
        normalized_query: str,
        focus_tokens: set[str],
        material_routing: MaterialRoutingDecision | None = None,
    ) -> tuple[float, float, float, float, str]:
        return self._catalog._teaching_asset_rank(asset, workspace_id=workspace_id, scenario=scenario, normalized_focus=normalized_focus, normalized_query=normalized_query, focus_tokens=focus_tokens, material_routing=material_routing)








    def list_teaching_assets(
        self,
        workspace_id: str,
        *,
        scope: str | None = None,
        limit: int = 8,
    ) -> list[TeachingKnowledgeAsset]:
        return self._catalog.list_teaching_assets(workspace_id, scope=scope, limit=limit)

    def select_teaching_assets(
        self,
        workspace_id: str,
        *,
        scenario: str | None = None,
        focus_area: str | None = None,
        query: str | None = None,
        scope: str | None = None,
        limit: int = 4,
    ) -> list[TeachingKnowledgeAsset]:
        return self._catalog.select_teaching_assets(workspace_id, scenario=scenario, focus_area=focus_area, query=query, scope=scope, limit=limit)

    def recalled_coaching_memories(
        self,
        workspace_id: str,
        *,
        scenario: str | None = None,
        focus_area: str | None = None,
        query: str | None = None,
        exclude_asset_ids: list[str] | None = None,
        limit: int = 4,
    ) -> list[dict[str, Any]]:
        return self._catalog.recalled_coaching_memories(workspace_id, scenario=scenario, focus_area=focus_area, query=query, exclude_asset_ids=exclude_asset_ids, limit=limit)

    def teaching_asset_library(
        self,
        workspace_id: str,
        *,
        scope: str | None = None,
        scenario: str | None = None,
        focus_area: str | None = None,
        query: str | None = None,
        kind: str | None = None,
        limit: int = 12,
    ) -> dict[str, Any]:
        return self._catalog.teaching_asset_library(workspace_id, scope=scope, scenario=scenario, focus_area=focus_area, query=query, kind=kind, limit=limit)

    def mark_teaching_assets_used(
        self,
        workspace_id: str,
        asset_ids: list[str],
    ) -> list[TeachingKnowledgeAsset]:
        return self._catalog.mark_teaching_assets_used(workspace_id, asset_ids)

    def record_teaching_asset_effectiveness(
        self,
        workspace_id: str | None,
        *,
        asset_ids: list[str],
        outcome: str,
        scenario: str = "",
        effective_at: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        return self._catalog.record_teaching_asset_effectiveness(workspace_id, asset_ids=asset_ids, outcome=outcome, scenario=scenario, effective_at=effective_at)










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
        return self._reliability.cancel_training_reliability(workspace_id, request_id=request_id, command_id=command_id, card_id=card_id)

    def recover_training_reliability(
        self,
        workspace_id: str,
        *,
        request_id: str,
        revision: int = 0,
        timeout_ms: int = 30_000,
    ) -> dict[str, Any]:
        return self._reliability.recover_training_reliability(workspace_id, request_id=request_id, revision=revision, timeout_ms=timeout_ms)

    def expire_training_reliability(self, workspace_id: str) -> dict[str, Any]:
        return self._reliability.expire_training_reliability(workspace_id)

    def expire_in_flight_training_reliability_at_startup(self) -> list[str]:
        return self._reliability.expire_in_flight_training_reliability_at_startup()


    def run_training_reliability(
        self,
        workspace_id: str | None,
        *,
        request_id: str,
        command_id: str,
        card_id: str = "",
        handoff_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
        learning_phase: str = "",
        work: Callable[[], dict[str, Any]],
    ) -> dict[str, Any]:
        return self._reliability.run_training_reliability(workspace_id, request_id=request_id, command_id=command_id, card_id=card_id, handoff_id=handoff_id, idempotency_key=idempotency_key, revision=revision, timeout_ms=timeout_ms, cancel=cancel, learning_phase=learning_phase, work=work)

    def clear_workspace_memory(self, workspace_id: str) -> None:
        return self._cards.clear_workspace_memory(workspace_id)

    def reset_workspace_training_state(self, workspace_id: str) -> dict[str, Any]:
        return self._cards.reset_workspace_training_state(workspace_id)






    def upsert_card(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        persist: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        return self._cards.upsert_card(workspace_id, card, persist=persist)

    def get_card(
        self,
        workspace_id: str,
        card_id: str,
    ) -> TrainingCardCandidateSnapshot | None:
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
        return self._cards.transition_card_status(workspace_id, card_id, new_status, reason, verified_by_evaluator=verified_by_evaluator, archive_from_library=archive_from_library)

    def review_card_candidate(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        *,
        state: Literal["saved", "deferred", "rejected"],
        prompt: str | None = None,
        acceptance_criteria: list[str] | None = None,
    ) -> TrainingCardCandidateSnapshot:
        return self._cards.review_card_candidate(workspace_id, card, state=state, prompt=prompt, acceptance_criteria=acceptance_criteria)

    def set_card_importance(
        self,
        workspace_id: str,
        card_id: str,
        important: bool,
    ) -> CardStatusTransitionResponse:
        return self._cards.set_card_importance(workspace_id, card_id, important)

    def set_card_priority(
        self,
        workspace_id: str,
        card_id: str,
        priority: int,
    ) -> CardStatusTransitionResponse:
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
        return self._cards.enqueue_evidence(workspace_id, item, verified=verified, verification_source=verification_source, auto_bind_current_plan=auto_bind_current_plan, bound_plan_step=bound_plan_step)

    def latest_handoff_evidence(
        self,
        workspace_id: str,
    ) -> tuple[str, list[Any]]:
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
        return self._cards.build_flash_deck(workspace_id)

    def submit_flashcard_answer(
        self,
        workspace_id: str,
        card_id: str,
        learner_answer: str = "",
        selected_option_index: int | None = None,
        selected_option_indices: list[int] | None = None,
        fill_blank_answers: dict[str, str] | None = None,
        sort_order: list[int] | None = None,
    ) -> FlashcardAttempt:
        return self._cards.submit_flashcard_answer(workspace_id, card_id, learner_answer, selected_option_index, selected_option_indices, fill_blank_answers, sort_order)

    def build_scenario_lab(self, workspace_id: str) -> ScenarioLab | None:
        return self._cards.build_scenario_lab(workspace_id)

    def apply_scenario_lab_action(
        self,
        workspace_id: str,
        scenario_lab_id: str,
        action: str,
        note: str = "",
        review_outcome: str = "",
        *,
        verified_by_evaluator: bool = False,
        verification_source: str = "",
    ) -> tuple[ScenarioLab | None, list[ScenarioLabHistoryEntry]]:
        return self._cards.apply_scenario_lab_action(workspace_id, scenario_lab_id, action, note, review_outcome, verified_by_evaluator=verified_by_evaluator, verification_source=verification_source)

    def restore_scenario_lab_history(
        self,
        workspace_id: str,
        scenario_lab_id: str,
        history_entry_id: str,
        history_version: int,
        note: str = "",
    ) -> tuple[ScenarioLab | None, list[ScenarioLabHistoryEntry]]:
        return self._drills.restore_scenario_lab_history(workspace_id, scenario_lab_id, history_entry_id, history_version, note)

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
    ) -> list[ReviewQueueAction]:
        return self._drills.apply_review_queue_action(workspace_id, concept, action, scope=scope, focus_area=focus_area, task_hint=task_hint, note=note, batch_limit=batch_limit)

    def apply_review_artifact_action(
        self,
        workspace_id: str,
        review_artifact_id: str,
        action: str,
        note: str = "",
        edit_patch: dict[str, Any] | None = None,
    ) -> tuple[ReviewArtifactSnapshot | None, list[ReviewArtifactHistoryEntry]]:
        return self._drills.apply_review_artifact_action(workspace_id, review_artifact_id, action, note, edit_patch)

    def restore_review_artifact_history(
        self,
        workspace_id: str,
        review_artifact_id: str,
        history_entry_id: str,
        history_version: int,
        note: str = "",
    ) -> tuple[ReviewArtifactSnapshot | None, list[ReviewArtifactHistoryEntry]]:
        return self._drills.restore_review_artifact_history(workspace_id, review_artifact_id, history_entry_id, history_version, note)

    def apply_theory_drill_action(
        self,
        workspace_id: str,
        theory_drill_id: str,
        action: str,
        note: str = "",
    ) -> tuple[TheoryDrillSnapshot | None, list[TheoryDrillHistoryEntry]]:
        return self._drills.apply_theory_drill_action(workspace_id, theory_drill_id, action, note)

    def restore_theory_drill_history(
        self,
        workspace_id: str,
        theory_drill_id: str,
        history_entry_id: str,
        history_version: int,
        note: str = "",
    ) -> tuple[TheoryDrillSnapshot | None, list[TheoryDrillHistoryEntry]]:
        return self._drills.restore_theory_drill_history(workspace_id, theory_drill_id, history_entry_id, history_version, note)

    def apply_dependency_skill_map_action(
        self,
        workspace_id: str,
        *,
        dependency_key: str,
        action: str,
        note: str = "",
        focus_item_key: str = "",
        related_api: str = "",
        scenario: str = "",
        verified_result: str = "",
        transfer_source_workspace_id: str = "",
        transfer_target_workspace_id: str = "",
        transfer_source_context: str = "",
        transfer_target_context: str = "",
        transfer_evidence_summary: str = "",
        verified_by_evaluator: bool = False,
        verification_source: str = "",
    ) -> tuple[list[DependencySkillMapSnapshot], list[DependencySkillMapHistoryEntry], ScenarioLab | None]:
        return self._drills.apply_dependency_skill_map_action(workspace_id, dependency_key=dependency_key, action=action, note=note, focus_item_key=focus_item_key, related_api=related_api, scenario=scenario, verified_result=verified_result, transfer_source_workspace_id=transfer_source_workspace_id, transfer_target_workspace_id=transfer_target_workspace_id, transfer_source_context=transfer_source_context, transfer_target_context=transfer_target_context, transfer_evidence_summary=transfer_evidence_summary, verified_by_evaluator=verified_by_evaluator, verification_source=verification_source)

    def restore_dependency_skill_map_history(
        self,
        workspace_id: str,
        *,
        dependency_key: str,
        history_entry_id: str,
        note: str = "",
    ) -> tuple[list[DependencySkillMapSnapshot], list[DependencySkillMapHistoryEntry]]:
        return self._drills.restore_dependency_skill_map_history(workspace_id, dependency_key=dependency_key, history_entry_id=history_entry_id, note=note)

    def record_session_message(
        self,
        session_id: str,
        message: str,
        workspace_id: str | None = None,
    ) -> None:
        return self._drills.record_session_message(session_id, message, workspace_id)

    def record_recoverable_turn(
        self,
        *,
        workspace_id: str | None = None,
        session_id: str | None,
        user_message: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        blocker: str | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        answer_mode: str | None = None,
        response_language: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        stop_reason: str = "",
    ) -> None:
        return self._drills.record_recoverable_turn(workspace_id=workspace_id, session_id=session_id, user_message=user_message, scenario=scenario, focus_area=focus_area, summary=summary, next_step=next_step, blocker=blocker, decision=decision, teaching_note=teaching_note, confidence=confidence, evidence=evidence, answer_mode=answer_mode, response_language=response_language, coach_defaults=coach_defaults, stop_reason=stop_reason)

    def record_turn_memory(
        self,
        *,
        workspace_id: str | None = None,
        session_id: str | None,
        user_message: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        answer_mode: str | None = None,
        response_language: str | None = None,
        review_note: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        teaching_goal: str | None = None,
        exercise_prompt: dict[str, Any] | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        memory_provenance: Mapping[str, str] | None = None,
    ) -> None:
        return self._drills.record_turn_memory(workspace_id=workspace_id, session_id=session_id, user_message=user_message, scenario=scenario, focus_area=focus_area, summary=summary, next_step=next_step, answer_mode=answer_mode, response_language=response_language, review_note=review_note, coach_defaults=coach_defaults, teaching_goal=teaching_goal, exercise_prompt=exercise_prompt, decision=decision, teaching_note=teaching_note, confidence=confidence, evidence=evidence, memory_provenance=memory_provenance)


    def save_coach_settings(
        self,
        *,
        workspace_id: str | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        teaching_style: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        follow_current_file: bool | None = None,
        context_detail: str | None = None,
        include_current_file: bool | None = None,
        include_selection: bool | None = None,
        include_diagnostics: bool | None = None,
        include_related_files: bool | None = None,
        resource_search_mode: str | None = None,
    ) -> None:
        return self._drills.save_coach_settings(workspace_id=workspace_id, response_language=response_language, answer_mode=answer_mode, teaching_style=teaching_style, coach_defaults=coach_defaults, follow_current_file=follow_current_file, context_detail=context_detail, include_current_file=include_current_file, include_selection=include_selection, include_diagnostics=include_diagnostics, include_related_files=include_related_files, resource_search_mode=resource_search_mode)

    def record_reflection(
        self,
        task_id: str,
        summary: str,
        action_items: list[str] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        return self._drills.record_reflection(task_id, summary, action_items, workspace_id)

    def record_coaching_reflection(
        self,
        *,
        workspace_id: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        review_note: str | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        user_message: str | None = None,
        memory_provenance: Mapping[str, str] | None = None,
    ) -> None:
        return self._drills.record_coaching_reflection(workspace_id=workspace_id, scenario=scenario, focus_area=focus_area, summary=summary, next_step=next_step, review_note=review_note, decision=decision, teaching_note=teaching_note, confidence=confidence, evidence=evidence, user_message=user_message, memory_provenance=memory_provenance)

    def record_evaluation_feedback(
        self,
        *,
        workspace_id: str | None = None,
        concepts: list[str],
        failed_checks: list[str],
        missing_requirements: list[str],
    ) -> None:
        return self._drills.record_evaluation_feedback(workspace_id=workspace_id, concepts=concepts, failed_checks=failed_checks, missing_requirements=missing_requirements)

    def record_training_handoff_reflection(
        self,
        *,
        workspace_id: str,
        card_id: str,
        reflection: str,
        handoff_id: str = "",
        request_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
    ) -> dict[str, Any]:
        return self._drills.record_training_handoff_reflection(workspace_id=workspace_id, card_id=card_id, reflection=reflection, handoff_id=handoff_id, request_id=request_id, idempotency_key=idempotency_key, revision=revision, timeout_ms=timeout_ms, cancel=cancel)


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
        return self._outcomes.return_training_handoff(workspace_id=workspace_id, card_id=card_id, handoff_id=handoff_id, request_id=request_id, idempotency_key=idempotency_key, revision=revision, timeout_ms=timeout_ms, cancel=cancel)


    def rebind_training_handoff(self, workspace_id: str, card_id: str) -> dict[str, Any]:
        return self._outcomes.rebind_training_handoff(workspace_id, card_id)

    def record_training_practice_evaluation_result(
        self,
        *,
        workspace_id: str | None = None,
        card_id: str | None = None,
        card_title: str | None = None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        evidence_source: str = "ide_current_file",
        verified_by_evaluator: bool = False,
        manual_verification: bool = False,
        request_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
        verification_artifact: dict[str, str] | None = None,
        assistance_level: str | None = None,
    ) -> dict[str, Any]:
        return self._outcomes.record_training_practice_evaluation_result(workspace_id=workspace_id, card_id=card_id, card_title=card_title, passed=passed, summary=summary, next_step=next_step, focus_area=focus_area, failed_checks=failed_checks, missing_requirements=missing_requirements, evidence_source=evidence_source, verified_by_evaluator=verified_by_evaluator, manual_verification=manual_verification, request_id=request_id, idempotency_key=idempotency_key, revision=revision, timeout_ms=timeout_ms, cancel=cancel, verification_artifact=verification_artifact, assistance_level=assistance_level)

    def _record_training_practice_evaluation_result_body(
        self,
        *,
        evaluation_started_at: str = "",
        workspace_id: str | None = None,
        card_id: str | None = None,
        card_title: str | None = None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        evidence_source: str = "ide_current_file",
        verified_by_evaluator: bool = False,
        manual_verification: bool = False,
        verification_artifact: dict[str, str] | None = None,
        assistance_level: str | None = None,
    ) -> dict[str, Any]:
        return self._outcomes._record_training_practice_evaluation_result_body(evaluation_started_at=evaluation_started_at, workspace_id=workspace_id, card_id=card_id, card_title=card_title, passed=passed, summary=summary, next_step=next_step, focus_area=focus_area, failed_checks=failed_checks, missing_requirements=missing_requirements, evidence_source=evidence_source, verified_by_evaluator=verified_by_evaluator, manual_verification=manual_verification, verification_artifact=verification_artifact, assistance_level=assistance_level)

    def record_learning_outcome(
        self,
        *,
        workspace_id: str | None = None,
        concepts: list[str],
        outcome: str,
        summary: str = "",
        checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        action_type: str = "",
        repetition_count: int | None = None,
        focus_area: str | None = None,
        scenario: str | None = None,
        verified_result: str | None = None,
        blocked_reason: str | None = None,
        abandoned_reason: str | None = None,
        selected_teaching_asset_ids: list[str] | None = None,
        teaching_strategy_context: dict[str, str] | None = None,
        transfer_source_workspace_id: str | None = None,
        transfer_target_workspace_id: str | None = None,
        transfer_source_context: str | None = None,
        transfer_target_context: str | None = None,
        transfer_evidence_summary: str | None = None,
        verified_by_evaluator: bool = False,
        bind_evidence_to_current_plan: bool = True,
        assistance_level: str = "independent",
    ) -> LearningOutcomeRecord:
        return self._outcomes.record_learning_outcome(workspace_id=workspace_id, concepts=concepts, outcome=outcome, summary=summary, checks=checks, missing_requirements=missing_requirements, action_type=action_type, repetition_count=repetition_count, focus_area=focus_area, scenario=scenario, verified_result=verified_result, blocked_reason=blocked_reason, abandoned_reason=abandoned_reason, selected_teaching_asset_ids=selected_teaching_asset_ids, teaching_strategy_context=teaching_strategy_context, transfer_source_workspace_id=transfer_source_workspace_id, transfer_target_workspace_id=transfer_target_workspace_id, transfer_source_context=transfer_source_context, transfer_target_context=transfer_target_context, transfer_evidence_summary=transfer_evidence_summary, verified_by_evaluator=verified_by_evaluator, bind_evidence_to_current_plan=bind_evidence_to_current_plan, assistance_level=assistance_level)

    def record_general_teaching_asset(
        self,
        *,
        workspace_id: str | None,
        title: str,
        summary: str,
        explanation_recipe: str = "",
        why_it_matters: str = "",
        source_ids: list[str] | None = None,
        source_fragments: list[str] | None = None,
        tags: list[str] | None = None,
        focus_area: str = "",
        scenario: str = "",
    ) -> TeachingKnowledgeAsset | None:
        return self._outcomes.record_general_teaching_asset(workspace_id=workspace_id, title=title, summary=summary, explanation_recipe=explanation_recipe, why_it_matters=why_it_matters, source_ids=source_ids, source_fragments=source_fragments, tags=tags, focus_area=focus_area, scenario=scenario)






    def record_teaching_asset(
        self,
        workspace_id: str | None,
        asset: TeachingKnowledgeAsset,
    ) -> TeachingKnowledgeAsset:
        return self._workspace_recovery.record_teaching_asset(workspace_id, asset)

    def record_teaching_assets_from_resource(
        self,
        workspace_id: str | None,
        resource: ResourceRecord,
    ) -> list[TeachingKnowledgeAsset]:
        return self._workspace_recovery.record_teaching_assets_from_resource(workspace_id, resource)

    def record_teaching_assets_from_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> list[TeachingKnowledgeAsset]:
        return self._workspace_recovery.record_teaching_assets_from_understanding(workspace_id, understanding)

    def record_teaching_assets_from_reflection(
        self,
        workspace_id: str | None,
        *,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        review_note: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        return self._workspace_recovery.record_teaching_assets_from_reflection(workspace_id, scenario=scenario, focus_area=focus_area, summary=summary, next_step=next_step, review_note=review_note)

    def record_teaching_assets_from_learning_outcome(
        self,
        workspace_id: str | None,
        *,
        scenario: str,
        focus_area: str | None,
        outcome: str,
        summary: str,
        next_step: str,
        checks: list[str] | None = None,
        verified_result: str | None = None,
        blocked_reason: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        return self._workspace_recovery.record_teaching_assets_from_learning_outcome(workspace_id, scenario=scenario, focus_area=focus_area, outcome=outcome, summary=summary, next_step=next_step, checks=checks, verified_result=verified_result, blocked_reason=blocked_reason)

    def profile(self, workspace_id: str) -> UserProfile | None:
        return self._workspace_recovery.profile(workspace_id)

    def weaknesses(self, workspace_id: str) -> list[str]:
        return self._workspace_recovery.weaknesses(workspace_id)

    def weakness_records(self, workspace_id: str) -> list[WeaknessRecord]:
        return self._workspace_recovery.weakness_records(workspace_id)

    def reviews(self, workspace_id: str) -> list[str]:
        return self._workspace_recovery.reviews(workspace_id)

    def save_workspace_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> None:
        return self._workspace_recovery.save_workspace_understanding(workspace_id, understanding)

    def record_profile(self, workspace_id: str, profile: UserProfile) -> None:
        return self._workspace_recovery.record_profile(workspace_id, profile)

    def structured_for_workspace(self, workspace_id: str) -> StructuredMemoryService:
        return self._workspace_recovery.structured_for_workspace(workspace_id)

    def record_user_feedback(self, *, workspace_id: str, **feedback: Any) -> UserFeedbackRecord:
        return self._workspace_recovery.record_user_feedback(workspace_id=workspace_id, **feedback)

    def update_workspace_state(self, workspace_id: str, **workspace_patch: Any) -> dict[str, Any]:
        return self._workspace_recovery.update_workspace_state(workspace_id, **workspace_patch)

    def mark_workspace_active(self, workspace_id: str, *, now: datetime | None = None) -> None:
        return self._workspace_recovery.mark_workspace_active(workspace_id, now=now)

    def record_review_offer(
        self,
        workspace_id: str,
        *,
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        return self._workspace_recovery.record_review_offer(workspace_id, session_id=session_id, now=now)

    def record_proactive_nudge(
        self,
        workspace_id: str,
        *,
        kind: str,
        dedup_key: str,
        session_id: str = "",
        now: datetime | None = None,
    ) -> dict[str, Any]:
        return self._workspace_recovery.record_proactive_nudge(workspace_id, kind=kind, dedup_key=dedup_key, session_id=session_id, now=now)

    def record_review_refusal(
        self,
        workspace_id: str,
        *,
        reason: str = "decline",
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        return self._workspace_recovery.record_review_refusal(workspace_id, reason=reason, session_id=session_id, now=now)

    def persist_turn_context_pressure(
        self,
        workspace_id: str,
        *,
        current_task: Any = None,
        affect_state: Any = None,
        learner_state: Any = None,
        teaching_decision: Any = None,
        tone_decision: Any = None,
        adaptation_guide: Any = None,
        project_sources: Any = None,
        principle_notes: Any = None,
        coach_focus: Any = None,
        coach_turn: Any = None,
        next_step_hint: Any = None,
        coaching_adaptation: Any = None,
    ) -> dict[str, Any]:
        return self._workspace_recovery.persist_turn_context_pressure(workspace_id, current_task=current_task, affect_state=affect_state, learner_state=learner_state, teaching_decision=teaching_decision, tone_decision=tone_decision, adaptation_guide=adaptation_guide, project_sources=project_sources, principle_notes=principle_notes, coach_focus=coach_focus, coach_turn=coach_turn, next_step_hint=next_step_hint, coaching_adaptation=coaching_adaptation)

    def persist_provider_capability_recovery(
        self,
        workspace_id: str,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        return self._workspace_recovery.persist_provider_capability_recovery(workspace_id, payload)

    def persist_streaming_checkpoint(
        self,
        workspace_id: str,
        *,
        request_id: str,
        phase: str,
        checkpoint_id: str = "",
        session_id: str = "",
        stream_message_id: str = "",
        stop_reason: str = "",
        error: str = "",
        provider_profile_id: str = "",
        provider_name: str = "",
        base_url: str = "",
        model: str = "",
    ) -> dict[str, Any] | None:
        return self._workspace_recovery.persist_streaming_checkpoint(workspace_id, request_id=request_id, phase=phase, checkpoint_id=checkpoint_id, session_id=session_id, stream_message_id=stream_message_id, stop_reason=stop_reason, error=error, provider_profile_id=provider_profile_id, provider_name=provider_name, base_url=base_url, model=model)

    def recover_workspace_facts(self, workspace_id: str) -> dict[str, Any]:
        return self._workspace_recovery.recover_workspace_facts(workspace_id)

    def recover_workspace_facts_for_scope(
        self,
        workspace_id: str,
        *,
        provider_profile_id: str = "",
        provider_name: str = "",
        base_url: str = "",
        model: str = "",
    ) -> dict[str, Any]:
        return self._workspace_recovery.recover_workspace_facts_for_scope(workspace_id, provider_profile_id=provider_profile_id, provider_name=provider_name, base_url=base_url, model=model)

    def persist_plan_runtime_recovery(
        self,
        workspace_id: str,
        *,
        plan: Any | None = None,
        plan_runtime: dict[str, Any] | None = None,
        evidence_binding: str = "",
        request_id: str = "",
        replace_evidence_binding: bool = False,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_recovery(workspace_id, plan=plan, plan_runtime=plan_runtime, evidence_binding=evidence_binding, request_id=request_id, replace_evidence_binding=replace_evidence_binding)

    def bind_explicit_generated_plan(
        self,
        workspace_id: str,
        plan: Any,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.bind_explicit_generated_plan(workspace_id, plan)

    def clear_workspace_plan(self, workspace_id: str, *, reason: str = "") -> None:
        return self._plan_runtime.clear_workspace_plan(workspace_id, reason=reason)

    def persist_plan_runtime_resume(
        self,
        workspace_id: str,
        *,
        accepted: dict[str, Any] | None,
        request_id: str,
        reply_facts: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_resume(workspace_id, accepted=accepted, request_id=request_id, reply_facts=reply_facts)


    def enqueue_waiting_verify_evidence(
        self,
        workspace_id: str,
        runtime: dict[str, Any] | None,
    ) -> EvidenceItem | None:
        return self._plan_runtime.enqueue_waiting_verify_evidence(workspace_id, runtime)

    def enqueue_waiting_composer_evidence(
        self,
        workspace_id: str,
        submitted_text: str,
    ) -> EvidenceItem | None:
        return self._plan_runtime.enqueue_waiting_composer_evidence(workspace_id, submitted_text)

    def persist_plan_runtime_advance_after_adopt(
        self,
        workspace_id: str,
        evidence: Any,
        *,
        request_id: str = "",
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_advance_after_adopt(workspace_id, evidence, request_id=request_id)

    def persist_plan_runtime_advance_after_verify(
        self,
        workspace_id: str,
        plan: Any,
        *,
        request_id: str = "",
        replanned_after_failure: bool = False,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.persist_plan_runtime_advance_after_verify(workspace_id, plan, request_id=request_id, replanned_after_failure=replanned_after_failure)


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
        return self._plan_runtime.schedule_live_training_card_fsrs_after_verify(workspace_id, training_card_id=training_card_id, passed=passed, require_live=require_live, rating=rating, assistance_level=assistance_level)

    def schedule_training_card_recall(
        self,
        workspace_id: str,
        *,
        training_card_id: str,
        passed: bool,
        rating: str | None = None,
    ) -> dict[str, Any] | None:
        return self._plan_runtime.schedule_training_card_recall(workspace_id, training_card_id=training_card_id, passed=passed, rating=rating)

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
        return self._plan_runtime.record_chat_demonstrated_concepts(workspace_id, user_message=user_message, reply_content=reply_content, turn_key=turn_key, scenario=scenario, active_focus=active_focus, closed_book=closed_book, response_language=response_language)



