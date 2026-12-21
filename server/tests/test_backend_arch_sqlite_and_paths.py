"""Regression tests for multi-window SQLite consistency and workspace path parity."""

from __future__ import annotations

import os
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from app.api.domains.state import scoped_turn_memory_cache, turn_memory_snapshot
from app.core.config import AppSettings
from app.core.event_ledger_store import EventLedgerStore
from app.core.models import (
    GoalSession,
    LearningPlan,
    ProjectContext,
    ResourceRecord,
    TrainerProject,
    TrainerRoot,
    UserProfile,
)
from app.features.learning.memory.service import MemoryService
from app.features.repository import TrainerRepository
from app.features.workspace.provisioning_paths import (
    workspace_path_is_within,
    workspace_paths_equal,
)
from app.main import create_app
from app.platform.db_version import sqlite_state_token


def _make_settings(tmp_path: Path) -> AppSettings:
    return AppSettings(
        app_name="Trainer Parity Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer.sqlite3",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )


def test_multi_window_sqlite_memory_and_probe_token_parity(tmp_path: Path) -> None:
    db_path = tmp_path / "shared.sqlite3"
    repo_a = TrainerRepository(db_path)
    repo_b = TrainerRepository(db_path)
    mem_a = MemoryService(repo_a)
    mem_b = MemoryService(repo_b)
    try:
        mem_a.update_workspace_state("ws-mw", active_focus="initial")
        snap_before = mem_a.snapshot("ws-mw")
        assert snap_before.workspace["active_focus"] == "initial"

        # Another window writes directly to the same SQLite database.
        mem_b.update_workspace_state("ws-mw", active_focus="updated-by-window-b")

        # Window A must observe the external write across threads without restarting.
        with ThreadPoolExecutor(max_workers=2) as pool:
            tok_1, tok_2 = list(pool.map(lambda _: sqlite_state_token(repo_a), range(2)))
        assert tok_1 == tok_2
        snap_after = mem_a.snapshot("ws-mw")
        assert snap_after.workspace["active_focus"] == "updated-by-window-b"

        # Resetting/deleting structured memory externally (revision drops to 0) reloads cleanly.
        with repo_b.connect(immediate=True) as conn:
            conn.execute("DELETE FROM structured_memory WHERE workspace_id = ?", ("ws-mw",))
        snap_reset = mem_a.snapshot("ws-mw")
        assert not snap_reset.workspace.get("active_focus")

        # Closing releases the probe and re-probing gets a strictly newer epoch.
        repo_a.close()
        tok_reopened = sqlite_state_token(repo_a)
        assert tok_reopened[1] > tok_1[1]
    finally:
        repo_a.close()
        repo_b.close()


def test_multi_window_and_alias_admission_mode_invalidation(tmp_path: Path) -> None:
    app_a = create_app(_make_settings(tmp_path))
    app_b = create_app(_make_settings(tmp_path))
    rt_a = app_a.state.runtime
    rt_b = app_b.state.runtime
    try:
        # Query before any write caches None on Window A.
        assert rt_a.get_workspace_admission_mode("ws-alias-1") is None
        # Window B marks it browse-only in shared SQLite.
        rt_b.set_workspace_admission_mode("ws-alias-1", "browse")
        assert rt_a.get_workspace_admission_mode("ws-alias-1") == "browse"

        # Within one runtime: alias queried as None before binding must not bypass browse mode.
        root_dir = tmp_path / "root-adm"
        proj_dir = tmp_path / "proj-adm"
        root_dir.mkdir()
        proj_dir.mkdir()
        alias_ws = "legacy-ws-before-bind"
        assert rt_a.get_workspace_admission_mode(alias_ws) is None
        prov = rt_a.provision_project_adoption(
            workspace_id=alias_ws,
            project_path=str(proj_dir),
            project_name="ProjAdm",
            root_path=str(root_dir),
        )
        rt_a.set_workspace_admission_mode(prov.context_id, "browse")
        assert rt_a.get_workspace_admission_mode(alias_ws) == "browse"
    finally:
        rt_a.resource_service.close()
        rt_a.repository.close()
        rt_b.resource_service.close()
        rt_b.repository.close()


