"""Wave 4 backend regression tests: live reasoning_delta, persisted reasoning part,
real ProviderUsage (latest_token_usage), session rename/delete (+ browser chat parity),
and non-intrusive memory_updates on turn completion.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.api.runtime import TrainerRuntime
from app.core.config import AppSettings
from app.core.models import (
    CapabilityFlags,
    ProviderCapabilityEvidence,
    ProviderConfig,
    ProviderTestResponse,
)
from app.llm.provider_service import ProviderService
from app.main import create_app


def _build_client(tmp_path: Path, *, tools: bool = True) -> TestClient:
    settings = AppSettings(
        app_name="Trainer Wave 4 Test Server",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-wave4.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    app = create_app(settings)
    provider = ProviderConfig(
        name="wave4-openai-compat",
        baseUrl="http://127.0.0.1:9/v1",
        apiKeyRef="trainer.wave4",
        model="o3-mini",
        protocol="openai_chat_completions_compatible",
        capabilities=CapabilityFlags(
            chat=True,
            responses=True,
            vision=False,
            embeddings=False,
            tools=tools,
            jsonSchema=False,
            streaming=True,
            thinking=True,
        ),
    )
    runtime = app.state.runtime
    assert isinstance(runtime, TrainerRuntime)
    runtime.provider_config = provider
    runtime.provider_api_key = "sk-wave4-test"
    runtime.provider_service = ProviderService(config=provider, api_key="sk-wave4-test")
    runtime.provider_service_cache.clear()
    runtime.remember_provider_capability_test(
        provider,
        "sk-wave4-test",
        ProviderTestResponse(
            ok=True,
            detail="mocked wave4 capability test",
            capabilityEvidence=[
                ProviderCapabilityEvidence(name="streaming", declared=True, observed=True, state="verified"),
                ProviderCapabilityEvidence(name="thinking", declared=True, observed=True, state="verified"),
                ProviderCapabilityEvidence(
                    name="tools",
                    declared=tools,
                    observed=True if tools else None,
                    state="verified" if tools else "disabled",
                ),
            ],
            streamingReady=True,
            thinkingReady=True,
            toolsReady=tools,
            toolProbeStatus="verified" if tools else "disabled",
        ),
    )
    return TestClient(app)


def _start_session(client: TestClient, workspace_id: str) -> str:
    res = client.post(
        "/session/start",
        json={
            "workspace_id": workspace_id,
            "workspace_name": "wave4-workspace",
            "profile": {
                "long_term_goal": "Master ownership and attention shapes",
                "weekly_hours": 4,
                "teaching_style": "guided",
                "answer_policy": "guided",
            },
        },
    )
    assert res.status_code == 200, res.text
    return str(res.json()["session_id"])


def _pair_browser(client: TestClient, workspace_id: str, session_id: str, code: str = "246810") -> str:
    reg = client.post(
        "/browser/pair-code",
        json={
            "code": code,
            "expires_in": 600,
            "session_id": session_id,
            "workspace_id": workspace_id,
        },
    )
    assert reg.status_code == 200, reg.text
    paired = client.post("/browser/pair", json={"code": code})
    assert paired.status_code == 200, paired.text
    return str(paired.json()["credential"])


def _parse_sse_frames(body: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse SSE event/data pairs from a raw text/event-stream response body."""
    frames: list[tuple[str, dict[str, Any]]] = []
    event_name = "message"
    data_lines: list[str] = []
    for raw_line in body.splitlines():
        if raw_line.startswith("event:"):
            event_name = raw_line[len("event:") :].strip() or "message"
        elif raw_line.startswith("data:"):
            data_lines.append(raw_line[len("data:") :].strip())
        elif raw_line == "":
            if data_lines:
                joined = "\n".join(data_lines)
                try:
                    parsed = json.loads(joined)
                    if isinstance(parsed, dict):
                        frames.append((event_name, parsed))
                except json.JSONDecodeError:
                    pass
            event_name = "message"
            data_lines = []
    if data_lines:
        try:
            parsed = json.loads("\n".join(data_lines))
            if isinstance(parsed, dict):
                frames.append((event_name, parsed))
        except json.JSONDecodeError:
            pass
    return frames


