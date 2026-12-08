"""Batch 2 backend reliability, streaming, admission, concurrency, harness & document safety regressions."""

from __future__ import annotations

import asyncio
import io
import json
import struct
import threading
import time
import zipfile
import zlib
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from starlette.requests import ClientDisconnect
from starlette.types import Message

from app.api.admission import BROWSE_ONLY_BLOCK_CODE
from app.api.domains.stream_ops import ManagedStreamingResponse
from app.api.routes.browser import _loopback_request
from app.api.routes.core_streaming import honest_unusable_provider_stream
from app.api.runtime import BoundedSessionDict, SessionState, TrainerRuntime
from app.browser_bridge.service import normalize_extension_origin
from app.core.config import Settings
from app.core.models import TurnRequest, WorkbenchSnapshot
from app.db.repository import TrainerRepository
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.agent_binding_codecs import (
    _format_gemini_payload,
    _iter_sse_json_events,
    _parse_anthropic_response,
    _parse_gemini_response,
    _parse_openai_chat_response,
    _parse_openai_responses_response,
    _split_anthropic_messages,
)
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.harness import compact_history, find_cut_point, is_truncated_stop
from app.llm.provider.errors import ProviderRuntimeResponseError
from app.llm.provider.runtime_shared import _require_provider_runtime_response
from app.llm.provider_service import ProviderService
from app.llm.tools import ToolContext, ToolDefinition, ToolRegistry
from app.main import create_app
from app.memory.service import MemoryService
from app.resources import canonical, ingest, library_downloads, pdf_worker, preview
from app.resources.models import IngestionRequest, ResourceKind


def _make_app(tmp_path: Path, *, instance_token: str = ""):
    env_patch: dict[str, str] = {}
    if instance_token:
        env_patch["TRAINER_SIDECAR_TOKEN"] = instance_token
    with patch.dict("os.environ", env_patch, clear=False):
        if not instance_token:
            with patch.dict("os.environ", {"TRAINER_SIDECAR_TOKEN": ""}, clear=False):
                return create_app(Settings(data_dir=tmp_path))
        return create_app(Settings(data_dir=tmp_path))


# ---------------------------------------------------------------------------
# Item 1 & Item 2: Streaming disconnect / DB failure cleanup, singleflight &
# reused stream_id cancellation identity
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_item1_managed_streaming_response_closes_generator_on_disconnect_and_pre_iter_close() -> None:
    """Client disconnect mid-stream OR before iteration must run generator finally & on_close."""
    finally_ran = False
    on_close_ran = False
    lock = asyncio.Lock()

    async def _body() -> AsyncIterator[str]:
        nonlocal finally_ran
        await lock.acquire()
        try:
            yield "data: first\n\n"
            yield "data: second\n\n"
        finally:
            finally_ran = True
            if lock.locked():
                lock.release()

    def _on_close() -> None:
        nonlocal on_close_ran
        on_close_ran = True

    response = ManagedStreamingResponse(_body(), media_type="text/event-stream", on_close=_on_close)

    sent_chunks = 0

    async def _receive() -> dict[str, Any]:
        await asyncio.sleep(60)
        return {"type": "http.disconnect"}

    async def _send(message: Message) -> None:
        nonlocal sent_chunks
        if message["type"] == "http.response.body" and message.get("body"):
            sent_chunks += 1
            if sent_chunks >= 1:
                raise OSError("broken pipe: client disconnected")

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "path": "/session/message/stream",
        "headers": [],
    }
    with pytest.raises((ClientDisconnect, OSError)):
        await response(scope, _receive, _send)

    assert finally_ran is True
    assert on_close_ran is True
    assert not lock.locked()

    # Pre-iteration disconnect (send fails on http.response.start before __anext__ is ever called)
    pre_iter_cleaned = False
    started = False

    async def _never_started() -> AsyncIterator[str]:
        nonlocal started
        started = True
        yield "data: hi\n\n"

    def _cleanup() -> None:
        nonlocal pre_iter_cleaned
        pre_iter_cleaned = True

    resp2 = ManagedStreamingResponse(_never_started(), media_type="text/event-stream", on_close=_cleanup)

    async def _fail_on_start(message: Message) -> None:
        if message["type"] == "http.response.start":
            raise OSError("client disconnected before headers")

    with pytest.raises((ClientDisconnect, OSError)):
        await resp2(scope, _receive, _fail_on_start)

    assert started is False
    assert pre_iter_cleaned is True


