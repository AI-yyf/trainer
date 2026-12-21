"""Shared scripted AsyncOpenAI client fakes for Wave 4 backend regression tests."""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from types import SimpleNamespace
from typing import Any

import pytest

from app.llm.provider_service import ProviderService


def make_stream_chunk(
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


class AsyncChunkStream:
    def __init__(self, chunks: list[SimpleNamespace]) -> None:
        self._chunks = list(chunks)

    def __aiter__(self) -> AsyncIterator[SimpleNamespace]:
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[SimpleNamespace]:
        for chunk in self._chunks:
            yield chunk

    async def aclose(self) -> None:
        return None


class ScriptedOpenAIClient:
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
            return AsyncChunkStream(self._stream_turns.pop(0))
        assert self._sync_turns, "No scripted sync turn remaining"
        return self._sync_turns.pop(0)

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(ProviderService, "_get_client", lambda _self: self)
        # Keep scripted turns deterministic: prevent background extraction from
        # consuming the single mocked sync_turn between assertions.
        monkeypatch.setattr(
            "app.llm.agent_loop.schedule_memory_extraction_hook",
            lambda *args, **kwargs: False,
        )


def parse_sse_frames(body: str) -> list[tuple[str, dict[str, Any]]]:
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