def _make_stream_chunk(
    *,
    content: str | None = None,
    reasoning_content: str | None = None,
    tool_calls: list[Any] | None = None,
    finish_reason: str | None = None,
    usage: dict[str, Any] | None = None,
) -> SimpleNamespace:
    delta = SimpleNamespace(
        content=content,
        reasoning_content=reasoning_content,
        tool_calls=tool_calls,
    )
    choice = SimpleNamespace(delta=delta, finish_reason=finish_reason)
    return SimpleNamespace(choices=[choice], usage=usage)


class _AsyncChunkStream:
    def __init__(self, chunks: list[SimpleNamespace]) -> None:
        self._chunks = list(chunks)

    def __aiter__(self) -> AsyncIterator[SimpleNamespace]:
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[SimpleNamespace]:
        for chunk in self._chunks:
            yield chunk

    async def aclose(self) -> None:
        return None


class _ScriptedOpenAIClient:
    """Minimal fake AsyncOpenAI client driving ProviderAgentBinding end-to-end."""

    def __init__(
        self,
        *,
        stream_turns: list[list[SimpleNamespace]] | None = None,
        sync_turns: list[SimpleNamespace] | None = None,
    ) -> None:
        self._stream_turns = list(stream_turns or [])
        self._sync_turns = list(sync_turns or [])
        self.calls: list[dict[str, Any]] = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, **kwargs: Any) -> Any:
        self.calls.append(dict(kwargs))
        if kwargs.get("stream"):
            assert self._stream_turns, "No scripted stream turn remaining"
            return _AsyncChunkStream(self._stream_turns.pop(0))
        assert self._sync_turns, "No scripted sync turn remaining"
        return self._sync_turns.pop(0)