@pytest.mark.asyncio
async def test_item1_streaming_client_disconnect_and_db_failure_release_session_lock(tmp_path: Path) -> None:
    """ASGI disconnect or SQLite failure in finalize_stream_persistence must release session_lock & singleflight."""
    app = _make_app(tmp_path)
    runtime: TrainerRuntime = app.state.runtime
    state = runtime.start_session("ws-stream-cleanup", "Stream Cleanup")
    session_id = state.session_id

    # Make provider live-usable
    cast(Any, runtime.provider_service)._config = SimpleNamespace(
        name="mock",
        base_url="https://api.openai.com/v1",
        model="gpt-4o-mini",
        protocol="openai_chat_completions",
        capabilities=SimpleNamespace(vision=False, chat=True),
        request_defaults={},
    )
    cast(Any, runtime.provider_service)._api_key = "sk-test-key"

    yielded_first = asyncio.Event()

    async def _hanging_stream(*args: Any, **kwargs: Any) -> AsyncIterator[str]:
        yield "First visible token"
        yielded_first.set()
        await asyncio.sleep(30)
        yield "Never reached"

    body_bytes = json.dumps(
        {
            "workspace_id": "ws-stream-cleanup",
            "session_id": session_id,
            "message": "Explain quicksort",
            "request_id": "req-disconnect-1",
            "stream_id": "stream-disconnect-1",
            "use_agent_loop": False,
        }
    ).encode("utf-8")

    # 1) Simulate ASGI 2.0 disconnect after first chunk
    disconnect_gate = asyncio.Event()
    body_sent = False

    async def _asgi_receive() -> dict[str, Any]:
        nonlocal body_sent
        if not body_sent:
            body_sent = True
            return {"type": "http.request", "body": body_bytes, "more_body": False}
        await disconnect_gate.wait()
        return {"type": "http.disconnect"}

    async def _asgi_send(message: Message) -> None:
        if message["type"] == "http.response.body" and b"First visible token" in message.get("body", b""):
            disconnect_gate.set()

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/session/message/stream",
        "raw_path": b"/session/message/stream",
        "query_string": b"",
        "headers": [
            (b"content-type", b"application/json"),
            (b"content-length", str(len(body_bytes)).encode("ascii")),
        ],
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8000),
    }

    with (
        patch.object(ProviderService, "coaching_reply_stream", new=_hanging_stream),
        patch("app.api.routes.core_streaming.provider_is_live_usable", return_value=True),
        patch("app.api.routes.core_streaming.ensure_streaming_ready", return_value=None),
        patch("app.api.turn_runtime.ensure_coach_provider_ready", return_value=None),
    ):
        await asyncio.wait_for(app(scope, _asgi_receive, _asgi_send), timeout=5.0)

    # Session lock MUST be released immediately (not leaked forever!)
    assert runtime.is_turn_in_flight(session_id) is False
    async with asyncio.timeout(1.0):
        async with runtime.acquire_session_lock(session_id):
            pass

    # 2) Simulate SQLite error inside finalize_stream_persistence during cleanup
    async def _short_stream(*args: Any, **kwargs: Any) -> AsyncIterator[str]:
        yield "Done quickly"

    body_bytes_2 = json.dumps(
        {
            "workspace_id": "ws-stream-cleanup",
            "session_id": session_id,
            "message": "Second turn",
            "request_id": "req-dbfail-2",
            "stream_id": "stream-dbfail-2",
            "use_agent_loop": False,
        }
    ).encode("utf-8")

    body_sent_2 = False

    async def _asgi_receive_2() -> dict[str, Any]:
        nonlocal body_sent_2
        if not body_sent_2:
            body_sent_2 = True
            return {"type": "http.request", "body": body_bytes_2, "more_body": False}
        await asyncio.sleep(30)
        return {"type": "http.disconnect"}

    async def _asgi_send_2(_message: Message) -> None:
        return None

    scope_2 = {**scope, "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body_bytes_2)).encode("ascii"))]}

    with (
        patch.object(ProviderService, "coaching_reply_stream", new=_short_stream),
        patch("app.api.routes.core_streaming.provider_is_live_usable", return_value=True),
        patch("app.api.routes.core_streaming.ensure_streaming_ready", return_value=None),
        patch("app.api.turn_runtime.ensure_coach_provider_ready", return_value=None),
        patch(
            "app.api.routes.core_streaming.finalize_stream_persistence",
            side_effect=RuntimeError("sqlite3.OperationalError: database is locked"),
        ),
    ):
        await asyncio.wait_for(app(scope_2, _asgi_receive_2, _asgi_send_2), timeout=5.0)

    assert runtime.is_turn_in_flight(session_id) is False
    async with asyncio.timeout(1.0):
        async with runtime.acquire_session_lock(session_id):
            pass


@pytest.mark.asyncio
async def test_item2_singleflight_setup_failure_and_reused_stream_id_isolation(tmp_path: Path) -> None:
    """Setup error after claim_singleflight must settle Future; reused stream_id must not clobber."""
    app = _make_app(tmp_path)
    runtime: TrainerRuntime = app.state.runtime
    state = runtime.start_session("ws-sf-stream", "Singleflight Stream")

    # 2A: Reused stream_id isolation in DomainState
    from app.api.domains.state import DomainState

    domain = DomainState(runtime=runtime)
    ev1 = domain.register_stream_cancellation("reused-id")
    ev2 = domain.register_stream_cancellation("reused-id")
    assert ev1 is not ev2

    # Unregistering stream 1 MUST NOT remove stream 2's cancellation registration
    domain.unregister_stream_cancellation("reused-id", ev1)
    assert domain.stream_cancellation_events.get("reused-id") is ev2
    assert domain.request_stream_cancellation("reused-id") is True
    assert ev2.is_set() is True
    assert ev1.is_set() is False

    # Unregistering stream 2 cleans up the dict key completely
    domain.unregister_stream_cancellation("reused-id", ev2)
    assert "reused-id" not in domain.stream_cancellation_events

    # 2B: Exception in turn_request_from_stream_payload (unusable provider branch) after claim_singleflight
    with (
        patch("app.api.routes.core_streaming.provider_is_live_usable", return_value=False),
        patch("app.api.turn_runtime.ensure_coach_provider_ready", return_value=None),
        patch(
            "app.api.routes.core_streaming.turn_request_from_stream_payload",
            side_effect=ValueError("bad stream payload"),
        ),
    ):
        client = TestClient(app, raise_server_exceptions=False)
        res = client.post(
            "/session/message/stream",
            json={
                "workspace_id": "ws-sf-stream",
                "session_id": state.session_id,
                "message": "Hello",
                "request_id": "req-setup-fail-1",
                "stream_id": "stream-setup-fail-1",
            },
        )
        assert res.status_code == 500

    # Follow-up retry with the same request_id must NOT hang waiting on a leaked inflight Future!
    with (
        patch("app.api.routes.core_streaming.provider_is_live_usable", return_value=False),
        patch("app.api.turn_runtime.ensure_coach_provider_ready", return_value=None),
        patch(
            "app.api.routes.core_streaming.turn_request_from_stream_payload",
            side_effect=ValueError("still bad"),
        ),
    ):
        res2 = client.post(
            "/session/message/stream",
            json={
                "workspace_id": "ws-sf-stream",
                "session_id": state.session_id,
                "message": "Hello",
                "request_id": "req-setup-fail-1",
                "stream_id": "stream-setup-fail-2",
            },
        )
        assert res2.status_code == 500


# ---------------------------------------------------------------------------
# Item 3: Middleware order (401 before 409), text/plain browse-only block,
# constant-time token comparison (including non-ASCII), CORS & loopback
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_item3_middleware_order_content_type_bypass_cors_and_loopback(tmp_path: Path) -> None:
    app = _make_app(tmp_path, instance_token="secret-instance-tok")

    # 3A: Unauthenticated browse-only POST must return 401 WITHOUT reading body (not 409!)
    receive_called = False
    responses: list[Message] = []

    async def _spy_receive() -> Message:
        nonlocal receive_called
        receive_called = True
        return {
            "type": "http.request",
            "body": b'{"admission_mode": "browse", "workspace_id": "ws-1"}',
            "more_body": False,
        }

    async def _capture_send(message: Message) -> None:
        responses.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/training/generate-card",
        "raw_path": b"/training/generate-card",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "client": ("127.0.0.1", 55555),
        "server": ("127.0.0.1", 8000),
    }
    await app(scope, _spy_receive, _capture_send)
    start_msg = next(m for m in responses if m["type"] == "http.response.start")
    assert start_msg["status"] == 401
    assert receive_called is False

    # 3B: Non-ASCII presented token (raw latin-1 header byte 0xe9 -> 'é') must cleanly return 401
    non_ascii_responses: list[Message] = []

    async def _capture_non_ascii(message: Message) -> None:
        non_ascii_responses.append(message)

    non_ascii_scope = {
        **scope,
        "headers": [
            (b"content-type", b"application/json"),
            (b"x-trainer-token", b"caf\xe9"),
        ],
    }
    await app(non_ascii_scope, _spy_receive, _capture_non_ascii)
    non_ascii_start = next(m for m in non_ascii_responses if m["type"] == "http.response.start")
    assert non_ascii_start["status"] == 401
    client = TestClient(app)

    # 3C: Authenticated request with Content-Type: text/plain & JSON browse-only body MUST return 409!
    browse_text_plain = client.post(
        "/training/generate-card",
        headers={
            "x-trainer-token": "secret-instance-tok",
            "content-type": "text/plain",
        },
        content='{"admission_mode": "browse", "workspace_id": "ws-browse-plain"}',
    )
    assert browse_text_plain.status_code == 409
    assert browse_text_plain.json()["code"] == BROWSE_ONLY_BLOCK_CODE

    # Also test a browse-chat path with formal_plan_mutation=True under Content-Type: text/plain
    browse_formal_text_plain = client.post(
        "/session/message",
        headers={
            "x-trainer-token": "secret-instance-tok",
            "content-type": "text/plain",
        },
        content='{"admission_mode": "browse", "workspace_id": "ws-browse-plain", "formal_plan_mutation": true}',
    )
    assert browse_formal_text_plain.status_code == 409
    assert browse_formal_text_plain.json()["code"] == BROWSE_ONLY_BLOCK_CODE

    # 3D: CORS allows moz-extension UUID & IPv6 loopback http://[::1]:port, rejects invalid origins
    valid_moz = "moz-extension://12345678-1234-4123-8123-123456789abc"
    valid_ipv6 = "http://[::1]:5173"
    invalid_moz = "moz-extension://------------------------------------"
    for origin in (valid_moz, valid_ipv6):
        opt = client.options(
            "/health",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "GET",
            },
        )
        assert opt.headers.get("access-control-allow-origin") == origin

    bad_opt = client.options(
        "/health",
        headers={
            "Origin": invalid_moz,
            "Access-Control-Request-Method": "GET",
        },
    )
    assert bad_opt.headers.get("access-control-allow-origin") is None
    assert normalize_extension_origin(valid_moz) == valid_moz
    assert normalize_extension_origin(invalid_moz) == ""

    # 3E: _loopback_request accepts ::ffff:127.0.0.1 and [::1], rejects non-loopback mapped IPv4
    for host in ("127.0.0.1", "127.0.1.9", "::1", "[::1]", "::ffff:127.0.0.1", "localhost"):
        fake_req = cast(Any, SimpleNamespace(client=SimpleNamespace(host=host)))
        assert _loopback_request(fake_req) is True
    for host in ("::ffff:192.168.1.10", "10.0.0.1", "8.8.8.8", ""):
        fake_req = cast(Any, SimpleNamespace(client=SimpleNamespace(host=host)))
        assert _loopback_request(fake_req) is False


