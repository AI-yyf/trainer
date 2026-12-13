"""OpenAI-family lane backed by ``pydantic-ai`` — the Strangler step over the hand-written lane.

Wire parity is the contract: the request this lane sends has to be the request the
hand-written lane sent, or switching a provider over changes behaviour instead of
implementation. Three defaults break that, so all three are pinned:

* ``pydantic-ai`` emits ``max_completion_tokens``; the legacy lane sent ``max_tokens``.
* It injects ``strict``/``additionalProperties`` into every tool schema unless the
  definition opts out, so every definition here is built with ``strict=False``.
* It re-sends a ``ThinkingPart`` as ``<think>`` tags; the legacy lane round-tripped
  reasoning through the ``reasoning_content`` field.

The first two are handled by the definitions below, the third by
``LEGACY_CHAT_WIRE_PROFILE`` in :mod:`app.platform.llm_client`.

This module only owns the wire. Whether a turn uses it at all, and what happens
when it cannot, belongs to :mod:`app.llm.provider.pydantic_ai_dispatch`.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any, cast

import httpx
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    SystemPromptPart,
    TextPart,
    ThinkingPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.settings import ModelSettings
from pydantic_ai.tools import ToolDefinition

from ...platform.llm_client import LegacyWireChatModel, build_provider_model, run_with_retry
from ..agent_binding_codecs import (
    _ensure_json_arguments,
    _finalize_parsed_response,
    _normalize_openai_chat_tool,
)
from ..provider_protocols import _finish_reason_is_truncated
from .text import _visible_model_text, extract_dsml_tool_calls

EMPTY_PARAMETERS: dict[str, Any] = {"type": "object", "properties": {}}


class UnsupportedLaneContent(ValueError):
    """Raised when a turn has to stay on the legacy lane."""


def _content_text(value: object) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise UnsupportedLaneContent("non-text message content")
    return value


def wire_messages_to_model_messages(messages: Sequence[Mapping[str, Any]]) -> list[ModelMessage]:
    """Convert OpenAI chat wire messages into ``pydantic-ai`` messages.

    Roles outside the text-only chat shape (multimodal content arrays, unknown
    roles, tool results without a resolvable tool name) raise
    ``UnsupportedLaneContent`` so the caller can fall back to the legacy lane.
    """
    converted: list[ModelMessage] = []
    tool_names: dict[str, str] = {}
    for item in messages:
        role = str(item.get("role") or "").strip().lower()
        content = item.get("content")
        if role == "system":
            converted.append(ModelRequest(parts=[SystemPromptPart(content=_content_text(content))]))
        elif role == "user":
            converted.append(ModelRequest(parts=[UserPromptPart(content=_content_text(content))]))
        elif role == "assistant":
            parts: list[Any] = []
            reasoning = item.get("reasoning_content")
            if isinstance(reasoning, str) and reasoning:
                parts.append(ThinkingPart(content=reasoning))
            # The legacy lane always sends an assistant ``content`` key, even when
            # it is empty; a part-less ModelResponse would be dropped from the wire.
            parts.append(TextPart(content=_content_text(content)))
            for call in item.get("tool_calls") or []:
                if not isinstance(call, Mapping):
                    continue
                function = call.get("function")
                function = function if isinstance(function, Mapping) else {}
                name = str(function.get("name") or "")
                call_id = str(call.get("id") or "")
                if not name:
                    continue
                tool_names[call_id] = name
                parts.append(
                    ToolCallPart(
                        tool_name=name,
                        args=str(function.get("arguments") or "{}"),
                        tool_call_id=call_id,
                    )
                )
            converted.append(ModelResponse(parts=parts))
        elif role == "tool":
            call_id = str(item.get("tool_call_id") or "")
            name = str(item.get("name") or tool_names.get(call_id) or "")
            if not name:
                raise UnsupportedLaneContent("tool result without a resolvable tool name")
            converted.append(
                ModelRequest(
                    parts=[
                        ToolReturnPart(
                            tool_name=name,
                            content=_content_text(content),
                            tool_call_id=call_id,
                        )
                    ]
                )
            )
        else:
            raise UnsupportedLaneContent(f"unsupported wire role {role!r}")
    return converted


def wire_tools_to_definitions(tools: Sequence[Mapping[str, Any]] | None) -> list[ToolDefinition]:
    """Convert OpenAI function tool payloads into ``pydantic-ai`` tool definitions.

    ``strict=False`` keeps the emitted wire payload identical to the legacy lane:
    no ``strict`` flag and no injected ``additionalProperties``.
    """
    definitions: list[ToolDefinition] = []
    for tool in tools or []:
        normalized = _normalize_openai_chat_tool(tool)
        if normalized is None:
            continue
        function = normalized.get("function")
        if not isinstance(function, Mapping):
            continue
        name = str(function.get("name") or "")
        if not name:
            continue
        parameters = function.get("parameters")
        definitions.append(
            ToolDefinition(
                name=name,
                description=str(function.get("description") or "") or None,
                parameters_json_schema=parameters if isinstance(parameters, dict) else dict(EMPTY_PARAMETERS),
                strict=False,
            )
        )
    return definitions


def _synthetic_usage(usage: Any) -> dict[str, Any]:
    """Shape ``pydantic-ai`` usage like an OpenAI response so the shared normalizer reads it.

    ``pydantic-ai`` defaults every counter to ``0``, which cannot be told apart
    from a provider that genuinely reported zero. The legacy lane reports ``None``
    (unknown) whenever the wire omits the details object, so a zero is left out
    here too: reporting "0 cached tokens" is a claim the wire never made.
    """
    details = getattr(usage, "details", None) or {}
    input_tokens = int(getattr(usage, "input_tokens", 0) or 0)
    output_tokens = int(getattr(usage, "output_tokens", 0) or 0)
    cached_tokens = int(getattr(usage, "cache_read_tokens", 0) or 0)
    reasoning_tokens = int(details.get("reasoning_tokens", 0) or 0)
    payload: dict[str, Any] = {
        "prompt_tokens": input_tokens,
        "completion_tokens": output_tokens,
        "total_tokens": input_tokens + output_tokens,
    }
    if cached_tokens:
        payload["prompt_tokens_details"] = {"cached_tokens": cached_tokens}
    if reasoning_tokens:
        payload["completion_tokens_details"] = {"reasoning_tokens": reasoning_tokens}
    return {"usage": payload}


def _stop_reason(response: ModelResponse, *, has_tool_calls: bool) -> str:
    details = getattr(response, "provider_details", None) or {}
    raw = response.finish_reason or details.get("finish_reason")
    if has_tool_calls:
        return "tool_calls"
    if _finish_reason_is_truncated(raw):
        return "length"
    return "stop" if raw in (None, "stop") else str(raw)


def model_response_to_parsed(response: ModelResponse, *, allow_tool_calls: bool) -> dict[str, Any]:
    """Map a ``pydantic-ai`` response onto the legacy parsed-result contract.

    ``provider_reasoning`` is not decoration: the agent loop stores it on the
    canonical turn and the next request reads ``openai_reasoning_content`` back
    out of it, so dropping it would silently lose reasoning on every later turn.
    """
    text_parts: list[str] = []
    reasoning_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    for part in response.parts:
        if isinstance(part, TextPart):
            text_parts.append(part.content)
        elif isinstance(part, ThinkingPart):
            reasoning_parts.append(part.content)
        elif isinstance(part, ToolCallPart):
            tool_calls.append(
                {
                    "id": part.tool_call_id,
                    "name": part.tool_name,
                    "arguments": _ensure_json_arguments(part.args_as_dict()),
                }
            )
    raw_text = "".join(text_parts)
    if not tool_calls:
        tool_calls = extract_dsml_tool_calls(raw_text)
    content = _visible_model_text(raw_text)
    if not allow_tool_calls:
        tool_calls = []
    raw_reasoning = "".join(reasoning_parts)
    return _finalize_parsed_response(
        content,
        tool_calls,
        usage_source=_synthetic_usage(response.usage),
        provider_reasoning={"openai_reasoning_content": raw_reasoning} if raw_reasoning else None,
        stop_reason=_stop_reason(response, has_tool_calls=bool(tool_calls)),
        reasoning_text=_visible_model_text(raw_reasoning) or None,
    )


async def call_openai_lane(
    *,
    protocol: str,
    model_name: str,
    base_url: str | None,
    api_key: str | None,
    http_client: httpx.AsyncClient | None,
    messages: Sequence[Mapping[str, Any]],
    tools: Sequence[Mapping[str, Any]] | None,
    temperature: float | None,
    max_tokens: int | None,
    extra_headers: Mapping[str, str] | None = None,
    extra_body: Mapping[str, Any] | None = None,
    attempts: int = 3,
) -> tuple[Any, dict[str, Any]]:
    """Run one non-streaming OpenAI-family turn through ``pydantic-ai``.

    Returns ``(provider_payload, parsed)``. ``provider_payload`` is the upstream
    body the legacy lane would have validated, and ``None`` when the model
    short-circuited without exposing one — the caller then has to stay on the
    legacy lane rather than treat the parse as a validated reply.
    """
    model = build_provider_model(
        protocol=protocol,
        model=model_name,
        base_url=base_url,
        api_key=api_key,
        http_client=http_client,
        legacy_wire=True,
    )
    settings: dict[str, Any] = {}
    if temperature is not None:
        settings["temperature"] = temperature
    if max_tokens is not None:
        settings["max_tokens"] = max_tokens
    if extra_headers:
        settings["extra_headers"] = dict(extra_headers)
    if extra_body:
        settings["extra_body"] = dict(extra_body)
    parameters = ModelRequestParameters(function_tools=wire_tools_to_definitions(tools))
    converted = wire_messages_to_model_messages(messages)

    async def _request() -> ModelResponse:
        # Only keys the caller set are present, so the dict is a valid ModelSettings
        # subset; ``cast`` keeps that explicit without widening the public signature.
        return await model.request(converted, cast(ModelSettings, settings), parameters)

    response = await run_with_retry(_request, attempts=attempts)
    raw = model.raw_response if isinstance(model, LegacyWireChatModel) else None
    return raw, model_response_to_parsed(response, allow_tool_calls=bool(tools))
