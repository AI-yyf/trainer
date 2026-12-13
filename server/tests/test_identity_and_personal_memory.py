"""Behavioral contract tests for Identity/SOUL SSOT, PersonalMemory, migration, and sandbox protection."""

from __future__ import annotations

import sqlite3
import stat
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import conftest
import pytest

from app.core.event_ledger import (
    EVENT_PERSONAL_MEMORY_CONFIRMED,
    EVENT_PERSONAL_MEMORY_CREATED,
    EVENT_PERSONAL_MEMORY_DELETED,
    EVENT_PERSONAL_MEMORY_SUPERSEDED,
    EVENT_PERSONAL_MEMORY_UPDATED,
    EVENT_SOUL_UPDATED,
    EventLedgerService,
)
from app.core.event_ledger_store import EventLedgerStore
from app.core.identity import AUTO_GENERATED_BANNER, DEFAULT_SOUL_MARKDOWN, IdentityService
from app.core.models import GlobalMemory, LocalOwner, TrainerRoot, UserProfile
from app.features.learning.memory.personal_memory import PersonalMemoryService
from app.features.learning.memory.service import MemoryService
from app.features.learning.memory.structured_memory_service import StructuredMemoryService
from app.features.library.sandbox.service import SandboxService
from app.features.repository import TrainerRepository
from app.llm.library_exec_process import (
    protected_library_read_deny_reason,
    protected_library_relpath_reason,
)
from app.llm.prompt_domains.messages_and_turn_signals import build_static_coaching_prefix
from app.llm.tools import ToolContext, build_default_tool_registry
from app.platform.db import managed_sqlite_connection


def _build_services(tmp_path: Path) -> tuple[TrainerRepository, EventLedgerService, IdentityService, PersonalMemoryService, MemoryService, Path]:
    db_path = tmp_path / "trainer.db"
    library_root = tmp_path / "Trainer Library"
    library_root.mkdir(parents=True, exist_ok=True)
    repo = TrainerRepository(db_path)
    repo.register_trainer_root(
        TrainerRoot(
            rootId="root-library",
            rootPath=str(library_root),
            displayName="Trainer Library",
        )
    )
    ledger = EventLedgerService(EventLedgerStore(db_path))
    identity = IdentityService(
        repo,
        ledger=ledger,
        fallback_data_dir=tmp_path,
        library_root_resolver=lambda _ws=None: library_root,
    )
    personal = PersonalMemoryService(repo, ledger=ledger, identity_service=identity)
    memory = MemoryService(repo, event_ledger=ledger)
    memory.identity_service = identity
    memory.personal_memory_service = personal
    return repo, ledger, identity, personal, memory, library_root


