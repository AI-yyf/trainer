"""Regression tests for Phase 1-4 architecture, security, efficiency, and correctness polish."""

from __future__ import annotations

import asyncio
import os
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import patch

import pytest

from app.core.config import Settings
from app.features.learning.training.attest_match import artifact_matches_card_targets
from app.features.library.resources.search_models import SearchFilters, SearchResponse
from app.features.verify import runner_process as rp
from app.features.verify.sandbox_profiles import sbpl_escape
from app.llm import tool_primitives as tp
from app.llm.agent_loop import CoachAgentLoop
from app.llm.agent_loop_replies import unstreamed_suffix
from app.llm.agent_loop_tool_batch import stream_tool_batch
from app.llm.harness import extract_provider_usage
from app.llm.harness_memory_extraction import _decode_json_array_resilient
from app.llm.tool_handlers.registry_core import ToolContext, ToolDefinition, ToolRegistry
from app.llm.tool_primitives import ORTHOGONAL_PRIMITIVE_NAMES, register_orthogonal_primitives
from app.main import create_app
from app.platform.http_safe import HttpValidationError, validate_public_url_components


def test_runner_process_seatbelt_denies_bridging_helpers_and_home_writes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    proj = tmp_path / "proj"
    sbx = tmp_path / "sbx"
    cache = tmp_path / "cache"
    proj.mkdir()
    sbx.mkdir()
    cache.mkdir()
    monkeypatch.setattr(rp, "_macos_seatbelt_bin", lambda: "/usr/bin/sandbox-exec")
    wrapped, backend = rp._wrap_readonly_project_sandbox_with_backend(
        ["python3", "-V"],
        cwd=str(sbx),
        project_root=str(proj),
        env={"GOCACHE": str(cache)},
    )
    assert backend == "macos_seatbelt"
    profile = wrapped[2]
    assert '(deny process-exec (literal "/usr/bin/open"))' in profile
    assert '(deny process-exec (literal "/bin/launchctl"))' in profile
    assert f'(deny file-write* (subpath "{sbpl_escape(Path.home().resolve())}"))' in profile
    assert f'(allow file-read* file-write* (subpath "{sbpl_escape(sbx.resolve())}"))' in profile
    assert f'(allow file-read* file-write* (subpath "{sbpl_escape(cache.resolve())}"))' in profile
    assert profile.rfind(f'(deny file-write* (subpath "{sbpl_escape(proj.resolve())}"))') > profile.rfind(
        f'(allow file-read* file-write* (subpath "{sbpl_escape(cache.resolve())}"))'
    )


def test_runner_process_rejects_ambient_tmpdir_overlapping_project_and_cred_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import tempfile

    proj = tmp_path / "proj"
    sbx = tmp_path / "sbx"
    proj_cache = proj / "cache"
    ssh_cache = Path.home().resolve() / ".ssh" / "trainer-cache-test"
    ambient_tmp = Path(tempfile.gettempdir()).resolve()
    proj.mkdir()
    sbx.mkdir()
    proj_cache.mkdir()
    monkeypatch.setattr(rp, "_macos_seatbelt_bin", lambda: "/usr/bin/sandbox-exec")
    wrapped, backend = rp._wrap_readonly_project_sandbox_with_backend(
        ["python3", "-V"],
        cwd=str(sbx),
        project_root=str(proj),
        env={
            "TMPDIR": str(ambient_tmp),
            "GOCACHE": str(proj_cache),
            "XDG_CACHE_HOME": str(ssh_cache),
        },
    )
    assert backend == "macos_seatbelt"
    profile = wrapped[2]
    assert f'(allow file-read* file-write* (subpath "{sbpl_escape(ambient_tmp)}"))' not in profile
    assert f'(allow file-read* file-write* (subpath "{sbpl_escape(proj_cache.resolve())}"))' not in profile
    assert f'(allow file-read* file-write* (subpath "{sbpl_escape(ssh_cache)}"))' not in profile
    assert profile.rstrip().endswith(f'(deny file-write* (subpath "{sbpl_escape(proj.resolve())}"))')

    # Snippet mode (project_root=None) must still run under OS kernel sandbox.
    monkeypatch.undo()
    if rp._macos_seatbelt_bin() or rp._linux_bwrap_bin():
        import sys

        from app.features.verify.command_runner import SubprocessCommandRunner
        from app.features.verify.models import CheckCommand

        real_res = SubprocessCommandRunner().run(
            CheckCommand(
                name="python-script",
                argv=[sys.executable, "-c", "import os; print(os.environ.get('TMPDIR', ''))"],
                cwd=str(sbx),
                env={"TMPDIR": str(ambient_tmp)},
                project_root=None,
            )
        )
        assert real_res.exit_code == 0 and real_res.kernel_sandbox_enforced is True
        assert real_res.sandbox_backend in {"macos_seatbelt", "linux_bwrap"}
        assert Path(real_res.stdout.strip()).resolve() == (sbx / ".trainer-tmp").resolve()


