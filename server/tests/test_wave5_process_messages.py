"""Wave 5 Pi-Core & process-message regression tests:
- Multi-step `reasoning_delta` paragraph separation (`step 1` + `step 2`) and per-step
  `status: model_reasoning` emission across SSE streaming and `/snapshot` persistence.
- Clean citation sanitization (`sanitize_citation_source`, `sanitize_citation_title`,
  `format_clean_citation_location`, `build_resource_display_parts`) without leaking raw
  sandbox paths, `¶h9@131` chunk anchors, or `rv-...` / `citation:...` UUIDs.
- `project_read` directory delegation (`action="read"` on a directory) and read-only
  action aliases (`ls`, `dir`, `find`, `search`) while rejecting writes fail-closed.
- Consecutive `web_fetch` searches and open-turn `<LibraryRoot>` note-writing vs
  closed-book recall blocking.
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.runtime import TrainerRuntime
from app.core.config import AppSettings, Settings
from app.core.models import (
    CapabilityFlags,
    ProviderCapabilityEvidence,
    ProviderConfig,
    ProviderTestResponse,
)
from app.llm.provider_service import ProviderService
from app.llm.resource_message_parts import (
    build_resource_display_parts,
    format_clean_citation_location,
    sanitize_citation_source,
    sanitize_citation_title,
)
from app.llm.tools import ToolContext, build_default_tool_registry
from app.main import create_app


def _build_client(tmp_path: Path, project_root: Path) -> tuple[TestClient, str]:
    settings = AppSettings(
        app_name="Trainer Wave 5 Process Test Server",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-wave5-process.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    app = create_app(settings)
    provider = ProviderConfig(
        name="wave5-openai-compat",
        baseUrl="http://127.0.0.1:9/v1",
        apiKeyRef="trainer.wave5",
        model="o3-mini",
        protocol="openai_chat_completions_compatible",
        capabilities=CapabilityFlags(
            chat=True,
            responses=True,
            vision=False,
            embeddings=False,
            tools=True,
            jsonSchema=False,
            streaming=True,
            thinking=True,
        ),
    )
    runtime = app.state.runtime
    assert isinstance(runtime, TrainerRuntime)
    workspace_id = "ws-wave5-process"
    runtime.register_workspace_path(workspace_id, str(project_root))
    runtime.provider_config = provider
    runtime.provider_api_key = "sk-wave5-test"
    runtime.provider_service = ProviderService(config=provider, api_key="sk-wave5-test")
    runtime.provider_service_cache.clear()
    runtime.remember_provider_capability_test(
        provider,
        "sk-wave5-test",
        ProviderTestResponse(
            ok=True,
            detail="mocked wave5 capability test",
            capabilityEvidence=[
                ProviderCapabilityEvidence(name="streaming", declared=True, observed=True, state="verified"),
                ProviderCapabilityEvidence(name="thinking", declared=True, observed=True, state="verified"),
                ProviderCapabilityEvidence(name="tools", declared=True, observed=True, state="verified"),
            ],
            streamingReady=True,
            thinkingReady=True,
            toolsReady=True,
            toolProbeStatus="verified",
        ),
    )
    return TestClient(app), workspace_id


def _parse_sse_frames(body: str) -> list[tuple[str, dict[str, Any]]]:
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
                try:
                    parsed = json.loads("\n".join(data_lines))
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
    def __init__(self, stream_turns: list[list[SimpleNamespace]]) -> None:
        self._stream_turns = list(stream_turns)
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    async def _create(self, **_kwargs: Any) -> _AsyncChunkStream:
        assert self._stream_turns, "No scripted stream turn remaining"
        return _AsyncChunkStream(self._stream_turns.pop(0))


def test_multistep_reasoning_delta_separation_and_per_step_model_reasoning_status(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project_root = tmp_path / "project"
    project_root.mkdir()
    (project_root / "app.py").write_text("def greet(name: str) -> str:\n    return f'hi {name}'\n", encoding="utf-8")

    step1_thought = "STEP-1-PRIVATE: Inspect app.py to verify the greet signature."
    step2_thought = "STEP-2-PRIVATE: Summarize greet cleanly for the learner."
    visible_reply = "`greet(name)` returns the formatted string `'hi <name>'`."

    read_tool_delta = SimpleNamespace(
        index=0,
        id="call_read_app_1",
        function=SimpleNamespace(
            name="project_read",
            arguments=json.dumps({"action": "read", "path": "app.py"}),
        ),
    )
    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            # Step 1: reasoning + project_read tool call
            [
                _make_stream_chunk(reasoning_content=step1_thought),
                _make_stream_chunk(tool_calls=[read_tool_delta]),
                _make_stream_chunk(
                    finish_reason="tool_calls",
                    usage={"prompt_tokens": 500, "completion_tokens": 30, "total_tokens": 530},
                ),
            ],
            # Step 2: second reasoning step + final visible answer
            [
                _make_stream_chunk(reasoning_content=step2_thought),
                _make_stream_chunk(content=visible_reply),
                _make_stream_chunk(
                    finish_reason="stop",
                    usage={"prompt_tokens": 680, "completion_tokens": 25, "total_tokens": 705},
                ),
            ],
        ]
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    client, workspace_id = _build_client(tmp_path / "data", project_root)
    with client:
        start_res = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": "wave5-process-ws",
                "workspace_path": str(project_root),},
        )
        assert start_res.status_code == 200, start_res.text
        session_id = str(start_res.json()["session_id"])

        with client.stream(
            "POST",
            "/v1/coach/messages/stream",
            json={"mode": "message", "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Read app.py and explain greet.",
                "response_language": "en-US",
                "use_agent_loop": True,},
        ) as response:
            assert response.status_code == 200, response.read().decode("utf-8", errors="replace")[:400]
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)

        # 1. Per-step model_reasoning status events fire for multiple steps (not only step 0).
        model_reasoning_statuses = [
            payload
            for event, payload in frames
            if event == "status" and payload.get("phase") == "model_reasoning"
        ]
        assert len(model_reasoning_statuses) >= 2, model_reasoning_statuses
        emitted_steps = {
            payload.get("step")
            if payload.get("step") is not None
            else (
                payload.get("detail", {}).get("step")
                if isinstance(payload.get("detail"), dict)
                else None
            )
            for payload in model_reasoning_statuses
        } - {None}
        assert len(emitted_steps) >= 2, model_reasoning_statuses

        # 2. Multi-step reasoning_delta frames separate Step 1 and Step 2 with "\n\n".
        reasoning_frames = [
            payload
            for event, payload in frames
            if event == "reasoning_delta" or payload.get("type") == "reasoning_delta"
        ]
        assert len(reasoning_frames) >= 2, reasoning_frames
        joined_reasoning = "".join(str(frame.get("delta") or "") for frame in reasoning_frames)
        assert f"{step1_thought}\n\n{step2_thought}" in joined_reasoning, joined_reasoning

        # 3. Visible streamed chunks & final reply content never leak reasoning text.
        chunk_text = "".join(
            str(payload.get("chunk") or "")
            for event, payload in frames
            if event == "message" and "chunk" in payload
        )
        assert "STEP-1-PRIVATE" not in chunk_text
        assert "STEP-2-PRIVATE" not in chunk_text

        complete_frames = [payload for event, payload in frames if event == "complete" or "response" in payload]
        assert complete_frames, frames
        reply = complete_frames[-1]["response"]["reply"]
        assert visible_reply in str(reply.get("content") or "")
        assert "STEP-1-PRIVATE" not in str(reply.get("content") or "")
        assert "STEP-2-PRIVATE" not in str(reply.get("content") or "")

        parts = reply.get("metadata", {}).get("parts", [])
        reasoning_parts = [p for p in parts if isinstance(p, dict) and p.get("type") == "reasoning"]
        assert reasoning_parts, parts
        persisted_text = str(reasoning_parts[0].get("text") or "")
        assert f"{step1_thought}\n\n{step2_thought}" in persisted_text

        # 4. Reloaded /snapshot preserves the multi-step separated reasoning part.
        snap = client.get(
            "/v1/coach/snapshot",
            params={"view": "snapshot", "workspace_id": workspace_id, "session_id": session_id, "fields": "full"},
        )
        assert snap.status_code == 200, snap.text
        snap_payload = snap.json()
        snap_body = snap_payload.get("snapshot") if isinstance(snap_payload.get("snapshot"), dict) else snap_payload
        assistant_msgs = [m for m in snap_body["messages"] if m.get("role") == "assistant"]
        assert assistant_msgs
        snap_parts = assistant_msgs[-1].get("metadata", {}).get("parts", [])
        snap_reasoning = [p for p in snap_parts if isinstance(p, dict) and p.get("type") == "reasoning"]
        assert snap_reasoning and f"{step1_thought}\n\n{step2_thought}" in str(snap_reasoning[0].get("text") or "")


def test_clean_citations_strip_sandbox_paths_raw_anchors_and_internal_uuids() -> None:
    assert (
        sanitize_citation_source("/Users/Apple/.trainer/sandboxes/context-abc123/notes/tokenizer.py")
        == "notes/tokenizer.py"
    )
    assert sanitize_citation_source("https://arxiv.org/abs/2409.18869") == "https://arxiv.org/abs/2409.18869"
    assert (
        sanitize_citation_title(
            "/Users/Apple/.trainer/sandboxes/context-abc123/tokenizer.py¶h9@131 rv-8899aabb citation:res:rv-8899aabb"
        )
        == "tokenizer.py"
    )
    assert format_clean_citation_location(start_line=131, end_line=None, response_language="zh-CN") == "第 131 行"
    assert format_clean_citation_location(start_line=131, end_line=140, response_language="en-US") == "lines 131-140"

    dirty_read_event = {
        "type": "tool_result",
        "id": "read-dirty",
        "name": "library_read",
        "ok": True,
        "result": {
            "ok": True,
            "action": "excerpt",
            "resource": {
                "id": "res-tok-1",
                "name": "/Users/Apple/.trainer/sandboxes/context-99/tokenizer.py¶h9@131",
                "kind": "code",
                "source": "/Users/Apple/.trainer/sandboxes/context-99/models/tokenizer.py",
                "version_id": "rv-deadbeef",
                "content_hash": "sha256-tok",
            },
            "excerpts": [
                {
                    "paragraph_anchor": "¶h9@131",
                    "text": "def encode(tokens): return tokens",
                    "start_line": 131,
                    "end_line": 135,
                    "citation_id": "citation:res-tok-1:rv-deadbeef:abc",
                    "location": {
                        "path": "/Users/Apple/.trainer/sandboxes/context-99/models/tokenizer.py",
                        "chunk_id": "chunk-9",
                    },
                }
            ],
        },
    }
    parts = build_resource_display_parts([dirty_read_event], response_language="zh-CN")
    assert len(parts) == 1
    part = parts[0]
    assert part["title"] == "tokenizer.py"
    assert part["source"] == "models/tokenizer.py"
    assert part["location"]["path"] == "models/tokenizer.py"
    assert part["displayLocation"] == "第 131-135 行"
    assert "¶h9@131" not in str(part["title"])
    assert "/Users/Apple" not in str(part["source"])
    assert "/sandboxes/context-" not in str(part["source"])
    assert "/sandboxes/context-" not in str(part["location"]["path"])


@pytest.mark.asyncio
async def test_project_read_directory_fallback_and_readonly_action_aliases(tmp_path: Path) -> None:
    project_root = tmp_path / "learner_project"
    models_dir = project_root / "02_drive_vla" / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    (models_dir / "emu3_tokenizer.py").write_text("class Emu3Tokenizer:\n    pass\n", encoding="utf-8")
    (models_dir / "vision_encoder.py").write_text("class VisionEncoder:\n    pass\n", encoding="utf-8")

    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    runtime = app.state.runtime
    workspace_id = "ws-wave5-project-read"
    runtime.register_workspace_path(workspace_id, str(project_root))
    registry = build_default_tool_registry()
    ctx = ToolContext(runtime=runtime, workspace_id=workspace_id, session_id="sess-pr")

    # 1. Calling project_read(action="read", path=<directory>) delegates cleanly to list.
    dir_res = await registry.invoke(
        ctx,
        "project_read",
        {"action": "read", "path": "02_drive_vla/models"},
    )
    assert dir_res["ok"] is True, dir_res
    assert dir_res["domain"] == "project_readonly"
    assert dir_res["action"] == "list"
    assert dir_res.get("resolved_from") == "read_directory"
    listed_paths = [
        str(entry.get("path") if isinstance(entry, dict) else entry)
        for entry in (dir_res.get("items") or dir_res.get("files") or [])
    ]
    assert any("emu3_tokenizer.py" in p for p in listed_paths), dir_res

    # 2. Read-only aliases (ls, dir, find, search) normalize cleanly to list.
    for alias in ("ls", "dir"):
        alias_res = await registry.invoke(
            ctx,
            "project_read",
            {"action": alias, "path": "02_drive_vla/models"},
        )
        assert alias_res["ok"] is True, (alias, alias_res)
        assert alias_res["action"] == "list"
        assert alias_res["domain"] == "project_readonly"

    for search_alias in ("find", "search"):
        search_res = await registry.invoke(
            ctx,
            "project_read",
            {"action": search_alias, "path": "02_drive_vla/models", "query": "tokenizer"},
        )
        assert search_res["ok"] is True, (search_alias, search_res)
        assert search_res["action"] == "list"
        matched = [
            str(entry.get("path") if isinstance(entry, dict) else entry)
            for entry in (search_res.get("items") or search_res.get("files") or [])
        ]
        assert any("emu3_tokenizer.py" in p for p in matched), search_res
        assert all("vision_encoder.py" not in p for p in matched), search_res

    # 3. Write or destructive actions still fail closed with invalid_action.
    for forbidden in ("write", "delete", "rm", "apply_patch"):
        denied = await registry.invoke(
            ctx,
            "project_read",
            {"action": forbidden, "path": "02_drive_vla/models/emu3_tokenizer.py"},
        )
        assert denied["ok"] is False
        assert denied["error"] == "invalid_action"


def test_multistep_turn_emits_process_note_tool_duration_and_reasoning_segments(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project_root = tmp_path / "project_timeline"
    project_root.mkdir()
    (project_root / "app.py").write_text(
        "def greet(name: str) -> str:\n    return f'hi {name}'\n",
        encoding="utf-8",
    )

    step1_thought = "STEP-0-THOUGHT: Inspect app.py before explaining greet."
    step1_note = "I will check app.py first to verify how greet formats its return value."
    step2_thought = "STEP-1-THOUGHT: Summarize the observed return expression."
    visible_reply = "`greet(name)` returns `f'hi {name}'`."

    read_tool_delta = SimpleNamespace(
        index=0,
        id="call_read_timeline_1",
        function=SimpleNamespace(
            name="project_read",
            arguments=json.dumps({"action": "read", "path": "app.py"}),
        ),
    )
    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            [
                _make_stream_chunk(reasoning_content=step1_thought),
                _make_stream_chunk(content=step1_note),
                _make_stream_chunk(tool_calls=[read_tool_delta]),
                _make_stream_chunk(
                    finish_reason="tool_calls",
                    usage={"prompt_tokens": 500, "completion_tokens": 35, "total_tokens": 535},
                ),
            ],
            [
                _make_stream_chunk(reasoning_content=step2_thought),
                _make_stream_chunk(content=visible_reply),
                _make_stream_chunk(
                    finish_reason="stop",
                    usage={"prompt_tokens": 680, "completion_tokens": 22, "total_tokens": 702},
                ),
            ],
        ]
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    client, workspace_id = _build_client(tmp_path / "data_timeline", project_root)
    with client:
        start_res = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": "wave5-timeline-ws",
                "workspace_path": str(project_root),},
        )
        assert start_res.status_code == 200, start_res.text
        session_id = str(start_res.json()["session_id"])

        with client.stream(
            "POST",
            "/v1/coach/messages/stream",
            json={"mode": "message", "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Read app.py and explain greet.",
                "response_language": "en-US",
                "use_agent_loop": True,},
        ) as response:
            assert response.status_code == 200, response.read().decode("utf-8", errors="replace")[:400]
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)

        # 1. Live SSE stream carries step-scoped process_note and timed tool_result.
        note_frames = [
            payload
            for event, payload in frames
            if event == "process_note" or payload.get("type") == "process_note"
        ]
        assert len(note_frames) == 1, note_frames
        assert note_frames[0]["step"] == 0
        assert note_frames[0]["text"] == step1_note

        tool_result_frames = [
            payload
            for event, payload in frames
            if event == "tool_result" or payload.get("type") == "tool_result"
        ]
        assert tool_result_frames, frames
        assert isinstance(tool_result_frames[0].get("duration_ms"), int)
        assert tool_result_frames[0]["duration_ms"] >= 0

        # 2. Persisted parts preserve combined reasoning + per-step segments, process_note, and duration_ms.
        complete_frames = [
            payload for event, payload in frames if event == "complete" or "response" in payload
        ]
        assert complete_frames, frames
        reply = complete_frames[-1]["response"]["reply"]
        assert visible_reply in str(reply.get("content") or "")

        parts = reply.get("metadata", {}).get("parts", [])
        reasoning_parts = [p for p in parts if isinstance(p, dict) and p.get("type") == "reasoning"]
        assert reasoning_parts, parts
        segments = reasoning_parts[0].get("segments")
        assert isinstance(segments, list) and len(segments) == 2, reasoning_parts[0]
        assert segments[0]["step"] == 0 and step1_thought in str(segments[0]["text"])
        assert segments[1]["step"] == 1 and step2_thought in str(segments[1]["text"])

        note_parts = [p for p in parts if isinstance(p, dict) and p.get("type") == "process_note"]
        assert len(note_parts) == 1, parts
        assert note_parts[0]["step"] == 0 and note_parts[0]["text"] == step1_note

        result_parts = [p for p in parts if isinstance(p, dict) and p.get("type") == "tool_result"]
        assert result_parts and isinstance(result_parts[0].get("duration_ms"), int), result_parts

        # 3. Reloaded /v1/coach/snapshot?view=snapshot&fields=full preserves the chronological parts identically.
        snap_res = client.get(
            "/v1/coach/snapshot",
            params={"view": "snapshot", "fields": "full", "workspace_id": workspace_id, "session_id": session_id},
        )
        assert snap_res.status_code == 200, snap_res.text
        messages = snap_res.json().get("snapshot", {}).get("messages", [])
        assistant_msgs = [m for m in messages if isinstance(m, dict) and m.get("role") == "assistant"]
        assert assistant_msgs
        snap_parts = assistant_msgs[-1].get("metadata", {}).get("parts", [])
        snap_reasoning = [p for p in snap_parts if isinstance(p, dict) and p.get("type") == "reasoning"]
        assert snap_reasoning and len(snap_reasoning[0].get("segments") or []) == 2
        snap_notes = [p for p in snap_parts if isinstance(p, dict) and p.get("type") == "process_note"]
        assert len(snap_notes) == 1 and snap_notes[0]["text"] == step1_note


def test_plain_stream_emits_live_reasoning_delta_before_chunks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Plain non-agentic chat turns must stream reasoning_delta live before answer chunks."""
    project_root = tmp_path / "plain_ws"
    project_root.mkdir()
    (project_root / "main.py").write_text("print('hi')\n", encoding="utf-8")

    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            [
                _make_stream_chunk(reasoning_content="User greeted me warmly. "),
                _make_stream_chunk(content="<think>Keep reply concise and ready to help.</think>Hello! Ready to continue."),
                _make_stream_chunk(
                    finish_reason="stop",
                    usage={"prompt_tokens": 120, "completion_tokens": 18, "total_tokens": 138},
                ),
            ]
        ]
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    client, workspace_id = _build_client(tmp_path / "data_plain_reasoning", project_root)
    with client:
        start_res = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": "plain-reasoning-ws",
                "workspace_path": str(project_root),},
        )
        assert start_res.status_code == 200, start_res.text
        session_id = str(start_res.json()["session_id"])

        with client.stream(
            "POST",
            "/v1/coach/messages/stream",
            json={"mode": "message", "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Hello",
                "response_language": "en-US",
                "use_agent_loop": False,},
        ) as response:
            assert response.status_code == 200, response.read().decode("utf-8", errors="replace")[:400]
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)
        reasoning_indices = [
            idx
            for idx, (ev, payload) in enumerate(frames)
            if ev == "reasoning_delta" or payload.get("type") == "reasoning_delta"
        ]
        chunk_indices = [
            idx for idx, (_ev, payload) in enumerate(frames) if isinstance(payload.get("chunk"), str) and payload["chunk"]
        ]
        status_phases = [
            payload.get("phase")
            for ev, payload in frames
            if ev == "status" or payload.get("type") == "status"
        ]
        assert "preparing_context" in status_phases
        assert "requesting_model" in status_phases
        assert "model_reasoning" in status_phases
        assert len(reasoning_indices) >= 2, frames
        assert chunk_indices, frames
        assert reasoning_indices[0] < chunk_indices[0], (reasoning_indices, chunk_indices)

        streamed_reasoning = "".join(
            str(frames[i][1].get("delta") or "") for i in reasoning_indices
        )
        assert "User greeted me warmly." in streamed_reasoning
        assert "Keep reply concise" in streamed_reasoning
        assert all(frames[i][1].get("step") == 0 for i in reasoning_indices)

        complete_frames = [
            payload for ev, payload in frames if ev == "complete" or "response" in payload
        ]
        assert complete_frames
        reply = complete_frames[-1]["response"]["reply"]
        assert "Hello! Ready to continue." in str(reply.get("content") or "")
        parts = reply.get("metadata", {}).get("parts", [])
        reasoning_parts = [p for p in parts if isinstance(p, dict) and p.get("type") == "reasoning"]
        assert reasoning_parts, parts
        assert "User greeted me warmly." in str(reasoning_parts[0].get("text") or "")
        segments = reasoning_parts[0].get("segments")
        assert isinstance(segments, list) and len(segments) == 1 and segments[0]["step"] == 0


