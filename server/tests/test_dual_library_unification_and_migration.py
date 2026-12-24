"""Behavioral tests for unified LibraryRoot, fail-closed 503, concurrency, and dual-library merge."""

from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi.testclient import TestClient

from app.api.runtime import TrainerRuntime
from app.core.config import Settings
from app.core.library_root_registry import (
    resolve_browser_study_root,
    resolve_library_root_binding,
    write_library_root_binding,
)
from app.core.models import ChatMessage, LocalOwner, ResourceRecord
from app.features.workspace.dual_library_migration import (
    ARCHIVE_MARKER,
    DB_NAME,
    RUNTIME_REL,
    merge_browser_study_into_library_root,
    rollback_browser_study_merge,
)
from app.main import create_app
from app.standalone import parse_args, prepare_standalone


def _init_runtime(root: Path) -> TrainerRuntime:
    data_dir = root / RUNTIME_REL
    data_dir.mkdir(parents=True, exist_ok=True)
    return create_app(Settings(data_dir=data_dir, enable_network_fetch=False)).state.runtime


def test_registry_unbound_bootstraps_and_bound_shares_root(tmp_path: Path, monkeypatch) -> None:
    home = tmp_path / "trainer-home"
    monkeypatch.setenv("TRAINER_HOME_DIR", str(home))
    assert resolve_library_root_binding().status == "unbound"

    opts = parse_args([])
    assert opts.personal is True
    assert opts.root == resolve_browser_study_root()
    app = prepare_standalone(opts, instance_token="tok-1")
    assert resolve_library_root_binding().status == "bound_ok"
    assert resolve_library_root_binding().library_root == resolve_browser_study_root()
    assert Path(app.state.standalone["data_dir"]) == resolve_browser_study_root() / RUNTIME_REL

    main_lib = tmp_path / "main-library"
    main_lib.mkdir()
    write_library_root_binding(main_lib, updated_by="vscode")
    opts2 = parse_args([])
    assert opts2.root == main_lib.resolve()
    app2 = prepare_standalone(opts2, instance_token="tok-2")
    assert Path(app2.state.standalone["data_dir"]) == main_lib.resolve() / RUNTIME_REL


def test_bound_unavailable_fails_closed_503_without_blank_db(tmp_path: Path, monkeypatch) -> None:
    home = tmp_path / "trainer-home"
    monkeypatch.setenv("TRAINER_HOME_DIR", str(home))
    missing_lib = tmp_path / "unmounted-library"
    write_library_root_binding(missing_lib, updated_by="vscode")
    assert resolve_library_root_binding().status == "bound_unavailable"

    app = prepare_standalone(parse_args([]), instance_token="tok-missing")
    with TestClient(app) as client:
        health = client.get("/health")
        assert health.status_code == 503
        assert health.json()["code"] == "library_root_unavailable"
        v1 = client.get("/v1/coach/snapshot?view=bootstrap")
        assert v1.status_code == 503
        assert v1.json()["code"] == "library_root_unavailable"

    assert not missing_lib.exists()
    assert not (resolve_browser_study_root() / RUNTIME_REL / DB_NAME).exists()


def test_two_runtimes_share_sqlite_and_preserve_live_sibling_reliability(tmp_path: Path) -> None:
    lib = tmp_path / "shared-lib"
    rt_a = _init_runtime(lib)
    rt_b = _init_runtime(lib)

    state_a = rt_a.start_session("ws-shared", "Shared")
    state_a.snapshot.messages.append(ChatMessage(id="m1", role="user", content="hello from window A"))
    rt_a.save_session_state(state_a.session_id)
    state_b = rt_b.ensure_session(state_a.session_id, "ws-shared", "Shared")
    assert any(m.content == "hello from window A" for m in state_b.snapshot.messages)

    state_a.snapshot.messages.append(ChatMessage(id="m2", role="assistant", content="reply from window A"))
    rt_a.save_session_state(state_a.session_id)
    state_b_reloaded = rt_b.ensure_session(state_a.session_id, "ws-shared", "Shared")
    assert any(m.content == "reply from window A" for m in state_b_reloaded.snapshot.messages)

    structured = rt_a.memory_service._structured_for("ws-shared")
    structured._workspace["training_reliability"] = {
        "request_id": "req-live",
        "command_id": "evaluate_practice",
        "card_id": "c-1",
        "phase": "executing",
        "owner_pid": os.getpid(),
        "timeout_ms": 60_000,
    }
    rt_a.memory_service._persist_structured("ws-shared")
    # Simulate another process checking startup cleanup: a different live PID must not be killed.
    orig_pid = os.getpid
    try:
        os.getpid = lambda: orig_pid() + 999999
        # Use current PID as owner_pid; psutil.pid_exists(orig_pid()) is True.
        expired = rt_b.memory_service.expire_in_flight_training_reliability_at_startup()
        assert "ws-shared" not in expired
    finally:
        os.getpid = orig_pid


