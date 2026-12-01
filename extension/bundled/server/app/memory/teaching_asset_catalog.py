"""Teaching-asset catalog/ranking domain mixin for :class:`MemoryService`.

Knowledge-catalog grouping, asset ranking/effectiveness/relevance scoring,
recalled-memory lesson/evidence/match-reason extraction, and workspace
material routing. Methods are extracted verbatim from ``memory/service.py``
(pure code motion, zero behavior change); the shared ``MemoryService``
state they touch is declared under ``TYPE_CHECKING`` only and is assigned
in ``MemoryService.__init__`` or defined elsewhere on the class.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Any

from ..core.models import MemorySnapshot, TeachingKnowledgeAsset
from ..pedagogy.evidence_controls import analyze_learning_evidence, resolve_pedagogy_controls
from ..pedagogy.material_recommendation import (
    MaterialRoutingDecision,
    resolve_material_routing,
    teaching_asset_scope_bias,
)
from .models import utc_now
from .transfer_skills import normalize_transfer_skill_state_record

if TYPE_CHECKING:
    from .service import MemoryService


class TeachingAssetCatalog:
    """Hosts the teaching-asset catalog/ranking methods of ``MemoryService``."""
    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def _normalize_teaching_asset_scenario(self, scenario: str | None) -> str:
        normalized = (scenario or "").strip().lower()
        return {
            "review": "review_reflection",
            "principle": "principle_explanation",
            "project_idea": "project_idea_mining",
        }.get(normalized, normalized)


    def teaching_knowledge_catalog(
        self,
        workspace_id: str,
        *,
        snapshot: MemorySnapshot | None = None,
        limit_per_group: int = 3,
    ) -> dict[str, Any]:
        assets = list(snapshot.teaching_assets) if snapshot is not None else self.list_teaching_assets(workspace_id, limit=24)
        by_scope: dict[str, list[TeachingKnowledgeAsset]] = {"project": [], "personal": [], "general": []}
        by_kind: dict[str, list[TeachingKnowledgeAsset]] = {}
        by_origin: dict[str, list[TeachingKnowledgeAsset]] = {}
        for asset in assets:
            by_scope.setdefault(asset.scope, []).append(asset)
            by_kind.setdefault(asset.kind, []).append(asset)
            by_origin.setdefault(asset.origin, []).append(asset)
        return {
            "total": len(assets),
            "by_scope": {key: self._catalog_group_summary(value, limit_per_group) for key, value in by_scope.items() if value},
            "by_kind": {key: self._catalog_group_summary(value, limit_per_group) for key, value in by_kind.items() if value},
            "by_origin": {key: self._catalog_group_summary(value, limit_per_group) for key, value in by_origin.items() if value},
            "top_assets": [self._asset_catalog_entry(asset) for asset in assets[:limit_per_group]],
        }


    def _catalog_group_summary(
        self,
        assets: list[TeachingKnowledgeAsset],
        limit: int,
    ) -> dict[str, Any]:
        ranked = sorted(
            assets,
            key=lambda item: (
                -(item.trust_score or 0.0),
                -(item.usage_count or 0),
                item.updated_at or "",
            ),
            reverse=False,
        )
        ranked.reverse()
        return {
            "count": len(assets),
            "examples": [self._asset_catalog_entry(asset) for asset in ranked[:limit]],
        }


    def _asset_catalog_entry(self, asset: TeachingKnowledgeAsset) -> dict[str, Any]:
        return {
            "id": asset.id,
            "title": asset.title,
            "kind": asset.kind,
            "scope": asset.scope,
            "origin": asset.origin,
            "focus_area": asset.focus_area,
            "scenario": asset.scenario,
            "summary": asset.summary,
            "source_summary": asset.source_summary,
            "source_quality_flags": list(asset.source_quality_flags[:5]),
            "source_freshness": asset.source_freshness,
            "source_retrieved_at": asset.source_retrieved_at,
            "source_ids": list(asset.source_ids[:3]),
            "source_fragments": list(asset.source_fragments[:3]),
            "evidence_snippets": list(asset.evidence_snippets[:3]),
            "retrieval_hints": list(asset.retrieval_hints[:5]),
            "trust_score": asset.trust_score,
            "usage_count": asset.usage_count,
        }


    def _teaching_asset_tokens(self, value: str) -> set[str]:
        cleaned = value.replace("/", " ").replace("-", " ").replace("_", " ")
        return {
            token
            for token in re.findall(r"[\w\u4e00-\u9fff]+", cleaned.lower())
            if len(token) > 1
        }


    def _teaching_asset_kind_weight(self, kind: str, scenario: str) -> float:
        scenario_weights: dict[str, dict[str, float]] = {
            "idea_implementation": {
                "implementation_pattern": 6.0,
                "exercise_seed": 4.0,
                "common_pitfall": 4.0,
                "concept_card": 2.0,
                "explanation_recipe": 2.0,
            },
            "engineering_challenge": {
                "exercise_seed": 6.0,
                "implementation_pattern": 5.0,
                "common_pitfall": 3.0,
            },
            "project_adaptation": {
                "implementation_pattern": 5.0,
                "common_pitfall": 5.0,
                "exercise_seed": 3.0,
                "concept_card": 2.0,
            },
            "planning": {
                "exercise_seed": 5.0,
                "implementation_pattern": 3.0,
                "concept_card": 3.0,
            },
            "concept_teaching": {
                "explanation_recipe": 6.0,
                "concept_card": 5.0,
                "common_pitfall": 3.0,
            },
            "principle_explanation": {
                "explanation_recipe": 6.0,
                "concept_card": 5.0,
                "common_pitfall": 3.0,
            },
            "review_reflection": {
                "common_pitfall": 6.0,
                "implementation_pattern": 5.0,
                "exercise_seed": 3.0,
            },
            "project_idea_mining": {
                "exercise_seed": 6.0,
                "implementation_pattern": 3.0,
                "concept_card": 2.0,
            },
            "project_sourcing": {
                "exercise_seed": 5.0,
                "implementation_pattern": 2.0,
                "concept_card": 2.0,
            },
        }
        return scenario_weights.get(scenario, {}).get(kind, 1.0)


    def _material_routing_for_workspace(self, workspace_id: str) -> MaterialRoutingDecision:
        structured = self._memory._structured_for(workspace_id)
        lane = structured.snapshot()
        transfer = normalize_transfer_skill_state_record(structured._workspace.get("latest_transfer_state"))
        pressure = self._memory._adaptation._context_pressure_from_lane(lane, workspace_id=workspace_id)
        controls = resolve_pedagogy_controls(
            analyze_learning_evidence(list(getattr(lane, "learning_outcomes", []) or [])),
            transfer_scene_count=int((transfer or {}).get("scene_count") or 0),
            transfer_state=str((transfer or {}).get("state") or ""),
            user_preference=str(structured._workspace.get("latest_user_feedback_kind") or ""),
            time_budget=pressure.time_budget,
            task_urgency=pressure.task_urgency,
            project_complexity=pressure.project_complexity,
        )
        return resolve_material_routing(
            controls.material_recommendation,
            transfer_scene_count=controls.transfer_scene_count,
            transfer_state=str((transfer or {}).get("state") or ""),
            time_budget=controls.time_budget,
            task_urgency=controls.task_urgency,
            project_complexity=controls.project_complexity,
        )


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
        scope_score = (
            3.0
            if asset.scope == "project" and asset.workspace_id == workspace_id
            else 2.0
            if asset.scope == "personal"
            else 1.0
        )
        scenario_score = self._teaching_asset_kind_weight(asset.kind, scenario)
        asset_scenario = self._normalize_teaching_asset_scenario(asset.scenario)
        if scenario and asset_scenario == scenario:
            scenario_score += 4.0
        elif scenario and asset_scenario and scenario in asset_scenario:
            scenario_score += 2.0

        asset_text = " ".join(
            [
                asset.title,
                asset.summary,
                asset.source_summary,
                asset.focus_area,
                asset.scenario,
                " ".join(asset.tags),
                " ".join(asset.retrieval_hints[:4]),
                " ".join(asset.evidence_snippets[:2]),
                " ".join(asset.source_fragments[:2]),
            ]
        ).lower()
        asset_tokens = self._teaching_asset_tokens(asset_text)
        overlap_score = float(len(asset_tokens & focus_tokens)) * 3.0 if focus_tokens else 0.0
        if normalized_focus and normalized_focus in asset.focus_area.lower():
            overlap_score += 6.0
        if normalized_focus and normalized_focus in asset.title.lower():
            overlap_score += 4.0
        if normalized_query and normalized_query in asset.summary.lower():
            overlap_score += 2.0

        trust_and_usage = float(asset.trust_score or 0.0) + min(float(asset.usage_count or 0), 6.0) * 0.15
        effectiveness_score = self._teaching_asset_effectiveness_score(asset)
        freshness_penalty = 0.35 if asset.source_freshness == "stale" else 0.0
        quality_penalty = 0.18 * len(
            [
                flag
                for flag in asset.source_quality_flags
                if flag in {"thin_content", "vision_disabled", "stale"}
            ]
        )
        if material_routing is None:
            material_routing = self._material_routing_for_workspace(workspace_id)
        scope_score = scope_score + teaching_asset_scope_bias(
            asset.scope,
            asset.workspace_id,
            workspace_id,
            material_routing,
        )
        return (
            overlap_score,
            scenario_score,
            scope_score,
            trust_and_usage + effectiveness_score - freshness_penalty - quality_penalty,
            asset.updated_at or "",
        )


    def _teaching_asset_effectiveness_score(self, asset: TeachingKnowledgeAsset) -> float:
        success = float(asset.success_count or 0)
        failure = float(asset.failure_count or 0)
        if success <= 0 and failure <= 0:
            return 0.0
        scenario_bonus = 0.0
        for value in asset.effectiveness_by_scenario.values():
            if not isinstance(value, dict):
                continue
            scenario_bonus += min(float(value.get("success", 0)), 3.0) * 0.08
            scenario_bonus -= min(float(value.get("failure", 0)), 3.0) * 0.05
        return success * 0.22 - failure * 0.16 + scenario_bonus


    def _teaching_asset_is_relevant(
        self,
        asset: TeachingKnowledgeAsset,
        *,
        scenario: str,
        normalized_focus: str,
        focus_tokens: set[str],
    ) -> bool:
        asset_scenario = self._normalize_teaching_asset_scenario(asset.scenario)
        if scenario and asset_scenario == scenario:
            return True
        if normalized_focus:
            focus_fields = " ".join([asset.title, asset.summary, asset.focus_area]).lower()
            if normalized_focus in focus_fields:
                return True
        asset_tokens = self._teaching_asset_tokens(
            " ".join(
                [
                    asset.title,
                    asset.summary,
                    asset.source_summary,
                    asset.focus_area,
                    asset.scenario,
                    " ".join(asset.tags),
                    " ".join(asset.retrieval_hints[:4]),
                    " ".join(asset.evidence_snippets[:2]),
                ]
            )
        )
        return bool(asset_tokens & focus_tokens)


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
            [
                asset.title,
                asset.summary,
                asset.focus_area,
                " ".join(asset.retrieval_hints[:3]),
            ]
        ).lower()
        if normalized_focus and normalized_focus in focus_text:
            reasons.append("focus_match")
        if normalized_query and normalized_query in focus_text:
            reasons.append("query_match")

        asset_tokens = self._teaching_asset_tokens(
            " ".join(
                [
                    asset.title,
                    asset.summary,
                    asset.focus_area,
                    asset.scenario,
                    " ".join(asset.retrieval_hints[:4]),
                    " ".join(asset.evidence_snippets[:2]),
                ]
            )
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


    def _load_teaching_asset_for_update(
        self,
        workspace_id: str,
        asset_id: str,
    ) -> tuple[str, TeachingKnowledgeAsset] | None:
        cleaned_id = asset_id.strip()
        if not cleaned_id:
            return None
        candidates = {
            asset.id: asset
            for asset in self.list_teaching_assets(
                workspace_id,
                limit=32,
            )
        }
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
        candidates = self.list_teaching_assets(
            workspace_id,
            scope=scope,
            limit=max(limit * 5, 20),
        )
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
            source_key = asset.source_key.strip().lower()
            if source_key and source_key in seen_source_keys:
                continue
            if source_key:
                seen_source_keys.add(source_key)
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
        candidates = self.list_teaching_assets(
            workspace_id,
            limit=max(limit * 6, 24),
        )
        normalized_scenario = self._normalize_teaching_asset_scenario(scenario)
        normalized_focus = (focus_area or "").strip().lower()
        normalized_query = (query or "").strip().lower()
        focus_tokens = self._teaching_asset_tokens(
            " ".join([normalized_focus, normalized_query, normalized_scenario])
        )
        excluded_ids = {
            str(item).strip()
            for item in (exclude_asset_ids or [])
            if str(item).strip()
        }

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
            signature = asset.source_key.strip().lower() or asset.id.strip().lower()
            if signature and signature in seen_source_keys:
                continue
            lesson = self._recalled_memory_lesson(asset)
            if not lesson:
                continue
            if signature:
                seen_source_keys.add(signature)
            evidence = self._recalled_memory_evidence(asset)
            match_reasons = self._recalled_memory_match_reasons(
                asset,
                scenario=normalized_scenario,
                normalized_focus=normalized_focus,
                normalized_query=normalized_query,
                focus_tokens=focus_tokens,
            )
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
                    "evidence": evidence,
                    "retrieval_hints": list(asset.retrieval_hints[:4]),
                    "trust_score": round(float(asset.trust_score or 0.0), 4),
                    "usage_count": int(asset.usage_count or 0),
                    "success_count": int(asset.success_count or 0),
                    "failure_count": int(asset.failure_count or 0),
                    "effectiveness_score": round(self._teaching_asset_effectiveness_score(asset), 4),
                    "last_effective_at": asset.last_effective_at,
                    "updated_at": asset.updated_at,
                    "match_reasons": match_reasons,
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
            if owner_workspace_id and owner_workspace_id != "__global__":
                structured = self._memory._structured_for(owner_workspace_id)
                structured.upsert_teaching_asset(updated)
                self._memory._persist_structured(owner_workspace_id)
            self._memory.repository.save_teaching_asset(owner_workspace_id or resolved_workspace_id, updated)
            touched.append(updated)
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
            if owner_workspace_id and owner_workspace_id != "__global__":
                structured = self._memory._structured_for(owner_workspace_id)
                structured.upsert_teaching_asset(updated)
                self._memory._persist_structured(owner_workspace_id)
            self._memory.repository.save_teaching_asset(owner_workspace_id or resolved_workspace_id, updated)
            touched.append(updated)
        return touched