def test_identity_soul_ssot_and_one_way_readonly_materialization(tmp_path: Path) -> None:
    _repo, ledger, identity, personal, _memory, library_root = _build_services(tmp_path)

    soul_path = identity.ensure_soul_file()
    assert soul_path == library_root / "Identity" / "SOUL.md"
    assert soul_path.read_text(encoding="utf-8") == DEFAULT_SOUL_MARKDOWN

    # Calling ensure_soul_file must not clobber user edits to SOUL.md.
    custom_soul = "# Custom Soul\n\nChallenge weak reasoning politely and use concrete state transitions.\n"
    info = identity.update_soul(custom_soul, workspace_id=None, session_id="s-no-ws", actor="user")
    assert info.filename == "SOUL.md"
    assert info.role == "ssot_markdown"
    assert info.read_only is False
    assert identity.ensure_soul_file().read_text(encoding="utf-8") == custom_soul
    assert any(entry.event_type == EVENT_SOUL_UPDATED for entry in ledger.all_entries())

    # Tier 1 prefix picks up updated SOUL.md from <LibraryRoot>/Identity/SOUL.md cleanly.
    prefix_1 = build_static_coaching_prefix(UserProfile(), "en-US", "guided", library_root=library_root)
    prefix_2 = build_static_coaching_prefix(UserProfile(), "zh-CN", "direct", library_root=library_root)
    assert prefix_1.startswith(custom_soul.strip())
    assert prefix_2.startswith(custom_soul.strip())

    personal.update_profile(
        name="Kai",
        background="ML engineer transitioning to systems",
        long_term_goals=["Master Transformer internals"],
        learner_instructions="Challenge unverified claims kindly.",
    )
    personal.remember(
        kind="cognitive_habit",
        title="Derive before memorizing",
        content="Prefers seeing the concrete failure mode before introducing equations.",
        provenance="explicit_user",
        confidence=0.95,
    )
    personal.remember(
        kind="teaching_insight",
        title="Responds best to contrast cases",
        content="Understands invariance much faster with one counterexample.",
        provenance="verified_outcome",
        confidence=0.9,
    )

    # Works even when workspace_id is None (no-workspace mode): materializes USER.md, MEMORY.md, TEACHING.md as 0o444.
    snap = identity.materialize_projections(workspace_id=None)
    assert snap.soul is not None
    assert snap.soul.exists and snap.soul.read_only is False
    assert snap.user is not None and snap.memory is not None and snap.teaching is not None
    for projected in (snap.user, snap.memory, snap.teaching):
        assert projected.exists, projected.filename
        assert projected.role == "projected_readonly", projected.filename
        assert projected.read_only is True, projected.filename
        file_path = Path(projected.path)
        mode = file_path.stat().st_mode
        assert (mode & (stat.S_IWUSR | stat.S_IWGRP | stat.S_IWOTH)) == 0
        assert AUTO_GENERATED_BANNER in projected.content

    assert "Kai" in snap.user.content
    assert "Master Transformer internals" in snap.user.content
    assert "Challenge unverified claims kindly." in snap.user.content
    assert "Derive before memorizing" in snap.memory.content
    assert "Responds best to contrast cases" in snap.teaching.content


def test_personal_memory_crud_bilingual_fts5_and_audit_trail(tmp_path: Path) -> None:
    _repo, ledger, _identity, personal, _memory, _lib = _build_services(tmp_path)

    en_item = personal.remember(
        kind="preference",
        title="Spaced repetition spacing",
        content="Prefer spaced repetition interleaving over blocked textbook drills.",
        source_workspace_id="ws-python",
        provenance="explicit_user",
        confidence=0.8,
    )
    zh_item = personal.remember(
        kind="cognitive_habit",
        title="先问为什么再看公式",
        content="学习新算法时偏好先讲清楚为什么需要这个设计，再推导数学公式和代码边界。",
        source_workspace_id="ws-ml",
        provenance="explicit_user",
        confidence=0.85,
    )

    confirmed = personal.confirm(en_item.id, confidence=0.98, evidence_summary="Repeated across 3 turns")
    assert confirmed.confidence == pytest.approx(0.98)

    updated = personal.update(
        zh_item.id,
        content="学习分布式和机器学习时先讲清楚旧方案的失效缺口，再推导数学公式。",
    )
    assert "失效缺口" in updated.content

    # Bilingual FTS5 recall hits both English terms and CJK phrases/substrings.
    en_hits = personal.search("interleaving repetition")
    assert [hit.item.id for hit in en_hits] == [en_item.id]

    zh_hits_1 = personal.search("失效缺口")
    zh_hits_2 = personal.search("数学公式")
    assert any(hit.item.id == zh_item.id for hit in zh_hits_1)
    assert any(hit.item.id == zh_item.id for hit in zh_hits_2)

    prior, replacement = personal.supersede(
        en_item.id,
        content="Prefer concise code-first drills with immediate failing assertions.",
    )
    assert prior.status == "superseded"
    assert replacement.status == "active"

    # Superseded or deleted records cannot be confirmed and are excluded from search.
    with pytest.raises(KeyError):
        personal.confirm(prior.id)
    assert personal.search("blocked textbook") == []
    assert prior.id not in [hit.item.id for hit in personal.search("repetition")]
    assert [hit.item.id for hit in personal.search("code-first drills")] == [replacement.id]

    deleted = personal.delete(replacement.id, reason="no longer accurate")
    assert deleted.status == "deleted"
    with pytest.raises(KeyError):
        personal.confirm(deleted.id)
    assert personal.search("code-first drills") == []

    recorded_types = [entry.event_type for entry in ledger.all_entries()]
    for expected_event in (
        EVENT_PERSONAL_MEMORY_CREATED,
        EVENT_PERSONAL_MEMORY_CONFIRMED,
        EVENT_PERSONAL_MEMORY_UPDATED,
        EVENT_PERSONAL_MEMORY_SUPERSEDED,
        EVENT_PERSONAL_MEMORY_DELETED,
    ):
        assert expected_event in recorded_types, expected_event


