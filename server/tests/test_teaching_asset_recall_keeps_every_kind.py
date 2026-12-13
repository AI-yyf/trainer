"""Recall must keep every kind of asset one digested resource produced.

A resource digest writes a concept card, an exercise set, a code example, and a
common pitfall under the same ``source_key``. Dedupe by source alone let only
the highest-ranked kind reach the prompt and silently dropped the other three.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from app.core.models import TeachingKnowledgeAsset
from app.features.learning.memory.service import MemoryService
from app.features.repository import TrainerRepository

_WORKSPACE_ID = "workspace-asset-kinds"
_SOURCE_KEY = "resource-digest::res-1::hash"
_FOCUS_AREA = "startup wiring"
_SCENARIO = "review_reflection"
_QUERY = "startup wiring branch"
_DigestKind = Literal["concept_card", "exercise_set", "code_examples", "common_pitfall"]
_KINDS: tuple[_DigestKind, ...] = (
    "concept_card",
    "exercise_set",
    "code_examples",
    "common_pitfall",
)


def _asset(kind: _DigestKind) -> TeachingKnowledgeAsset:
    body = f"Keep the startup branch narrow ({kind})."
    title = f"Startup wiring · {kind}"
    # Each kind fills its own body field. Routing the body through a ``**`` mapping
    # would erase the per-field types pyright checks against the model, so every
    # branch spells its kwargs out.
    if kind == "concept_card":
        return TeachingKnowledgeAsset(
            id=f"asset-{kind}",
            kind=kind,
            scope="project",
            workspace_id=_WORKSPACE_ID,
            title=title,
            summary=body,
            concept_card=body,
            focus_area=_FOCUS_AREA,
            scenario=_SCENARIO,
            source_key=_SOURCE_KEY,
            trust_score=0.8,
        )
    if kind == "exercise_set":
        return TeachingKnowledgeAsset(
            id=f"asset-{kind}",
            kind=kind,
            scope="project",
            workspace_id=_WORKSPACE_ID,
            title=title,
            summary=body,
            exercise_seed=body,
            focus_area=_FOCUS_AREA,
            scenario=_SCENARIO,
            source_key=_SOURCE_KEY,
            trust_score=0.8,
        )
    if kind == "code_examples":
        return TeachingKnowledgeAsset(
            id=f"asset-{kind}",
            kind=kind,
            scope="project",
            workspace_id=_WORKSPACE_ID,
            title=title,
            summary=body,
            example=body,
            focus_area=_FOCUS_AREA,
            scenario=_SCENARIO,
            source_key=_SOURCE_KEY,
            trust_score=0.8,
        )
    return TeachingKnowledgeAsset(
        id=f"asset-{kind}",
        kind=kind,
        scope="project",
        workspace_id=_WORKSPACE_ID,
        title=title,
        summary=body,
        common_pitfall=body,
        focus_area=_FOCUS_AREA,
        scenario=_SCENARIO,
        source_key=_SOURCE_KEY,
        trust_score=0.8,
    )


def _service(tmp_path: Path) -> MemoryService:
    service = MemoryService(TrainerRepository(tmp_path / "asset-kinds.db"))
    for kind in _KINDS:
        service.record_teaching_asset(_WORKSPACE_ID, _asset(kind))
    return service


def test_select_teaching_assets_keeps_every_kind_of_one_source(tmp_path: Path) -> None:
    service = _service(tmp_path)
    selected = service.select_teaching_assets(
        _WORKSPACE_ID,
        scenario=_SCENARIO,
        focus_area=_FOCUS_AREA,
        query=_QUERY,
        limit=4,
    )
    assert {asset.kind for asset in selected} == set(_KINDS)


def test_recalled_coaching_memories_keeps_every_kind_of_one_source(tmp_path: Path) -> None:
    service = _service(tmp_path)
    recalled: list[dict[str, Any]] = service.recalled_coaching_memories(
        _WORKSPACE_ID,
        scenario=_SCENARIO,
        focus_area=_FOCUS_AREA,
        query=_QUERY,
        limit=4,
    )
    assert {item["kind"] for item in recalled} == set(_KINDS)
