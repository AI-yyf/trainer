"""Phase 2A regression tests: LLM single-track, KV-cache, agent loop, session tree, lazy blob, telemetry."""

from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.api.domains.workspace import fork_session
from app.core.config import Settings
from app.core.models import ChatMessage, UserProfile
from app.features.coach.blob_gc import gc_orphan_turn_blobs, record_turn_blob_ref
from app.features.coach.repo import COACH_SCHEMA, CoachRepository
from app.features.coach.telemetry import emit_turn_telemetry, recent_turn_telemetry
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.agent_binding_codecs import _format_gemini_payload
from app.llm.agent_loop_helpers import _tool_results_signature
from app.llm.agent_loop_stream import FIRST_OUTPUT_RESTART_HINT, _messages_with_restart_hint
from app.llm.agent_loop_tool_batch import stream_tool_batch
from app.llm.harness import (
    _classify_compacted_tool_message,
    compact_history,
    estimate_tokens,
    prepare_next_turn,
)
from app.llm.prompt_domains.scenario_and_context_blocks import build_coaching_system_prompt
from app.llm.prompt_domains.templates_and_system import _estimate_coaching_history_tokens
from app.llm.provider.context_budget import estimate_request_input_tokens
from app.main import create_app
from app.platform.db import SqliteConnectionPool, apply_schema, set_active_runtime_data_dir
from app.platform.llm_client import estimate_messages_tokens, estimate_text_tokens


def _make_repo(tmp_path: Path) -> tuple[SqliteConnectionPool, CoachRepository]:
    pool = SqliteConnectionPool(tmp_path / "coach.sqlite3")
    with pool.connect(immediate=True) as conn:
        apply_schema(conn, COACH_SCHEMA)
    repo = CoachRepository()
    cast(Any, repo)._connect = pool.connect
    return pool, repo


def test_unified_token_estimators_agree_across_scripts() -> None:
    sample_text = "你好 Trainer!こんにちは 안녕하세요 abcdef"
    assert _estimate_coaching_history_tokens(sample_text) == estimate_text_tokens(sample_text)
    messages = [
        {"role": "system", "content": "System rules"},
        {"role": "user", "content": sample_text},
    ]
    canonical = estimate_messages_tokens(messages)
    assert estimate_tokens(messages) == canonical
    assert estimate_request_input_tokens(messages) == canonical


def test_gemini_payload_preserves_parallel_tool_call_and_response_ids() -> None:
    payload = _format_gemini_payload(
        [
            {"role": "user", "content": "Read both files"},
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {"id": "call-1", "name": "project_read", "arguments": {"path": "a.py"}},
                    {"id": "call-2", "name": "project_read", "arguments": {"path": "b.py"}},
                ],
            },
            {"role": "tool", "tool_call_id": "call-1", "name": "project_read", "content": "A"},
            {"role": "tool", "tool_call_id": "call-2", "name": "project_read", "content": "B"},
        ],
        tools=None,
    )
    model_parts = payload["contents"][1]["parts"]
    assert [p["functionCall"]["id"] for p in model_parts] == ["call-1", "call-2"]
    fn_parts = payload["contents"][2]["parts"]
    assert [p["functionResponse"]["id"] for p in fn_parts] == ["call-1", "call-2"]