def test_plain_stream_native_binding_emits_live_reasoning_delta(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Plain turns on native Anthropic/Gemini/Responses bindings must forward live reasoning_delta."""
    project_root = tmp_path / "native_plain_ws"
    project_root.mkdir()
    (project_root / "main.py").write_text("x = 1\n", encoding="utf-8")

    async def _fake_call_stream(_messages: list[dict[str, Any]], _tools: Any):
        yield {"type": "provider_activity", "phase": "model_reasoning"}
        yield {"type": "reasoning_delta", "delta": "Checking native thought stream.", "duration_ms": 120}
        yield {"type": "delta", "delta": "Native plain reply."}
        yield {
            "type": "final",
            "content": "Native plain reply.",
            "tool_calls": [],
            "stop_reason": "stop",
            "reasoning_text": "Checking native thought stream.",
            "reasoning_duration_ms": 120,
        }

    fake_provider = SimpleNamespace(call_stream=_fake_call_stream, call=None)
    monkeypatch.setattr(ProviderService, "_plain_completion_uses_agent_binding", lambda self: True)
    monkeypatch.setattr(
        ProviderService,
        "build_agent_provider",
        lambda self, **_kwargs: (fake_provider, None),
    )

    client, workspace_id = _build_client(tmp_path / "data_native_plain", project_root)
    with client:
        start_res = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": "native-plain-ws",
                "workspace_path": str(project_root),},
        )
        assert start_res.status_code == 200, start_res.text
        session_id = str(start_res.json()["session_id"])

        with client.stream(
            "POST",
            "/v1/coach/messages/stream",
            json={"mode": "message", "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Hello native",
                "response_language": "en-US",
                "use_agent_loop": False,},
        ) as response:
            assert response.status_code == 200
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)
        reasoning_indices = [
            idx
            for idx, (ev, payload) in enumerate(frames)
            if ev == "reasoning_delta" or payload.get("type") == "reasoning_delta"
        ]
        chunk_indices = [
            idx for idx, (_ev, payload) in enumerate(frames) if isinstance(payload.get("chunk"), str) and payload["chunk"]
        ]
        assert reasoning_indices and chunk_indices
        assert reasoning_indices[0] < chunk_indices[0]
        assert "Checking native thought stream." in str(frames[reasoning_indices[0]][1].get("delta") or "")


def test_agent_loop_nudges_unfulfilled_tool_promise_into_real_tool_execution(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """If a model announces '我先读取 app.py...' without issuing tool_calls, nudge once to execute it."""
    from app.llm.prompts import build_static_coaching_prefix

    plain_prefix = build_static_coaching_prefix(response_language="zh-CN", agent_loop_enabled=False)
    agent_prefix = build_static_coaching_prefix(response_language="zh-CN", agent_loop_enabled=True)
    assert "## Agent Loop & Tools" not in plain_prefix
    assert "emit the tool call in the same turn." in agent_prefix

    project_root = tmp_path / "promise_ws"
    project_root.mkdir()
    (project_root / "app.py").write_text("def greet(name: str) -> str:\n    return f'hi {name}'\n", encoding="utf-8")

    promise_text = "我先读取 `app.py`，只看 `greet` 函数的实现细节。"
    grounded_reply = "`app.py` 里的 `greet(name)` 直接返回 `f'hi {name}'`。"
    read_tool_delta = SimpleNamespace(
        index=0,
        id="call_promise_recovery_1",
        function=SimpleNamespace(
            name="project_read",
            arguments=json.dumps({"action": "read", "path": "app.py"}),
        ),
    )
    fake_client = _ScriptedOpenAIClient(
        stream_turns=[
            # Step 0: model announces reading app.py but forgets to emit tool_calls.
            [
                _make_stream_chunk(reasoning_content="Need to inspect app.py first."),
                _make_stream_chunk(content=promise_text),
                _make_stream_chunk(finish_reason="stop"),
            ],
            # Step 1 (after single-shot tool_promise_nudge): model actually invokes project_read.
            [
                _make_stream_chunk(tool_calls=[read_tool_delta]),
                _make_stream_chunk(finish_reason="tool_calls"),
            ],
            # Step 2: grounded final answer after tool_result.
            [
                _make_stream_chunk(content=grounded_reply),
                _make_stream_chunk(finish_reason="stop"),
            ],
        ]
    )
    monkeypatch.setattr(ProviderService, "_get_client", lambda self: fake_client)

    client, workspace_id = _build_client(tmp_path / "data_promise_recovery", project_root)
    with client:
        start_res = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": "promise-recovery-ws",
                "workspace_path": str(project_root),},
        )
        assert start_res.status_code == 200, start_res.text
        session_id = str(start_res.json()["session_id"])

        with client.stream(
            "POST",
            "/v1/coach/messages/stream",
            json={"mode": "message", "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "帮我看看 app.py 的实现",
                "response_language": "zh-CN",
                "use_agent_loop": True,},
        ) as response:
            assert response.status_code == 200
            raw = b"".join(response.iter_bytes()).decode("utf-8", errors="replace")

        frames = _parse_sse_frames(raw)
        note_frames = [
            payload
            for ev, payload in frames
            if ev == "process_note" or payload.get("type") == "process_note"
        ]
        tool_call_frames = [
            payload
            for ev, payload in frames
            if ev == "tool_call" or payload.get("type") == "tool_call"
        ]
        tool_result_frames = [
            payload
            for ev, payload in frames
            if ev == "tool_result" or payload.get("type") == "tool_result"
        ]
        assert note_frames and note_frames[0]["text"] == promise_text
        assert note_frames[0].get("promoted_from_text") is True
        assert tool_call_frames and tool_call_frames[0]["name"] == "project_read"
        assert tool_result_frames and tool_result_frames[0]["ok"] is True

        complete_frames = [
            payload for ev, payload in frames if ev == "complete" or "response" in payload
        ]
        assert complete_frames
        final_content = str(complete_frames[-1]["response"]["reply"].get("content") or "")
        assert grounded_reply in final_content
        assert promise_text not in final_content
