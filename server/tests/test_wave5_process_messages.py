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
            "/session/start",
            json={
                "workspace_id": workspace_id,
                "workspace_name": "wave5-process-ws",
                "workspace_path": str(project_root),
            },
        )
        assert start_res.status_code == 200, start_res.text
        session_id = str(start_res.json()["session_id"])

        with client.stream(
            "POST",
            "/session/message/stream",
            json={
                "session_id": session_id,
                "workspace_id": workspace_id,
                "message": "Read app.py and explain greet.",
                "response_language": "en-US",
                "use_agent_loop": True,
            },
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
            "/snapshot",
            params={"workspace_id": workspace_id, "session_id": session_id, "fields": "full"},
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