def test_scoped_turn_memory_cache_auto_invalidates_on_in_turn_writes(tmp_path: Path) -> None:
    app = create_app(_make_settings(tmp_path))
    rt = app.state.runtime
    try:
        with scoped_turn_memory_cache():
            first = turn_memory_snapshot(rt, "ws-turn-cache")
            assert first.workspace.get("workspace_trusted") is None
            rt.memory_service.update_workspace_state("ws-turn-cache", workspace_trusted=True)
            second = turn_memory_snapshot(rt, "ws-turn-cache")
            assert second.workspace.get("workspace_trusted") is True
    finally:
        rt.resource_service.close()
        rt.repository.close()


def test_pooled_repo_writes_nest_safely_without_manual_begin_immediate(tmp_path: Path) -> None:
    db_path = tmp_path / "nested.sqlite3"
    repo = TrainerRepository(db_path)
    try:
        plan = LearningPlan(
            id="plan-nest-1",
            workspaceId="ws-nest",
            title="Nested Plan",
            summary="Summary",
        )
        goal = GoalSession(goalId="goal-nest-1", workspaceId="ws-nest", title="Goal")
        repo.save_goal("ws-nest", goal)
        res = ResourceRecord(id="res-nest-1", name="doc.md", kind="markdown", source="inline")
        with repo.connect():
            repo.save_structured_memory("ws-nest", {"workspace": {"k": 1}})
            repo.save_plan("ws-nest", plan)
            rev = repo.save_plan_with_revision("ws-nest", plan, expected_revision=1)
            assert rev is not None and rev["revision"] == 2
            mutated = repo.mutate_goal("ws-nest", "goal-nest-1", lambda _g: True)
            assert mutated is not None
            repo.save_completed_request("ws-nest", "sess-1", "req-1", {"ok": True})
            repo.save_resource("ws-nest", res)
        assert repo.load_completed_request("ws-nest", "sess-1", "req-1") == {"ok": True}
        # Re-initializing EventLedgerStore on an already-migrated DB succeeds cleanly.
        store_1 = EventLedgerStore(db_path, pool=repo)
        store_2 = EventLedgerStore(db_path, pool=repo)
        assert store_1.count() == store_2.count() == 0
    finally:
        repo.close()


def test_workspace_path_normalization_symlinks_and_windows_case(tmp_path: Path) -> None:
    real_root = tmp_path / "real-root"
    real_proj = real_root / "proj-a"
    real_proj.mkdir(parents=True)
    link_root = tmp_path / "link-root"
    os.symlink(real_root, link_root)
    link_proj = link_root / "proj-a"

    assert workspace_paths_equal(str(link_root), str(real_root))
    assert workspace_path_is_within(str(real_proj), str(link_root))
    assert workspace_paths_equal(r"C:\Users\Alice\Proj\\", "c:/users/alice/proj")
    assert workspace_path_is_within("c:/Users/Alice/Root/sub/proj", r"C:\Users\Alice\Root")
    assert not workspace_path_is_within(r"C:\Users\Alice\Root2\proj", r"C:\Users\Alice\Root")

    repo = TrainerRepository(tmp_path / "paths.sqlite3")
    try:
        root = repo.register_trainer_root(
            TrainerRoot(rootId="root-sym", rootPath=str(link_root), displayName="Root")
        )
        found_root = repo.get_trainer_root_by_path(str(real_root))
        assert found_root is not None
        assert found_root.root_id == root.root_id

        proj = TrainerProject(
            projectId="proj-sym",
            rootId=root.root_id,
            projectPath=str(link_proj),
            projectName="ProjA",
        )
        ctx = ProjectContext(
            contextId="ctx-sym",
            rootId=root.root_id,
            projectId=proj.project_id,
            projectMemoryId="pm-1",
            projectPlanId="pp-1",
            projectTrainingId="pt-1",
            projectAgentContextId="pa-1",
            agentSessionId="sess-sym",
            legacyWorkspaceId=str(link_proj),
        )
        repo.create_project_context_bundle(
            root=root,
            project=proj,
            context=ctx,
            profile=UserProfile(),
            plan=None,
            structured_memory={"workspace": {}},
            session_payload={"session_id": "sess-sym", "workspace_id": "ctx-sym", "snapshot": {}},
        )
        # POSIX symlink alias resolves via either symlinked or canonical path.
        assert repo.resolve_context_id(str(real_proj)) == "ctx-sym"
        assert repo.resolve_context_id(str(link_proj)) == "ctx-sym"

        # Windows alias with mixed slashes/case resolves identically.
        win_ctx = ProjectContext(
            contextId="ctx-win",
            rootId=root.root_id,
            projectId="proj-win",
            projectMemoryId="pm-2",
            projectPlanId="pp-2",
            projectTrainingId="pt-2",
            projectAgentContextId="pa-2",
            agentSessionId="sess-win",
            legacyWorkspaceId=r"C:\Users\Alice\WinProj",
        )
        repo.create_project_context_bundle(
            root=root,
            project=TrainerProject(
                projectId="proj-win",
                rootId=root.root_id,
                projectPath=r"C:\Users\Alice\WinProj",
                projectName="WinProj",
            ),
            context=win_ctx,
            profile=UserProfile(),
            plan=None,
            structured_memory={"workspace": {}},
            session_payload={"session_id": "sess-win", "workspace_id": "ctx-win", "snapshot": {}},
        )
        assert repo.resolve_context_id("c:/users/alice/winproj/") == "ctx-win"
    finally:
        repo.close()


