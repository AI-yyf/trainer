"""Teaching-asset quality flags, scenario aliases/weights and recall signatures."""

from __future__ import annotations

from typing import Literal

from ....core.models import (
    TeachingKnowledgeAsset,
)

_BLOCKING_RESOURCE_QUALITY_FLAGS = frozenset(
    {
        "duplicate",
        "source_conflict",
        "fetch_failed",
        "blocked_source",
        "network_disabled",
        "placeholder",
        "no_content",
    }
)

_SCENARIO_ALIASES = {
    "review": "review_reflection",
    "principle": "principle_explanation",
    "project_idea": "project_idea_mining",
}

_SCENARIO_KIND_WEIGHTS: dict[str, dict[str, float]] = {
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


def _normalize_source_freshness(value: object) -> Literal["fresh", "stale", "unknown"]:
    normalized = str(value or "").strip().lower()
    if normalized == "fresh":
        return "fresh"
    if normalized == "stale":
        return "stale"
    return "unknown"


def _asset_recall_signature(asset: TeachingKnowledgeAsset) -> str:
    """Dedupe recall per ``(source_key, kind)``, not per source.

    One digested resource yields a concept card, an exercise set, a code example,
    and a common pitfall under the same ``source_key``. Dedupe by source alone let
    only the highest-ranked kind reach the prompt and silently dropped the other
    three.
    """
    source_key = asset.source_key.strip().lower()
    if source_key:
        return f"{source_key}::{str(asset.kind or '').strip().lower()}"
    return asset.id.strip().lower()