def test_dual_library_merge_preserves_scope_tombstones_idempotency_and_rollback(tmp_path: Path) -> None:
    src_root = tmp_path / "browser-study"
    dst_root = tmp_path / "main-library"
    src_rt = _init_runtime(src_root)
    dst_rt = _init_runtime(dst_root)

    # Global and project-scoped personal memories must keep exact scope.
    src_mem = src_rt.memory_service.personal_memory_service
    src_mem.remember(kind="preference", title="Steps first", content="Explain step by step", scope="global", confidence=0.9)
    src_mem.remember(kind="shared_episode", title="Browser proj", content="Debugged foo", scope="project:ws-browser", confidence=0.9)
    deleted_mem = src_mem.remember(kind="preference", title="Forget me", content="Do not resurrect", scope="global")
    src_mem.delete(deleted_mem.id, reason="user_forgot")

    # Tombstoned resource in dst must never be resurrected by src.
    res_tomb = ResourceRecord(id="res-dead", kind="markdown", name="Removed Doc", source="notes/removed.md")
    src_rt.repository.save_resource("trainer-browser-personal", res_tomb)
    dst_rt.repository.save_resource("trainer-browser-personal", res_tomb)
    dst_rt.repository.archive_and_delete_resource(
        "trainer-browser-personal", res_tomb, deletion_payload={"reason": "deleted"}, deleted_at="2026-12-01T00:00:00Z"
    )
    res_new = ResourceRecord(id="res-paper", kind="markdown", name="Paper A", source="notes/paper-a.md")
    src_rt.repository.save_resource("trainer-browser-personal", res_new)

    result = merge_browser_study_into_library_root(src_root, dst_root)
    assert result["status"] == "migrated"
    assert (src_root / RUNTIME_REL / ARCHIVE_MARKER).is_file()
    assert (src_root / RUNTIME_REL / DB_NAME).is_file()  # Never deleted!

    merged_items = dst_rt.memory_service.personal_memory_service.list_items(status="active", limit=50)
    by_title = {item.title: item for item in merged_items}
    assert by_title["Steps first"].scope == "global"
    assert by_title["Browser proj"].scope == "project:ws-browser"
    assert "Forget me" not in by_title
    assert dst_rt.repository.get_resource("trainer-browser-personal", "res-paper") is not None
    assert dst_rt.repository.get_resource("trainer-browser-personal", "res-dead") is None

    # Repeat merge is strictly idempotent.
    second = merge_browser_study_into_library_root(src_root, dst_root)
    assert second["status"] == "already_migrated"

    # Rollback restores pre-merge state cleanly.
    rolled = rollback_browser_study_merge(dst_root, Path(result["backup_dir"]))
    assert rolled["status"] == "rolled_back"
    assert dst_rt.repository.get_resource("trainer-browser-personal", "res-paper") is None


def test_dual_library_merge_refuses_explicit_identity_conflict(tmp_path: Path) -> None:
    src_root = tmp_path / "src-conflict"
    dst_root = tmp_path / "dst-conflict"
    src_rt = _init_runtime(src_root)
    dst_rt = _init_runtime(dst_root)
    src_rt.repository.save_local_owner(LocalOwner(id="owner-alice", displayName="Alice"))
    dst_rt.repository.save_local_owner(LocalOwner(id="owner-bob", displayName="Bob"))

    with src_rt.repository._connect() as conn:
        conn.execute("DELETE FROM local_owners WHERE owner_id != 'owner-alice'")
    with dst_rt.repository._connect() as conn:
        conn.execute("DELETE FROM local_owners WHERE owner_id != 'owner-bob'")

    # Confirm conflict detection without merging any data.
    res = merge_browser_study_into_library_root(src_root, dst_root)
    assert res["status"] == "identity_conflict"
    assert not (src_root / RUNTIME_REL / ARCHIVE_MARKER).is_file()
    raw = json.loads((dst_root / RUNTIME_REL / "dual-library-merge-state.json").read_text()) if (dst_root / RUNTIME_REL / "dual-library-merge-state.json").is_file() else None
    assert raw is None
