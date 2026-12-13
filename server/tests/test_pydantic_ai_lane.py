"""Wire- and contract-parity tests for the opt-in ``pydantic-ai`` chat lane."""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from app.llm.agent_binding_codecs import (
    _format_openai_messages,
    _openai_tool_payload,
    _parse_openai_chat_response,
)
from app.llm.provider import pydantic_ai_lane as lane

CANONICAL_HISTORY: list[dict[str, Any]] = [
    {"role": "control", "content": "你是教练。"},
    {"role": "system", "content": "补充约束。"},
    {"role": "user", "content": "读一下 a.md"},
    {
        "role": "assistant",
        "content": "好的",
        "tool_calls": [
            {
                "id": "call_0",
                "type": "function",
                "function": {"name": "library_read", "arguments": '{"path": "a.md"}'},
            }
        ],
        "_provider_reasoning": {"openai_reasoning_content": "先想一下"},
    },
    {"role": "tool", "tool_call_id": "call_0", "content": "文件内容"},
    {"role": "assistant", "content": ""},
    {"role": "user", "content": "继续"},
]
TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "library_read",
            "description": "读取库文件",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
        },
    }
]
COMPLETION: dict[str, Any] = {
    "id": "chatcmpl-test",
    "object": "chat.completion",
    "created": 0,
    "model": "gpt-4.1-mini",
    "choices": [
        {
            "index": 0,
            "message": {
                "role": "assistant",
                "content": "我先读一下文件。",
                "reasoning_content": "先想一下",
                "tool_calls": [
                    {
                        "id": "call_1",
                        "type": "function",
                        "function": {"name": "library_read", "arguments": '{"path": "a.md"}'},
                    }
                ],
            },
            "finish_reason": "tool_calls",
        }
    ],
    "usage": {"prompt_tokens": 11, "completion_tokens": 7, "total_tokens": 18},
}

SENT_BODIES: list[dict[str, Any]] = []


def _handler(request: httpx.Request) -> httpx.Response:
    SENT_BODIES.append(json.loads(request.content.decode() or "{}"))
    return httpx.Response(200, json=COMPLETION)


def _legacy_body() -> dict[str, Any]:
    return {
        "model": "gpt-4.1-mini",
        "messages": _format_openai_messages(CANONICAL_HISTORY),
        "temperature": 0.2,
        "max_tokens": 512,
        **_openai_tool_payload(TOOLS),
    }


async def _run_lane(**overrides: Any) -> tuple[Any, dict[str, Any]]:
    SENT_BODIES.clear()
    client = httpx.AsyncClient(transport=httpx.MockTransport(_handler))
    arguments: dict[str, Any] = {
        "protocol": "openai_chat_completions",
        "model_name": "gpt-4.1-mini",
        "base_url": "https://api.openai.com/v1",
        "api_key": "sk-test",
        "http_client": client,
        "messages": _format_openai_messages(CANONICAL_HISTORY),
        "tools": TOOLS,
        "temperature": 0.2,
        "max_tokens": 512,
    }
    try:
        return await lane.call_openai_lane(**{**arguments, **overrides})
    finally:
        await client.aclose()


# -- wire parity ------------------------------------------------------------


async def test_call_openai_lane_sends_the_request_the_legacy_lane_sent() -> None:
    await _run_lane()

    assert SENT_BODIES[-1] == {**_legacy_body(), "stream": False}


async def test_call_openai_lane_never_sends_a_strict_tool_definition() -> None:
    await _run_lane()

    body = SENT_BODIES[-1]
    assert body["tools"] == _openai_tool_payload(TOOLS)["tools"]
    assert "strict" not in json.dumps(body["tools"])
    assert "additionalProperties" not in json.dumps(body["tools"])


async def test_call_openai_lane_round_trips_reasoning_through_reasoning_content() -> None:
    await _run_lane()

    assistant = next(m for m in SENT_BODIES[-1]["messages"] if m["role"] == "assistant" and m.get("tool_calls"))
    assert assistant["reasoning_content"] == "先想一下"
    assert "<think>" not in json.dumps(SENT_BODIES[-1]["messages"])


async def test_call_openai_lane_keeps_an_empty_assistant_turn_on_the_wire() -> None:
    await _run_lane()

    assert {"role": "assistant", "content": ""} in SENT_BODIES[-1]["messages"]


# -- result contract --------------------------------------------------------


async def test_call_openai_lane_returns_the_legacy_parsed_contract() -> None:
    _raw, parsed = await _run_lane()

    assert parsed == _parse_openai_chat_response(COMPLETION)


async def test_call_openai_lane_returns_the_provider_payload_it_parsed() -> None:
    raw, _parsed = await _run_lane()

    # The shared response normalizer has to see the upstream body, not the lane's
    # own reading of it, or a truncated or mismatched reply becomes a usable turn.
    assert raw is not None
    assert raw.choices[0].message.content == "我先读一下文件。"
    assert raw.choices[0].finish_reason == "tool_calls"


async def test_call_openai_lane_drops_tool_calls_when_no_tool_was_offered() -> None:
    _raw, parsed = await _run_lane(tools=None)

    assert parsed["tool_calls"] == []


async def test_call_openai_lane_reports_cache_and_reasoning_tokens_the_provider_sent() -> None:
    reported = {
        **COMPLETION,
        "usage": {
            "prompt_tokens": 11,
            "completion_tokens": 7,
            "total_tokens": 18,
            "prompt_tokens_details": {"cached_tokens": 6},
            "completion_tokens_details": {"reasoning_tokens": 4},
        },
    }
    client = httpx.AsyncClient(transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=reported)))
    try:
        _raw, parsed = await lane.call_openai_lane(
            protocol="openai_chat_completions",
            model_name="gpt-4.1-mini",
            base_url="https://api.openai.com/v1",
            api_key="sk-test",
            http_client=client,
            messages=[{"role": "user", "content": "继续"}],
            tools=None,
            temperature=0.2,
            max_tokens=512,
        )
    finally:
        await client.aclose()

    assert parsed["usage"]["cache_read_tokens"] == 6
    assert parsed["usage"]["reasoning_tokens"] == 4


def test_wire_messages_reject_turns_the_lane_cannot_reproduce() -> None:
    for bad in (
        [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:,"}}]}],
        [{"role": "function", "content": "x"}],
        [{"role": "tool", "tool_call_id": "orphan", "content": "x"}],
    ):
        with pytest.raises(lane.UnsupportedLaneContent):
            lane.wire_messages_to_model_messages(bad)


def test_wire_tools_drop_definitions_without_a_name() -> None:
    assert lane.wire_tools_to_definitions([{"type": "function", "function": {}}]) == []
    assert lane.wire_tools_to_definitions(None) == []