def test_streaming_reasoning_delta_and_persisted_reasoning_part_never_leak_into_content(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id = "ws-wave4-reasoning-stream"
    secret_thought_1 = "PRIVATE-TRACE-1: Check borrow lifetimes before replying. "
    secret_thought_2 = "PRIVATE-TRACE-2: Confirm single mutable reference rule."
    visible_answer = "Rust prevents data races by allowing one mutable reference or multiple shared references."

    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            [
                _make_stream_chunk(reasoning_content=secret_thought_1),
                _make_stream_chunk(reasoning_content=secret_thought_2),
                _make_stream_chunk(content=visible_answer),
                _make_stream_chunk(
                    finish_reason="stop",
                    usage={
                        "prompt_tokens": 1240,
                        "completion_tokens": 38,
                        "total_tokens": 1278,
                        "prompt_tokens_details": {"cached_tokens": 900},
                    },
                ),
            ]
        ]
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    with _build_client(tmp_path, tools=True) as client:
        session_id = _start_session(client, workspace_id)
        with client.stream(
            "POST",
            "/session/message/stream",
            json={
                "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "How does Rust prevent data races?",
                "response_language": "en-US",
                "use_agent_loop": True,
            },
        ) as response:
            assert response.status_code == 200, response.read().decode("utf-8", errors="replace")[:400]
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)

        # 1. Compatibility model_reasoning status event stays intact.
        status_phases = [
            payload.get("phase")
            for event, payload in frames
            if event == "status"
        ]
        assert "model_reasoning" in status_phases, frames

        # 2. Incremental reasoning_delta SSE frames stream reasoning cleanly.
        reasoning_frames = [
            payload
            for event, payload in frames
            if event == "reasoning_delta" or payload.get("type") == "reasoning_delta"
        ]
        assert reasoning_frames, f"Expected reasoning_delta SSE frames, got: {frames}"
        joined_reasoning = "".join(str(frame.get("delta") or "") for frame in reasoning_frames)
        assert "PRIVATE-TRACE-1" in joined_reasoning
        assert "PRIVATE-TRACE-2" in joined_reasoning
        for frame in reasoning_frames:
            assert frame.get("type") == "reasoning_delta"
            assert isinstance(frame.get("stream_id"), str) and frame["stream_id"]
            if "duration_ms" in frame and frame["duration_ms"] is not None:
                assert isinstance(frame["duration_ms"], int) and frame["duration_ms"] >= 0

        # 3. Visible streamed chunks never contain reasoning text.
        chunk_text = "".join(
            str(payload.get("chunk") or "")
            for event, payload in frames
            if event == "message" and "chunk" in payload
        )
        assert "PRIVATE-TRACE-1" not in chunk_text
        assert "PRIVATE-TRACE-2" not in chunk_text

        # 4. Complete frame carries clean reply content, reasoning_duration_ms, and reasoning part.
        complete_frames = [payload for event, payload in frames if event == "complete" or "response" in payload]
        assert complete_frames, frames
        complete_payload = complete_frames[-1]
        complete_response = complete_payload["response"]
        reply = complete_response["reply"]
        assert visible_answer in reply["content"]
        assert "PRIVATE-TRACE-1" not in reply["content"]
        assert "PRIVATE-TRACE-2" not in reply["content"]

        duration_ms = complete_response.get("reasoning_duration_ms")
        assert isinstance(duration_ms, int) and duration_ms >= 0

        parts = reply.get("metadata", {}).get("parts", [])
        reasoning_parts = [part for part in parts if isinstance(part, dict) and part.get("type") == "reasoning"]
        assert reasoning_parts, f"Expected persisted reasoning part in reply.metadata.parts: {parts}"
        assert "PRIVATE-TRACE-1" in str(reasoning_parts[0].get("text") or "")
        assert "PRIVATE-TRACE-2" in str(reasoning_parts[0].get("text") or "")
        assert isinstance(reasoning_parts[0].get("duration_ms"), int)
        assert reasoning_parts[0]["duration_ms"] >= 0

        # 5. Reloaded /snapshot persists the reasoning part without leaking into content.
        snap_res = client.get(
            "/snapshot",
            params={"workspace_id": workspace_id, "session_id": session_id, "fields": "full"},
        )
        assert snap_res.status_code == 200, snap_res.text
        snap_payload = snap_res.json()
        snap_body = snap_payload.get("snapshot") if isinstance(snap_payload.get("snapshot"), dict) else snap_payload
        messages = snap_body["messages"]
        assistant_msgs = [msg for msg in messages if msg.get("role") == "assistant"]
        assert assistant_msgs
        latest_assistant = assistant_msgs[-1]
        assert "PRIVATE-TRACE-1" not in str(latest_assistant.get("content") or "")
        persisted_parts = latest_assistant.get("metadata", {}).get("parts", [])
        persisted_reasoning = [
            part for part in persisted_parts if isinstance(part, dict) and part.get("type") == "reasoning"
        ]
        assert persisted_reasoning, persisted_parts
        assert "PRIVATE-TRACE-1" in str(persisted_reasoning[0].get("text") or "")


