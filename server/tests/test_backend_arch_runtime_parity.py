"""Regression tests for /v1/ runtime parity, evidence honesty, steering, and frozen isolation."""

from __future__ import annotations

import asyncio
import subprocess
from pathlib import Path
from typing import Any, cast

from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.core.models import LearningPlan, ResourceRecord
from app.features.learning.training.attempt_store import AttemptStore
from app.features.learning.training.skill_projection import evidence_is_current_for_hash
from app.features.learning.training.subject_profile import builtin_profiles_dir
from app.features.library.resources import pdf_worker
from app.features.verify.runner_process import _sensitive_host_dirs_to_isolate
from app.llm.agent_loop import AgentStep
from app.llm.agent_loop_tool_batch import stream_tool_batch
from app.llm.tools import ToolContext
from app.main import create_app
from app.platform.db import set_active_runtime_data_dir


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


def test_v1_routes_authority_mode_alias_resolution_cors_and_browse_cancel(tmp_path: Path) -> None:
    root_dir = tmp_path / "trainer-root"
    proj_dir = tmp_path / "code-proj"
    root_dir.mkdir()
    proj_dir.mkdir()

    app = create_app(_make_settings(tmp_path))
    rt = app.state.runtime
    alias = "legacy-v1-alias"
    prov = rt.provision_project_adoption(
        workspace_id=alias,
        project_path=str(proj_dir),
        project_name="CodeProj",
        root_path=str(root_dir),
    )
    rt.repository.save_plan(
        prov.context_id,
        LearningPlan(
            id="plan-v1-1",
            workspaceId=prov.context_id,
            title="Plan V1",
            summary="Goal V1",
        ),
    )
    rt.repository.save_resource(
        prov.context_id,
        ResourceRecord(id="res-v1-1", name="guide.md", kind="markdown", source="inline"),
    )
    with TestClient(app) as client:
        # 1. /v1/workspace/roots must return real authority_mode string, never Python object repr.
        roots_resp = client.get("/v1/workspace/roots", params={"workspace_id": alias})
        assert roots_resp.status_code == 200
        roots = roots_resp.json()["roots"]
        assert len(roots) == 1
        assert roots[0]["workspace_id"] == prov.context_id
        assert roots[0]["authority_mode"] == "level_inspect"
        assert "WorkspaceAuthority object" not in roots[0]["authority_mode"]

        # 2. /v1/learning/plan, /v1/coach/sessions, /v1/library/resources resolve legacy aliases.
        plan_resp = client.get("/v1/learning/plan", params={"workspace_id": alias})
        assert plan_resp.status_code == 200
        assert plan_resp.json()["active_plan_id"] == "plan-v1-1"

        sess_resp = client.get("/v1/coach/sessions", params={"workspace_id": alias})
        assert sess_resp.status_code == 200
        assert len(sess_resp.json()["sessions"]) >= 1

        res_resp = client.get("/v1/library/resources", params={"workspace_id": alias})
        assert res_resp.status_code == 200
        assert [r["resource_id"] for r in res_resp.json()["resources"]] == ["res-v1-1"]

        # 3. CORS preflight permits X-Trainer-Admission-Mode & X-Trainer-Workspace-Id.
        preflight = client.options(
            "/v1/learning/memory",
            headers={
                "Origin": "http://127.0.0.1:5173",
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "X-Trainer-Admission-Mode, X-Trainer-Workspace-Id",
            },
        )
        assert preflight.status_code == 200
        allowed = preflight.headers.get("access-control-allow-headers", "").lower()
        assert "x-trainer-admission-mode" in allowed
        assert "x-trainer-workspace-id" in allowed

        # 4. Ephemeral /v1/library/organization/cancel succeeds under browse-only mode.
        cancel_resp = client.post(
            "/v1/library/organization/cancel",
            json={"workspace_id": prov.context_id},
            headers={"X-Trainer-Admission-Mode": "browse"},
        )
        assert cancel_resp.status_code == 200


def test_attempt_evidence_deleted_source_honesty_and_skill_projection(tmp_path: Path) -> None:
    store = AttemptStore(tmp_path / "attempts.sqlite3")
    attempt = store.start_attempt(workspace_id="ws-ev", card_id="card-1")
    attempt_id = attempt["attempt_id"]
    first = store.record_evidence(
        attempt_id=attempt_id,
        artifact_hash="hash-abc",
        result="passed",
        trust_level="controlled_check",
        resource_id="res-del-1",
    )
    assert first is not None and first["is_current"] is True
    store.mark_evidence_source_deleted(
        workspace_id="ws-ev",
        content_hash="hash-abc",
        resource_id="res-del-1",
    )

    # Re-verifying the same deleted artifact must stay non-current and must NOT mark attempt verified.
    second = store.record_evidence(
        attempt_id=attempt_id,
        artifact_hash="hash-abc",
        result="passed",
        trust_level="controlled_check",
    )
    assert second is not None
    assert second["source_deleted"] is True
    assert second["is_current"] is False
    loaded = store.get_attempt(attempt_id)
    assert loaded is not None
    assert loaded["status"] != "verified"
    assert loaded["has_current_evidence"] is False
    assert evidence_is_current_for_hash(second, "hash-abc") is False
    assert evidence_is_current_for_hash({"artifact_hash": "hash-abc", "source_stale": True}, "hash-abc") is False


