"""Teaching-asset effectiveness and the asset recorders fed by resources and understanding."""

from __future__ import annotations

from ....core.models import (
    ResourceRecord,
    TeachingKnowledgeAsset,
    WorkspaceUnderstandingSnapshot,
)
from .models import utc_now
from .teaching_assets_recall import TeachingAssetCatalogRecall
from .teaching_assets_support import (
    _BLOCKING_RESOURCE_QUALITY_FLAGS,
    _normalize_source_freshness,
)


class TeachingAssetCatalogEffectiveness(TeachingAssetCatalogRecall):

    def mark_teaching_assets_used(
        self,
        workspace_id: str,
        asset_ids: list[str],
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        touched: list[TeachingKnowledgeAsset] = []
        for asset_id in {item.strip() for item in asset_ids if item and item.strip()}:
            loaded = self._load_teaching_asset_for_update(resolved_workspace_id, asset_id)
            if loaded is None:
                continue
            owner_workspace_id, asset = loaded
            updated = asset.model_copy(
                update={
                    "usage_count": int(asset.usage_count or 0) + 1,
                    "last_used_at": utc_now().isoformat(),
                }
            )
            touched.append(self._persist_touched_asset(owner_workspace_id, resolved_workspace_id, updated))
        return touched

    def record_teaching_asset_effectiveness(
        self,
        workspace_id: str | None,
        *,
        asset_ids: list[str],
        outcome: str,
        scenario: str = "",
        effective_at: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        normalized_outcome = outcome.strip().lower()
        if not normalized_outcome:
            return []
        normalized_scenario = self._normalize_teaching_asset_scenario(scenario)
        success_outcomes = {"code_landed", "tests_passed", "concept_answered_correctly"}
        failure_outcomes = {"evaluation", "repeated_error", "task_abandoned", "blocked"}
        touched: list[TeachingKnowledgeAsset] = []
        changed_at = effective_at or utc_now().isoformat()

        for asset_id in {item.strip() for item in asset_ids if item and item.strip()}:
            loaded = self._load_teaching_asset_for_update(resolved_workspace_id, asset_id)
            if loaded is None:
                continue
            owner_workspace_id, asset = loaded
            scenario_counts = {
                str(key): {
                    "success": int(value.get("success", 0)),
                    "failure": int(value.get("failure", 0)),
                }
                for key, value in asset.effectiveness_by_scenario.items()
                if isinstance(value, dict)
            }
            bucket = scenario_counts.setdefault(
                normalized_scenario or "general",
                {"success": 0, "failure": 0},
            )
            success_count = int(asset.success_count or 0)
            failure_count = int(asset.failure_count or 0)
            trust_score = float(asset.trust_score or 0.0)
            if normalized_outcome in success_outcomes:
                success_count += 1
                bucket["success"] += 1
                trust_score = min(1.0, trust_score + 0.06)
            elif normalized_outcome in failure_outcomes:
                failure_count += 1
                bucket["failure"] += 1
                trust_score = max(0.0, trust_score - 0.04)
            updated = asset.model_copy(
                update={
                    "success_count": success_count,
                    "failure_count": failure_count,
                    "last_outcome": normalized_outcome,
                    "last_effective_at": changed_at,
                    "effectiveness_by_scenario": scenario_counts,
                    "trust_score": round(trust_score, 4),
                    "updated_at": changed_at,
                }
            )
            touched.append(self._persist_touched_asset(owner_workspace_id, resolved_workspace_id, updated))
        return touched

    def record_teaching_asset(
        self,
        workspace_id: str | None,
        asset: TeachingKnowledgeAsset,
    ) -> TeachingKnowledgeAsset:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        return self._save_teaching_asset(resolved_workspace_id, asset)

    def record_teaching_assets_from_resource(
        self,
        workspace_id: str | None,
        resource: ResourceRecord,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        if (
            not resource.knowledge_fragments
            or any(flag in _BLOCKING_RESOURCE_QUALITY_FLAGS for flag in resource.quality_flags)
            or resource.trust_score < 0.35
        ):
            return []
        fragments = [
            fragment
            for fragment in resource.knowledge_fragments[:3]
            if isinstance(fragment, dict) and str(fragment.get("snippet", "")).strip()
        ]
        if not fragments:
            return []
        focus_area = resource.name.strip() or resource.kind
        saved_assets: list[TeachingKnowledgeAsset] = []
        for index, fragment in enumerate(fragments):
            snippet = str(fragment.get("snippet", "")).strip()
            source = str(fragment.get("source", resource.canonical_source or resource.source)).strip()
            trust_score = float(fragment.get("trust_score", resource.trust_score) or resource.trust_score)
            kind = "concept_card" if index == 0 else "explanation_recipe" if index == 1 else "common_pitfall"
            asset = TeachingKnowledgeAsset(
                kind=kind,
                scope="project",
                workspace_id=resolved_workspace_id,
                title=f"{resource.name} · {kind.replace('_', ' ')}",
                summary=snippet,
                concept_card=snippet if kind == "concept_card" else "",
                explanation_recipe=snippet if kind == "explanation_recipe" else "",
                common_pitfall=snippet if kind == "common_pitfall" else "",
                why_it_matters=str(fragment.get("why_it_matters", "") or "").strip(),
                example=snippet,
                origin="resource",
                source_key=f"resource::{resource.id}::{kind}::{index}",
                source_ids=[resource.id],
                source_fragments=[source],
                evidence_snippets=[
                    snippet,
                    str(fragment.get("summary", "") or "").strip(),
                    str(fragment.get("why_it_matters", "") or "").strip(),
                ],
                retrieval_hints=[focus_area, resource.kind, *resource.tags[:2]],
                source_summary=str(fragment.get("summary", "") or snippet).strip(),
                source_quality_flags=[
                    str(flag).strip()
                    for flag in fragment.get("quality_flags", resource.quality_flags)
                    if str(flag).strip()
                ],
                source_freshness=_normalize_source_freshness(
                    fragment.get("freshness", resource.freshness) or resource.freshness
                ),
                source_retrieved_at=(
                    str(fragment.get("fetched_at", resource.fetched_at)).strip()
                    if fragment.get("fetched_at", resource.fetched_at)
                    else None
                ),
                tags=[resource.kind, *(resource.tags[:2])],
                focus_area=focus_area,
                scenario="resource_ingest",
                trust_score=trust_score,
            )
            saved_assets.append(self._save_teaching_asset(resolved_workspace_id, asset))
        return saved_assets

    def record_teaching_assets_from_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        saved_assets: list[TeachingKnowledgeAsset] = []
        for index, opportunity in enumerate(understanding.training_opportunities[:2]):
            title = opportunity.strip()
            if not title:
                continue
            asset = TeachingKnowledgeAsset(
                kind="exercise_seed",
                scope="project",
                workspace_id=resolved_workspace_id,
                title=f"{title} · exercise seed",
                summary=title,
                exercise_seed=title,
                explanation_recipe=title,
                why_it_matters=understanding.repo_summary or understanding.resource_brief,
                example=understanding.entry_points[index] if index < len(understanding.entry_points) else "",
                anti_pattern=understanding.risk_zones[index] if index < len(understanding.risk_zones) else "",
                focus_area=title,
                scenario="workspace_understanding",
                origin="workspace_understanding",
                source_key=f"understanding::{resolved_workspace_id}::{index}::{title.lower()}",
                source_ids=[],
                source_fragments=list(understanding.entry_points[:2]),
                evidence_snippets=[title, understanding.repo_summary, understanding.resource_brief],
                retrieval_hints=[title, "workspace", *understanding.entry_points[:2]],
                source_summary=understanding.repo_summary or understanding.resource_brief or title,
                tags=["workspace", "training-opportunity"],
                trust_score=0.65,
            )
            saved_assets.append(self._save_teaching_asset(resolved_workspace_id, asset))
        for index, risk in enumerate(understanding.risk_zones[:1]):
            title = risk.strip()
            if not title:
                continue
            asset = TeachingKnowledgeAsset(
                kind="common_pitfall",
                scope="project",
                workspace_id=resolved_workspace_id,
                title=f"{title} · pitfall",
                summary=title,
                common_pitfall=title,
                explanation_recipe=understanding.resource_brief or understanding.repo_summary,
                why_it_matters=understanding.resource_brief or understanding.repo_summary,
                focus_area=title,
                scenario="workspace_risk",
                origin="workspace_understanding",
                source_key=f"risk::{resolved_workspace_id}::{index}::{title.lower()}",
                source_ids=[],
                source_fragments=list(understanding.risk_zones[:2]),
                evidence_snippets=[title, understanding.resource_brief],
                retrieval_hints=[title, "workspace-risk", *understanding.entry_points[:2]],
                source_summary=understanding.resource_brief or understanding.repo_summary or title,
                tags=["workspace", "pitfall"],
                trust_score=0.62,
            )
            saved_assets.append(self._save_teaching_asset(resolved_workspace_id, asset))
        return saved_assets