def test_latest_token_usage_exposed_on_sse_complete_sync_turn_and_snapshots(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id = "ws-wave4-token-usage"
    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            [
                _make_stream_chunk(content="KV cache hits reduce prefill latency."),
                _make_stream_chunk(
                    finish_reason="stop",
                    usage={
                        "prompt_tokens": 1840,
                        "completion_tokens": 64,
                        "total_tokens": 1904,
                        "prompt_tokens_details": {"cached_tokens": 1200},
                    },
                ),
            ]
        ],
        sync_turns=[
            SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(
                            content="Sync turn usage is tracked too.",
                            reasoning_content=None,
                            tool_calls=None,
                        ),
                        finish_reason="stop",
                    )
                ],
                usage={
                    "prompt_tokens": 2150,
                    "completion_tokens": 55,
                    "total_tokens": 2205,
                    "prompt_tokens_details": {"cached_tokens": 1500},
                },
            )
        ],
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    with _build_client(tmp_path, tools=True) as client:
        session_id = _start_session(client, workspace_id)
        credential = _pair_browser(client, workspace_id, session_id)
        headers = {"Authorization": f"Bearer {credential}"}

        # 1. Streaming turn populates latest_token_usage on SSE complete
        with client.stream(
            "POST",
            "/session/message/stream",
            json={
                "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Why does KV caching matter?",
                "response_language": "en-US",
                "use_agent_loop": True,
            },
        ) as response:
            assert response.status_code == 200
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)
        complete_frames = [payload for event, payload in frames if event == "complete" or "response" in payload]
        assert complete_frames
        complete_response = complete_frames[-1]["response"]
        stream_usage = complete_response.get("latest_token_usage")
        assert isinstance(stream_usage, dict), complete_response
        assert stream_usage["prompt_tokens"] == 1840
        assert stream_usage["completion_tokens"] == 64
        assert stream_usage["cached_tokens"] == 1200
        assert stream_usage["total_tokens"] == 1904
        assert stream_usage["model"] == "o3-mini"
        assert isinstance(stream_usage.get("updated_at"), str) and stream_usage["updated_at"]

        # 2. /snapshot exposes latest_token_usage
        snap = client.get(
            "/snapshot",
            params={"workspace_id": workspace_id, "session_id": session_id, "fields": "full"},
        )
        assert snap.status_code == 200, snap.text
        snap_payload = snap.json()
        snap_body = snap_payload.get("snapshot") if isinstance(snap_payload.get("snapshot"), dict) else snap_payload
        snap_usage = snap_body.get("latest_token_usage")
        assert isinstance(snap_usage, dict), snap_payload
        assert snap_usage["prompt_tokens"] == 1840
        assert snap_usage["cached_tokens"] == 1200
        assert snap_usage["completion_tokens"] == 64
        assert snap_usage["total_tokens"] == 1904

        # 3. /browser/chat/bootstrap exposes latest_token_usage
        bootstrap = client.get("/browser/chat/bootstrap", headers=headers)
        assert bootstrap.status_code == 200, bootstrap.text
        boot_usage = bootstrap.json().get("latest_token_usage")
        assert isinstance(boot_usage, dict), bootstrap.json()
        assert boot_usage["prompt_tokens"] == 1840
        assert boot_usage["cached_tokens"] == 1200

        # 4. Synchronous /session/message updates latest_token_usage as well
        sync_res = client.post(
            "/session/message",
            json={
                "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "And on a sync turn?",
                "response_language": "en-US",
                "use_agent_loop": True,
            },
        )
        assert sync_res.status_code == 200, sync_res.text
        sync_usage = sync_res.json().get("latest_token_usage")
        assert isinstance(sync_usage, dict), sync_res.json()
        assert sync_usage["prompt_tokens"] == 2150
        assert sync_usage["completion_tokens"] == 55
        assert sync_usage["cached_tokens"] == 1500
        assert sync_usage["total_tokens"] == 2205