# ---------------------------------------------------------------------------
# Item 4: BoundedSessionDict concurrency + session_lock on PATCH/DELETE/honest stream
# ---------------------------------------------------------------------------


def test_item4_bounded_session_dict_concurrent_iteration_and_touch() -> None:
    sessions = BoundedSessionDict(max_entries=16)
    for idx in range(16):
        sid = f"s-{idx}"
        sessions[sid] = SessionState(
            session_id=sid,
            workspace_id="ws-1",
            workspace_name="WS",
            snapshot=WorkbenchSnapshot(contextId="ws-1"),
        )

    errors: list[BaseException] = []
    stop = threading.Event()

    def _mutator(tid: int) -> None:
        try:
            i = 0
            while not stop.is_set():
                key = f"s-{(i + tid) % 24}"
                if i % 3 == 0:
                    sessions.get(key)
                elif i % 3 == 1:
                    sessions[key] = SessionState(
                        session_id=key,
                        workspace_id="ws-1",
                        workspace_name="WS",
                        snapshot=WorkbenchSnapshot(contextId="ws-1"),
                    )
                else:
                    sessions.pop(key, None)
                i += 1
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    def _iterator() -> None:
        try:
            while not stop.is_set():
                _ = list(sessions.values())
                _ = list(sessions.keys())
                _ = list(sessions.items())
                _ = list(sessions)
                _ = list(reversed(sessions))
                _ = sessions.latest()
                _ = sessions.peek("s-1")
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [
        *[threading.Thread(target=_mutator, args=(i,)) for i in range(3)],
        *[threading.Thread(target=_iterator) for _ in range(3)],
    ]
    for t in threads:
        t.start()
    time.sleep(0.35)
    stop.set()
    for t in threads:
        t.join(timeout=5.0)

    assert errors == []


@pytest.mark.asyncio
async def test_item4_honest_unusable_stream_patch_and_delete_use_session_lock(tmp_path: Path) -> None:
    app = _make_app(tmp_path)
    runtime: TrainerRuntime = app.state.runtime
    state = runtime.start_session("ws-lock-ops", "Lock Ops")
    session_id = state.session_id

    # 4A: honest_unusable_provider_stream must hold session_lock while execute_turn runs
    from app.api.domains.state import DomainState

    domain = DomainState(runtime=runtime)
    lock_held_during_execute = False

    async def _fake_execute_turn(*args: Any, **kwargs: Any) -> tuple[dict[str, object], dict[str, object], None]:
        nonlocal lock_held_during_execute
        lock_held_during_execute = runtime.is_turn_in_flight(session_id)
        return {"reply": {"content": "Provider not ready."}}, {}, None

    req = TurnRequest(workspace_id="ws-lock-ops", session_id=session_id, message="hi", intent="coach")
    fake_http_req = cast(Any, SimpleNamespace(is_disconnected=AsyncMock(return_value=False)))
    ev = domain.register_stream_cancellation("stream-honest-lock")

    with patch("app.api.routes.core_streaming.execute_turn", new=_fake_execute_turn):
        frames = [
            frame
            async for frame in honest_unusable_provider_stream(
                domain,
                req,
                {"workspace_id": "ws-lock-ops", "session_id": session_id, "message": "hi"},
                stream_id="stream-honest-lock",
                original_intent="coach",
                http_request=fake_http_req,
                session_id=session_id,
                cancel_event=ev,
            )
        ]

    assert lock_held_during_execute is True
    assert runtime.is_turn_in_flight(session_id) is False
    assert any("event: complete" in f for f in frames)

    # 4B: DELETE /session/{id} rejects with 409 when session_lock is held and succeeds once released
    from httpx import ASGITransport, AsyncClient

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as aclient:
        async with runtime.acquire_session_lock(session_id):
            del_busy = await aclient.delete(
                f"/session/{session_id}",
                params={"workspace_id": "ws-lock-ops"},
            )
            assert del_busy.status_code == 409

            # PATCH /session/{id} must wait for session_lock instead of racing unlocked!
            patch_completed = False

            async def _run_patch() -> Any:
                nonlocal patch_completed
                res = await aclient.patch(
                    f"/session/{session_id}",
                    json={"workspace_id": "ws-lock-ops", "title": "Renamed Safely"},
                )
                patch_completed = True
                return res

            patch_task = asyncio.create_task(_run_patch())
            await asyncio.sleep(0.05)
            assert patch_completed is False

        patch_res = await asyncio.wait_for(patch_task, timeout=3.0)
        assert patch_res.status_code == 200
        assert patch_res.json()["title"] == "Renamed Safely"

        del_ok = await aclient.delete(
            f"/session/{session_id}",
            params={"workspace_id": "ws-lock-ops"},
        )
        assert del_ok.status_code == 200
        assert runtime.is_turn_in_flight(session_id) is False


# ---------------------------------------------------------------------------
# Item 5: MemoryService structured_write_batch rollback, canonical lock / depth
# non-wedge, and 3-way merge _stored reload
# ---------------------------------------------------------------------------


