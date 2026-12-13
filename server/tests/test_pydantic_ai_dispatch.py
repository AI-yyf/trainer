"""Opt-in switch, fallback rules and shared validation for the ``pydantic-ai`` chat lane."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

import httpx
import pytest

from app.llm.agent_binding_codecs import _format_openai_messages, _openai_tool_payload
from app.llm.provider import pydantic_ai_dispatch as dispatch
from app.llm.provider.errors import ProviderRuntimeResponseError
from app.llm.provider.runtime_shared import _require_provider_runtime_response

CANONICAL_HISTORY: list[dict[str, Any]] = [
    {"role": "control", "content": "你是教练。"},
    {"role": "user", "content": "读一下 a.md"},
    {"role": "assistant", "content": "好的"},
    {"role": "user", "content": "继续"},
]
TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "library_read",
            "description": "读取库文件",
            "parameters": {"type": "object", "properties": {"path": {"type": "string"}}},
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
TRUNCATED_COMPLETION: dict[str, Any] = {
    **COMPLETION,
    "choices": [
        {"index": 0, "message": {"role": "assistant", "content": "半句"}, "finish_reason": "length"}
    ],
}
TOOL_ONLY_COMPLETION: dict[str, Any] = {
    **COMPLETION,
    "choices": [
        {
            "index": 0,
            "message": {"role": "assistant", "content": None, "tool_calls": COMPLETION["choices"][0]["message"]["tool_calls"]},
            "finish_reason": "tool_calls",
        }
    ],
}

SENT_BODIES: list[dict[str, Any]] = []


def _handler(request: httpx.Request) -> httpx.Response:
    SENT_BODIES.append(json.loads(request.content.decode() or "{}"))
    return httpx.Response(200, json=COMPLETION)


def _replying(payload: dict[str, Any]) -> Callable[[httpx.Request], httpx.Response]:
    return lambda _request: httpx.Response(200, json=payload)


def _legacy_body() -> dict[str, Any]:
    return {
        "model": "gpt-4.1-mini",
        "messages": _format_openai_messages(CANONICAL_HISTORY),
        "temperature": 0.2,
        "max_tokens": 512,
        **_openai_tool_payload(TOOLS),
    }


class _FakeConfig:
    def __init__(self, *, base_url: str, request_defaults: dict[str, Any] | None) -> None:
        self.base_url = base_url
        self.request_defaults = request_defaults


class _FakeService:
    def __init__(self, *, request_defaults: dict[str, Any] | None = None, extra_payload: dict[str, Any] | None = None) -> None:
        self._config = _FakeConfig(base_url="https://api.openai.com/v1", request_defaults=request_defaults)
        self._api_key = "sk-test"
        self._extra_payload = extra_payload or {}

    def _apply_request_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        return {**payload, **self._extra_payload}

    def _resolve_model(self) -> str:
        return "gpt-4.1-mini"

    def _normalized_openai_compatible_base_url(self) -> str:
        return self._config.base_url


class _FakeBinding:
    def __init__(
        self,
        service: _FakeService,
        *,
        requested_protocol: str = "openai_chat_completions",
        sends_attachments: bool = False,
        handler: Callable[[httpx.Request], httpx.Response] = _handler,
    ) -> None:
        self._provider_service = service
        self._requested_protocol = requested_protocol
        self._temperature = 0.2
        self._max_tokens = 512
        self._sends_attachments = sends_attachments
        self._handler = handler

    def attachments_will_be_sent(self) -> bool:
        return self._sends_attachments

    def _async_http_client(self, *, timeout: float = 0.0) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(self._handler))

    def _api_key_for_diagnostics(self) -> str:
        return "sk-test"

    def _validated_result(self, response: object, parsed: dict[str, Any], *, protocol: str | None = None) -> dict[str, Any]:
        """Mirrors ``ProviderAgentBinding._validated_result``: the shared normalizer owns ``content``."""
        normalized = dict(parsed)
        normalized["content"] = _require_provider_runtime_response(
            protocol or self._requested_protocol,
            response,
            api_key=self._api_key_for_diagnostics(),
            allow_tool_calls=True,
        )
        return normalized


def _binding(*, handler: Callable[[httpx.Request], httpx.Response] = _handler, **service_kwargs: Any) -> _FakeBinding:
    return _FakeBinding(_FakeService(**service_kwargs), handler=handler)


# -- opt-in switch ----------------------------------------------------------


def test_lane_is_off_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(dispatch.PYDANTIC_AI_LANE_ENV, raising=False)

    assert not dispatch.lane_enabled(_FakeService(), requested_protocol="openai_chat_completions")


@pytest.mark.parametrize("key", dispatch.PYDANTIC_AI_LANE_DEFAULT_KEYS)
def test_request_defaults_turn_the_lane_on_for_one_provider(key: str) -> None:
    enabled = _FakeService(request_defaults={key: True})
    disabled = _FakeService(request_defaults={key: False})

    assert dispatch.lane_enabled(enabled, requested_protocol="openai_chat_completions")
    assert not dispatch.lane_enabled(disabled, requested_protocol="openai_chat_completions")


def test_request_defaults_override_the_environment_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")
    service = _FakeService(request_defaults={"pydanticAiLane": False})

    assert not dispatch.lane_enabled(service, requested_protocol="openai_chat_completions")


def test_environment_switch_turns_the_lane_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "on")

    assert dispatch.lane_enabled(_FakeService(), requested_protocol="openai_chat_completions")


@pytest.mark.parametrize(
    "protocol",
    ["openai_chat_completions_compatible", "openai_responses", "anthropic_messages", ""],
)
def test_lane_stays_off_for_protocols_it_was_not_verified_against(
    protocol: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")

    assert not dispatch.lane_enabled(_FakeService(), requested_protocol=protocol)


# -- binding hook -----------------------------------------------------------


async def test_attempt_chat_lane_leaves_the_turn_to_the_legacy_lane_when_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv(dispatch.PYDANTIC_AI_LANE_ENV, raising=False)

    assert await dispatch.attempt_chat_lane(_binding(), formatted=[], tools=TOOLS) is None


async def test_attempt_chat_lane_leaves_multimodal_turns_to_the_legacy_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")
    binding = _FakeBinding(_FakeService(), sends_attachments=True)

    assert await dispatch.attempt_chat_lane(binding, formatted=[], tools=TOOLS) is None


async def test_attempt_chat_lane_leaves_turns_with_parameters_it_cannot_reproduce(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")
    binding = _FakeBinding(_FakeService(extra_payload={"reasoning_effort": "high"}))

    assert await dispatch.attempt_chat_lane(binding, formatted=[], tools=TOOLS) is None


async def test_attempt_chat_lane_returns_the_validated_turn(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")
    SENT_BODIES.clear()
    formatted = _format_openai_messages(CANONICAL_HISTORY)

    parsed = await dispatch.attempt_chat_lane(_binding(), formatted=formatted, tools=TOOLS)

    assert parsed is not None
    assert parsed["content"] == "我先读一下文件。"
    assert SENT_BODIES[-1] == {**_legacy_body(), "stream": False}


async def test_attempt_chat_lane_rejects_a_truncated_reply_the_legacy_lane_rejects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")
    binding = _binding(handler=_replying(TRUNCATED_COMPLETION))

    # No tool was offered, so the legacy lane owns no recovery path here and
    # raises; the lane has to fail the same way instead of returning "半句".
    with pytest.raises(ProviderRuntimeResponseError):
        await dispatch.attempt_chat_lane(binding, formatted=[], tools=None)


async def test_attempt_chat_lane_keeps_the_legacy_empty_content_for_a_tool_only_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")
    binding = _binding(handler=_replying(TOOL_ONLY_COMPLETION))

    parsed = await dispatch.attempt_chat_lane(binding, formatted=[], tools=TOOLS)

    assert parsed is not None
    assert parsed["content"] == ""
    assert parsed["tool_calls"][0]["name"] == "library_read"


async def test_attempt_chat_lane_leaves_a_turn_without_a_provider_payload_to_the_legacy_lane(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")

    async def _no_payload(**kwargs: Any) -> tuple[None, dict[str, Any]]:
        return None, {"content": "看起来正常", "tool_calls": []}

    monkeypatch.setattr(dispatch, "call_openai_lane", _no_payload)

    assert await dispatch.attempt_chat_lane(_binding(), formatted=[], tools=TOOLS) is None


async def test_attempt_chat_lane_falls_back_when_the_legacy_lane_owns_the_recovery(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")

    async def _empty(**kwargs: Any) -> tuple[object, dict[str, Any]]:
        return object(), {"content": "", "tool_calls": []}

    async def _truncated(**kwargs: Any) -> tuple[object, dict[str, Any]]:
        return object(), {"content": "half", "tool_calls": [], "stop_reason": "length"}

    monkeypatch.setattr(dispatch, "call_openai_lane", _empty)
    assert await dispatch.attempt_chat_lane(_binding(), formatted=[], tools=TOOLS) is None

    monkeypatch.setattr(dispatch, "call_openai_lane", _truncated)
    assert await dispatch.attempt_chat_lane(_binding(), formatted=[], tools=TOOLS) is None


async def test_attempt_chat_lane_falls_back_on_a_rejected_parameter(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")

    async def _rejected(**kwargs: Any) -> tuple[object, dict[str, Any]]:
        raise httpx.HTTPStatusError(
            "unsupported parameter",
            request=httpx.Request("POST", "https://api.openai.com/v1/chat/completions"),
            response=httpx.Response(400, request=httpx.Request("POST", "https://api.openai.com/v1")),
        )

    monkeypatch.setattr(dispatch, "call_openai_lane", _rejected)

    assert await dispatch.attempt_chat_lane(_binding(), formatted=[], tools=TOOLS) is None


async def test_attempt_chat_lane_never_resends_a_transport_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(dispatch.PYDANTIC_AI_LANE_ENV, "1")

    async def _timeout(**kwargs: Any) -> tuple[object, dict[str, Any]]:
        raise httpx.ReadTimeout("slow")

    monkeypatch.setattr(dispatch, "call_openai_lane", _timeout)

    with pytest.raises(httpx.ReadTimeout):
        await dispatch.attempt_chat_lane(_binding(), formatted=[], tools=TOOLS)
