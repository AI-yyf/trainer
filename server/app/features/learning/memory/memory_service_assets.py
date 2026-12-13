"""Memory service teaching-asset surface: evidence, catalog, ranking and asset recording."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ....core.models import (
        LearningPlan,
        ReviewQueueItem,
        WorkspaceUnderstandingSnapshot,
    )
    from ....features.learning.pedagogy.material_recommendation import MaterialRoutingDecision
    from .models import (
        MemorySnapshot as LaneMemorySnapshot,
    )
    from .models import (
        PreferenceRecord,
        WeaknessRecord,
    )

from ....core.models import (
    MemorySnapshot,
    ResourceRecord,
    TeachingKnowledgeAsset,
)
from .memory_service_structured import MemoryServiceStructured


class MemoryServiceAssets(MemoryServiceStructured):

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
        return self._catalog._teaching_asset_rank(
            asset,
            workspace_id=workspace_id,
            scenario=scenario,
            normalized_focus=normalized_focus,
            normalized_query=normalized_query,
            focus_tokens=focus_tokens,
            material_routing=material_routing,
        )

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
        return self._catalog.select_teaching_assets(
            workspace_id, scenario=scenario, focus_area=focus_area, query=query, scope=scope, limit=limit,
        )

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
        return self._catalog.recalled_coaching_memories(
            workspace_id,
            scenario=scenario,
            focus_area=focus_area,
            query=query,
            exclude_asset_ids=exclude_asset_ids,
            limit=limit,
        )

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
        return self._catalog.teaching_asset_library(
            workspace_id, scope=scope, scenario=scenario, focus_area=focus_area, query=query, kind=kind, limit=limit,
        )

    def mark_teaching_assets_used(self, workspace_id: str, asset_ids: list[str]) -> list[TeachingKnowledgeAsset]:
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
        return self._catalog.record_teaching_asset_effectiveness(
            workspace_id, asset_ids=asset_ids, outcome=outcome, scenario=scenario, effective_at=effective_at,
        )

    def record_teaching_asset(self, workspace_id: str | None, asset: TeachingKnowledgeAsset) -> TeachingKnowledgeAsset:
        return self._catalog.record_teaching_asset(workspace_id, asset)

    def record_teaching_assets_from_resource(
        self,
        workspace_id: str | None,
        resource: ResourceRecord,
    ) -> list[TeachingKnowledgeAsset]:
        return self._catalog.record_teaching_assets_from_resource(workspace_id, resource)

    def record_teaching_assets_from_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> list[TeachingKnowledgeAsset]:
        return self._catalog.record_teaching_assets_from_understanding(workspace_id, understanding)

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
        return self._catalog.record_teaching_assets_from_reflection(
            workspace_id,
            scenario=scenario,
            focus_area=focus_area,
            summary=summary,
            next_step=next_step,
            review_note=review_note,
        )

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
        return self._catalog.record_teaching_assets_from_learning_outcome(
            workspace_id,
            scenario=scenario,
            focus_area=focus_area,
            outcome=outcome,
            summary=summary,
            next_step=next_step,
            checks=checks,
            verified_result=verified_result,
            blocked_reason=blocked_reason,
        )

    def record_general_teaching_asset(self, workspace_id: str | None, **kwargs: Any) -> TeachingKnowledgeAsset | None:
        return self._catalog.record_general_teaching_asset(workspace_id, **kwargs)