def test_concurrent_admission_mode_race_never_poisons_none_or_raises_keyerror(
    tmp_path: Path, monkeypatch: Any
) -> None:
    app = create_app(_make_settings(tmp_path))
    rt = app.state.runtime
    try:
        # Part A: deterministic TOCTOU stale-None write-back race.
        reader_loaded_none = threading.Event()
        writer_committed = threading.Event()
        orig_load = rt.repository.load_workspace_admission_mode

        def _paused_load(ws_id: str) -> str | None:
            result = orig_load(ws_id)
            if ws_id == "ws-race-none" and result is None and not reader_loaded_none.is_set():
                reader_loaded_none.set()
                assert writer_committed.wait(timeout=5.0)
            return result

        monkeypatch.setattr(rt.repository, "load_workspace_admission_mode", _paused_load)
        reader_result: list[str | None] = []

        def _reader() -> None:
            reader_result.append(rt.get_workspace_admission_mode("ws-race-none"))

        t = threading.Thread(target=_reader)
        t.start()
        assert reader_loaded_none.wait(timeout=5.0)
        rt.set_workspace_admission_mode("ws-race-none", "browse")
        writer_committed.set()
        t.join(timeout=5.0)
        assert not t.is_alive()
        assert reader_result == [None]
        monkeypatch.setattr(rt.repository, "load_workspace_admission_mode", orig_load)
        # Stale None from Thread A must NOT have poisoned the cache.
        assert rt.get_workspace_admission_mode("ws-race-none") == "browse"

        # Part B: concurrent reader/writer stress must never raise KeyError.
        errors: list[BaseException] = []

        def _stress(worker_id: int) -> None:
            try:
                for step in range(40):
                    ws = f"ws-stress-{step % 4}"
                    if worker_id % 2 == 0:
                        rt.set_workspace_admission_mode(ws, "browse" if step % 2 == 0 else "managed")
                    else:
                        mode = rt.get_workspace_admission_mode(ws)
                        assert mode in (None, "browse", "managed", "ignored")
            except BaseException as exc:  # pragma: no cover - regression assertion
                errors.append(exc)

        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(_stress, range(8)))
        assert errors == []

        # Part C: 12 concurrent worker threads must never evict or close live connections.
        pool_errors: list[BaseException] = []

        def _pool_hammer(worker_id: int) -> None:
            try:
                for step in range(30):
                    with rt.repository._connect(immediate=(step % 2 == 0)) as conn:
                        conn.execute(
                            "INSERT OR REPLACE INTO user_profile (workspace_id, payload) VALUES (?, ?)",
                            (f"ws-pool-{worker_id}-{step}", "{}"),
                        )
                        row = conn.execute(
                            "SELECT payload FROM user_profile WHERE workspace_id = ?",
                            (f"ws-pool-{worker_id}-{step}",),
                        ).fetchone()
                        assert row is not None
            except BaseException as exc:  # pragma: no cover - regression assertion
                pool_errors.append(exc)

        with ThreadPoolExecutor(max_workers=12) as pool:
            list(pool.map(_pool_hammer, range(12)))
        assert pool_errors == []
    finally:
        rt.resource_service.close()
        rt.repository.close()