async def test_anthropic_stream_does_not_clobber_input_or_cache_tokens_with_zero() -> None:
    lines = [
        "data: " + json.dumps({
            "type": "message_start",
            "message": {"usage": {"input_tokens": 120, "cache_read_input_tokens": 80, "cache_creation_input_tokens": 15, "output_tokens": 1}},
        }),
        "data: " + json.dumps({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "ok"}}),
        "data: " + json.dumps({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"input_tokens": 0, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0, "output_tokens": 42}}),
        "data: " + json.dumps({"type": "message_stop"}),
    ]

    class _FakeResp:
        status_code = 200

        async def __aenter__(self) -> _FakeResp:
            return self

        async def __aexit__(self, *_a: Any) -> bool:
            return False

        async def aiter_lines(self) -> Any:
            for ln in lines:
                yield ln

    class _FakeHTTP:
        async def __aenter__(self) -> _FakeHTTP:
            return self

        async def __aexit__(self, *_a: Any) -> bool:
            return False

        def stream(self, *_a: Any, **_kw: Any) -> _FakeResp:
            return _FakeResp()

    svc = MagicMock()
    svc._config = SimpleNamespace(
        base_url="https://api.anthropic.com",
        model="claude-sonnet-4-20250514",
        protocol="anthropic_messages",
        capabilities=SimpleNamespace(vision=False),
        request_defaults={},
    )
    svc._api_key = "sk-ant"
    binding = ProviderAgentBinding(provider_service=svc, protocol="anthropic_messages")
    with patch.object(binding, "_async_http_client", return_value=_FakeHTTP()):
        provider = binding.build_agent_provider()
        assert provider.call_stream is not None
        events = [ev async for ev in provider.call_stream([{"role": "user", "content": "hi"}], None)]
    usage = events[-1]["usage"]
    assert usage["input_tokens"] == 215
    assert usage["cache_read_tokens"] == 80
    assert usage["cache_write_tokens"] == 15
    assert usage["output_tokens"] == 42


def test_kv_cache_invariance_prompt_restart_and_prepare_next_turn() -> None:
    profile = UserProfile(long_term_goal="Understand async I/O")
    base = build_coaching_system_prompt(profile, "en-US", "guided")
    minimal = build_coaching_system_prompt(profile, "en-US", "guided", coach_context={"context_tier": "minimal"})
    goal_mode = build_coaching_system_prompt(profile, "en-US", "guided", coach_context={"context_tier": "minimal", "goal_mode": True})
    inferred = build_coaching_system_prompt(
        profile,
        "en-US",
        "guided",
        coach_context={
            "confirmed_habits": [
                {"id": "h1", "kind": "cognitive_habit", "provenance": "model_inferred", "confidence": 0.95, "content": "Async inferred note"}
            ]
        },
    )
    assert base == minimal == goal_mode == inferred
    assert "Async inferred note" not in inferred

    orig = [{"role": "system", "content": "RULES"}, {"role": "user", "content": "hi"}]
    hinted = _messages_with_restart_hint(orig, 5.0)
    assert hinted[0]["content"] == "RULES"
    assert hinted[-1] == {"role": "control", "content": FIRST_OUTPUT_RESTART_HINT.format(budget=5.0)}

    long_body = "x" * 25_000
    history = [
        {"role": "tool", "tool_call_id": "t1", "name": "library_read", "content": long_body},
        {"role": "tool", "tool_call_id": "t2", "name": "library_read", "content": long_body},
        {"role": "tool", "tool_call_id": "t3", "name": "library_read", "content": long_body},
        {"role": "tool", "tool_call_id": "t4", "name": "library_read", "content": long_body},
    ]
    assert prepare_next_turn(history, extra={"context_window_tokens": 128_000}) is None
    assert history[0]["content"] == long_body


def test_agent_loop_signatures_and_compaction_classification() -> None:
    sig_exec_a = _tool_results_signature(
        [{"name": "library_exec", "result": {"ok": True, "stdout": ""}}],
        [{"name": "library_exec", "arguments": {"command": "python3 a.py"}}],
    )
    sig_exec_b = _tool_results_signature(
        [{"name": "library_exec", "result": {"ok": True, "stdout": ""}}],
        [{"name": "library_exec", "arguments": {"command": "python3 b.py"}}],
    )
    assert sig_exec_a != sig_exec_b
    assert sig_exec_a == _tool_results_signature(
        [{"name": "library_exec", "result": {"ok": True, "stdout": ""}}],
        [{"name": "library_exec", "arguments": {"command": "python3 a.py"}}],
    )

    ok_prose, _, _ = _classify_compacted_tool_message("The HTTP transfer was interrupted by peer reset... [truncated]")
    assert ok_prose is True
    bad_status, _, _ = _classify_compacted_tool_message('{"ok": true, "status": "interrupted", "detail": "stopped"}')
    assert bad_status is False
    bad_ok, _, _ = _classify_compacted_tool_message('{"ok": false, "error": "boom"}')
    assert bad_ok is False