def test_library_exec_seatbelt_keeps_private_tmp_deny_when_lib_is_inside_tmp(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lib = tmp_path / "lib"
    lib.mkdir()
    monkeypatch.setattr(tp, "_macos_sandbox_exec_usable", lambda: True)
    argv, backend = tp._build_sandboxed_exec_argv("echo ok", library_root=lib, project_root=None)
    assert backend == "macos_seatbelt"
    assert argv is not None
    profile = argv[2]
    deny_idx = profile.find('(deny file-read* (subpath "/private/tmp"))')
    allow_idx = profile.find(f'(allow file-read* (subpath "{sbpl_escape(lib.resolve())}"))')
    assert deny_idx != -1 and allow_idx != -1 and deny_idx < allow_idx


def test_library_exec_bwrap_keeps_empty_readonly_dir_contract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lib = tmp_path / "lib"
    proj = tmp_path / "proj"
    lib.mkdir()
    proj.mkdir()
    monkeypatch.setattr(tp, "_macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(tp, "_linux_bwrap_bin", lambda: "/usr/bin/bwrap")
    argv, backend = tp._build_sandboxed_exec_argv("echo ok", library_root=lib, project_root=proj)
    assert backend == "linux_bwrap" and argv is not None
    ro_dir = lib / ".trainer-runtime" / "empty-readonly"
    assert ro_dir.is_dir() and list(ro_dir.iterdir()) == []
    assert (ro_dir.stat().st_mode & 0o777) == 0o555


def test_continuation_seam_window_and_punctuation_folded_suffix() -> None:
    assert CoachAgentLoop.CONTINUATION_SEAM_BUFFER_CHARS == 160
    assert unstreamed_suffix("Hello\u2026 world \u2014 tail!", "Hello... world -") == " tail!"
    assert unstreamed_suffix("Alpha \u2013 beta gamma", "Alpha - beta") == " gamma"


@pytest.mark.asyncio
async def test_parallel_tool_batch_preserves_completed_sibling_on_cancel() -> None:
    step = SimpleNamespace(index=0, tool_results=[])
    history: list[dict[str, object]] = []
    calls = [
        {"id": "c1", "name": "project_read", "arguments": {"path": "a.py"}},
        {"id": "c2", "name": "library_read", "arguments": {"path": "b.md"}},
    ]
    c1_done = asyncio.Event()

    async def _invoke_one(call: dict[str, object], _cancel: asyncio.Event | None):
        if call["id"] == "c1":
            c1_done.set()
            return "c1", "project_read", call["arguments"], {"ok": True, "content": "kept"}, 1
        await c1_done.wait()
        await asyncio.sleep(5)
        return "c2", "library_read", call["arguments"], {"ok": True, "content": "late"}, 5

    gen = stream_tool_batch(
        cast(Any, SimpleNamespace(extra={})),
        _invoke_one,
        calls,
        history,
        cast(Any, step),
        truncated=False,
        cancel_event=asyncio.Event(),
    )
    events = []
    with pytest.raises(asyncio.CancelledError):
        async for ev in gen:
            events.append(ev)
            if ev.get("type") == "tool_result" and ev.get("id") == "c1":
                await cast(Any, gen).athrow(asyncio.CancelledError())
    assert any(r["id"] == "c1" and r["result"].get("ok") is True for r in step.tool_results)


def test_unclosed_think_block_rejected_and_zero_usage_preserved() -> None:
    parsed, ok = _decode_json_array_resilient('<think>maybe [{"kind":"fact","content":"x"}]')
    assert parsed is None and ok is False

    usage = extract_provider_usage(
        {
            "usage": {
                "cache_read_input_tokens": 0,
                "cache_creation_input_tokens": 0,
                "prompt_tokens_details": {"cached_tokens": 99},
                "reasoning_tokens": 0,
                "completion_tokens_details": {"reasoning_tokens": 42},
                "prompt_tokens": 10,
                "completion_tokens": 5,
            }
        }
    )
    assert usage is not None
    assert usage.cache_read_tokens == 0
    assert usage.cache_write_tokens == 0
    assert usage.reasoning_tokens == 0


@pytest.mark.asyncio
async def test_narrow_lean_profile_rejects_mcp_consistently_with_schema() -> None:
    registry = ToolRegistry()
    register_orthogonal_primitives(registry)
    registry.register(
        ToolDefinition(
            name="mcp_demo_list",
            description="mcp",
            parameters={"type": "object", "properties": {}},
            handler=lambda _c, _a: {"ok": True},
        )
    )
    narrow_ctx = ToolContext(
        runtime=None,
        workspace_id="ws",
        extra={
            "allowed_tool_names": ["learning_inspect", "project_read"],
            "stabilize_orthogonal_schema": True,
        },
    )
    narrow_res = await registry.invoke(narrow_ctx, "mcp_demo_list", {})
    assert narrow_res["ok"] is False and narrow_res["error"] == "tool_not_available"

    full_ctx = ToolContext(
        runtime=None,
        workspace_id="ws",
        extra={
            "allowed_tool_names": list(ORTHOGONAL_PRIMITIVE_NAMES),
            "stabilize_orthogonal_schema": True,
        },
    )
    full_res = await registry.invoke(full_ctx, "mcp_demo_list", {})
    assert full_res["ok"] is True


def test_http_safe_port_zero_and_attest_full_path_matching() -> None:
    with pytest.raises(HttpValidationError) as exc:
        validate_public_url_components("https://example.com:0/docs")
    assert exc.value.code == "invalid_port"

    assert artifact_matches_card_targets("/repo/foo/utils.py", ["bar/utils.py"]) is False
    assert artifact_matches_card_targets("/repo/bar/utils.py", ["bar/utils.py"]) is True
    assert artifact_matches_card_targets("/repo/any/utils.py", ["utils.py"]) is True


def test_resource_pool_search_cache_generation_and_sqlite_indexes(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "data"))
    runtime = app.state.runtime
    svc = runtime.resource_service
    assert svc.version_store._pool is runtime.repository

    # Verify DB indexes turn full table scans into index seeks.
    with sqlite3.connect(runtime.repository.database_path) as conn:
        res_plan = str(
            conn.execute("EXPLAIN QUERY PLAN SELECT * FROM resources WHERE workspace_id='ws1'").fetchall()
        )
        mem_plan = str(
            conn.execute(
                "EXPLAIN QUERY PLAN SELECT * FROM personal_memory_items WHERE scope='project:ws1'"
            ).fetchall()
        )
    assert "idx_resources_workspace_id" in res_plan
    assert "idx_personal_memory_scope" in mem_plan

    # Simulate invalidation occurring while index.search() is in flight: cache must not repopulate.
    idx = svc._search_index("ws1")
    empty = SearchResponse(results=[], query="hello", total=0, filters=SearchFilters())

    def _stale_search(*_a, **_kw) -> SearchResponse:
        svc.invalidate_search_cache("ws1")
        return empty

    with patch.object(idx, "search", side_effect=_stale_search):
        svc.search_resources("ws1", "hello")
    assert len(svc._search_cache) == 0

    # Verify external DB file mutation invalidates cached search result.
    svc.search_resources("ws1", "world")
    assert len(svc._search_cache) == 1
    db_file = svc._search_index_path("ws1")
    st = db_file.stat()
    os.utime(db_file, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000))
    svc.search_resources("ws1", "world")
    assert svc.search_cache_stats()["misses"] >= 3