def test_item5_memory_batch_rollback_canonical_lock_and_three_way_merge(tmp_path: Path) -> None:
    db_path = tmp_path / "memory.db"
    repo_a = TrainerRepository(db_path)
    mem_a = MemoryService(repo_a)
    ws = "ws-mem-canonical"
    alias = "ws-mem-alias"
    with repo_a._connect() as conn:
        conn.execute(
            "INSERT INTO workspace_context_aliases (alias, context_id, created_at) VALUES (?, ?, ?)",
            (alias, ws, "2026-01-01T00:00:00Z"),
        )
    assert repo_a.resolve_context_id(alias) == ws

    # Seed initial state
    s0 = mem_a._structured_for(ws)
    s0.update_workspace(workspace_id=ws, safe_key="initial")
    mem_a._persist_structured(ws)

    # 5A: Partial mutation inside structured_write_batch MUST rollback in RAM on exception
    callback_called = False

    def _in_tx_cb(_conn: Any) -> None:
        nonlocal callback_called
        callback_called = True

    with pytest.raises(RuntimeError, match="abort batch"):
        with mem_a.structured_write_batch(ws):
            structured = mem_a._structured_for(ws)
            structured.update_workspace(workspace_id=ws, partial_poison="must-not-persist")
            mem_a._persist_structured(ws, in_tx=_in_tx_cb)
            raise RuntimeError("abort batch")

    assert callback_called is False
    assert mem_a._deferred_write_depth == {}
    assert "partial_poison" not in mem_a._structured_for(ws)._workspace

    # Even after a subsequent error-recording persist, partial_poison MUST NOT be in SQLite!
    mem_a._structured_for(ws).update_workspace(workspace_id=ws, error_note="recorded")
    mem_a._persist_structured(ws)
    reloaded_payload = repo_a.load_structured_memory(ws)
    assert reloaded_payload is not None
    assert "partial_poison" not in reloaded_payload.get("workspace", {})
    assert reloaded_payload["workspace"].get("error_note") == "recorded"

    # 5B: Concurrent batch writes via alias & canonical ID must serialize and never wedge depth
    errors: list[BaseException] = []

    def _batch_worker(target_ws: str, prefix: str) -> None:
        try:
            for idx in range(15):
                with mem_a.structured_write_batch(target_ws):
                    st = mem_a._structured_for(target_ws)
                    st.update_workspace(workspace_id=ws, **{f"{prefix}_{idx}": idx})
                    mem_a._persist_structured(target_ws)
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    t1 = threading.Thread(target=_batch_worker, args=(ws, "canon"))
    t2 = threading.Thread(target=_batch_worker, args=(alias, "alias"))
    t1.start()
    t2.start()
    t1.join(timeout=10.0)
    t2.join(timeout=10.0)
    assert errors == []
    assert mem_a._deferred_write_depth == {}

    # Reliability coordinator MUST resolve canonical workspace lock for alias & canonical IDs
    assert mem_a._reliability._reliability_lock_for(ws) is mem_a._reliability._reliability_lock_for(alias)

    # 5C: 3-way merge reload — sidecar B writes peer_key; sidecar A writes our_key
    repo_b = TrainerRepository(db_path)
    mem_b = MemoryService(repo_b)
    mem_b._structured_for(ws).update_workspace(workspace_id=ws, peer_key="from_sidecar_b")
    mem_b._persist_structured(ws)

    # Sidecar A still has the older revision in RAM and writes a disjoint key
    mem_a._structured_for(ws).update_workspace(workspace_id=ws, our_key="from_sidecar_a")
    mem_a._persist_structured(ws)

    # Sidecar A's RAM AND baseline MUST now contain peer_key from the 3-way merged _stored!
    assert mem_a._structured_for(ws)._workspace.get("peer_key") == "from_sidecar_b"
    assert mem_a._structured_for(ws)._workspace.get("our_key") == "from_sidecar_a"
    assert mem_a._structured_baselines[ws]["workspace"].get("peer_key") == "from_sidecar_b"

    # Follow-up write by sidecar A MUST NOT erase peer_key, AND clearing a nested dict to {} must persist!
    mem_a._structured_for(ws).update_workspace(
        workspace_id=ws,
        latest_training_next_hop={"selected_card_id": "card-1"},
    )
    mem_a._persist_structured(ws)
    mem_a._structured_for(ws).update_workspace(
        workspace_id=ws,
        latest_training_next_hop={},
        followup_key="ok",
    )
    mem_a._persist_structured(ws)
    final_db = repo_a.load_structured_memory(ws)
    assert final_db is not None
    assert final_db["workspace"].get("peer_key") == "from_sidecar_b"
    assert final_db["workspace"].get("followup_key") == "ok"
    assert final_db["workspace"].get("latest_training_next_hop") == {}
    assert mem_a._structured_for(ws)._workspace.get("latest_training_next_hop") == {}
    repo_b.close()
    repo_a.close()