def test_session_rename_and_delete_endpoints_and_browser_chat_parity(tmp_path: Path) -> None:
    workspace_id = "ws-wave4-session-crud"

    def _say(client: TestClient, session_id: str, text: str) -> None:
        with patch.object(ProviderService, "coaching_reply", autospec=True) as mock_reply:
            mock_reply.return_value = f"Reply: {text}"
            res = client.post(
                "/session/message",
                json={
                    "session_id": session_id,
                    "workspace_id": workspace_id,
                    "message": text,
                    "response_language": "en-US",
                    "use_agent_loop": False,
                },
            )
        assert res.status_code == 200, res.text

    with _build_client(tmp_path, tools=False) as client:
        first = _start_session(client, workspace_id)
        _say(client, first, "Original first topic")
        second = _start_session(client, workspace_id)
        _say(client, second, "Original second topic")

        # 1. PATCH /session/{id} renames session and takes precedence in list & history
        rename_res = client.patch(
            f"/v1/coach/sessions/{first}",
            json={"workspace_id": workspace_id, "title": "Custom Ownership Notes"},
        )
        assert rename_res.status_code == 200, rename_res.text
        rename_body = rename_res.json()
        assert rename_body["ok"] is True
        assert rename_body["session_id"] == first
        assert rename_body["workspace_id"] == workspace_id
        assert rename_body["title"] == "Custom Ownership Notes"
        assert rename_body["summary"] == "Custom Ownership Notes"
        assert isinstance(rename_body.get("session"), dict)
        assert isinstance(rename_body.get("sessions"), list)

        listed = client.get("/session/list", params={"workspace_id": workspace_id})
        assert listed.status_code == 200
        by_id = {item["session_id"]: item for item in listed.json()}
        assert by_id[first]["summary"] == "Custom Ownership Notes"

        history = client.get("/session/history", params={"workspace_id": workspace_id, "session_id": first})
        assert history.status_code == 200
        hist_by_id = {item["session_id"]: item for item in history.json()}
        assert hist_by_id[first]["summary"] == "Custom Ownership Notes"

        # 2. Validation & isolation errors on PATCH
        empty_res = client.patch(
            f"/v1/coach/sessions/{first}",
            json={"workspace_id": workspace_id, "title": "   ", "summary": ""},
        )
        assert empty_res.status_code == 422

        foreign_patch = client.patch(
            f"/v1/coach/sessions/{first}",
            json={"workspace_id": "ws-foreign-other", "title": "Should Fail"},
        )
        assert foreign_patch.status_code == 404

        missing_patch = client.patch(
            "/v1/coach/sessions/session-does-not-exist",
            json={"workspace_id": workspace_id, "title": "Should Fail"},
        )
        assert missing_patch.status_code == 404

        # 3. DELETE non-active session keeps active session intact
        foreign_delete = client.delete(
            f"/v1/coach/sessions/{first}",
            params={"workspace_id": "ws-foreign-other"},
        )
        assert foreign_delete.status_code == 404

        third = _start_session(client, workspace_id)
        _say(client, third, "Original third topic")
        # Now active is `third`, remaining are [third, second, first]
        del_first = client.delete(
            f"/v1/coach/sessions/{first}",
            params={"workspace_id": workspace_id, "active_session_id": third},
        )
        assert del_first.status_code == 200, del_first.text
        del_first_body = del_first.json()
        assert del_first_body["ok"] is True
        assert del_first_body["deleted_session_id"] == first
        assert del_first_body["active_session_id"] == third
        remaining_ids = [item["session_id"] for item in del_first_body["sessions"]]
        assert first not in remaining_ids
        assert second in remaining_ids and third in remaining_ids

        # Deleted session can no longer be activated or deleted again
        assert (
            client.post("/session/activate", json={"session_id": first, "workspace_id": workspace_id}).status_code
            == 404
        )
        assert client.delete(f"/v1/coach/sessions/{first}", params={"workspace_id": workspace_id}).status_code == 404

        # 4. Deleting active session switches cleanly to remaining session
        del_third = client.delete(
            f"/v1/coach/sessions/{third}",
            params={"workspace_id": workspace_id, "active_session_id": third},
        )
        assert del_third.status_code == 200, del_third.text
        del_third_body = del_third.json()
        assert del_third_body["ok"] is True
        assert del_third_body["deleted_session_id"] == third
        assert del_third_body["active_session_id"] == second
        assert [item["session_id"] for item in del_third_body["sessions"]] == [second]

        # 5. Browser chat parity: PATCH & DELETE /browser/chat/session/{id}
        credential = _pair_browser(client, workspace_id, second, code="975310")
        headers = {"Authorization": f"Bearer {credential}"}

        assert client.patch(f"/browser/chat/session/{second}", json={"title": "Unauth"}).status_code == 401
        assert client.delete(f"/browser/chat/session/{second}").status_code == 401

        browser_patch = client.patch(
            f"/browser/chat/session/{second}",
            headers=headers,
            json={"title": "Renamed From Side Panel"},
        )
        assert browser_patch.status_code == 200, browser_patch.text
        assert browser_patch.json()["title"] == "Renamed From Side Panel"

        browser_sessions = client.get("/browser/chat/sessions", headers=headers)
        assert browser_sessions.status_code == 200
        assert any(
            item["session_id"] == second and item["summary"] == "Renamed From Side Panel"
            for item in browser_sessions.json()
        )

        # Deleting the very last session via browser chat returns active_session_id = None
        browser_delete = client.delete(f"/browser/chat/session/{second}", headers=headers)
        assert browser_delete.status_code == 200, browser_delete.text
        browser_del_body = browser_delete.json()
        assert browser_del_body["ok"] is True
        assert browser_del_body["deleted_session_id"] == second
        assert browser_del_body["active_session_id"] is None
        assert browser_del_body["sessions"] == []


