from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any

import pytest

from app.api.routes.core_streaming_consumers import (
    StreamExecutionState,
    _consume_agentic_coach_events,
    _flush_pending_stream_delta,
    _is_cancelled_tool_result_event,
    _sum_step_reasoning_ms,
)
from app.llm.coaching_replies import (
    _streamable_visible_prefix,
    _strip_leaked_internal_prose_tokens,
    preserve_streamed_reply_prefix,
)
from app.llm.provider.streaming import _await_provider_stream_with_cancellation
from app.llm.provider.text import ReasoningBlockFilter, extract_think_blocks_text


def _feed_char_by_char(text: str) -> tuple[str, str]:
    flt = ReasoningBlockFilter()
    visible: list[str] = []
    reasoning: list[str] = []
    for ch in text:
        v = flt.push(ch)
        r = flt.consume_reasoning()
        if v:
            visible.append(v)
        if r:
            reasoning.append(r)
    v_tail = flt.flush()
    r_tail = flt.consume_reasoning()
    if v_tail:
        visible.append(v_tail)
    if r_tail:
        reasoning.append(r_tail)
    return "".join(visible), "".join(reasoning)


@pytest.mark.parametrize(
    ("raw", "expected_visible", "expected_reasoning"),
    [
        ("<thinking>plan step 1</thinking>Final answer.", "Final answer.", "plan step 1"),
        ("<thought>check edge case</thought>Result is 42.", "Result is 42.", "check edge case"),
        ("<mm:thinking>deep trace</mm:thinking >Done!", "Done!", "deep trace"),
        ("<Thinking>mixed case</THINKING>Visible prose.", "Visible prose.", "mixed case"),
    ],
)
def test_reasoning_block_filter_supports_thinking_and_thought_variants_char_by_char(
    raw: str,
    expected_visible: str,
    expected_reasoning: str,
) -> None:
    visible, reasoning = _feed_char_by_char(raw)
    assert visible == expected_visible
    assert reasoning == expected_reasoning
    assert extract_think_blocks_text(raw) == expected_reasoning


def test_reasoning_block_filter_unclosed_thinking_routes_to_reasoning_only() -> None:
    visible, reasoning = _feed_char_by_char("Hello <thinking>internal scratchpad without close")
    assert visible == "Hello "
    assert "internal scratchpad" in reasoning
    assert "<thinking>" not in visible


def test_reasoning_block_filter_releases_literal_less_than_in_math() -> None:
    visible, reasoning = _feed_char_by_char("When a < b and x < y, return true.")
    assert visible == "When a < b and x < y, return true."
    assert reasoning == ""


@pytest.mark.asyncio
async def test_await_provider_stream_closes_opened_stream_when_cancelled_in_same_tick() -> None:
    closed = False

    class FakeStream:
        async def aclose(self) -> None:
            nonlocal closed
            closed = True

    cancel_event = asyncio.Event()

    async def open_and_race_cancel() -> FakeStream:
        cancel_event.set()
        return FakeStream()

    with pytest.raises(asyncio.CancelledError):
        await _await_provider_stream_with_cancellation(open_and_race_cancel(), cancel_event)
    assert closed is True


def test_strip_leaked_internal_prose_tokens_preserves_inline_code_spacing() -> None:
    raw = "Run `echo  a   b`  and check goal-1234abcd  formatting."
    cleaned = _strip_leaked_internal_prose_tokens(raw)
    assert "`echo  a   b`" in cleaned
    assert "goal-1234abcd" not in cleaned
    assert "  and" not in cleaned


def test_streamable_visible_prefix_preserves_nested_markdown_list_indent() -> None:
    nested = "- parent\n  - nested bullet\n    1. sub-step\n  > nested quote"
    assert _streamable_visible_prefix(nested) == nested
    assert _streamable_visible_prefix("   Normal prose") == "Normal prose"


def test_streamable_visible_prefix_holds_back_trainer_image_and_midline_protocol_prefix() -> None:
    img_partial = "See diagram:\n![Flow](trainer-image://abc123"
    assert "trainer-image://" not in _streamable_visible_prefix(img_partial)

    img_complete = "See diagram:\n![Flow](trainer-image://abc123)"
    assert "trainer-image://" not in _streamable_visible_prefix(img_complete)

    midline_proto = "Answer ready <think"
    visible = _streamable_visible_prefix(midline_proto)
    assert visible == "Answer ready"
    assert "<think" not in visible