# ---------------------------------------------------------------------------
# Item 6: Truncated tool-call recovery across all 4 protocols (sync + stream)
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_item6_truncated_tool_call_recovery_across_all_4_protocols() -> None:
    # 6A: _require_provider_runtime_response permits truncated tool calls when allow_tool_calls=True
    openai_trunc_tool = {
        "choices": [
            {
                "message": {
                    "content": "",
                    "tool_calls": [
                        {"id": "c1", "type": "function", "function": {"name": "library_write", "arguments": '{"path":"a.md"'}}
                    ],
                },
                "finish_reason": "length",
            }
        ]
    }
    responses_trunc_tool = {
        "status": "incomplete",
        "incomplete_details": {"reason": "max_output_tokens"},
        "output": [
            {"type": "function_call", "call_id": "c2", "name": "library_write", "arguments": '{"path":"b.md"'}
        ],
    }
    anthropic_trunc_tool = {
        "stop_reason": "max_tokens",
        "content": [
            {"type": "tool_use", "id": "c3", "name": "library_write", "input": {"path": "c.md"}}
        ],
    }
    gemini_trunc_tool = {
        "candidates": [
            {
                "finishReason": "MAX_TOKENS",
                "content": {"parts": [{"functionCall": {"name": "library_write", "args": {"path": "d.md"}}}]},
            }
        ]
    }

    for proto, raw in (
        ("openai_chat_completions", openai_trunc_tool),
        ("openai_responses", responses_trunc_tool),
        ("anthropic_messages", anthropic_trunc_tool),
        ("gemini_generate_content", gemini_trunc_tool),
    ):
        assert _require_provider_runtime_response(proto, raw, api_key=None, allow_tool_calls=True) == ""

    # Non-tool truncated text MUST still fail closed!
    with pytest.raises(ProviderRuntimeResponseError) as exc_info:
        _require_provider_runtime_response(
            "anthropic_messages",
            {"stop_reason": "max_tokens", "content": [{"type": "text", "text": "Cut off..."}]},
            api_key=None,
            allow_tool_calls=True,
        )
    assert exc_info.value.provider_error_category == "truncated_or_empty"

    # 6B: All 4 sync parsers preserve stop_reason == "length" even when tool_calls are present
    assert _parse_openai_chat_response(openai_trunc_tool)["stop_reason"] == "length"
    assert _parse_openai_responses_response(responses_trunc_tool)["stop_reason"] == "length"
    assert _parse_anthropic_response(anthropic_trunc_tool)["stop_reason"] == "length"
    assert _parse_gemini_response(gemini_trunc_tool)["stop_reason"] == "length"
    assert is_truncated_stop("incomplete") is True
    assert is_truncated_stop("max_completion_tokens") is True

    # 6C: Stream finalizer preserves stop_reason == "length" over "tool_calls"
    fake_svc = SimpleNamespace(
        _api_key="sk-test",
        _config=SimpleNamespace(
            name="test",
            base_url="https://api.anthropic.com",
            model="claude-sonnet-4-20250514",
            capabilities=SimpleNamespace(vision=False, chat=True),
        ),
    )
    binding = ProviderAgentBinding(provider_service=fake_svc, protocol="anthropic_messages")
    final_ev = binding._finalize_stream_event(
        raw_response=anthropic_trunc_tool,
        content="",
        tool_calls=[{"id": "c3", "name": "library_write", "arguments": '{"path":"c.md"'}],
        protocol="anthropic_messages",
        finish_reason="max_tokens",
    )
    assert final_ev["stop_reason"] == "length"
    assert len(final_ev["tool_calls"]) == 1

    # 6D: End-to-end AgentLoop catches truncated tool call, refuses execution, and recovers on step 2
    executed_calls: list[dict[str, Any]] = []

    async def _write_tool(_ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        executed_calls.append(args)
        return {"ok": True, "written": True}

    registry = ToolRegistry()
    registry.register(
        ToolDefinition(
            name="library_write",
            description="Write a study note",
            parameters={"type": "object", "properties": {"path": {"type": "string"}}},
            handler=_write_tool,
        )
    )
    step_calls = 0

    async def _mock_provider_call(
        messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        nonlocal step_calls
        step_calls += 1
        if step_calls == 1:
            return {
                "content": "",
                "tool_calls": [{"id": "c1", "name": "library_write", "arguments": '{"path":"truncated"'}],
                "stop_reason": "length",
            }
        # Step 2 must see the truncated_tool_call failure tool message
        tool_msgs = [m for m in messages if m.get("role") == "tool"]
        assert any("truncated_tool_call" in str(m.get("content") or "") for m in tool_msgs)
        return {"content": "Recovered after truncated tool call.", "tool_calls": [], "stop_reason": "stop"}

    loop = CoachAgentLoop(
        provider=AgentProvider(protocol="anthropic_messages", call=_mock_provider_call),
        registry=registry,
        context=ToolContext(runtime=None, workspace_id="ws-trunc"),
    )
    outcome = await loop.run(
        [
            {"role": "system", "content": "You are Trainer."},
            {"role": "user", "content": "Write a note"},
        ]
    )
    assert executed_calls == []
    assert "Recovered after truncated tool call." in outcome.final_content

    # 6E: Real streaming paths for Anthropic & Gemini preserve stop_reason == "length" on truncated tool calls
    anth_trunc_stream = [
        'data: {"type":"message_start","message":{"id":"m1"}}',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"tu1","name":"library_write","input":{}}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"trunc"}}',
        'data: {"type":"message_delta","delta":{"stop_reason":"max_tokens"}}',
        'data: {"type":"message_stop"}',
    ]
    with patch.object(binding, "_async_http_client", return_value=_FakeAsyncHTTPClient(anth_trunc_stream)):
        anth_stream_events = [
            ev async for ev in binding._call_stream([{"role": "user", "content": "write"}], None)
        ]
    assert anth_stream_events[-1]["type"] == "final"
    assert anth_stream_events[-1]["stop_reason"] == "length"
    assert anth_stream_events[-1]["tool_calls"][0]["name"] == "library_write"

    gem_svc_t = SimpleNamespace(
        _api_key="gem-key",
        _config=SimpleNamespace(
            name="gemini",
            base_url="https://generativelanguage.googleapis.com/v1beta",
            model="gemini-2.5-flash",
            capabilities=SimpleNamespace(vision=False, chat=True),
            request_defaults={},
        ),
    )
    gem_binding_t = ProviderAgentBinding(provider_service=gem_svc_t, protocol="gemini_generate_content")
    gem_trunc_stream = [
        "data: " + json.dumps({
            "candidates": [{
                "finishReason": "MAX_TOKENS",
                "content": {"parts": [{"functionCall": {"name": "library_write", "args": {"path": "x.md"}}}]},
            }]
        }),
    ]
    with patch.object(gem_binding_t, "_async_http_client", return_value=_FakeAsyncHTTPClient(gem_trunc_stream)):
        gem_stream_events = [
            ev async for ev in gem_binding_t._call_stream([{"role": "user", "content": "write"}], None)
        ]
    assert gem_stream_events[-1]["type"] == "final"
    assert gem_stream_events[-1]["stop_reason"] == "length"
    assert gem_stream_events[-1]["tool_calls"][0]["name"] == "library_write"

    # Also verify OpenAI Chat & OpenAI Responses streams preserve stop_reason == "length" on truncated tool calls
    oai_svc = SimpleNamespace(
        _api_key="sk-oai",
        _config=SimpleNamespace(
            name="openai",
            base_url="https://api.openai.com/v1",
            model="gpt-4o-mini",
            capabilities=SimpleNamespace(vision=False, chat=True),
            request_defaults={},
        ),
        _resolve_model=lambda: "gpt-4o-mini",
        _model_candidates=lambda m: [m],
        _is_model_not_supported_error=lambda _exc: False,
        _apply_request_defaults=lambda d: d,
        _effective_output_token_budget=lambda *_a, **_kw: 1024,
    )

    async def _fake_oai_chat_stream():
        yield SimpleNamespace(
            choices=[
                SimpleNamespace(
                    finish_reason=None,
                    delta=SimpleNamespace(
                        content=None,
                        tool_calls=[
                            SimpleNamespace(
                                index=0,
                                id="call_oai_1",
                                function=SimpleNamespace(name="library_write", arguments='{"path":"cut'),
                            )
                        ],
                    ),
                )
            ],
            usage=None,
        )
        yield SimpleNamespace(
            choices=[SimpleNamespace(finish_reason="length", delta=SimpleNamespace(content=None, tool_calls=None))],
            usage=None,
        )

    fake_oai_client = MagicMock()
    fake_oai_client.chat.completions.create = AsyncMock(return_value=_fake_oai_chat_stream())
    oai_svc._get_client = lambda: fake_oai_client
    oai_binding = ProviderAgentBinding(provider_service=oai_svc, protocol="openai_chat_completions", max_tokens=1024)
    oai_events = [ev async for ev in oai_binding._call_stream([{"role": "user", "content": "write"}], None)]
    assert oai_events[-1]["type"] == "final"
    assert oai_events[-1]["stop_reason"] == "length"
    assert oai_events[-1]["tool_calls"][0]["name"] == "library_write"

    # OpenAI Responses stream with response.incomplete + function_call
    class _FakeResponsesStream:
        def __aiter__(self) -> AsyncIterator[Any]:
            async def _gen() -> AsyncIterator[Any]:
                yield SimpleNamespace(
                    type="response.output_item.added",
                    output_index=0,
                    item=SimpleNamespace(type="function_call", call_id="fc_1", name="library_write", arguments='{"path":'),
                )
                yield SimpleNamespace(type="response.incomplete")

            return _gen()

        async def get_final_response(self) -> Any:
            return SimpleNamespace(
                status="incomplete",
                incomplete_details=SimpleNamespace(reason="max_output_tokens"),
                output=[
                    SimpleNamespace(type="function_call", call_id="fc_1", name="library_write", arguments='{"path":')
                ],
                output_text="",
                usage=None,
            )

    class _FakeResponsesCM:
        async def __aenter__(self) -> _FakeResponsesStream:
            return _FakeResponsesStream()

        async def __aexit__(self, *_a: object) -> bool:
            return False

    fake_resp_client = MagicMock()
    fake_resp_client.responses.stream.return_value = _FakeResponsesCM()
    resp_svc = SimpleNamespace(
        _api_key="sk-oai",
        _config=oai_svc._config,
        _resolve_model=lambda: "gpt-4o-mini",
        _model_candidates=lambda m: [m],
        _is_model_not_supported_error=lambda _exc: False,
        _apply_request_defaults=lambda d: d,
        _get_client=lambda: fake_resp_client,
    )
    resp_binding = ProviderAgentBinding(provider_service=resp_svc, protocol="openai_responses")
    resp_events = [ev async for ev in resp_binding._call_stream([{"role": "user", "content": "write"}], None)]
    assert resp_events[-1]["type"] == "final"
    assert resp_events[-1]["stop_reason"] == "length"
    assert resp_events[-1]["tool_calls"][0]["name"] == "library_write"