def test_turn_completion_emits_non_intrusive_memory_updates(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id = "ws-wave4-memory-updates"
    memory_content = "Always trace tensor shapes before writing matrix equations."
    clean_reply = "Let's trace the (batch, seq, dim) tensor shape first."

    tool_call_delta = SimpleNamespace(
        index=0,
        id="call_mem_1",
        function=SimpleNamespace(
            name="learning_action",
            arguments=json.dumps(
                {
                    "action": "remember_personal_memory",
                    "kind": "preference",
                    "content": memory_content,
                    "title": "Tensor shape preference",
                }
            ),
        ),
    )

    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            # Step 1: agent calls learning_action(remember_personal_memory)
            [
                _make_stream_chunk(tool_calls=[tool_call_delta]),
                _make_stream_chunk(
                    finish_reason="tool_calls",
                    usage={"prompt_tokens": 900, "completion_tokens": 40, "total_tokens": 940},
                ),
            ],
            # Step 2: agent produces clean teaching reply without boilerplate
            [
                _make_stream_chunk(content=clean_reply),
                _make_stream_chunk(
                    finish_reason="stop",
                    usage={"prompt_tokens": 1100, "completion_tokens": 25, "total_tokens": 1125},
                ),
            ],
        ]
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    with _build_client(tmp_path, tools=True) as client:
        session_id = _start_session(client, workspace_id)
        with client.stream(
            "POST",
            "/session/message/stream",
            json={
                "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Remember that I always want tensor shapes traced before equations.",
                "response_language": "en-US",
                "use_agent_loop": True,
            },
        ) as response:
            assert response.status_code == 200, response.read().decode("utf-8", errors="replace")[:400]
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)
        complete_frames = [payload for event, payload in frames if event == "complete" or "response" in payload]
        assert complete_frames, frames
        complete_response = complete_frames[-1]["response"]

        # 1. memory_updates signal is populated cleanly on completion payload
        updates = complete_response.get("memory_updates")
        assert isinstance(updates, list) and len(updates) >= 1, complete_response
        matched = [
            item
            for item in updates
            if isinstance(item, dict) and memory_content in str(item.get("content") or "")
        ]
        assert matched, updates
        entry = matched[0]
        assert isinstance(entry.get("id"), str) and entry["id"]
        assert entry.get("kind") == "preference"
        assert entry.get("action") in {"added", "updated"}

        # 2. Zero boilerplate appended to visible assistant reply
        assert complete_response["reply"]["content"].strip() == clean_reply

        # 3. Persisted in PersonalMemoryService
        mem_res = client.get("/user/memory")
        assert mem_res.status_code == 200, mem_res.text
        items = mem_res.json().get("items") if isinstance(mem_res.json(), dict) else mem_res.json()
        assert isinstance(items, list)
        assert any(memory_content in str(item.get("content") or "") for item in items)
