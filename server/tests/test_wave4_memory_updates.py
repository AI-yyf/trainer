"""Regression test verifying non-intrusive memory updates on turn completion."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from test_wave4_reasoning_usage_sessions import (
    _build_client,
    _make_stream_chunk,
    _parse_sse_frames,
    _ScriptedOpenAIClient,
    _start_session,
)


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
    fake_client.install(monkeypatch)

    with _build_client(tmp_path, tools=True) as client:
        session_id = _start_session(client, workspace_id)
        with client.stream(
            "POST",
            "/v1/coach/messages/stream",
            json={"mode": "message", "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Remember that I always want tensor shapes traced before equations.",
                "response_language": "en-US",
                "use_agent_loop": True,},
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
        mem_res = client.get("/v1/learning/user?section=memory")
        assert mem_res.status_code == 200, mem_res.text
        items = mem_res.json().get("items") if isinstance(mem_res.json(), dict) else mem_res.json()
        assert isinstance(items, list)
        assert any(memory_content in str(item.get("content") or "") for item in items)