# ---------------------------------------------------------------------------
# Item 7: Single-turn tool-loop compaction + Anthropic/Gemini valid leading user
# ---------------------------------------------------------------------------


def test_item7_single_turn_tool_loop_compaction_and_anthropic_gemini_user_anchor() -> None:
    # Single-turn tool loop: 1 system, 1 user, then 5 assistant+tool rounds
    history: list[dict[str, Any]] = [
        {"role": "system", "content": "You are Trainer."},
        {"role": "user", "content": "Inspect all modules and summarize the architecture."},
    ]
    for i in range(5):
        history.append(
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": f"call_{i}",
                        "type": "function",
                        "function": {"name": "project_read", "arguments": json.dumps({"path": f"m{i}.py"})},
                    }
                ],
            }
        )
        history.append(
            {
                "role": "tool",
                "tool_call_id": f"call_{i}",
                "name": "project_read",
                "content": json.dumps({"ok": True, "path": f"m{i}.py", "body": ("x" * 6000)}),
            }
        )

    # 7A: find_cut_point must advance past the single opening user message onto an assistant boundary
    cut = find_cut_point(history, keep_recent_tokens=2000)
    assert cut > 2
    assert history[cut]["role"] == "assistant"

    # 7B: Proactive compaction (force=False) compacts the single-turn tool loop!
    extra = {"context_window_tokens": 8000, "reserve_tokens": 1000}
    record = compact_history(history, extra=extra, keep_recent_tokens=2000, force=False)
    assert record is not None
    assert record.tokens_after < record.tokens_before

    # 7C: Formatted payloads for Anthropic AND Gemini MUST start with a user message!
    _anth_sys, anth_msgs = _split_anthropic_messages(history, attachments=None, vision_enabled=False)
    assert anth_msgs
    assert anth_msgs[0]["role"] == "user"

    gem_payload = _format_gemini_payload(history, None)
    assert gem_payload["contents"]
    assert gem_payload["contents"][0]["role"] == "user"

    # 7D: Force overflow compaction on an already-compacted short single-turn loop still keeps valid user lead
    short_overflow: list[dict[str, Any]] = [
        {"role": "system", "content": "You are Trainer."},
        {"role": "user", "content": "Analyze giant dump"},
        {
            "role": "assistant",
            "content": "",
            "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "project_read", "arguments": "{}"}}],
        },
        {"role": "tool", "tool_call_id": "c1", "name": "project_read", "content": "Z" * 50_000},
    ]
    rec_force = compact_history(short_overflow, extra=extra, keep_recent_tokens=1000, force=True)
    assert rec_force is not None
    _s2, anth_msgs_2 = _split_anthropic_messages(short_overflow, attachments=None, vision_enabled=False)
    assert anth_msgs_2 and anth_msgs_2[0]["role"] == "user"
    gem_payload_2 = _format_gemini_payload(short_overflow, None)
    assert gem_payload_2["contents"] and gem_payload_2["contents"][0]["role"] == "user"

    # Second compaction must fold prior compaction message instead of stacking duplicates
    rec_again = compact_history(history, extra=extra, keep_recent_tokens=500, force=True)
    assert rec_again is not None
    compaction_msgs = [m for m in history if m.get("name") == "compaction"]
    assert len(compaction_msgs) == 1


@pytest.mark.asyncio
async def test_item7_agent_loop_recovers_from_repeated_overflow_with_valid_user_lead() -> None:
    """Two consecutive prompt-too-long overflows on a single-turn tool loop recover with valid Anthropic/Gemini payloads."""
    async def _read_tool(_ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True, "path": args.get("path", "a.py"), "body": "x" * 18_000}

    registry = ToolRegistry()
    registry.register(
        ToolDefinition(
            name="project_read",
            description="Read a file",
            parameters={"type": "object", "properties": {"path": {"type": "string"}}},
            handler=_read_tool,
        )
    )
    call_count = 0

    async def _mock_call(messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None) -> dict[str, Any]:
        nonlocal call_count
        call_count += 1
        # Every single provider call must be valid for BOTH Anthropic and Gemini!
        _sys, anth_msgs = _split_anthropic_messages(messages, attachments=None, vision_enabled=False)
        assert anth_msgs and anth_msgs[0]["role"] == "user"
        gem_payload = _format_gemini_payload(messages, None)
        assert gem_payload["contents"] and gem_payload["contents"][0]["role"] == "user"
        if call_count == 1:
            return {
                "content": "",
                "tool_calls": [{"id": "c1", "name": "project_read", "arguments": '{"path":"a.py"}'}],
                "stop_reason": "tool_calls",
            }
        if call_count in {2, 3}:
            raise RuntimeError("prompt is too long: maximum context length exceeded")
        return {"content": "Overflow recovered cleanly.", "tool_calls": [], "stop_reason": "stop"}

    loop = CoachAgentLoop(
        provider=AgentProvider(protocol="anthropic_messages", call=_mock_call),
        registry=registry,
        context=ToolContext(runtime=None, workspace_id="ws-overflow"),
    )
    outcome = await loop.run(
        [
            {"role": "system", "content": "You are Trainer."},
            {"role": "user", "content": "Read a.py and explain it."},
        ]
    )
    assert call_count == 4
    assert "Overflow recovered cleanly." in outcome.final_content


# ---------------------------------------------------------------------------
# Item 8: Anthropic & Gemini SSE in-band errors, premature EOF, multi-line frames
# ---------------------------------------------------------------------------


class _FakeSSEResponse:
    def __init__(self, lines: list[str], *, status_code: int = 200) -> None:
        self.status_code = status_code
        self._lines = lines

    async def __aenter__(self) -> "_FakeSSEResponse":
        return self

    async def __aexit__(self, *_args: object) -> bool:
        return False

    async def aiter_lines(self) -> AsyncIterator[str]:
        for line in self._lines:
            yield line

    async def aread(self) -> bytes:
        return b""


class _FakeAsyncHTTPClient:
    def __init__(self, lines: list[str]) -> None:
        self._lines = lines

    async def __aenter__(self) -> "_FakeAsyncHTTPClient":
        return self

    async def __aexit__(self, *_args: object) -> bool:
        return False

    def stream(self, *_args: Any, **_kwargs: Any) -> _FakeSSEResponse:
        return _FakeSSEResponse(self._lines)