async def test_parallel_batch_generator_exit_keeps_history_paired() -> None:
    from app.llm.agent_loop import AgentStep

    started = asyncio.Event()

    async def _invoke_one(call: dict[str, Any], _cancel: Any) -> tuple[str, str, Any, dict[str, Any], int]:
        if call["id"] == "c2":
            started.set()
            await asyncio.sleep(5.0)
        return str(call["id"]), str(call["name"]), call["arguments"], {"ok": True, "text": "done"}, 5

    step = AgentStep(index=1)
    history: list[dict[str, Any]] = []
    calls = [
        {"id": "c1", "name": "library_read", "arguments": {"path": "a.md"}},
        {"id": "c2", "name": "library_read", "arguments": {"path": "b.md"}},
    ]
    gen = cast(
        Any,
        stream_tool_batch(
            cast(Any, SimpleNamespace(extra={})),
            _invoke_one,
            calls,
            history,
            step,
            truncated=False,
            cancel_event=None,
        ),
    )
    ev1 = await gen.__anext__()
    ev2 = await gen.__anext__()
    ev3 = await gen.__anext__()
    assert ev1["type"] == "tool_call" and ev2["type"] == "tool_call" and ev3["type"] == "tool_result"
    await started.wait()
    await gen.aclose()
    assert [m["tool_call_id"] for m in history] == ["c1", "c2"]
    assert [r["id"] for r in step.tool_results] == ["c1", "c2"]


