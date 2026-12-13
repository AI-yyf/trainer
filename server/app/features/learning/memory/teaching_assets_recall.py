"""Teaching-asset recall: memory matches, persistence, listing and selection."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    TeachingKnowledgeAsset,
)
from .teaching_assets_catalog import TeachingAssetCatalogBase
from .teaching_assets_support import _asset_recall_signature


class TeachingAssetCatalogRecall(TeachingAssetCatalogBase):

    def _recalled_memory_lesson(self, asset: TeachingKnowledgeAsset) -> str:
        for candidate in (
            asset.implementation_pattern,
            asset.common_pitfall,
            asset.explanation_recipe,
            asset.exercise_seed,
            asset.why_it_matters,
            asset.summary,
            asset.source_summary,
            asset.example,
            asset.anti_pattern,
            next((item for item in asset.source_fragments if item.strip()), ""),
        ):
            cleaned = str(candidate or "").strip()
            if cleaned:
                return cleaned
        return ""

    def _recalled_memory_evidence(self, asset: TeachingKnowledgeAsset) -> str:
        for candidate in [
            *asset.evidence_snippets[:2],
            *asset.source_fragments[:2],
            asset.source_summary,
            asset.summary,
        ]:
            cleaned = str(candidate or "").strip()
            if cleaned:
                return cleaned
        return ""

    def _recalled_memory_match_reasons(
        self,
        asset: TeachingKnowledgeAsset,
        *,
        scenario: str,
        normalized_focus: str,
        normalized_query: str,
        focus_tokens: set[str],
    ) -> list[str]:
        reasons: list[str] = []
        asset_scenario = self._normalize_teaching_asset_scenario(asset.scenario)
        if scenario and asset_scenario == scenario:
            reasons.append("scenario_match")
        elif scenario and asset_scenario and scenario in asset_scenario:
            reasons.append("scenario_adjacent")

        focus_text = " ".join(
            [asset.title, asset.summary, asset.focus_area, " ".join(asset.retrieval_hints[:3])]
        ).lower()
        if normalized_focus and normalized_focus in focus_text:
            reasons.append("focus_match")
        if normalized_query and normalized_query in focus_text:
            reasons.append("query_match")

        asset_tokens = self._teaching_asset_tokens(
            self._asset_searchable_text(asset, include_summary_fields=False, include_tags=False)
        )
        if focus_tokens and asset_tokens & focus_tokens:
            reasons.append("token_overlap")
        if int(asset.success_count or 0) > 0:
            reasons.append("worked_before")
        elif int(asset.usage_count or 0) > 0:
            reasons.append("used_before")
        if float(asset.trust_score or 0.0) >= 0.7:
            reasons.append("high_trust")
        return reasons[:4]

    def _save_teaching_asset(self, workspace_id: str, asset: TeachingKnowledgeAsset) -> TeachingKnowledgeAsset:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        owner_workspace_id = (
            "__global__"
            if asset.scope == "general"
            else resolved_workspace_id
            if asset.scope in {"project", "personal"}
            else (asset.workspace_id or resolved_workspace_id)
        )
        saved = structured.upsert_teaching_asset(asset.model_copy(update={"workspace_id": owner_workspace_id}))
        self._memory.repository.save_teaching_asset(resolved_workspace_id, saved)
        self._memory._persist_structured(resolved_workspace_id)
        return saved

    def _persist_touched_asset(
        self,
        owner_workspace_id: str,
        resolved_workspace_id: str,
        updated: TeachingKnowledgeAsset,
    ) -> TeachingKnowledgeAsset:
        if owner_workspace_id and owner_workspace_id != "__global__":
            structured = self._memory._structured_for(owner_workspace_id)
            structured.upsert_teaching_asset(updated)
            self._memory._persist_structured(owner_workspace_id)
        self._memory.repository.save_teaching_asset(owner_workspace_id or resolved_workspace_id, updated)
        return updated

    def _load_teaching_asset_for_update(
        self,
        workspace_id: str,
        asset_id: str,
    ) -> tuple[str, TeachingKnowledgeAsset] | None:
        cleaned_id = asset_id.strip()
        if not cleaned_id:
            return None
        candidates = {asset.id: asset for asset in self.list_teaching_assets(workspace_id, limit=32)}
        asset = candidates.get(cleaned_id) or self._memory.repository.load_teaching_asset(cleaned_id)
        if asset is None:
            return None
        owner_workspace_id = asset.workspace_id or workspace_id
        if asset.scope == "project" and owner_workspace_id != workspace_id:
            return None
        return owner_workspace_id, asset

    def list_teaching_assets(
        self,
        workspace_id: str,
        *,
        scope: str | None = None,
        limit: int = 8,
    ) -> list[TeachingKnowledgeAsset]:
        structured = self._memory._structured_for(workspace_id)
        in_memory_assets = structured.list_teaching_assets(scope=scope, workspace_id=workspace_id)
        repository_assets = self._memory.repository.list_teaching_assets(workspace_id=workspace_id, scope=scope)
        merged: dict[str, TeachingKnowledgeAsset] = {}
        for asset in [*repository_assets, *in_memory_assets]:
            if scope is not None and asset.scope != scope:
                continue
            if asset.scope == "project" and asset.workspace_id not in {"", workspace_id}:
                continue
            if asset.scope == "general" and asset.workspace_id not in {"__global__", workspace_id}:
                continue
            existing = merged.get(asset.id)
            if existing is None or (asset.updated_at or "") >= (existing.updated_at or ""):
                merged[asset.id] = asset
        ranked = sorted(
            merged.values(),
            key=lambda item: (
                0 if item.scope == "project" else 1 if item.scope == "personal" else 2,
                -self._teaching_asset_effectiveness_score(item),
                -(item.trust_score or 0.0),
                -(item.usage_count or 0),
                item.updated_at or "",
            ),
        )
        return ranked[:limit]

    def _rank_assets(
        self,
        workspace_id: str,
        *,
        candidates: list[TeachingKnowledgeAsset],
        scenario: str | None,
        focus_area: str | None,
        query: str | None,
    ) -> tuple[str, str, str, set[str], list[TeachingKnowledgeAsset]]:
        normalized_scenario = self._normalize_teaching_asset_scenario(scenario)
        normalized_focus = (focus_area or "").strip().lower()
        normalized_query = (query or "").strip().lower()
        focus_tokens = self._teaching_asset_tokens(" ".join([normalized_focus, normalized_query, normalized_scenario]))
        material_routing = self._material_routing_for_workspace(workspace_id)
        ranked = sorted(
            candidates,
            key=lambda item: self._teaching_asset_rank(
                item,
                workspace_id=workspace_id,
                scenario=normalized_scenario,
                normalized_focus=normalized_focus,
                normalized_query=normalized_query,
                focus_tokens=focus_tokens,
                material_routing=material_routing,
            ),
            reverse=True,
        )
        return normalized_scenario, normalized_focus, normalized_query, focus_tokens, ranked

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
        candidates = self.list_teaching_assets(workspace_id, scope=scope, limit=max(limit * 5, 20))
        normalized_scenario, normalized_focus, _normalized_query, focus_tokens, ranked = self._rank_assets(
            workspace_id,
            candidates=candidates,
            scenario=scenario,
            focus_area=focus_area,
            query=query,
        )
        selected: list[TeachingKnowledgeAsset] = []
        seen_source_keys: set[str] = set()
        for asset in ranked:
            if not self._teaching_asset_is_relevant(
                asset,
                scenario=normalized_scenario,
                normalized_focus=normalized_focus,
                focus_tokens=focus_tokens,
            ):
                continue
            signature = _asset_recall_signature(asset)
            if signature and signature in seen_source_keys:
                continue
            if signature:
                seen_source_keys.add(signature)
            selected.append(asset)
            if len(selected) >= limit:
                break
        if not selected and ranked:
            selected.append(ranked[0])
        return selected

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
        candidates = self.list_teaching_assets(workspace_id, limit=max(limit * 6, 24))
        normalized_scenario, normalized_focus, normalized_query, focus_tokens, ranked = self._rank_assets(
            workspace_id,
            candidates=candidates,
            scenario=scenario,
            focus_area=focus_area,
            query=query,
        )
        excluded_ids = {str(item).strip() for item in (exclude_asset_ids or []) if str(item).strip()}
        recalled: list[dict[str, Any]] = []
        seen_source_keys: set[str] = set()
        for asset in ranked:
            if asset.id in excluded_ids:
                continue
            if not self._teaching_asset_is_relevant(
                asset,
                scenario=normalized_scenario,
                normalized_focus=normalized_focus,
                focus_tokens=focus_tokens,
            ):
                continue
            signature = _asset_recall_signature(asset)
            if signature and signature in seen_source_keys:
                continue
            lesson = self._recalled_memory_lesson(asset)
            if not lesson:
                continue
            if signature:
                seen_source_keys.add(signature)
            recalled.append(
                {
                    "id": asset.id,
                    "title": asset.title,
                    "kind": asset.kind,
                    "scope": asset.scope,
                    "focus_area": asset.focus_area,
                    "scenario": asset.scenario,
                    "summary": asset.summary,
                    "lesson": lesson,
                    "evidence": self._recalled_memory_evidence(asset),
                    "retrieval_hints": list(asset.retrieval_hints[:4]),
                    "trust_score": round(float(asset.trust_score or 0.0), 4),
                    "usage_count": int(asset.usage_count or 0),
                    "success_count": int(asset.success_count or 0),
                    "failure_count": int(asset.failure_count or 0),
                    "effectiveness_score": round(self._teaching_asset_effectiveness_score(asset), 4),
                    "last_effective_at": asset.last_effective_at,
                    "updated_at": asset.updated_at,
                    "match_reasons": self._recalled_memory_match_reasons(
                        asset,
                        scenario=normalized_scenario,
                        normalized_focus=normalized_focus,
                        normalized_query=normalized_query,
                        focus_tokens=focus_tokens,
                    ),
                }
            )
            if len(recalled) >= limit:
                break
        return recalled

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
        assets = self.list_teaching_assets(workspace_id, scope=scope, limit=max(limit * 3, 24))
        if kind:
            assets = [asset for asset in assets if asset.kind == kind]
        if scenario or focus_area or query:
            assets = self.select_teaching_assets(
                workspace_id,
                scenario=scenario,
                focus_area=focus_area,
                query=query,
                scope=scope,
                limit=limit,
            )
            if kind:
                assets = [asset for asset in assets if asset.kind == kind]
        else:
            assets = assets[:limit]
        return {
            "total": len(assets),
            "scope": scope or "all",
            "scenario": scenario or "",
            "focus_area": focus_area or "",
            "kind": kind or "",
            "items": [self._asset_catalog_entry(asset) for asset in assets],
        }
