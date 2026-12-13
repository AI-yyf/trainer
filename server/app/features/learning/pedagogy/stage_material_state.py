"""Stage-material payload projection and research hints.

Projects a persisted asset into the snapshot payload, derives the stage's
material state, and collects bounded research hints.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, cast

from ....core.models import (
    LearningPlan,
    StageMaterialItem,
    TeachingKnowledgeAsset,
)


def stage_material_payload(asset: TeachingKnowledgeAsset) -> StageMaterialItem:
    # Construct via the wire aliases (camelCase); the model's populate_by_name
    # keeps the runtime payload snake_case, but Pyright's synthesized __init__
    # exposes the alias names only.
    return StageMaterialItem(
        id=asset.id,
        planStageId=asset.plan_stage_id,
        kind=asset.kind,
        title=asset.title,
        summary=asset.summary,
        content=asset.concept_card or asset.example or asset.exercise_seed or asset.summary,
        focusArea=asset.focus_area,
        createdAt=asset.created_at or "",
        generationSource="template" if "stage-material-fallback" in asset.tags else "model",
    )


def stage_material_state(
    plan: LearningPlan | None,
    assets: Iterable[TeachingKnowledgeAsset],
) -> dict[str, list[StageMaterialItem]]:
    """Restore only the latest material batch owned by the visible plan."""
    if plan is None:
        return {}
    owner = f"plan:{plan.id or plan.plan_id}"
    stages = {stage.id for stage in plan.stages}
    owned = [
        asset
        for asset in assets
        if owner in asset.tags and "stage-material" in asset.tags and asset.plan_stage_id in stages
    ]
    batches: dict[str, str] = {}
    for asset in owned:
        batch = next((tag for tag in asset.tags if tag.startswith("stage-batch:")), "")
        batches[asset.plan_stage_id] = max(batches.get(asset.plan_stage_id, ""), batch)
    result: dict[str, list[StageMaterialItem]] = {}
    for asset in owned:
        batch = next((tag for tag in asset.tags if tag.startswith("stage-batch:")), "")
        if batch == batches[asset.plan_stage_id]:
            result.setdefault(asset.plan_stage_id, []).append(stage_material_payload(asset))
    order = {
        kind: index
        for index, kind in enumerate(("study_guide", "cheat_sheet", "exercise_set", "code_examples"))
    }
    for items in result.values():
        items.sort(key=lambda item: order.get(item.kind, len(order)))
    return result


_MAX_RESEARCH_HINTS = 8
_MAX_RESEARCH_HINT_CHARS = 220


def collect_research_hints(
    *,
    research_service: Any,
    workspace_id: str,
    topic: str,
    focus_area: str = "",
    limit: int = 6,
) -> list[str]:
    """Distill background research references into bounded stage-material hints."""
    reader = getattr(research_service, "recent_background_references", None)
    if not callable(reader):
        return []
    references = cast(
        list[dict[str, Any]],
        reader(
            workspace_id=workspace_id,
            focus_area=focus_area.strip() or None,
            limit=max(1, min(int(limit), 10)),
        ),
    )
    if not references:
        return []

    subject = topic.strip() or focus_area.strip() or "stage preparation"
    hints: list[str] = []
    source_types = [
        str(ref.get("source_type") or "").strip().lower()
        for ref in references
        if isinstance(ref, dict)
    ]
    if any(t in {"doc", "docs", "documentation", "article"} for t in source_types):
        hints.append(f"Official docs lane: ground {subject} in canonical concepts and constraints.")
    if any(t in {"paper", "arxiv", "literature"} for t in source_types):
        hints.append(f"Paper lane: extract key design trade-offs relevant to {subject}.")
    if any(t in {"repo", "code", "github"} for t in source_types):
        hints.append(f"Repo lane: anchor {subject} in runnable code structure and checks.")
    for reference in references[:3]:
        if not isinstance(reference, dict):
            continue
        title = str(reference.get("title", "") or "").strip()
        why = str(reference.get("why_it_matters", "") or reference.get("summary", "") or "").strip()
        if title and why:
            hints.append(f"{title}: {why}")
        elif title:
            hints.append(title)

    distilled: list[str] = []
    seen: set[str] = set()
    for hint in hints:
        cleaned = " ".join(str(hint or "").split()).strip()
        if not cleaned:
            continue
        if len(cleaned) > _MAX_RESEARCH_HINT_CHARS:
            cleaned = cleaned[: _MAX_RESEARCH_HINT_CHARS - 1].rstrip() + "…"
        signature = cleaned.lower()
        if signature in seen:
            continue
        seen.add(signature)
        distilled.append(cleaned)
        if len(distilled) >= _MAX_RESEARCH_HINTS:
            break
    return distilled

