"""Phase 2 maturity regression tests: SQLite unification, security hardening, and /v1/ convergence."""

from __future__ import annotations

import importlib.util
import sqlite3
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.features.repository import SCHEMA_USER_VERSION, TrainerRepository
from app.features.verify import runner_process
from app.llm import library_exec_capability as cap_mod
from app.llm import tool_primitives
from app.main import create_app
from app.platform import process as process_mod


def _settings(tmp_path: Path) -> AppSettings:
    return AppSettings(
        app_name="Trainer Phase 2 Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path / "data",
        database_name="trainer-p2.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )


def test_sqlite_user_version_foreign_keys_shared_pool_and_nested_immediate(tmp_path: Path) -> None:
    db_path = tmp_path / "trainer.sqlite3"
    # Seed a legacy v0 database to prove atomic schema-migration backup fires.
    legacy = sqlite3.connect(db_path)
    legacy.execute("CREATE TABLE legacy_marker (id TEXT PRIMARY KEY)")
    legacy.commit()
    legacy.close()

    repo = TrainerRepository(db_path)
    try:
        backups = list((tmp_path / ".sqlite-backups").glob("trainer-schema-migration-*.sqlite3.gz"))
        assert backups, "Expected rolling SQLite backup before migrating v0 database"

        with repo.connect() as conn:
            uv = int(conn.execute("PRAGMA user_version").fetchone()[0])
            fk = int(conn.execute("PRAGMA foreign_keys").fetchone()[0])
            assert uv == SCHEMA_USER_VERSION
            assert fk == 1
            # Nested immediate=True inside an outer deferred scope must work via SAVEPOINT cleanly.
            with repo.connect(immediate=True) as inner:
                assert inner is conn
                assert inner.execute("SELECT 1").fetchone()[0] == 1
    finally:
        repo.close()


def test_create_app_shares_single_sqlite_pool_across_auxiliary_stores(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    runtime = app.state.runtime
    try:
        assert runtime.attempt_store._pool is runtime.repository
        assert runtime.plan_revision_store._pool is runtime.repository
        assert runtime.resource_version_store._pool is runtime.repository
        assert runtime.event_ledger._store._pool is runtime.repository
    finally:
        runtime.resource_service.close()
        runtime.repository.close()


def test_run_sidecar_fails_closed_when_token_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    launcher_path = Path(__file__).resolve().parents[1] / "run_sidecar.py"
    spec = importlib.util.spec_from_file_location("run_sidecar_p2_test", launcher_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)

    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "")
    monkeypatch.delenv("TRAINER_ALLOW_UNAUTHENTICATED_DEV", raising=False)

    assert mod.ensure_production_sidecar_token(reload_mode=True) == ""
    generated = mod.ensure_production_sidecar_token(reload_mode=False)
    assert len(generated) >= 32
    assert mod.ensure_production_sidecar_token(reload_mode=False) == generated


def test_linux_bwrap_apparmor_diagnostics_and_windows_appcontainer_dispatch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    process_mod.linux_bwrap_diagnostics.cache_clear()
    monkeypatch.setattr(process_mod.sys, "platform", "linux")
    monkeypatch.setattr(process_mod.shutil, "which", lambda name: "/usr/bin/bwrap" if name == "bwrap" else "/bin/true")
    monkeypatch.setattr(
        process_mod.subprocess,
        "run",
        lambda *a, **kw: SimpleNamespace(
            returncode=1,
            stderr="bwrap: setting up uid map: Permission denied",
        ),
    )
    bwrap_path, reason, detail = process_mod.linux_bwrap_diagnostics()
    assert bwrap_path is None
    assert reason == "apparmor_userns_restricted"
    assert "Ubuntu 24.04" in detail
    process_mod.linux_bwrap_diagnostics.cache_clear()

    # Windows AppContainer dispatch for both library_exec and project_verify.
    monkeypatch.setattr(tool_primitives, "_macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(tool_primitives, "_linux_bwrap_bin", lambda: None)
    monkeypatch.setattr(tool_primitives, "_windows_appcontainer_bin", lambda: "C:/bin/trainer-win-sandbox.exe")
    cap = cap_mod.library_exec_capability()
    assert cap.kernel_sandbox is True
    assert cap.backend == "windows_appcontainer"

    lib = tmp_path / "lib"
    lib.mkdir()
    argv, backend = tool_primitives._build_sandboxed_exec_argv("echo hi", library_root=lib, project_root=None)
    assert backend == "windows_appcontainer"
    assert argv is not None and argv[0] == "C:/bin/trainer-win-sandbox.exe"
    assert "--mode" in argv and "library-exec" in argv

    monkeypatch.setattr(runner_process, "_macos_seatbelt_bin", lambda: None)
    monkeypatch.setattr(runner_process, "_linux_bwrap_bin", lambda: None)
    monkeypatch.setattr(runner_process, "_windows_appcontainer_bin", lambda: "C:/bin/trainer-win-sandbox.exe")
    proj = tmp_path / "proj"
    proj.mkdir()
    wrapped, v_backend = runner_process._wrap_readonly_project_sandbox_with_backend(
        ["pytest", "-q"], cwd=str(tmp_path), project_root=str(proj)
    )
    assert v_backend == "windows_appcontainer"
    assert wrapped[0] == "C:/bin/trainer-win-sandbox.exe"
    assert "--ro" in wrapped and str(proj.resolve()) in wrapped


def test_macos_seatbelt_seals_var_folders_and_standalone_configs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    guard_dir = tmp_path / "guard"
    guard_dir.mkdir()
    monkeypatch.setattr(tool_primitives, "_ensure_python_audit_guard_dir", lambda _root: guard_dir)
    profile = tool_primitives._build_macos_seatbelt_profile(Path("/opt/trainer-library-test"), None)
    assert '(deny file-read* (subpath "/private/var/folders"))' in profile
    norm_profile = profile.replace("\\\\", "/")
    assert ".trainer/browser/provider.json" in norm_profile
    assert ".trainer/browser-home.json" in norm_profile


def test_converged_v1_session_rename_delete_and_review_action(tmp_path: Path) -> None:
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        started = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": "ws-p2", "workspace_name": "P2", "force_new_session": True},
        )
        assert started.status_code == 200
        sid = str(started.json()["session_id"])

        renamed = client.patch(
            f"/v1/coach/sessions/{sid}",
            json={"workspace_id": "ws-p2", "title": "Renamed P2 Session"},
        )
        assert renamed.status_code == 200
        assert renamed.json()["title"] == "Renamed P2 Session"

        action = client.post(
            "/v1/learning/reviews/action",
            json={"workspace_id": "ws-p2", "concept": "backprop", "action": "snooze"},
        )
        assert action.status_code == 200
        assert action.json()["ok"] is True

        deleted = client.delete(f"/v1/coach/sessions/{sid}", params={"workspace_id": "ws-p2"})
        assert deleted.status_code == 200
        assert deleted.json()["ok"] is True
    assert sys.version_info >= (3, 12)