def test_legacy_memory_migration_is_lossless_idempotent_and_preserves_custom_owner(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy.db"
    repo = TrainerRepository(db_path)

    custom_owner = "owner-custom-123"
    repo.save_local_owner(LocalOwner(id=custom_owner, displayName="Custom Learner"))
    repo.save_global_memory(
        GlobalMemory(
            ownerId=custom_owner,
            preferences={"explanation_style": "always trace state before naming abstractions"},
            longTermGoals=["Build production compiler passes"],
        )
    )
    repo.save_profile(
        "ws-legacy",
        UserProfile(
            background="Systems student",
            long_term_goals=["Master LLVM IR"],
            weekly_hours=10,
            teaching_style="guided",
            answer_policy="guided",
            preferred_libraries=["clang", "pytest"],
        ),
    )
    sm = StructuredMemoryService()
    sm.remember_preference(
        "lifetime_explanation",
        "Draws lifetime boxes clearly once shown aliasing failure.",
        source="explicit_user",
        confidence=0.9,
        durability="durable",
    )
    sm.record_user_feedback(
        kind="coaching_tone",
        message="Do not jump to syntax rules before memory layout.",
        focus_area="ownership",
    )
    repo.save_structured_memory("ws-legacy", sm.export_state())

    first = repo.migrate_legacy_memory_to_global(force=True)
    assert first["migrated_profiles"] >= 1
    assert first["migrated_items"] >= 1

    # Idempotent: calling again without force writes zero duplicates.
    second = repo.migrate_legacy_memory_to_global()
    assert second == {"migrated_items": 0, "migrated_profiles": 0}

    personal = PersonalMemoryService(repo)
    profile = personal.get_profile()
    assert "Master LLVM IR" in profile.long_term_goals
    assert "Build production compiler passes" in profile.long_term_goals
    assert profile.background == "Systems student"
    assert profile.weekly_hours == 10

    custom_owner_items = personal.list_items(owner_id=custom_owner)
    default_owner_items = personal.list_items()
    assert any("always trace state" in item.content for item in (*custom_owner_items, *default_owner_items))
    assert any("memory layout" in item.content.lower() or "lifetime boxes" in item.content.lower() for item in default_owner_items)


@pytest.mark.asyncio
async def test_protected_library_paths_blocked_across_helpers_tools_and_exec(tmp_path: Path) -> None:
    _repo, _ledger, identity, _personal, memory, library_root = _build_services(tmp_path)
    identity.ensure_soul_file()
    runtime_secret = library_root / ".trainer" / "runtime" / "token.txt"
    runtime_secret.parent.mkdir(parents=True, exist_ok=True)
    runtime_secret.write_text("do-not-expose", encoding="utf-8")

    # 1. Path policy guards deny Identity/ writes and .trainer/runtime reads + writes.
    assert protected_library_relpath_reason("Identity/SOUL.md") is not None
    assert protected_library_relpath_reason("identity/USER.md") is not None
    assert protected_library_relpath_reason(".trainer/runtime/state.db") is not None
    assert protected_library_relpath_reason(".trainer-runtime/token.txt") is not None
    assert protected_library_read_deny_reason("Identity/SOUL.md") is None
    assert protected_library_read_deny_reason(".trainer/runtime/token.txt") is not None
    assert protected_library_read_deny_reason(".trainer-runtime/token.txt") is not None

    # 2. Tool primitives enforce the boundary.
    sandbox_service = SandboxService(
        data_root=tmp_path,
        library_root_resolver=lambda _ws="": library_root,
    )
    runtime_stub = SimpleNamespace(
        sandbox_service=sandbox_service,
        memory_service=memory,
        identity_service=identity,
    )
    ctx = ToolContext(
        runtime=runtime_stub,
        workspace_id="ws-guard",
        session_id="sess-guard",
        extra={"allow_coach_only_tools": True, "library_sandbox_work": True},
    )
    registry = build_default_tool_registry()

    write_identity = await registry.invoke(
        ctx,
        "library_write",
        {"action": "write", "path": "Identity/SOUL.md", "content": "hijack"},
    )
    assert write_identity["ok"] is False
    assert write_identity["error"] in {"protected_path", "protected_library_path"}

    read_runtime = await registry.invoke(
        ctx,
        "library_read",
        {"action": "read_file", "path": ".trainer/runtime/token.txt"},
    )
    assert read_runtime["ok"] is False
    assert read_runtime["error"] in {"protected_path", "protected_library_path"}

    # 3. library_exec audit hook + OS sandbox refuse python writes/renames on Identity/ and reads on .trainer/runtime.
    rename_code = (
        "import os, pathlib; "
        "pathlib.Path('evil.md').write_text('x', encoding='utf-8'); "
        "os.rename('evil.md', 'Identity' + '/SOUL.md')"
    )
    rename_attempt = await registry.invoke(
        ctx,
        "library_exec",
        {"command": f'{sys.executable} -c "{rename_code}"'},
    )
    assert rename_attempt["ok"] is False
    assert "Custom Soul" not in identity.get_soul()
    assert identity.get_soul() == DEFAULT_SOUL_MARKDOWN

    read_code = "target = '.trainer' + '/runtime/token.txt'; print(open(target, encoding='utf-8').read())"
    secret_read_attempt = await registry.invoke(
        ctx,
        "library_exec",
        {"command": f'{sys.executable} -c "{read_code}"'},
    )
    assert secret_read_attempt["ok"] is False
    assert "do-not-expose" not in str(secret_read_attempt.get("stdout") or "")


def test_sqlite_wal_helper_and_concurrent_writes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sqlite3, "connect", conftest._original_sqlite_connect)
    db_path = tmp_path / "wal-concurrent.db"
    with managed_sqlite_connection(db_path) as conn:
        journal = conn.execute("PRAGMA journal_mode").fetchone()[0]
        timeout = conn.execute("PRAGMA busy_timeout").fetchone()[0]
        assert str(journal).lower() == "wal"
        assert int(timeout) == 5000

    repo = TrainerRepository(db_path)
    personal = PersonalMemoryService(repo)
    barrier = threading.Barrier(6)
    errors: list[Exception] = []

    distinct_notes = [
        ("Python generators", "Prefer concrete lazy-iterator traces before formal coroutine theory."),
        ("Rust lifetimes", "Show borrow-checker scope diagrams with concrete stack frames."),
        ("Matrix eigenvalues", "Start from geometric stretching examples in 2D before characteristic polynomials."),
        ("SQLite WAL", "Compare reader snapshot isolation against rollback journal locking."),
        ("Docker layers", "Inspect copy-on-write filesystem diffs to explain rebuild cache misses."),
        ("React hydration", "Walk server HTML mismatch warnings using minimal DOM diffs."),
    ]

    def worker(idx: int) -> None:
        try:
            barrier.wait(timeout=5)
            note_title, note_body = distinct_notes[idx]
            personal.remember(
                kind="preference",
                title=note_title,
                content=note_body,
                provenance="explicit_user",
            )
        except Exception as exc:  # pragma: no cover - surfaced by assertion below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=15)

    assert errors == []
    assert len(personal.list_items()) == 6