def test_sequential_mid_batch_steering_emits_paired_tool_call_and_result() -> None:
    steered_messages: list[str] = []
    ctx = ToolContext(
        runtime=None,
        workspace_id="ws-steer",
        extra={"drain_steering": lambda: _pop_all(steered_messages)},
    )

    async def _invoke(call: dict[str, Any], _cancel: asyncio.Event | None):
        steered_messages.append("Wait, focus on edge cases instead")
        return str(call["id"]), str(call["name"]), call.get("arguments"), {"ok": True}, 5

    async def _collect() -> list[dict[str, Any]]:
        step = AgentStep(index=0)
        history: list[dict[str, Any]] = []
        calls = [
            {"id": "c1", "name": "library_write", "arguments": {"path": "a.md"}},
            {"id": "c2", "name": "library_write", "arguments": {"path": "b.md"}},
        ]
        events: list[dict[str, Any]] = []
        async for ev in stream_tool_batch(ctx, _invoke, calls, history, step, truncated=False):
            events.append(ev)
        return events

    events = asyncio.run(_collect())
    types_and_ids = [(ev["type"], ev["id"]) for ev in events]
    assert types_and_ids == [
        ("tool_call", "c1"),
        ("tool_result", "c1"),
        ("tool_call", "c2"),
        ("tool_result", "c2"),
    ]


def _pop_all(items: list[str]) -> list[str]:
    out = list(items)
    items.clear()
    return out


def test_frozen_sidecar_env_sanitization_and_sandbox_runtime_dir_isolation(
    tmp_path: Path, monkeypatch: Any
) -> None:
    captured_env: dict[str, str] = {}

    class _FakeProc:
        pid = 12345
        stdin = object()
        stdout = object()

        @staticmethod
        def poll() -> None:
            return None

        @staticmethod
        def terminate() -> None:
            return None

        @staticmethod
        def wait(timeout: float | None = None) -> int:
            return 0

    def _fake_popen(*_args: Any, **kwargs: Any) -> _FakeProc:
        captured_env.update(kwargs.get("env") or {})
        return _FakeProc()

    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "secret-sidecar-tok")
    monkeypatch.setenv("OPENAI_API_KEY", "sk-secret-provider")
    monkeypatch.setattr(subprocess, "Popen", _fake_popen)
    client = pdf_worker._PdfWorkerClient()
    client._ensure_process_locked()
    assert "TRAINER_SIDECAR_TOKEN" not in captured_env
    assert "OPENAI_API_KEY" not in captured_env

    # runner_process isolates active_runtime_data_dir even when TRAINER_DATA_DIR is unset.
    monkeypatch.delenv("TRAINER_DATA_DIR", raising=False)
    proj_dir = tmp_path / "proj"
    data_dir = tmp_path / "runtime-data"
    proj_dir.mkdir()
    data_dir.mkdir()
    set_active_runtime_data_dir(data_dir)
    try:
        isolated = _sensitive_host_dirs_to_isolate(resolved_project=proj_dir.resolve(), cwd=None)
        assert data_dir.resolve() in isolated
    finally:
        set_active_runtime_data_dir(None)

    # Builtin subject profiles resolve even when sys._MEIPASS points to a frozen bundle layout.
    fake_bundle = tmp_path / "meipass"
    frozen_profiles = fake_bundle / "app" / "features" / "learning" / "training" / "profiles"
    frozen_profiles.mkdir(parents=True)
    monkeypatch.setattr(pdf_worker.sys, "_MEIPASS", str(fake_bundle), raising=False)
    assert builtin_profiles_dir().is_dir()


def test_pdf_worker_auto_respawns_once_on_stale_broken_pipe(monkeypatch: Any) -> None:
    import io

    from app.features.library.resources.pdf_worker_protocol import _write_response_frame

    class _DeadPipeStdin:
        def write(self, _data: bytes) -> int:
            raise BrokenPipeError(32, "Broken pipe")

        def flush(self) -> None:
            return None

        def close(self) -> None:
            return None

    class _FakeWorkerProc:
        def __init__(self, pid: int, *, broken: bool) -> None:
            self.pid = pid
            self.stdin: Any = _DeadPipeStdin() if broken else io.BytesIO()
            out = io.BytesIO()
            if not broken:
                _write_response_frame(out, {"ok": True, "result": {"pid": pid}}, b"")
                out.seek(0)
            self.stdout: Any = out

        def poll(self) -> None:
            return None

        def terminate(self) -> None:
            return None

        def kill(self) -> None:
            return None

        def wait(self, timeout: float | None = None) -> int:
            return 0

    spawned: list[_FakeWorkerProc] = []
    client = pdf_worker._PdfWorkerClient()
    client._proc = cast(Any, _FakeWorkerProc(111, broken=True))

    def _spawn(*_args: Any, **_kwargs: Any) -> _FakeWorkerProc:
        proc = _FakeWorkerProc(222, broken=False)
        spawned.append(proc)
        return proc

    monkeypatch.setattr(subprocess, "Popen", _spawn)
    res, binary = client.call("ping")
    assert res == {"pid": 222}
    assert binary == b""
    assert len(spawned) == 1
    client.shutdown()
