"""PedagogyAssets — teaching-asset selection.

Ranks the persisted teaching assets against the turn and returns the ones
worth attaching.
"""

from __future__ import annotations

import re

from ....core.models import (
    MemorySnapshot,
    TeachingKnowledgeAsset,
)
from .pedagogy_onboarding import PedagogyOnboarding


class PedagogyAssets(PedagogyOnboarding):
    """Teaching-asset ranking and selection."""

    def _relevant_teaching_assets(
        self,
        memory_snapshot: MemorySnapshot | None,
        *,
        scenario: str,
        focus_area: str,
        limit: int,
    ) -> list[TeachingKnowledgeAsset]:
        if memory_snapshot is None or not memory_snapshot.teaching_assets:
            return []
        normalized_scenario = {
            "review": "review_reflection",
            "principle": "principle_explanation",
            "project_idea": "project_idea_mining",
        }.get((scenario or "").strip().lower(), (scenario or "").strip().lower())
        focus_tokens = self._asset_tokens(" ".join([focus_area, normalized_scenario]))
        allowed_kinds: dict[str, set[str]] = {
            "onboarding": {"concept_card", "explanation_recipe", "implementation_pattern"},
            "idea_implementation": {"implementation_pattern", "exercise_seed", "common_pitfall"},
            "project_adaptation": {"implementation_pattern", "common_pitfall", "exercise_seed"},
            "engineering_challenge": {"exercise_seed", "implementation_pattern", "common_pitfall"},
            "concept_teaching": {"explanation_recipe", "concept_card", "common_pitfall"},
            "principle_explanation": {"explanation_recipe", "concept_card", "common_pitfall"},
            "review_reflection": {"common_pitfall", "implementation_pattern", "exercise_seed"},
            "planning": {"exercise_seed", "implementation_pattern"},
            "project_idea_mining": {"exercise_seed", "implementation_pattern", "common_pitfall"},
            "project_sourcing": {"exercise_seed", "implementation_pattern", "concept_card", "explanation_recipe"},
        }
        ranked = sorted(
            memory_snapshot.teaching_assets,
            key=lambda item: self._asset_rank(item, normalized_scenario, focus_area, focus_tokens),
            reverse=True,
        )
        filtered: list[TeachingKnowledgeAsset] = []
        for asset in ranked:
            if normalized_scenario in allowed_kinds and asset.kind not in allowed_kinds[normalized_scenario]:
                continue
            asset_scenario = asset.scenario.strip().lower()
            asset_focus = asset.focus_area.strip().lower()
            overlap = len(
                self._asset_tokens(
                    " ".join([asset.title, asset.summary, asset.focus_area, " ".join(asset.tags)])
                )
                & focus_tokens
            )
            scenario_match = (
                not asset_scenario
                or asset_scenario == normalized_scenario
                or normalized_scenario in asset_scenario
            )
            focus_match = bool(
                focus_area
                and (focus_area.lower() in asset_focus or asset_focus in focus_area.lower())
            )
            if not scenario_match and not focus_match and overlap == 0:
                continue
            filtered.append(asset)
            if len(filtered) >= limit:
                break
        return filtered

    def _asset_rank(
        self,
        asset: TeachingKnowledgeAsset,
        scenario: str,
        focus_area: str,
        focus_tokens: set[str],
    ) -> tuple[float, float, float, float, str]:
        kind_weights: dict[str, dict[str, float]] = {
            "idea_implementation": {"implementation_pattern": 6.0, "exercise_seed": 4.0, "common_pitfall": 4.0},
            "project_adaptation": {"implementation_pattern": 5.0, "common_pitfall": 5.0, "exercise_seed": 3.0},
            "engineering_challenge": {"exercise_seed": 6.0, "implementation_pattern": 5.0},
            "concept_teaching": {"explanation_recipe": 6.0, "concept_card": 5.0, "common_pitfall": 3.0},
            "principle_explanation": {"explanation_recipe": 6.0, "concept_card": 5.0, "common_pitfall": 3.0},
            "review_reflection": {"common_pitfall": 6.0, "implementation_pattern": 5.0, "exercise_seed": 3.0},
            "planning": {"exercise_seed": 4.0, "implementation_pattern": 3.0},
            "project_idea_mining": {"exercise_seed": 6.0, "implementation_pattern": 3.0},
            "project_sourcing": {"exercise_seed": 5.0, "implementation_pattern": 2.0},
        }
        scenario_score = kind_weights.get(scenario, {}).get(asset.kind, 1.0)
        asset_scenario = asset.scenario.strip().lower()
        if asset_scenario == scenario:
            scenario_score += 4.0
        elif asset_scenario and scenario and scenario in asset_scenario:
            scenario_score += 2.0

        overlap_score = 0.0
        if focus_area and focus_area.lower() in asset.focus_area.lower():
            overlap_score += 6.0
        asset_tokens = self._asset_tokens(
            " ".join([asset.title, asset.summary, asset.focus_area, asset.scenario, " ".join(asset.tags)])
        )
        overlap_score += float(len(asset_tokens & focus_tokens)) * 3.0 if focus_tokens else 0.0

        scope_score = 3.0 if asset.scope == "project" else 2.0 if asset.scope == "personal" else 1.0
        trust_and_usage = float(asset.trust_score or 0.0) + min(float(asset.usage_count or 0), 6.0) * 0.15
        return overlap_score, scenario_score, scope_score, trust_and_usage, asset.updated_at or ""

    @staticmethod
    def _asset_tokens(value: str) -> set[str]:
        cleaned = value.replace("/", " ").replace("-", " ").replace("_", " ")
        return {
            token
            for token in re.findall(r"[\w\u4e00-\u9fff]+", cleaned.lower())
            if len(token) > 1
        }