def test_session_tree_cross_fork_parent_protection_and_compaction_node(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    rt = app.state.runtime
    src = rt.ensure_session("sess-src", workspace_id="ws-tree")
    src.snapshot.messages = [
        ChatMessage(id="m1", role="user", content="first"),
        ChatMessage(id="m2", role="assistant", content="second"),
        ChatMessage(id="m3", role="user", content="third"),
    ]
    rt.save_session_state(src.session_id)

    branch = fork_session(rt, session_id=src.session_id, workspace_id=src.workspace_id, anchor_message_id="m2")
    assert branch is not None
    branch_nodes = rt.repository.list_session_tree_nodes(branch.session_id)
    assert len(branch_nodes) == 1 and branch_nodes[0]["kind"] == "branch_summary"
    active_before = rt.repository.list_active_branch_messages(branch.session_id)
    assert [n["payload"]["content"] for n in active_before] == ["first", "second"]

    branch.snapshot.messages.append(ChatMessage(id="m4", role="user", content="side question"))
    rt.save_session_state(branch.session_id)
    branch_nodes_after = rt.repository.list_session_tree_nodes(branch.session_id)
    assert [n["kind"] for n in branch_nodes_after] == ["branch_summary", "message"]
    active_after = rt.repository.list_active_branch_messages(branch.session_id)
    assert [n["payload"]["content"] for n in active_after] == ["first", "second", "side question"]

    # Deleting source must preserve ancestor nodes referenced by the surviving branch.
    assert rt.repository.delete_session(src.session_id, workspace_id=src.workspace_id) is True
    active_after_delete = rt.repository.list_active_branch_messages(branch.session_id)
    assert [n["payload"]["content"] for n in active_after_delete] == ["first", "second", "side question"]

    # Compaction persists a kind="compaction" node.
    compact_history(
        [
            {"role": "system", "content": "SYS"},
            {"role": "user", "content": "u1"},
            {"role": "assistant", "content": "a1"},
            {"role": "user", "content": "u2"},
        ],
        extra={"_runtime": rt, "session_id": branch.session_id, "workspace_id": src.workspace_id},
        keep_recent_tokens=1,
        force=True,
    )
    assert any(n["kind"] == "compaction" for n in rt.repository.list_session_tree_nodes(branch.session_id))


def test_lazy_snapshot_blob_gc_no_empty_session_pin_and_telemetry(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    data_dir = tmp_path / ".trainer" / "runtime"
    set_active_runtime_data_dir(data_dir)
    try:
        app = create_app(Settings(data_dir=data_dir))
        rt = app.state.runtime
        heavy_reasoning = "推导过程-" * 500
        heavy_tool = {"ok": True, "stdout": "output-" * 500}
        fail_tool = {"ok": False, "error": "boom", "detail": "fail-" * 500}
        s = rt.ensure_session("sess-lazy", workspace_id="ws-lazy")
        s.snapshot.messages = [
            ChatMessage(
                id="m-lazy",
                role="assistant",
                content="Final reply",
                metadata={
                    "parts": [
                        {"type": "reasoning", "text": heavy_reasoning},
                        {"type": "tool_result", "name": "library_read", "result": heavy_tool},
                        {"type": "tool_result", "name": "library_read", "result": fail_tool, "error": "boom"},
                    ],
                },
            )
        ]
        rt.save_session_state("sess-lazy")
        client = TestClient(app)
        token = getattr(app.state, "instance_token", None)
        headers = {"X-Trainer-Instance-Token": token} if token else {}
        resp = client.get("/v1/coach/snapshot?session_id=sess-lazy&workspace_id=ws-lazy&fields=lazy&view=snapshot", headers=headers)
        assert resp.status_code == 200
        parts = resp.json()["snapshot"]["messages"][0]["metadata"]["parts"]
        assert parts[0]["text"]["lazy"] is True
        assert parts[1]["result"]["lazy"] is True
        assert parts[2]["result"]["ok"] is False
        blob_resp = client.get(f"/v1/coach/blobs/{parts[0]['text']['blob_id']}?workspace_id=ws-lazy", headers=headers)
        assert blob_resp.status_code == 200 and blob_resp.json()["content"] == heavy_reasoning

        # Empty session_id never creates uncollectible pins.
        pool, _repo = _make_repo(tmp_path)
        with pool.connect(immediate=True) as conn:
            digest = "a" * 64
            record_turn_blob_ref(conn, workspace_id="ws-1", session_id="", sha256=digest)
            assert conn.execute("SELECT COUNT(*) FROM turn_blob_refs WHERE session_id = ''").fetchone()[0] == 0
            conn.execute(
                "INSERT INTO turn_blobs (sha256, codec, raw_bytes, data, created_at) VALUES (?, 'identity', 1, X'61', '2026-01-01T00:00:00Z')",
                (digest,),
            )
            assert gc_orphan_turn_blobs(conn) == 1

        # Telemetry emits JSONL file, ring buffer entry, and structured log message.
        with caplog.at_level(logging.INFO, logger="trainer.telemetry"):
            emit_turn_telemetry(
                stream_id="st-1",
                outcome="success",
                sse_bytes=2048,
                attached={
                    "latest_token_usage": {"input_tokens": 1000, "cached_tokens": 750},
                    "timings": {"first_visible_token_ms": 310},
                    "agent": {"tool_events": [{"ok": True}], "compaction_count": 2},
                },
            )
        log_path = data_dir / "telemetry" / "turns.jsonl"
        assert log_path.is_file()
        parsed = json.loads(log_path.read_text(encoding="utf-8").strip().splitlines()[-1])
        assert parsed["kv_hit_ratio"] == 0.75 and parsed["ttft_ms"] == 310 and parsed["compaction_count"] == 2
        assert recent_turn_telemetry(1)[-1]["stream_id"] == "st-1"
        assert any("kv_hit_ratio" in r.getMessage() for r in caplog.records)
    finally:
        set_active_runtime_data_dir(None)