def test_preserve_streamed_reply_prefix_allows_resolved_image_and_recovers_holdback_tail() -> None:
    streamed_with_placeholder = "Diagram:\n![Chart](trainer-image://img-1)\nDone."
    resolved_final = "Diagram:\n![Chart](data:image/png;base64,AAAA)\nDone."
    assert (
        preserve_streamed_reply_prefix(streamed_with_placeholder, resolved_final)
        == resolved_final
    )

    streamed_prefix = "Intro\n```python\nx = 1\n```\nFinal"
    full_source = "Intro\n```python\nx = 1\n```\nFinal sentence."
    reformatted_candidate = "Intro\n\n```python\nx = 1\n```\n\nFinal sentence."
    kept = preserve_streamed_reply_prefix(
        streamed_prefix,
        reformatted_candidate,
        raw_full_content=full_source,
    )
    assert kept == full_source
    assert kept.endswith("Final sentence.")


def test_is_cancelled_tool_result_event_and_pending_delta_flush() -> None:
    assert _is_cancelled_tool_result_event(
        {"type": "tool_result", "id": "t1", "result": {"cancelled": True, "skipped": True}},
    )
    assert _is_cancelled_tool_result_event({"type": "tool_result", "id": "t2", "cancelled": True})
    assert not _is_cancelled_tool_result_event(
        {"type": "tool_result", "id": "t3", "result": {"ok": True}},
    )

    st = StreamExecutionState(stream_started_at=0.0)
    st.pending_streamed_reply_content = "Safe buffered chunk"
    frame = _flush_pending_stream_delta(st)
    assert frame is not None
    assert json.loads(frame.removeprefix("data: ").strip()) == {"chunk": "Safe buffered chunk"}
    assert st.streamed_reply_content == "Safe buffered chunk"
    assert st.pending_streamed_reply_content == ""


def test_sum_step_reasoning_ms_excludes_intervening_tool_wait_time() -> None:
    st = StreamExecutionState(stream_started_at=0.0)
    st.reasoning_started_at = 10.0
    st.reasoning_ended_at = 25.5
    st.reasoning_step_started_at = {0: 10.0, 1: 25.2}
    st.reasoning_step_ended_at = {0: 10.15, 1: 25.5}
    total_ms = _sum_step_reasoning_ms(st)
    assert total_ms is not None
    assert 440 <= total_ms <= 460


@pytest.mark.asyncio
async def test_agentic_consumer_emits_cancelled_tool_result_before_aborting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import app.api.routes.core_streaming_consumers as consumers_mod

    monkeypatch.setattr(
        consumers_mod,
        "with_runtime_coach_context",
        lambda _rt, ctx, **_kw: dict(ctx),
    )

    cancelled = False

    async def stream_cancelled() -> bool:
        return cancelled

    async def fake_agentic_stream(*_args: Any, **_kwargs: Any) -> Any:
        nonlocal cancelled
        yield {"type": "text", "delta": "Checking workspace...", "safe_to_stream": True}
        yield {
            "type": "tool_call",
            "id": "call-1",
            "name": "library_exec",
            "arguments": {},
            "step": 0,
        }
        cancelled = True
        yield {
            "type": "tool_result",
            "id": "call-1",
            "name": "library_exec",
            "ok": False,
            "result": {"ok": False, "cancelled": True, "skipped": True},
            "step": 0,
        }
        yield {"type": "text", "delta": "Should never appear", "safe_to_stream": True}

    coaching_service: Any = SimpleNamespace(
        _config=None,
        coaching_reply_agentic_stream=fake_agentic_stream,
    )
    core: Any = SimpleNamespace(
        domain=SimpleNamespace(
            stream_cancellation_events={},
            stream_cancellation_requested=lambda *_a, **_kw: True,
            stream_snapshot_fields=SimpleNamespace(get=lambda: "full"),
        ),
        record_stream_runtime_error=lambda *a, **kw: None,
    )
    runtime: Any = SimpleNamespace()
    profile: Any = SimpleNamespace()
    request: Any = SimpleNamespace(
        message="run check",
        current_file=None,
        response_language="en-US",
        answer_mode="balanced",
        active_view="coach",
    )
    session_state: Any = SimpleNamespace(
        session_id="sess-1",
        snapshot=SimpleNamespace(messages=[]),
    )
    st = StreamExecutionState(stream_started_at=0.0)
    frames: list[str] = []
    async for frame in _consume_agentic_coach_events(
        runtime,
        core,
        st,
        coaching_service=coaching_service,
        profile=profile,
        request=request,
        workspace_id="ws-1",
        state=session_state,
        coach_context={},
        attachments_payload=[],
        stream_id="s-cancel-1",
        request_id="req-1",
        stream_cancelled=stream_cancelled,
        publish_fn=lambda *_a, **_kw: {},
    ):
        frames.append(frame)

    assert st.aborted is True
    assert any("event: tool_result" in f and '"cancelled": true' in f for f in frames)
    assert not any("Should never appear" in f for f in frames)
    assert st.streamed_reply_content == "Checking workspace..."