@pytest.mark.asyncio
async def test_item8_sse_multiline_inband_errors_and_premature_eof() -> None:
    # 8A: Multi-line SSE data: frames buffered until blank-line delimiter
    multiline_resp = _FakeSSEResponse(
        [
            "event: content_block_delta",
            'data: {"type": "content_block_delta",',
            'data:  "index": 0,',
            'data:  "delta": {"type": "text_delta", "text": "Multi-line OK"}}',
            "",
        ]
    )
    parsed_events = [
        ev
        async for ev in _iter_sse_json_events(
            cast(Any, multiline_resp),
            finish_seen=lambda: False,
        )
    ]
    assert len(parsed_events) == 1
    assert parsed_events[0]["delta"]["text"] == "Multi-line OK"

    # 8B: Anthropic HTTP 200 in-band SSE error (multi-line) MUST raise ProviderRuntimeResponseError
    anth_svc = SimpleNamespace(
        _api_key="sk-ant-test",
        _config=SimpleNamespace(
            name="anthropic",
            base_url="https://api.anthropic.com",
            model="claude-sonnet-4-20250514",
            capabilities=SimpleNamespace(vision=False, chat=True),
            request_defaults={},
        ),
    )
    anth_binding = ProviderAgentBinding(provider_service=anth_svc, protocol="anthropic_messages")
    anth_error_lines = [
        "event: content_block_delta",
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Partial"}}',
        "",
        "event: error",
        'data: {"type":"error",',
        'data:  "error":{"type":"overloaded_error","message":"Overloaded"}}',
        "",
    ]
    with patch.object(anth_binding, "_async_http_client", return_value=_FakeAsyncHTTPClient(anth_error_lines)):
        with pytest.raises(ProviderRuntimeResponseError) as anth_err:
            _ = [ev async for ev in anth_binding._call_stream([{"role": "user", "content": "hi"}], None)]
    assert anth_err.value.provider_error_category in {"upstream_unavailable", "rate_limit", "provider_error"}

    # 8C: Anthropic premature EOF (no message_delta.stop_reason and no message_stop) MUST NOT fabricate end_turn
    anth_eof_lines = [
        'data: {"type":"message_start","message":{"id":"msg_1"}}',
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Cut off"}}',
    ]
    with patch.object(anth_binding, "_async_http_client", return_value=_FakeAsyncHTTPClient(anth_eof_lines)):
        with pytest.raises(ProviderRuntimeResponseError) as anth_eof:
            _ = [ev async for ev in anth_binding._call_stream([{"role": "user", "content": "hi"}], None)]
    assert anth_eof.value.provider_error_category == "truncated_or_empty"

    # 8D: Gemini HTTP 200 in-band error MUST raise ProviderRuntimeResponseError
    gem_svc = SimpleNamespace(
        _api_key="gem-test-key",
        _config=SimpleNamespace(
            name="gemini",
            base_url="https://generativelanguage.googleapis.com/v1beta",
            model="gemini-2.5-flash",
            capabilities=SimpleNamespace(vision=False, chat=True),
            request_defaults={},
        ),
    )
    gem_binding = ProviderAgentBinding(provider_service=gem_svc, protocol="gemini_generate_content")
    gem_err_lines = [
        'data: {"candidates":[{"content":{"parts":[{"text":"Half"}]}}]}',
        "",
        'data: {"error":{"code":503,"message":"Service unavailable","status":"UNAVAILABLE"}}',
        "",
    ]
    with patch.object(gem_binding, "_async_http_client", return_value=_FakeAsyncHTTPClient(gem_err_lines)):
        with pytest.raises(ProviderRuntimeResponseError):
            _ = [ev async for ev in gem_binding._call_stream([{"role": "user", "content": "hi"}], None)]

    # 8E: Gemini premature EOF (no finishReason and no [DONE]) MUST raise ProviderRuntimeResponseError
    gem_eof_lines = [
        'data: {"candidates":[{"content":{"parts":[{"text":"Cut off mid sentence"}]}}]}',
        "",
    ]
    with patch.object(gem_binding, "_async_http_client", return_value=_FakeAsyncHTTPClient(gem_eof_lines)):
        with pytest.raises(ProviderRuntimeResponseError) as gem_eof:
            _ = [ev async for ev in gem_binding._call_stream([{"role": "user", "content": "hi"}], None)]
    assert gem_eof.value.provider_error_category == "truncated_or_empty"


# ---------------------------------------------------------------------------
# Item 9: Document bombs (ODF, XLSX, zlib, ZIP, spoofed entry.file_size) &
# complete PyMuPDF process isolation in canonical.py
# ---------------------------------------------------------------------------


