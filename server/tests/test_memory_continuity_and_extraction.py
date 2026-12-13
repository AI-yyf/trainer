from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from app.core.event_ledger import EventLedgerService
from app.core.event_ledger_store import EventLedgerStore
from app.core.identity import IdentityService
from app.features.learning.memory.personal_memory import PersonalMemoryService
from app.features.repository import TrainerRepository
from app.llm.harness_memory_extraction import (
    _build_extraction_excerpt,
    _parse_extracted_memory_candidates,
    get_memory_extraction_stats,
    reset_memory_extraction_stats,
    run_memory_extraction_hook,
)


def _build_memory_stack(tmp_path: Path) -> tuple[TrainerRepository, PersonalMemoryService]:
    db_path = tmp_path / "trainer.sqlite3"
    repo = TrainerRepository(db_path)
    ledger = EventLedgerService(EventLedgerStore(db_path))
    identity = IdentityService(repo, ledger, fallback_data_dir=tmp_path)
    personal = PersonalMemoryService(repo, ledger=ledger, identity_service=identity)
    return repo, personal


def test_zombie_tables_removed_from_fresh_schema(tmp_path: Path) -> None:
    repo, _ = _build_memory_stack(tmp_path)
    with repo._connect() as conn:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    table_names = {str(row[0]) for row in rows}
    for dead in ("attempts", "concept_mastery", "mistakes", "reflections"):
        assert dead not in table_names


def test_extraction_excerpt_preserves_tail_breakthroughs() -> None:
    head = "intro " * 180
    tail_breakthrough = "FINAL_BREAKTHROUGH: I finally get why dividing by sqrt(d_k) keeps softmax gradients alive."
    turns = [
        {"role": "user", "content": head + tail_breakthrough},
        {"role": "assistant", "content": "Great catch — that variance normalization is the key."},
    ]
    excerpt = _build_extraction_excerpt(turns)
    assert "FINAL_BREAKTHROUGH" in excerpt
    assert "intro" in excerpt


def test_parse_extracted_candidates_accepts_all_five_soul_kinds_and_recovers_clipped_json() -> None:
    reset_memory_extraction_stats()
    clipped = (
        '```json\n[\n'
        '{"kind": "preference", "title": "Code trace first", '
        '"content": "Learner wants a concrete execution trace before formal proofs.", '
        '"evidence_summary": "Asked for trace first", "scope": "global", "confidence": 0.78},\n'
        '{"kind": "coach_correction", "title": "Skip filler", '
        '"content": "Do not open explanations with congratulatory filler phrases.", '
        '"evidence_summary": "Explicitly corrected tone", "scope": "global", "confidence": 0.82},\n'
        '{"kind": "teaching_insight", "title": "Variance analogy", '
        '"content": "Showing dot-product variance scaling with d_k clicked immediately.", '
        '"evidence_summary": "Confirmed clarity", "scope": "global", "confidence": 0.75},\n'
        '{"kind": "shared_episode", "title": "Clipped tail", "content": "incomplete'
    )
    items = _parse_extracted_memory_candidates(clipped)
    assert [item["kind"] for item in items] == [
        "preference",
        "coach_correction",
        "teaching_insight",
    ]


@pytest.mark.asyncio
async def test_failed_extraction_does_not_poison_retry_digest(tmp_path: Path) -> None:
    reset_memory_extraction_stats()
    _, personal = _build_memory_stack(tmp_path)
    calls = {"n": 0}

    class _FlakyProvider:
        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(self, messages: list[dict[str, Any]], **kwargs: Any) -> str:
            calls["n"] += 1
            if calls["n"] == 1:
                raise RuntimeError("transient gateway timeout")
            return json.dumps(
                [
                    {
                        "kind": "coach_correction",
                        "title": "Explain state transitions first",
                        "content": "Always show the runtime state transition before formulas.",
                        "evidence_summary": "Explicitly requested by learner",
                        "scope": "global",
                        "confidence": 0.8,
                    }
                ]
            )

    class _Runtime:
        provider_service = _FlakyProvider()
        personal_memory_service = personal
        enable_async_memory_extraction = True

    messages = [
        {
            "role": "user",
            "content": "以后讲算法先给我画运行时的状态流转，不要一上来直接抛一堆公式，这样我理解得最快。",
        },
        {
            "role": "assistant",
            "content": "明白，后续都会先用一个具体小例子把变量状态流转走通，再引出形式化定义。",
        },
    ]

    first = await run_memory_extraction_hook(
        messages=messages, runtime=_Runtime(), workspace_id="ws-1", session_id="s-1"
    )
    assert first is None
    assert get_memory_extraction_stats()["provider_failures"] == 1

    # Retrying the exact same conversation after recovery must succeed (digest was NOT poisoned).
    second = await run_memory_extraction_hook(
        messages=messages, runtime=_Runtime(), workspace_id="ws-1", session_id="s-1"
    )
    assert isinstance(second, list) and len(second) == 1
    assert second[0].kind == "coach_correction"
    stats = get_memory_extraction_stats()
    assert stats["succeeded"] == 1
    assert stats["saved_items"] == 1


def test_personal_memory_consolidates_near_duplicates_and_supersedes_conflicts(
    tmp_path: Path,
) -> None:
    _, personal = _build_memory_stack(tmp_path)

    first = personal.remember(
        kind="cognitive_habit",
        title="Trace before formulas",
        content="Prefers seeing concrete step-by-step execution traces before formal math formulas.",
        provenance="model_inferred",
        confidence=0.65,
        evidence_summary="Session 1",
    )
    second = personal.remember(
        kind="cognitive_habit",
        title="Trace before formulas",
        content="Prefers seeing concrete step-by-step execution traces before formal math formulas and proofs.",
        provenance="model_inferred",
        confidence=0.70,
        evidence_summary="Session 2",
    )
    # Near-duplicate consolidated into the same item with reinforced confidence.
    assert second.id == first.id
    assert second.confidence > 0.70
    assert "Session 1" in second.evidence_summary and "Session 2" in second.evidence_summary

    # Explicit user correction with the same topic title supersedes an older inferred guess.
    inferred_pref = personal.remember(
        kind="preference",
        title="Reply brevity",
        content="Likes very long textbook essays with extensive historical background.",
        provenance="model_inferred",
        confidence=0.62,
    )
    explicit_pref = personal.remember(
        kind="preference",
        title="Reply brevity",
        content="Wants concise direct answers without historical detours.",
        provenance="explicit_user",
        confidence=1.0,
    )
    assert explicit_pref.id != inferred_pref.id
    active = personal.list_items(kind="preference", status="active")
    assert [item.id for item in active] == [explicit_pref.id]
    old_record = personal.repository.get_personal_memory_item(inferred_pref.id)
    assert old_record is not None and old_record.status == "superseded"