def _craft_zip_with_spoofed_file_size(entries: list[tuple[str, bytes, int]]) -> bytes:
    """Build a valid ZIP where local & central headers lie about uncompressed file_size."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data, _spoofed in entries:
            zf.writestr(name, data)
    raw = bytearray(buf.getvalue())
    # Patch uncompressed size (offset +22 in local header PK\x03\x04, +24 in central header PK\x01\x02)
    for name, _data, spoofed_size in entries:
        name_bytes = name.encode("utf-8")
        # Local file header
        pos = 0
        while True:
            idx = raw.find(b"PK\x03\x04", pos)
            if idx == -1:
                break
            fname_len = struct.unpack_from("<H", raw, idx + 26)[0]
            if raw[idx + 30 : idx + 30 + fname_len] == name_bytes:
                struct.pack_into("<I", raw, idx + 22, spoofed_size)
            pos = idx + 4
        # Central directory header
        pos = 0
        while True:
            idx = raw.find(b"PK\x01\x02", pos)
            if idx == -1:
                break
            fname_len = struct.unpack_from("<H", raw, idx + 28)[0]
            if raw[idx + 46 : idx + 46 + fname_len] == name_bytes:
                struct.pack_into("<I", raw, idx + 24, spoofed_size)
            pos = idx + 4
    return bytes(raw)


def test_item9_document_bombs_and_canonical_pymupdf_worker_isolation(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 9A: ODF number-columns-repeated="999999999" bomb is strictly capped (no OOM)
    ods_path = tmp_path / "bomb.ods"
    ods_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
        'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
        'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">'
        "<office:body><office:spreadsheet>"
        '<table:table table:name="BombSheet">'
        '<table:table-row><table:table-cell table:number-columns-repeated="999999999">'
        "<text:p>boom</text:p></table:table-cell></table:table-row>"
        "</table:table></office:spreadsheet></office:body></office:document-content>"
    )
    with zipfile.ZipFile(ods_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("content.xml", ods_xml)
    t0 = time.monotonic()
    ods_md, ods_meta = preview._odf_preview_summary(str(ods_path))
    assert time.monotonic() - t0 < 2.0
    assert ods_md is not None
    assert ods_meta["columnCount"] <= preview.MAX_PREVIEW_COLUMNS
    assert ods_meta["truncated"] is True

    # 9B: XLSX r="ZZZZZZZ1" column bomb is strictly capped (no OOM)
    xlsx_path = tmp_path / "bomb.xlsx"
    with zipfile.ZipFile(xlsx_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        )
        zf.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        zf.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<sheetData>"
            '<row r="1"><c r="A1" t="inlineStr"><is><t>Header</t></is></c>'
            '<c r="ZZZZZZZ1" t="inlineStr"><is><t>OOM</t></is></c></row>'
            '<row r="2"><c r="A2" t="inlineStr"><is><t>Val</t></is></c></row>'
            "</sheetData></worksheet>",
        )
    t0 = time.monotonic()
    xlsx_md, xlsx_meta = preview._xlsx_preview_summary(str(xlsx_path))
    assert time.monotonic() - t0 < 2.0
    assert xlsx_md is not None
    assert xlsx_meta["columnCount"] <= preview.MAX_PREVIEW_COLUMNS
    assert xlsx_meta["truncated"] is True

    # 9C: PDF zlib decompression bomb is bounded and does not OOM
    giant_compressed = zlib.compress(b"(hello) " * (4 * 1024 * 1024))  # ~32 MiB inflated
    fake_pdf = b"%PDF-1.4\nstream\n" + giant_compressed + b"\nendstream\n%%EOF"
    t0 = time.monotonic()
    texts = canonical.extract_pdf_stream_texts(fake_pdf)
    assert time.monotonic() - t0 < 2.0
    assert texts == []

    # 9D: Bounded ZIP member reader rejects inflated bomb in canonical / ingest
    epub_bomb = tmp_path / "bomb.epub"
    monkeypatch.setattr(canonical, "MAX_ZIP_MEMBER_BYTES", 4096)
    monkeypatch.setattr(ingest, "MAX_ZIP_MEMBER_BYTES", 4096)
    with zipfile.ZipFile(epub_bomb, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "META-INF/container.xml",
            '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
            '<rootfiles><rootfile full-path="content.opf"/></rootfiles></container>',
        )
        zf.writestr(
            "content.opf",
            '<package xmlns="http://www.idpf.org/2007/opf">'
            '<manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>'
            '<spine><itemref idref="c1"/></spine></package>',
        )
        zf.writestr("ch1.xhtml", "<html xmlns='http://www.w3.org/1999/xhtml'><body><p>" + ("A" * 50_000) + "</p></body></html>")
    epub_text, epub_warnings, _meta = ingest._extract_epub_text(
        IngestionRequest(source_uri=str(epub_bomb), kind=ResourceKind.EPUB)
    )
    assert epub_text == ""
    assert any("oversized" in w.lower() or "decompression" in w.lower() for w in epub_warnings)

    # 9E: library_downloads enforces actual streamed byte cap even when entry.file_size is spoofed!
    monkeypatch.setattr(library_downloads, "MAX_EXTRACTED_BYTES", 1024)
    spoofed_zip_bytes = _craft_zip_with_spoofed_file_size(
        [("repo-main/big.txt", b"B" * 32_768, 4)]
    )
    with zipfile.ZipFile(io.BytesIO(spoofed_zip_bytes)) as zf:
        assert zf.infolist()[0].file_size == 4
    with pytest.raises(library_downloads.DownloadError):
        library_downloads._extract_repository_archive(spoofed_zip_bytes, tmp_path / "out-repo")
    assert not (tmp_path / "out-repo").exists()

    # Also verify streaming overrun when entry.file_size lies (4 bytes) and open() streams 32 KiB
    class _LyingEntry:
        filename = "repo-main/bomb.bin"
        external_attr = 0
        file_size = 4

        def is_dir(self) -> bool:
            return False

    class _LyingArchive:
        def __init__(self, _buf: Any) -> None:
            self.bytes_read = 0

        def __enter__(self) -> "_LyingArchive":
            return self

        def __exit__(self, *_a: object) -> bool:
            return False

        def infolist(self) -> list[_LyingEntry]:
            return [_LyingEntry()]

        def open(self, _entry: Any) -> io.BytesIO:
            return io.BytesIO(b"Z" * 32_768)

    with patch.object(library_downloads.zipfile, "ZipFile", _LyingArchive):
        with pytest.raises(library_downloads.DownloadError):
            library_downloads._extract_repository_archive(b"dummy", tmp_path / "out-lying")
    assert not (tmp_path / "out-lying").exists()

    # 9F: canonical.py extracts PDF via isolated pdf_worker subprocess (zero in-process pymupdf)
    canonical_src = Path(canonical.__file__).read_text(encoding="utf-8")
    assert "pymupdf" not in canonical_src

    # Build a real PDF using the worker's export op, then run build_canonical_document on it
    _, pdf_bytes = pdf_worker.call_pdf_worker(
        "export_markdown_pdf",
        {"html": "<html><body><h1>Worker Canonical PDF</h1><p>Isolated extraction works.</p></body></html>"},
    )
    real_pdf = tmp_path / "isolated.pdf"
    real_pdf.write_bytes(pdf_bytes)

    worker_called = False
    orig_call = canonical.call_pdf_worker

    def _spy_worker(op: str, params: Any = None, **kwargs: Any) -> tuple[dict[str, Any], bytes]:
        nonlocal worker_called
        if op == "extract_canonical_pdf":
            worker_called = True
        return orig_call(op, params, **kwargs)

    monkeypatch.setattr(canonical, "call_pdf_worker", _spy_worker)
    doc = canonical.build_canonical_document(real_pdf, resource_id="res-iso-pdf")
    assert worker_called is True
    assert "Worker Canonical PDF" in doc.body
    assert "Isolated extraction works." in doc.body

    # Also test embedded image + scanned PDF OCR fallback through the isolated worker!
    # 1x1 red PNG
    tiny_png_b64 = (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )
    _, img_pdf_bytes = pdf_worker.call_pdf_worker(
        "export_markdown_pdf",
        {
            "html": (
                "<html><body><p>Diagram caption</p>"
                f'<img src="data:image/png;base64,{tiny_png_b64}" width="40" height="40"/>'
                "</body></html>"
            )
        },
    )
    img_pdf = tmp_path / "with-image.pdf"
    img_pdf.write_bytes(img_pdf_bytes)
    img_doc = canonical.build_canonical_document(img_pdf, resource_id="res-img-pdf")
    assert "Diagram caption" in img_doc.body
    assert len(img_doc.assets) >= 1
    assert all(asset.data for asset in img_doc.assets)

    # Scanned PDF (image only, no text layer) exercises scanned_pages render + parent ocr_image_bytes
    _, scan_pdf_bytes = pdf_worker.call_pdf_worker(
        "export_markdown_pdf",
        {
            "html": (
                "<html><body>"
                f'<img src="data:image/png;base64,{tiny_png_b64}" width="80" height="80"/>'
                "</body></html>"
            )
        },
    )
    scan_pdf = tmp_path / "scanned.pdf"
    scan_pdf.write_bytes(scan_pdf_bytes)
    ocr_calls: list[int] = []

    def _fake_ocr(data: bytes) -> Any:
        ocr_calls.append(len(data))
        return SimpleNamespace(text="OCR recovered heading", warnings=[])

    monkeypatch.setattr(canonical, "ocr_image_bytes", _fake_ocr)
    scan_doc = canonical.build_canonical_document(scan_pdf, resource_id="res-scan-pdf")
    assert ocr_calls and ocr_calls[0] > 0
    assert "OCR recovered heading" in scan_doc.body
    assert any(asset.filename == "page-001.png" for asset in scan_doc.assets)
