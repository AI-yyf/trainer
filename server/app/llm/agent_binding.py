"""Bind :class:`~app.llm.provider_service.ProviderService` to
:class:`~app.llm.agent_loop.CoachAgentLoop`.

Translates Trainer's canonical OpenAI-format history into each provider protocol's
native request (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages,
and Gemini GenerateContent) and normalizes responses + SSE streams back into
canonical agent-loop events.
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from inspect import isawaitable
from typing import Any, cast
from urllib.parse import quote, urlsplit

import httpx as httpx

from .agent_loop import AgentProvider, CoachAgentLoop
from .harness import extract_provider_usage
from .provider.capability import _allows_keyless_local_provider, _is_loopback_provider_url
from .provider.context_budget import DEFAULT_COACHING_MAX_OUTPUT_TOKENS, known_output_token_limit
from .provider.errors import ContextBudgetExhaustedError
from .provider.streaming import (
    STREAM_IDLE_TIMEOUT_SECONDS,
    _iterate_provider_stream_with_cancellation,
    extract_non_sse_json_stream_payload,
)
from .provider.text import ReasoningBlockFilter
from .provider.thinking import (
    apply_reasoning_effort_to_payload,
    clamp_anthropic_thinking_budget,
    clamp_wire_thinking_budget,
)
from .provider_protocols import (
    _finish_reason_is_truncated,
    assess_provider_error,
    safe_provider_diagnostic,
)
from .provider_service import (
    ProviderRuntimeResponseError,
    _looks_like_provider_html_shell,
    _malformed_provider_html_shell_detail,
    _require_provider_runtime_response,
    _visible_model_text,
)
from .vision_challenge import openai_responses_input_image_parts

logger = logging.getLogger("trainer.llm.agent_binding")

ANTHROPIC_API_VERSION = "2023-06-01"
ANTHROPIC_DEFAULT_MAX_TOKENS = 1024
TRANSPORT_TIMEOUT_MARGIN_SECONDS = 5.0
# The agent loop owns cancellation; native transport timeouts must not preempt it.
DEFAULT_REQUEST_TIMEOUT_SECONDS = CoachAgentLoop.MAX_STEP_TIMEOUT_SECONDS + TRANSPORT_TIMEOUT_MARGIN_SECONDS
ANTHROPIC_VISIBLE_REPLY_RETRY_ATTEMPTS = 2
ANTHROPIC_VISIBLE_REPLY_RETRY_HINT = (
    "Return at least one visible coaching sentence outside any <think>...</think> block. "
    "Do not leave the visible reply empty."
)
ANTHROPIC_PROTOCOL_MISMATCH_STATUS_CODES = frozenset({404, 405, 415, 422})
ANTHROPIC_AUTH_HEADER_MARKERS = (
    "authorization", "authorization header", "bearer", "bearer token",
    "bearer authentication", "x-api-key", "authentication scheme", "anthropic-version", "anthropic version",
)
ANTHROPIC_AUTH_MISMATCH_MARKERS = ("expected", "missing", "must use", "required", "requires", "use bearer", "unsupported")
OPENAI_VISIBLE_REPLY_RETRY_ATTEMPTS = 2
#: Ceiling for recovering truncated reasoning or tool arguments in one retry.
OPENAI_TRUNCATED_OUTPUT_RETRY_MAX_TOKENS = 32768
OPENAI_VISIBLE_REPLY_RETRY_HINT = (
    "Return at least one visible user-facing coaching sentence outside any <think>...</think> block. "
    "Do not leave the visible reply empty."
)


# ---------------------------------------------------------------------------
# Shared stream, field & attachment helpers
# ---------------------------------------------------------------------------


async def _iterate_and_close_provider_stream(
    stream: Any,
    *,
    finish_seen: Callable[[], bool] | None = None,
) -> AsyncIterator[Any]:
    """Consume a provider stream with post-finish drain bounds and release its HTTP response."""
    try:
        async for chunk in _iterate_provider_stream_with_cancellation(
            stream,
            None,
            idle_timeout=STREAM_IDLE_TIMEOUT_SECONDS,
            finish_seen=finish_seen,
        ):
            yield chunk
    finally:
        close = getattr(stream, "aclose", None) or getattr(stream, "close", None)
        if close is not None:
            result = close()
            if isawaitable(result):
                await result


async def _iter_sse_json_events(
    response: httpx.Response,
    *,
    finish_seen: Callable[[], bool],
) -> AsyncIterator[dict[str, Any]]:
    """Yield decoded JSON objects from an SSE HTTP response stream."""
    async for raw_line in _iterate_provider_stream_with_cancellation(
        response.aiter_lines(),
        None,
        idle_timeout=STREAM_IDLE_TIMEOUT_SECONDS,
        finish_seen=finish_seen,
    ):
        if not raw_line or not raw_line.startswith("data:"):
            continue
        data_text = raw_line[5:].strip()
        if not data_text or data_text == "[DONE]":
            continue
        try:
            event = json.loads(data_text)
        except json.JSONDecodeError:
            continue
        if isinstance(event, dict):
            yield event


class _StreamWhitespaceTrimmer:
    """Strip leading whitespace only prior to the first visible streamed token."""

    __slots__ = ("emitted_visible",)

    def __init__(self) -> None:
        self.emitted_visible = False

    def push(self, text: str) -> str:
        if self.emitted_visible:
            return text
        trimmed = text.lstrip()
        if not trimmed:
            return ""
        self.emitted_visible = True
        return trimmed


def _get_field(value: Any, name: str, default: Any = None) -> Any:
    if isinstance(value, dict):
        return value.get(name, default)
    return getattr(value, name, default)


def _last_index_with_role(messages: list[dict[str, Any]], role: str) -> int:
    for index in range(len(messages) - 1, -1, -1):
        if str(messages[index].get("role") or "") == role:
            return index
    return -1


def _call_name_and_args(call: Any) -> tuple[Any, Any]:
    fn = call.get("function") if isinstance(call, dict) else None
    if isinstance(fn, dict):
        return fn.get("name"), fn.get("arguments")
    if isinstance(call, dict):
        return call.get("name"), call.get("arguments")
    return getattr(call, "name", None), getattr(call, "arguments", None)


def _iter_image_attachments(
    attachments: list[dict[str, Any]] | None,
) -> list[tuple[str, str]]:
    """Extract normalized ``(mime_type, data_base64)`` tuples from image attachments."""
    items: list[tuple[str, str]] = []
    for item in attachments or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("kind") or "image").strip().lower() != "image":
            continue
        data_base64 = str(item.get("data_base64") or "").strip()
        if not data_base64:
            continue
        mime_type = str(item.get("mime_type") or "image/png").strip() or "image/png"
        items.append((mime_type, data_base64))
    return items


def _usage_payload(raw: Any) -> dict[str, Any] | None:
    """Extract canonical provider token/cost usage for agent loop accounting."""
    usage = extract_provider_usage(raw)
    if usage is None:
        return None
    return {
        "input_tokens": usage.estimated_input_tokens,
        "output_tokens": usage.output_tokens,
        "reasoning_tokens": usage.reasoning_tokens,
        "cache_read_tokens": usage.cache_read_tokens,
        "cache_write_tokens": usage.cache_write_tokens,
        "total_tokens": usage.total_tokens,
        "total_cost": usage.total_cost,
    }


def _ensure_json_arguments(arguments: Any) -> str:
    if arguments is None:
        return "{}"
    if isinstance(arguments, str):
        return arguments.strip() or "{}"
    try:
        return json.dumps(arguments, ensure_ascii=False)
    except (TypeError, ValueError):
        return json.dumps({"_raw_arguments": str(arguments)}, ensure_ascii=False)


def _coerce_to_dict(arguments: Any) -> dict[str, Any]:
    if arguments is None:
        return {}
    if isinstance(arguments, dict):
        return arguments
    if isinstance(arguments, str):
        text = arguments.strip()
        if not text:
            return {}
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            return {"_raw_arguments": text}
        return parsed if isinstance(parsed, dict) else {"_raw_arguments": parsed}
    return {"_raw_arguments": arguments}


def _url_is_anthropic(base_url: str | None) -> bool:
    return isinstance(base_url, str) and "anthropic.com" in base_url.strip().lower()


def _url_is_google_gemini_native(base_url: str | None) -> bool:
    return isinstance(base_url, str) and "googleapis.com" in base_url.strip().lower()


def _requested_protocol_is_gemini(raw: str | None) -> bool:
    return (raw or "").strip().lower() in {"gemini_generate_content", "gemini", "google"}


def resolve_agent_protocol(raw: str | None, *, base_url: str | None = None) -> str:
    """Map the configured provider protocol/name to one the agent loop knows."""
    value = (raw or "").strip().lower()
    if value in {"openai_responses", "responses"}:
        return "openai_responses"
    if value in {"anthropic_messages", "anthropic", "claude"}:
        return "anthropic_messages"
    if value in {"gemini_generate_content", "gemini", "google"}:
        if isinstance(base_url, str) and base_url.strip() and not _url_is_google_gemini_native(base_url):
            return "openai_chat_completions"
        return "gemini_generate_content"
    return "anthropic_messages" if _url_is_anthropic(base_url) else "openai_chat_completions"


def _anthropic_response_indicates_protocol_mismatch(status_code: int, body: str) -> bool:
    """Return whether a native Messages failure points to a gateway mismatch."""
    if status_code in ANTHROPIC_PROTOCOL_MISMATCH_STATUS_CODES:
        return True
    if status_code not in {401, 403}:
        return False
    normalized_body = " ".join(body.lower().split())
    return any(m in normalized_body for m in ANTHROPIC_AUTH_HEADER_MARKERS) and any(
        m in normalized_body for m in ANTHROPIC_AUTH_MISMATCH_MARKERS
    )


def attachments_supported(protocol: str, capability_vision: bool) -> bool:
    return bool(
        capability_vision
        and protocol in {
            "openai_chat_completions", "openai_chat_completions_compatible",
            "anthropic_messages", "openai_responses", "gemini_generate_content",
        }
    )


def _finalize_parsed_response(
    content: str,
    tool_calls: list[dict[str, Any]],
    *,
    usage_source: Any = None,
    provider_reasoning: dict[str, Any] | None = None,
    stop_reason: str | None = None,
) -> dict[str, Any]:
    parsed: dict[str, Any] = {"content": content, "tool_calls": tool_calls}
    if usage_source is not None and (usage_payload := _usage_payload(usage_source)) is not None:
        parsed["usage"] = usage_payload
    if provider_reasoning:
        parsed["provider_reasoning"] = provider_reasoning
    if stop_reason:
        parsed["stop_reason"] = stop_reason
    return parsed


def _format_openai_messages(
    messages: list[dict[str, Any]], *, attachments: list[dict[str, Any]] | None = None, vision_enabled: bool = False,
) -> list[dict[str, Any]]:
    """Translate canonical OpenAI-format history to the OpenAI SDK shape."""
    formatted: list[dict[str, Any]] = []
    last_user_index = _last_index_with_role(messages, "user")
    image_parts = (
        [{"type": "image_url", "image_url": {"url": f"data:{mime};base64,{data}"}} for mime, data in _iter_image_attachments(attachments)]
        if vision_enabled else []
    )
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role == "control":
            formatted.append({"role": "system", "content": str(msg.get("content") or "")})
        elif role == "tool":
            formatted.append({"role": "tool", "tool_call_id": str(msg.get("tool_call_id") or ""), "content": str(msg.get("content") or "")})
        elif role == "assistant" and msg.get("tool_calls"):
            entry: dict[str, Any] = {"role": "assistant", "content": str(msg.get("content") or ""), "tool_calls": list(msg.get("tool_calls") or [])}
            pr = msg.get("_provider_reasoning")
            rc = pr.get("openai_reasoning_content") if isinstance(pr, dict) else msg.get("reasoning_content")
            if isinstance(rc, str) and rc:
                entry["reasoning_content"] = rc
            formatted.append(entry)
        elif role == "user" and image_parts and index == last_user_index:
            text_value = str(msg.get("content") or "")
            parts: list[dict[str, Any]] = [{"type": "text", "text": text_value}] if text_value else []
            formatted.append({"role": "user", "content": [*parts, *image_parts]})
        else:
            formatted.append({"role": role, "content": str(msg.get("content") or "")})
    return formatted


def _normalize_openai_chat_tool(tool: Any) -> dict[str, Any] | None:
    if not isinstance(tool, dict) or str(tool.get("type") or "").strip().lower() not in {"", "function"}:
        return None
    fn = tool.get("function")
    source = fn if isinstance(fn, dict) else tool
    name = str(source.get("name") or tool.get("name") or "").strip()
    if not name:
        return None
    description = source.get("description")
    if not isinstance(description, str) or not description.strip():
        description = tool.get("description")
    parameters = next(
        (c for c in (source.get("parameters"), tool.get("parameters"), tool.get("input_schema")) if isinstance(c, dict)),
        {"type": "object", "properties": {}},
    )
    return {"type": "function", "function": {"name": name, "description": str(description or ""), "parameters": parameters}}


def _openai_tool_payload(tools: list[dict[str, Any]] | None) -> dict[str, Any]:
    if not tools:
        return {}
    normalized = [t for tool in tools if (t := _normalize_openai_chat_tool(tool)) is not None]
    return {"tools": normalized, "tool_choice": "auto"} if normalized else {}


def _extract_openai_tool_calls(message: Any) -> list[dict[str, Any]]:
    raw_calls = _get_field(message, "tool_calls", None)
    if not raw_calls:
        return []
    parsed: list[dict[str, Any]] = []
    for call in raw_calls if isinstance(raw_calls, list) else [raw_calls]:
        target = _get_field(call, "function", None) or call
        if name := _get_field(target, "name", None):
            parsed.append({"id": str(_get_field(call, "id", "") or ""), "name": str(name), "arguments": _get_field(target, "arguments", None)})
    return parsed


def _openai_chat_visible_text(message: Any) -> str:
    content = _get_field(message, "content", None)
    if isinstance(content, str):
        return _visible_model_text(content)
    if isinstance(content, list):
        parts = [
            item if isinstance(item, str) else str((item.get("text") if isinstance(item, dict) else _get_field(item, "text", None)) or "")
            for item in content
        ]
        return _visible_model_text("".join(parts))
    if isinstance(content, dict) and isinstance(text := _get_field(content, "text", None), str):
        return _visible_model_text(text)
    return "" if content is None else _visible_model_text(str(content))


def _parse_openai_chat_response(response: Any) -> dict[str, Any]:
    if isinstance(response, str):
        return {"content": _visible_model_text(response), "tool_calls": []}
    choices = _get_field(response, "choices", None)
    choice = choices[0] if isinstance(choices, list) and choices else choices
    message = (_get_field(choice, "message", None) if choice is not None else None) or choice or response
    tool_calls = _extract_openai_tool_calls(message)
    finish_reason: str | None = None
    if choice is not None:
        raw_finish = _get_field(choice, "finish_reason", None)
        if not isinstance(raw_finish, str):
            raw_finish = _get_field(choice, "finishReason", None)
        if isinstance(raw_finish, str) and raw_finish.strip():
            finish_reason = raw_finish.strip()
    rc = _get_field(message, "reasoning_content", None)
    stop_reason = "length" if _finish_reason_is_truncated(finish_reason) else ("tool_calls" if tool_calls else finish_reason)
    return _finalize_parsed_response(
        _openai_chat_visible_text(message), tool_calls, usage_source=response,
        provider_reasoning={"openai_reasoning_content": rc} if isinstance(rc, str) and rc else None,
        stop_reason=stop_reason,
    )


def _serialize_responses_reasoning_item(item: Any) -> dict[str, Any] | None:
    if isinstance(item, dict):
        return dict(item)
    if callable(model_dump := getattr(item, "model_dump", None)):
        try:
            if isinstance(dumped := model_dump(exclude_none=True), dict):
                return dumped
        except (AttributeError, TypeError, ValueError) as exc:
            logger.debug("Binding item model_dump fallback triggered: %s", exc)
    item_id, summary, encrypted = _get_field(item, "id", None), _get_field(item, "summary", None), _get_field(item, "encrypted_content", None)
    if not any((item_id, summary, encrypted)):
        return None
    record: dict[str, Any] = {"type": "reasoning"}
    if item_id:
        record["id"] = str(item_id)
    if summary is not None:
        record["summary"] = summary
    if encrypted is not None:
        record["encrypted_content"] = encrypted
    return record


def _format_openai_responses_input(
    messages: list[dict[str, Any]], *, attachments: list[dict[str, Any]] | None = None, vision_enabled: bool = False,
) -> tuple[str, list[dict[str, Any]]]:
    instructions: list[str] = []
    input_items: list[dict[str, Any]] = []
    last_user_index = _last_index_with_role(messages, "user")
    image_urls = [f"data:{mime};base64,{data}" for mime, data in _iter_image_attachments(attachments)] if vision_enabled else []
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role == "control":
            if text := str(msg.get("content") or "").strip():
                input_items.append({"role": "developer", "content": text})
        elif role == "system":
            if text := str(msg.get("content") or "").strip():
                instructions.append(text)
        elif role == "tool":
            input_items.append({"type": "function_call_output", "call_id": str(msg.get("tool_call_id") or msg.get("name") or ""), "output": str(msg.get("content") or "")})
        elif role == "assistant" and msg.get("tool_calls"):
            pr = msg.get("_provider_reasoning")
            if isinstance(pr, dict):
                input_items.extend(dict(ri) for ri in pr.get("responses_reasoning_items") or [] if isinstance(ri, dict))
            if text_value := str(msg.get("content") or "").strip():
                input_items.append({"role": "assistant", "content": text_value})
            for call in msg.get("tool_calls") or []:
                name, arguments = _call_name_and_args(call)
                input_items.append({"type": "function_call", "call_id": str(call.get("id") or name or ""), "name": str(name or ""), "arguments": _ensure_json_arguments(arguments)})
        elif role in {"user", "assistant"}:
            text_value = str(msg.get("content") or "")
            if role == "user" and index == last_user_index and image_urls:
                image_item = openai_responses_input_image_parts(prompt=text_value, image_url=image_urls[0])[0]
                image_item["content"].extend({"type": "input_image", "image_url": url} for url in image_urls[1:])
                input_items.append(image_item)
            else:
                input_items.append({"role": role, "content": text_value})
    return "\n\n".join(instructions), input_items


def _parse_openai_responses_response(response: Any) -> dict[str, Any]:
    direct_text = _get_field(response, "output_text", None)
    text_parts: list[str] = [str(direct_text)] if isinstance(direct_text, str) else []
    tool_calls: list[dict[str, Any]] = []
    reasoning_items: list[dict[str, Any]] = []
    for item in _get_field(response, "output", None) or []:
        item_type = str(_get_field(item, "type", "") or "")
        if item_type == "reasoning":
            if serialized := _serialize_responses_reasoning_item(item):
                reasoning_items.append(serialized)
        elif item_type == "message":
            for ci in _get_field(item, "content", None) or []:
                if str(_get_field(ci, "type", "") or "") in {"output_text", "text"}:
                    text_parts.append(str(_get_field(ci, "text", "") or ""))
        elif item_type in {"function_call", "tool_call"} and (name := str(_get_field(item, "name", "") or "")):
            call_id = str(_get_field(item, "call_id", None) or _get_field(item, "id", None) or name)
            tool_calls.append({"id": call_id, "name": name, "arguments": _get_field(item, "arguments", None) or "{}"})
    truncated = str(_get_field(response, "status", "") or "").strip().lower() == "incomplete" and not tool_calls
    return _finalize_parsed_response(
        _visible_model_text("".join(text_parts)), tool_calls, usage_source=response,
        provider_reasoning={"responses_reasoning_items": reasoning_items} if reasoning_items else None,
        stop_reason="length" if truncated else None,
    )


def _format_gemini_payload(
    messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None, *,
    temperature: float = 0.7, max_tokens: int = 1024,
    attachments: list[dict[str, Any]] | None = None, vision_enabled: bool = False,
) -> dict[str, Any]:
    system_parts: list[str] = []
    contents: list[dict[str, Any]] = []
    last_user_index = _last_index_with_role(messages, "user")
    image_parts = [{"inlineData": {"mimeType": mime, "data": data}} for mime, data in _iter_image_attachments(attachments)] if vision_enabled else []
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role == "control":
            if text := str(msg.get("content") or "").strip():
                contents.append({"role": "user", "parts": [{"text": text}]})
        elif role == "system":
            if text := str(msg.get("content") or "").strip():
                system_parts.append(text)
        elif role == "tool":
            fn_part = {"functionResponse": {"name": str(msg.get("name") or msg.get("tool_call_id") or ""), "response": {"content": str(msg.get("content") or "")}}}
            if contents and contents[-1].get("role") == "function" and isinstance(contents[-1].get("parts"), list):
                contents[-1]["parts"].append(fn_part)
            else:
                contents.append({"role": "function", "parts": [fn_part]})
        elif role == "assistant":
            parts: list[dict[str, Any]] = []
            pr = msg.get("_provider_reasoning")
            sigs = pr.get("gemini_thought_signatures") if isinstance(pr, dict) else None
            if text_value := str(msg.get("content") or "").strip():
                parts.append({"text": text_value})
            for call_idx, call in enumerate(msg.get("tool_calls") or []):
                name, arguments = _call_name_and_args(call)
                fc_part: dict[str, Any] = {"functionCall": {"name": str(name or ""), "args": _coerce_to_dict(arguments)}}
                if isinstance(sigs, list) and call_idx < len(sigs) and isinstance(sigs[call_idx], str) and sigs[call_idx]:
                    fc_part["thoughtSignature"] = sigs[call_idx]
                parts.append(fc_part)
            if parts:
                contents.append({"role": "model", "parts": parts})
        elif role == "user":
            user_parts: list[dict[str, Any]] = [{"text": str(msg.get("content") or "")}]
            if image_parts and index == last_user_index:
                user_parts.extend(image_parts)
            contents.append({"role": "user", "parts": user_parts})
    payload: dict[str, Any] = {"contents": contents, "generationConfig": {"temperature": temperature, "maxOutputTokens": max_tokens}}
    if system_parts:
        payload["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    if tools:
        payload["tools"] = [{"functionDeclarations": tools}]
    return payload


def _parse_gemini_response(payload: dict[str, Any]) -> dict[str, Any]:
    text_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    thought_signatures: list[str | None] = []
    finish_reason: str | None = None
    for candidate in payload.get("candidates") or []:
        if not isinstance(candidate, dict):
            continue
        cf = candidate.get("finishReason") or candidate.get("finish_reason")
        if isinstance(cf, str) and cf.strip():
            finish_reason = cf.strip()
        content = candidate.get("content") or {}
        for part in (content.get("parts") if isinstance(content, dict) else []) or []:
            if not isinstance(part, dict) or part.get("thought") is True:
                continue
            if isinstance(part.get("text"), str):
                text_parts.append(part["text"])
                continue
            fc = part.get("functionCall") or part.get("function_call")
            if isinstance(fc, dict) and (name := str(fc.get("name") or "")):
                sig = part.get("thoughtSignature") or part.get("thought_signature")
                thought_signatures.append(str(sig) if isinstance(sig, str) and sig else None)
                tool_calls.append({"id": name, "name": name, "arguments": fc.get("args") or {}})
    return _finalize_parsed_response(
        _visible_model_text("".join(text_parts)), tool_calls, usage_source=payload,
        provider_reasoning={"gemini_thought_signatures": thought_signatures} if any(thought_signatures) else None,
        stop_reason="length" if _finish_reason_is_truncated(finish_reason) and not tool_calls else None,
    )


def _anthropic_image_blocks(attachments: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    return [{"type": "image", "source": {"type": "base64", "media_type": mime, "data": data}} for mime, data in _iter_image_attachments(attachments)]


def _apply_anthropic_history_cache_breakpoint(anthropic_messages: list[dict[str, Any]]) -> None:
    """Mark the last stable history message before the latest user turn for prompt caching."""
    if len(anthropic_messages) < 2:
        return
    content = anthropic_messages[-2].get("content")
    if isinstance(content, list):
        for block in reversed(content):
            if isinstance(block, dict) and str(block.get("type") or "") in {"text", "tool_result", "tool_use", "image"}:
                block["cache_control"] = {"type": "ephemeral"}
                return


def _append_anthropic_user_blocks(converted: list[dict[str, Any]], blocks: list[dict[str, Any]], *, merge_tool_results: bool) -> None:
    if (
        merge_tool_results and converted and converted[-1].get("role") == "user"
        and isinstance(converted[-1].get("content"), list) and converted[-1]["content"]
        and isinstance(converted[-1]["content"][0], dict) and converted[-1]["content"][0].get("type") == "tool_result"
    ):
        converted[-1]["content"].extend(blocks)
    else:
        converted.append({"role": "user", "content": blocks})


def _split_anthropic_messages(
    messages: list[dict[str, Any]], *, attachments: list[dict[str, Any]] | None, vision_enabled: bool,
) -> tuple[str, list[dict[str, Any]]]:
    system_parts: list[str] = []
    converted: list[dict[str, Any]] = []
    last_user_index = _last_index_with_role(messages, "user")
    image_blocks = _anthropic_image_blocks(attachments) if vision_enabled else []
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role == "control":
            if ctrl_text := str(msg.get("content") or "").strip():
                converted.append({"role": "user", "content": [{"type": "text", "text": ctrl_text}]})
        elif role == "system":
            system_parts.append(str(msg.get("content") or ""))
        elif role == "tool":
            _append_anthropic_user_blocks(
                converted, [{"type": "tool_result", "tool_use_id": str(msg.get("tool_call_id") or msg.get("name") or ""), "content": str(msg.get("content") or "")}],
                merge_tool_results=True,
            )
        elif role == "assistant":
            blocks: list[dict[str, Any]] = []
            pr = msg.get("_provider_reasoning")
            if isinstance(pr, dict) and isinstance(pr.get("anthropic_blocks"), list):
                blocks.extend(dict(tb) for tb in pr["anthropic_blocks"] if isinstance(tb, dict) and tb.get("type") in {"thinking", "redacted_thinking"})
            if text_value := str(msg.get("content") or "").strip():
                blocks.append({"type": "text", "text": text_value})
            for call in msg.get("tool_calls") or []:
                name, arguments = _call_name_and_args(call)
                blocks.append({"type": "tool_use", "id": str(call.get("id") or name or ""), "name": str(name or ""), "input": _coerce_to_dict(arguments)})
            if blocks:
                if converted and converted[-1].get("role") == "assistant" and isinstance(converted[-1].get("content"), list):
                    converted[-1]["content"].extend(blocks)
                else:
                    converted.append({"role": "assistant", "content": blocks})
        elif role == "user":
            user_blocks: list[dict[str, Any]] = []
            if text_value := str(msg.get("content") or ""):
                user_blocks.append({"type": "text", "text": text_value})
            if image_blocks and index == last_user_index:
                user_blocks.extend(image_blocks)
            if user_blocks:
                _append_anthropic_user_blocks(converted, user_blocks, merge_tool_results=True)
    return "\n\n".join(part for part in system_parts if part), converted


def _format_anthropic_payload(
    messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None, *,
    model: str, max_tokens: int = ANTHROPIC_DEFAULT_MAX_TOKENS,
    attachments: list[dict[str, Any]] | None = None, vision_enabled: bool = False, stream: bool = False,
) -> dict[str, Any]:
    system_text, anthropic_messages = _split_anthropic_messages(messages, attachments=attachments, vision_enabled=vision_enabled)
    _apply_anthropic_history_cache_breakpoint(anthropic_messages)
    payload: dict[str, Any] = {"model": model, "max_tokens": max_tokens, "messages": anthropic_messages}
    if system_text:
        payload["system"] = [{"type": "text", "text": system_text, "cache_control": {"type": "ephemeral"}}]
    if tools:
        payload["tools"] = tools
    if stream:
        payload["stream"] = True
    return payload


def _parse_anthropic_response(payload: dict[str, Any]) -> dict[str, Any]:
    text_parts: list[str] = []
    tool_calls: list[dict[str, Any]] = []
    thinking_blocks: list[dict[str, Any]] = []
    for block in payload.get("content") or []:
        if not isinstance(block, dict):
            continue
        bt = str(block.get("type") or "")
        if bt == "thinking":
            tb: dict[str, Any] = {"type": "thinking", "thinking": str(block.get("thinking") or "")}
            if isinstance(block.get("signature"), str) and block["signature"]:
                tb["signature"] = block["signature"]
            thinking_blocks.append(tb)
        elif bt == "redacted_thinking":
            thinking_blocks.append({"type": "redacted_thinking", **({"data": block["data"]} if isinstance(block.get("data"), str) else {})})
        elif bt == "text":
            text_parts.append(str(block.get("text") or ""))
        elif bt == "tool_use":
            tool_calls.append({"id": str(block.get("id") or block.get("name") or ""), "name": str(block.get("name") or ""), "arguments": block.get("input") or {}})
    sr = payload.get("stop_reason")
    return _finalize_parsed_response(
        "".join(text_parts), tool_calls, usage_source=payload,
        provider_reasoning={"anthropic_blocks": thinking_blocks} if thinking_blocks else None,
        stop_reason="length" if isinstance(sr, str) and _finish_reason_is_truncated(sr) and not tool_calls else None,
    )


def _anthropic_visible_retry_payload(payload: dict[str, Any]) -> dict[str, Any]:
    retry_payload = dict(payload)
    retry_payload.pop("stream", None)
    raw_system = retry_payload.get("system")
    if isinstance(raw_system, list):
        blocks = [dict(b) if isinstance(b, dict) else b for b in raw_system]
        if not any(isinstance(b, dict) and ANTHROPIC_VISIBLE_REPLY_RETRY_HINT in str(b.get("text") or "") for b in blocks):
            blocks.append({"type": "text", "text": ANTHROPIC_VISIBLE_REPLY_RETRY_HINT})
        retry_payload["system"] = blocks
        return retry_payload
    system_text = str(raw_system or "").strip()
    if ANTHROPIC_VISIBLE_REPLY_RETRY_HINT not in system_text:
        retry_payload["system"] = f"{system_text}\n\n{ANTHROPIC_VISIBLE_REPLY_RETRY_HINT}" if system_text else ANTHROPIC_VISIBLE_REPLY_RETRY_HINT
    return retry_payload


def _openai_visible_retry_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    retry_messages = [dict(message) for message in messages]
    for index in range(len(retry_messages) - 1, -1, -1):
        message = retry_messages[index]
        if str(message.get("role") or "") != "system" or not isinstance(content := message.get("content"), str):
            continue
        if OPENAI_VISIBLE_REPLY_RETRY_HINT not in content:
            retry_messages[index] = {**message, "content": f"{content}\n\n{OPENAI_VISIBLE_REPLY_RETRY_HINT}" if content.strip() else OPENAI_VISIBLE_REPLY_RETRY_HINT}
        return retry_messages
    return [{"role": "system", "content": OPENAI_VISIBLE_REPLY_RETRY_HINT}, *retry_messages]


# ---------------------------------------------------------------------------
# Unified Mixin-free ProviderAgentBinding
# ---------------------------------------------------------------------------


class ProviderAgentBinding:
    """Builds and dispatches agent-loop calls for a configured provider."""

    def __init__(
        self,
        *,
        provider_service: Any,
        protocol: str | None = None,
        attachments: list[dict[str, Any]] | None = None,
        anthropic_base_url: str | None = None,
        temperature: float = 0.7,
        max_tokens: int = DEFAULT_COACHING_MAX_OUTPUT_TOKENS,
        emit_activity: bool = False,
    ) -> None:
        self._emit_activity = bool(emit_activity)
        self._provider_service = provider_service
        config = getattr(provider_service, "_config", None)
        config_base_url = getattr(config, "base_url", None) if config is not None else None
        config_protocol = getattr(config, "protocol", None) if config is not None else None
        self._base_url = str(config_base_url or "").strip()
        if protocol is None:
            protocol = config_protocol
        self._requested_protocol = str(protocol or "").strip().lower()
        self._protocol = resolve_agent_protocol(protocol, base_url=config_base_url)
        self._compatibility_openai_visible_retry = (
            _requested_protocol_is_gemini(self._requested_protocol)
            and bool(self._base_url)
            and not _url_is_google_gemini_native(self._base_url)
        )
        self._attachments = list(attachments or [])
        self._vision_enabled = self._infer_vision_enabled()
        self._anthropic_base_url = (
            anthropic_base_url or self._infer_anthropic_base_url() or "https://api.anthropic.com"
        ).rstrip("/")
        self._temperature = temperature
        budget = int(max_tokens)
        known_limit = known_output_token_limit(getattr(config, "model", None))
        if known_limit is not None:
            budget = min(budget, known_limit)
        self._max_tokens = max(1024 if self._protocol == "gemini_generate_content" else 1, budget)

    @property
    def protocol(self) -> str:
        return self._protocol

    def build_agent_provider(self) -> AgentProvider:
        return AgentProvider(protocol=self._protocol, call=self._call, call_stream=self._call_stream)

    def attachments_will_be_sent(self) -> bool:
        return bool(self._attachments and self._vision_enabled)

    def _api_key_for_diagnostics(self) -> str | None:
        api_key = getattr(self._provider_service, "_api_key", None)
        return api_key if isinstance(api_key, str) and api_key else None

    def _uses_loopback_transport(self) -> bool:
        probe = getattr(self._provider_service, "_uses_loopback_transport", None)
        if callable(probe):
            return bool(probe())
        config = getattr(self._provider_service, "_config", None)
        return _is_loopback_provider_url(getattr(config, "base_url", None))

    def _should_bypass_system_proxy(self) -> bool:
        probe = getattr(self._provider_service, "_should_bypass_system_proxy", None)
        if callable(probe):
            return bool(probe())
        config = getattr(self._provider_service, "_config", None)
        return bool(getattr(config, "ignore_system_proxy", False)) or self._uses_loopback_transport()

    def _async_http_client(
        self,
        *,
        timeout: float = DEFAULT_REQUEST_TIMEOUT_SECONDS,
    ) -> httpx.AsyncClient:
        kwargs: dict[str, Any] = {"timeout": timeout}
        if self._should_bypass_system_proxy():
            kwargs["trust_env"] = False
        return httpx.AsyncClient(**kwargs)

    def _validated_result(
        self,
        response: object | None,
        parsed: dict[str, Any],
        *,
        protocol: str | None = None,
    ) -> dict[str, Any]:
        normalized = dict(parsed)
        normalized["content"] = _require_provider_runtime_response(
            protocol or self._protocol,
            response,
            api_key=self._api_key_for_diagnostics(),
            allow_tool_calls=True,
        )
        return normalized

    def _http_failure(self, *, status_code: int, body: object | None) -> ProviderRuntimeResponseError:
        assessment = assess_provider_error(
            self._protocol,
            body,
            status_code=status_code,
            api_key=self._api_key_for_diagnostics(),
        )
        category, retryable = assessment.category, assessment.retryable
        if category == "provider_error":
            if status_code in {401, 403}:
                category, retryable = "invalid_key_or_permission", False
            elif status_code == 402:
                category, retryable = "quota_exhausted", False
            elif status_code == 429:
                category, retryable = "rate_limit", True
        detail = (
            assessment.diagnostic
            if category == "protocol_mismatch"
            else f"Provider request failed (HTTP {status_code})."
        )
        return ProviderRuntimeResponseError(
            category=category, detail=detail, retryable=retryable, status_code=status_code
        )

    # -- protocol dispatch ---------------------------------------------------

    async def _call(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None) -> dict[str, Any]:
        if self._protocol == "anthropic_messages":
            return await self._anthropic_call(messages, tools)
        if self._protocol == "openai_responses":
            return await self._openai_responses_call(messages, tools)
        if self._protocol == "gemini_generate_content":
            return await self._gemini_call(messages, tools)
        return await self._openai_chat_call(messages, tools)

    async def _call_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncIterator[dict[str, Any]]:
        if self._protocol == "anthropic_messages":
            stream = self._anthropic_stream(messages, tools)
        elif self._protocol == "openai_responses":
            stream = self._openai_responses_stream(messages, tools)
        elif self._protocol == "gemini_generate_content":
            stream = self._gemini_stream(messages, tools)
        else:
            stream = self._openai_chat_stream(messages, tools)
        async for event in stream:
            yield event

    async def _run_openai_candidates(
        self,
        model: str,
        attempt: Callable[[str], Awaitable[Any]],
        *,
        label: str,
    ) -> Any:
        last_error: Exception | None = None
        for candidate in self._provider_service._model_candidates(model):  # noqa: SLF001
            try:
                return await attempt(candidate)
            except Exception as exc:  # noqa: BLE001
                last_error = exc
                if not self._provider_service._is_model_not_supported_error(exc):  # noqa: SLF001
                    raise
        if last_error is not None:
            raise last_error
        raise RuntimeError(f"Unable to resolve a usable {label} model for {model!r}.")

    @staticmethod
    def _ordered_tool_calls(state: dict[int, dict[str, Any]], *, sort_keys: bool = True) -> list[dict[str, Any]]:
        items = (item for _, item in sorted(state.items())) if sort_keys else state.values()
        return [
            {"id": item["id"] or item["name"], "name": item["name"], "arguments": item["arguments"]}
            for item in items
            if item["name"]
        ]

    def _finalize_stream_event(
        self,
        *,
        raw_response: Any,
        content: str,
        tool_calls: list[dict[str, Any]],
        protocol: str,
        finish_reason: str | None = None,
        truncated: bool | None = None,
        usage: dict[str, Any] | None = None,
        provider_reasoning: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        normalized = self._validated_result(
            raw_response, {"content": content, "tool_calls": tool_calls}, protocol=protocol
        )
        is_truncated = _finish_reason_is_truncated(finish_reason) if truncated is None else truncated
        event: dict[str, Any] = {
            "type": "final",
            "content": normalized["content"],
            "tool_calls": tool_calls,
            "stop_reason": "tool_calls" if tool_calls else ("length" if is_truncated else "stop"),
        }
        if usage is not None:
            event["usage"] = usage
        if provider_reasoning:
            event["provider_reasoning"] = provider_reasoning
        return event

    # -- OpenAI Responses ----------------------------------------------------

    def _responses_request_kwargs(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        instructions, input_items = _format_openai_responses_input(
            messages, attachments=self._attachments, vision_enabled=self._vision_enabled
        )
        kwargs: dict[str, Any] = {
            "input": input_items,
            "temperature": self._temperature,
            "max_output_tokens": self._max_tokens,
        }
        if instructions:
            kwargs["instructions"] = instructions
        if tools:
            kwargs["tools"] = tools
        return self._apply_openai_responses_request_defaults(kwargs)

    @staticmethod
    async def _responses_without_rejected_temp(fn: Callable[..., Awaitable[Any]], candidate: str, kwargs: dict[str, Any]) -> Any:
        attempt_kwargs = dict(kwargs)
        try:
            return await fn(model=candidate, **attempt_kwargs)
        except Exception as temp_exc:  # noqa: BLE001
            if "temperature" in attempt_kwargs and "temperature" in str(temp_exc).lower():
                attempt_kwargs.pop("temperature", None)
                return await fn(model=candidate, **attempt_kwargs)
            raise

    async def _openai_responses_call(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        client = self._provider_service._get_client()  # noqa: SLF001
        kwargs = self._responses_request_kwargs(messages, tools)
        model = self._provider_service._resolve_model()  # noqa: SLF001

        async def _attempt(candidate: str) -> dict[str, Any]:
            response = await self._responses_without_rejected_temp(client.responses.create, candidate, kwargs)
            return self._validated_result(response, _parse_openai_responses_response(response))

        return await self._run_openai_candidates(model, _attempt, label="OpenAI Responses")

    async def _openai_responses_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncIterator[dict[str, Any]]:
        client = self._provider_service._get_client()  # noqa: SLF001
        kwargs = self._responses_request_kwargs(messages, tools)
        model = self._provider_service._resolve_model()  # noqa: SLF001

        async def _enter_stream(candidate: str) -> tuple[Any, Any]:
            async def _open(**call_kwargs: Any) -> tuple[Any, Any]:
                cm = client.responses.stream(**call_kwargs)
                return cm, await cm.__aenter__()
            return await self._responses_without_rejected_temp(_open, candidate, kwargs)

        response_stream_cm, response_stream = await self._run_openai_candidates(
            model, _enter_stream, label="OpenAI Responses"
        )
        text_buffer, reasoning_filter, trimmer = "", ReasoningBlockFilter(), _StreamWhitespaceTrimmer()
        emitted_reasoning, emitted_tool_drafts = False, set()
        reasoning_items: list[dict[str, Any]] = []
        tool_call_state: dict[int, dict[str, Any]] = {}
        try:
            async for event in _iterate_provider_stream_with_cancellation(
                response_stream, None, idle_timeout=STREAM_IDLE_TIMEOUT_SECONDS
            ):
                event_type = str(getattr(event, "type", "") or "")
                if "reasoning" in event_type and not emitted_reasoning:
                    emitted_reasoning = True
                    if self._emit_activity:
                        yield {"type": "provider_activity", "phase": "model_reasoning"}
                if event_type in {"response.output_item.added", "response.output_item.done"}:
                    item = getattr(event, "item", None)
                    item_type = str(getattr(item, "type", "") or "") if item is not None else ""
                    if item_type == "reasoning":
                        if not emitted_reasoning:
                            emitted_reasoning = True
                            if self._emit_activity:
                                yield {"type": "provider_activity", "phase": "model_reasoning"}
                        if event_type == "response.output_item.done":
                            if serialized := _serialize_responses_reasoning_item(item):
                                reasoning_items.append(serialized)
                        continue
                    if item is None or item_type != "function_call":
                        continue
                    index = int(getattr(event, "output_index", 0) or 0)
                    slot = tool_call_state.setdefault(index, {"id": "", "name": "", "arguments": ""})
                    if call_id := (getattr(item, "call_id", None) or getattr(item, "id", None)):
                        slot["id"] = str(call_id)
                    if name := getattr(item, "name", None):
                        slot["name"] = str(name)
                        if index not in emitted_tool_drafts:
                            emitted_tool_drafts.add(index)
                            if self._emit_activity:
                                yield {"type": "provider_activity", "phase": "tool_drafting", "name": slot["name"]}
                    arguments = getattr(item, "arguments", None)
                    if isinstance(arguments, str):
                        slot["arguments"] = arguments
                    elif arguments is not None:
                        slot["arguments"] = _ensure_json_arguments(arguments)
                elif event_type == "response.output_text.delta":
                    if piece := str(getattr(event, "delta", "") or ""):
                        if visible_piece := trimmer.push(reasoning_filter.push(piece)):
                            text_buffer += visible_piece
                            yield {"type": "delta", "delta": visible_piece}
                elif event_type == "response.function_call_arguments.delta":
                    if piece := str(getattr(event, "delta", "") or ""):
                        index = int(getattr(event, "output_index", 0) or 0)
                        tool_call_state.setdefault(index, {"id": "", "name": "", "arguments": ""})["arguments"] += piece
                elif event_type == "response.completed":
                    break
            final_response = await response_stream.get_final_response()
        finally:
            await response_stream_cm.__aexit__(None, None, None)

        if tail := trimmer.push(reasoning_filter.flush()):
            text_buffer += tail
            yield {"type": "delta", "delta": tail}
        tool_calls = self._ordered_tool_calls(tool_call_state, sort_keys=True)
        if not reasoning_items and final_response is not None:
            final_pr = _parse_openai_responses_response(final_response).get("provider_reasoning")
            if isinstance(final_pr, dict) and isinstance(final_pr.get("responses_reasoning_items"), list):
                reasoning_items = list(final_pr["responses_reasoning_items"])
        final_status = str(_get_field(final_response, "status", "") or "").strip().lower()
        yield self._finalize_stream_event(
            raw_response=final_response,
            content=_visible_model_text(text_buffer),
            tool_calls=tool_calls,
            protocol="openai_responses",
            truncated=final_status == "incomplete",
            usage=_usage_payload(final_response),
            provider_reasoning={"responses_reasoning_items": reasoning_items} if reasoning_items else None,
        )

    # -- Gemini GenerateContent ----------------------------------------------

    async def _gemini_call(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        api_key, model = self._native_credentials("Gemini GenerateContent", "gemini-2.0-flash")
        payload = self._apply_gemini_request_defaults(
            _format_gemini_payload(
                messages, tools, temperature=self._temperature, max_tokens=self._max_tokens,
                attachments=self._attachments, vision_enabled=self._vision_enabled,
            )
        )
        async with self._async_http_client() as client:
            response = await client.post(
                self._gemini_endpoint(model), json=payload, headers=self._native_headers("gemini", api_key)
            )
        if response.status_code >= 400:
            raise self._http_failure(status_code=response.status_code, body=response.text)
        body = response.json()
        return self._validated_result(body, _parse_gemini_response(body))

    async def _gemini_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncIterator[dict[str, Any]]:
        api_key, model = self._native_credentials("Gemini GenerateContent", "gemini-2.0-flash")
        payload = self._apply_gemini_request_defaults(
            _format_gemini_payload(
                messages, tools, temperature=self._temperature, max_tokens=self._max_tokens,
                attachments=self._attachments, vision_enabled=self._vision_enabled,
            )
        )
        text_buffer, reasoning_filter, trimmer = "", ReasoningBlockFilter(), _StreamWhitespaceTrimmer()
        emitted_reasoning = False
        finish_reason: str | None = None
        done = [False]
        last_usage_event: dict[str, Any] | None = None
        tool_call_entries: list[dict[str, Any]] = []
        thought_signatures: list[str | None] = []
        async with self._async_http_client() as client:
            async with client.stream(
                "POST", self._gemini_endpoint(model, stream=True),
                json=payload, headers=self._native_headers("gemini", api_key),
            ) as response:
                if response.status_code >= 400:
                    body = await response.aread()
                    raise self._http_failure(status_code=response.status_code, body=body.decode("utf-8", errors="replace"))
                async for event in _iter_sse_json_events(response, finish_seen=lambda d=done: d[0]):
                    if isinstance(event.get("usageMetadata") or event.get("usage_metadata"), dict):
                        last_usage_event = event
                    for candidate in event.get("candidates") or []:
                        if not isinstance(candidate, dict):
                            continue
                        cf = candidate.get("finishReason") or candidate.get("finish_reason")
                        if isinstance(cf, str) and cf.strip():
                            finish_reason, done[0] = cf.strip(), True
                        content = candidate.get("content") or {}
                        parts = content.get("parts") if isinstance(content, dict) else []
                        for part in parts or []:
                            if not isinstance(part, dict):
                                continue
                            if part.get("thought") is True:
                                if not emitted_reasoning:
                                    emitted_reasoning = True
                                    if self._emit_activity:
                                        yield {"type": "provider_activity", "phase": "model_reasoning"}
                                continue
                            piece = part.get("text")
                            if isinstance(piece, str) and piece:
                                if visible_piece := trimmer.push(reasoning_filter.push(piece)):
                                    text_buffer += visible_piece
                                    yield {"type": "delta", "delta": visible_piece}
                            fc = part.get("functionCall") or part.get("function_call")
                            if not isinstance(fc, dict) or not (name := str(fc.get("name") or "")):
                                continue
                            call_id = str(fc.get("id") or "")
                            args = fc.get("args") if fc.get("args") is not None else fc.get("arguments")
                            sig = part.get("thoughtSignature") or part.get("thought_signature")
                            resolved_sig = str(sig) if isinstance(sig, str) and sig else None
                            matched = (
                                next((e for e in tool_call_entries if call_id and e.get("id") == call_id), None)
                                if call_id else None
                            )
                            if matched is None:
                                tool_call_entries.append({
                                    "id": call_id or name, "name": name,
                                    "arguments": dict(args) if isinstance(args, dict) else (str(args) if args is not None else {}),
                                })
                                thought_signatures.append(resolved_sig)
                                if self._emit_activity:
                                    yield {"type": "provider_activity", "phase": "tool_drafting", "name": name}
                            elif isinstance(args, dict):
                                cur = matched.get("arguments")
                                matched["arguments"] = self._merge_record(cur, args) if isinstance(cur, dict) else dict(args)
                            elif args is not None:
                                matched["arguments"] = str(args)
                if tail := trimmer.push(reasoning_filter.flush()):
                    text_buffer += tail
                    yield {"type": "delta", "delta": tail}

        tool_calls = [
            {"id": item["id"] or item["name"], "name": item["name"], "arguments": item["arguments"] if item["arguments"] is not None else {}}
            for item in tool_call_entries if item["name"]
        ]
        final_payload = {
            "candidates": [{
                "content": {"parts": [
                    *([{"text": text_buffer}] if text_buffer else []),
                    *[{"functionCall": {"name": item["name"], "args": item["arguments"] if item["arguments"] is not None else {}}} for item in tool_calls],
                ]},
                **({"finishReason": finish_reason} if finish_reason else {}),
            }]
        }
        yield self._finalize_stream_event(
            raw_response=final_payload,
            content=_visible_model_text(text_buffer),
            tool_calls=tool_calls,
            protocol="gemini_generate_content",
            finish_reason=finish_reason,
            usage=_usage_payload(last_usage_event) if last_usage_event is not None else None,
            provider_reasoning={"gemini_thought_signatures": thought_signatures} if any(thought_signatures) else None,
        )

    # -- OpenAI Chat Completions ---------------------------------------------

    async def _create_openai_negotiated(self, client: Any, payload: dict[str, Any]) -> Any:
        negotiated = getattr(self._provider_service, "_create_chat_completion_negotiated_async", None)
        if callable(negotiated):
            return await cast(Callable[..., Awaitable[Any]], negotiated)(client, payload)
        return await client.chat.completions.create(**payload)

    @staticmethod
    def _events_from_retry_result(
        result: dict[str, Any], *, stop_reason_override: str | None = None
    ) -> list[dict[str, Any]]:
        text, tools = str(result.get("content") or ""), list(result.get("tool_calls") or [])
        events: list[dict[str, Any]] = [{"type": "delta", "delta": text}] if text else []
        final_event: dict[str, Any] = {
            "type": "final",
            "content": text,
            "tool_calls": tools,
            "stop_reason": (
                "tool_calls" if tools else (stop_reason_override if stop_reason_override is not None else str(result.get("stop_reason") or "stop"))
            ),
        }
        for optional_key in ("usage", "provider_reasoning"):
            if isinstance(result.get(optional_key), dict):
                final_event[optional_key] = result[optional_key]
        events.append(final_event)
        return events

    async def _openai_visible_retry_result(
        self, client: Any, *, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None, model: str
    ) -> dict[str, Any] | None:
        if not self._compatibility_openai_visible_retry:
            return None
        kwargs = self._provider_service._apply_request_defaults({  # noqa: SLF001
            "messages": _openai_visible_retry_messages(messages),
            "temperature": self._temperature, "max_tokens": self._max_tokens,
            **_openai_tool_payload(tools),
        })
        for _ in range(OPENAI_VISIBLE_REPLY_RETRY_ATTEMPTS):
            try:
                response = await client.chat.completions.create(model=model, **kwargs)
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    "gemini_compatible_openai_visible_retry_failed",
                    extra={"detail": safe_provider_diagnostic(exc, api_key=self._api_key_for_diagnostics())},
                )
                return None
            try:
                return self._validated_result(response, _parse_openai_chat_response(response), protocol="openai_chat_completions")
            except ProviderRuntimeResponseError:
                continue
        return None

    async def _openai_truncated_budget_retry(
        self, client: Any, *, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None, model: str
    ) -> dict[str, Any] | None:
        escalated = OPENAI_TRUNCATED_OUTPUT_RETRY_MAX_TOKENS
        budget = getattr(self._provider_service, "_effective_output_token_budget", None)
        if callable(budget):
            try:
                configured = budget(messages, model=model, requested_max_tokens=escalated)
            except ContextBudgetExhaustedError:
                return None
            if isinstance(configured, int):
                escalated = min(escalated, configured)
        if escalated <= self._max_tokens:
            return None
        kwargs = self._provider_service._apply_request_defaults({  # noqa: SLF001
            "messages": messages, "temperature": self._temperature,
            "max_tokens": escalated, **_openai_tool_payload(tools),
        })
        try:
            response = await self._create_openai_negotiated(client, {"model": model, **kwargs})
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "openai_truncated_budget_retry_failed",
                extra={"detail": safe_provider_diagnostic(exc, api_key=self._api_key_for_diagnostics())},
            )
            return None
        try:
            return self._validated_result(response, _parse_openai_chat_response(response), protocol="openai_chat_completions")
        except ProviderRuntimeResponseError:
            return None

    async def _openai_chat_call(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        client = self._provider_service._get_client()  # noqa: SLF001
        formatted = _format_openai_messages(messages, attachments=self._attachments, vision_enabled=self._vision_enabled)
        kwargs = self._provider_service._apply_request_defaults({  # noqa: SLF001
            "messages": formatted, "temperature": self._temperature,
            "max_tokens": self._max_tokens, **_openai_tool_payload(tools),
        })
        model = self._provider_service._resolve_model()  # noqa: SLF001

        async def _attempt(candidate: str) -> dict[str, Any]:
            response = await self._create_openai_negotiated(client, {"model": candidate, **kwargs})
            parsed = _parse_openai_chat_response(response)
            empty = not str(parsed.get("content") or "").strip() and not parsed.get("tool_calls")
            if empty:
                if retry_result := await self._openai_visible_retry_result(client, messages=formatted, tools=tools, model=candidate):
                    return retry_result
            if empty or (tools and parsed.get("stop_reason") == "length"):
                if budget_result := await self._openai_truncated_budget_retry(client, messages=formatted, tools=tools, model=candidate):
                    return budget_result
            return self._validated_result(response, parsed, protocol="openai_chat_completions")

        return await self._run_openai_candidates(model, _attempt, label="OpenAI")

    async def _openai_chat_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncIterator[dict[str, Any]]:
        client = self._provider_service._get_client()  # noqa: SLF001
        formatted = _format_openai_messages(messages, attachments=self._attachments, vision_enabled=self._vision_enabled)
        kwargs = self._provider_service._apply_request_defaults({  # noqa: SLF001
            "messages": formatted, "temperature": self._temperature, "max_tokens": self._max_tokens,
            "stream": True, "stream_options": {"include_usage": True}, **_openai_tool_payload(tools),
        })
        model = self._provider_service._resolve_model()  # noqa: SLF001

        async def _open_stream(candidate: str) -> tuple[str, Any]:
            try:
                return candidate, await self._create_openai_negotiated(client, {"model": candidate, **kwargs})
            except Exception as exc:  # noqa: BLE001
                if "stream_options" in kwargs and "stream_options" in str(exc).lower():
                    fallback_kwargs = {k: v for k, v in kwargs.items() if k != "stream_options"}
                    return candidate, await self._create_openai_negotiated(client, {"model": candidate, **fallback_kwargs})
                raise

        chosen_model, stream = await self._run_openai_candidates(model, _open_stream, label="OpenAI")
        text_buffer, reasoning_filter, trimmer = "", ReasoningBlockFilter(), _StreamWhitespaceTrimmer()
        emitted_reasoning, emitted_tool_drafts = False, set()
        tool_call_state: dict[int, dict[str, Any]] = {}
        finish_reason: str | None = None
        done = [False]
        reasoning_content_parts: list[str] = []
        stream_usage_payload: dict[str, Any] | None = None

        async for chunk in _iterate_and_close_provider_stream(stream, finish_seen=lambda d=done: d[0]):
            if _get_field(chunk, "usage", None) is not None and (cu := _usage_payload(chunk)):
                stream_usage_payload = cu
            choice = chunk.choices[0] if getattr(chunk, "choices", None) else None
            if choice is None:
                continue
            if isinstance(cf := getattr(choice, "finish_reason", None), str) and cf.strip():
                finish_reason, done[0] = cf, True
            delta = getattr(choice, "delta", None)
            if delta is None:
                continue
            if isinstance(rc := getattr(delta, "reasoning_content", None), str) and rc:
                reasoning_content_parts.append(rc)
            if not emitted_reasoning and any(bool(getattr(delta, f, None)) for f in ("reasoning_content", "reasoning", "thinking")):
                emitted_reasoning = True
                if self._emit_activity:
                    yield {"type": "provider_activity", "phase": "model_reasoning"}
            piece = getattr(delta, "content", None)
            if isinstance(piece, str) and piece:
                if visible_piece := trimmer.push(reasoning_filter.push(piece)):
                    text_buffer += visible_piece
                    yield {"type": "delta", "delta": visible_piece}
                elif not emitted_reasoning and ("<think" in piece.lower() or not trimmer.emitted_visible):
                    emitted_reasoning = True
                    if self._emit_activity:
                        yield {"type": "provider_activity", "phase": "model_reasoning"}
            for delta_call in getattr(delta, "tool_calls", []) or []:
                index = int(getattr(delta_call, "index", 0) or 0)
                slot = tool_call_state.setdefault(index, {"id": "", "name": "", "arguments": ""})
                if getattr(delta_call, "id", None):
                    slot["id"] = str(delta_call.id)
                if (fn := getattr(delta_call, "function", None)) is None:
                    continue
                if getattr(fn, "name", None):
                    slot["name"] = str(fn.name)
                    if index not in emitted_tool_drafts:
                        emitted_tool_drafts.add(index)
                        if self._emit_activity:
                            yield {"type": "provider_activity", "phase": "tool_drafting", "name": slot["name"]}
                if getattr(fn, "arguments", None):
                    slot["arguments"] += str(fn.arguments)

        if tail := trimmer.push(reasoning_filter.flush()):
            text_buffer += tail
            yield {"type": "delta", "delta": tail}

        tool_calls = self._ordered_tool_calls(tool_call_state, sort_keys=False)
        if not text_buffer.strip() and not tool_calls:
            if (json_fallback := extract_non_sse_json_stream_payload(stream)) is not None:
                parsed_json = _parse_openai_chat_response(json_fallback)
                json_text = trimmer.push(str(parsed_json.get("content") or ""))
                json_tools = list(parsed_json.get("tool_calls") or [])
                if json_text.strip() or json_tools:
                    for ev in self._events_from_retry_result({**parsed_json, "content": json_text, "tool_calls": json_tools}):
                        yield ev
                    return
            if retry_result := await self._openai_visible_retry_result(client, messages=formatted, tools=tools, model=chosen_model):
                for ev in self._events_from_retry_result(retry_result, stop_reason_override="stop"):
                    yield ev
                return
        if not text_buffer.strip() and (not tool_calls or _finish_reason_is_truncated(finish_reason)):
            if budget_result := await self._openai_truncated_budget_retry(client, messages=formatted, tools=tools, model=chosen_model):
                for ev in self._events_from_retry_result(budget_result):
                    yield ev
                return

        yield self._finalize_stream_event(
            raw_response={"choices": [{"message": {
                "content": text_buffer,
                "tool_calls": [{"id": i["id"], "function": {"name": i["name"], "arguments": i["arguments"]}} for i in tool_calls],
            }, "finish_reason": finish_reason}]},
            content=text_buffer,
            tool_calls=tool_calls,
            protocol="openai_chat_completions",
            finish_reason=finish_reason,
            usage=stream_usage_payload,
            provider_reasoning={"openai_reasoning_content": "".join(reasoning_content_parts)} if reasoning_content_parts else None,
        )

    # -- Anthropic Messages --------------------------------------------------

    async def _anthropic_call(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        api_key, model = self._native_credentials("Anthropic", "claude-3-5-sonnet-latest")
        payload = self._apply_anthropic_request_defaults(
            _format_anthropic_payload(
                messages, tools or None, model=model, max_tokens=self._max_tokens,
                attachments=self._attachments, vision_enabled=self._vision_enabled,
            )
        )
        response = await self._anthropic_post_payload(payload, api_key)
        if response.status_code >= 400:
            if _anthropic_response_indicates_protocol_mismatch(response.status_code, response.text):
                logger.info("anthropic_messages_protocol_mismatch_falling_back", extra={"status_code": response.status_code})
                if fallback_result := await self._anthropic_compatible_openai_fallback(messages, tools):
                    return fallback_result
            raise self._http_failure(status_code=response.status_code, body=response.text)
        try:
            body = response.json()
            parsed = _parse_anthropic_response(body)
        except Exception as exc:  # noqa: BLE001
            if fallback_result := await self._anthropic_compatible_openai_fallback(messages, tools):
                return fallback_result
            raise RuntimeError(f"Malformed response: {_malformed_provider_html_shell_detail()}") from exc
        parsed["content"] = _visible_model_text(parsed.get("content"))
        if _looks_like_provider_html_shell(str(parsed.get("content") or "")):
            if fallback_result := await self._anthropic_compatible_openai_fallback(messages, tools):
                return fallback_result
            raise RuntimeError(f"Malformed response: {_malformed_provider_html_shell_detail()}")
        if not str(parsed.get("content") or "").strip() and not parsed.get("tool_calls"):
            if retry_result := await self._anthropic_retry_visible_result(payload, api_key):
                return retry_result
            if fallback_result := await self._anthropic_compatible_openai_fallback(messages, tools):
                return fallback_result
        try:
            return self._validated_result(body, parsed)
        except ProviderRuntimeResponseError as exc:
            if exc.provider_error_category != "truncated_or_empty":
                raise
            if retry_result := await self._anthropic_single_visible_retry(
                _anthropic_visible_retry_payload(payload), api_key,
                http_error_log="anthropic_truncated_response_retry_rejected",
                exception_log="anthropic_truncated_response_retry_failed",
                raise_on_validation_error=False,
            ):
                return retry_result
            if fallback_result := await self._anthropic_compatible_openai_fallback(messages, tools):
                return fallback_result
            raise

    async def _anthropic_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncIterator[dict[str, Any]]:
        api_key, model = self._native_credentials("Anthropic", "claude-3-5-sonnet-latest")
        payload = self._apply_anthropic_request_defaults(
            _format_anthropic_payload(
                messages, tools or None, model=model, max_tokens=self._max_tokens,
                attachments=self._attachments, vision_enabled=self._vision_enabled, stream=True,
            )
        )
        text_buffer, reasoning_filter, trimmer = "", ReasoningBlockFilter(), _StreamWhitespaceTrimmer()
        emitted_reasoning = False
        tool_block_states: dict[int, dict[str, Any]] = {}
        thinking_block_states: dict[int, dict[str, Any]] = {}
        anthropic_usage_raw: dict[str, Any] = {}
        stop_reason: str | None = None
        done = [False]

        async with self._async_http_client() as client:
            async with client.stream(
                "POST", f"{self._anthropic_base_url}/v1/messages",
                json=payload, headers=self._native_headers("anthropic", api_key),
            ) as response:
                if response.status_code >= 400:
                    body_text = (await response.aread()).decode("utf-8", errors="replace")
                    if _anthropic_response_indicates_protocol_mismatch(response.status_code, body_text):
                        logger.info("anthropic_messages_protocol_mismatch_falling_back", extra={"status_code": response.status_code})
                        if not _url_is_anthropic(self._base_url):
                            async for event in self._openai_chat_stream(messages, tools):
                                yield event
                            return
                    raise self._http_failure(status_code=response.status_code, body=body_text)
                async for event in _iter_sse_json_events(response, finish_seen=lambda d=done: d[0]):
                    event_type = str(event.get("type") or "")
                    if event_type == "message_start":
                        msg_obj = event.get("message")
                        if isinstance(msg_obj, dict) and isinstance(msg_obj.get("usage"), dict):
                            anthropic_usage_raw.update(msg_obj["usage"])
                    elif event_type == "content_block_start":
                        block = event.get("content_block") or {}
                        block_type, block_index = str(block.get("type") or ""), int(event.get("index") or 0)
                        if block_type == "thinking":
                            thinking_block_states[block_index] = {
                                "type": "thinking",
                                "thinking": str(block.get("thinking") or ""),
                                **({"signature": str(block["signature"])} if isinstance(block.get("signature"), str) and block["signature"] else {}),
                            }
                            if not emitted_reasoning:
                                emitted_reasoning = True
                                if self._emit_activity:
                                    yield {"type": "provider_activity", "phase": "model_reasoning"}
                        elif block_type == "redacted_thinking":
                            thinking_block_states[block_index] = {
                                "type": "redacted_thinking",
                                **({"data": str(block["data"])} if isinstance(block.get("data"), str) else {}),
                            }
                        elif block_type == "tool_use":
                            block_name = str(block.get("name") or "")
                            tool_block_states[block_index] = {"id": str(block.get("id") or ""), "name": block_name, "arguments": ""}
                            if block_name and self._emit_activity:
                                yield {"type": "provider_activity", "phase": "tool_drafting", "name": block_name}
                    elif event_type == "content_block_delta":
                        delta, block_index = event.get("delta") or {}, int(event.get("index") or 0)
                        delta_kind = str(delta.get("type") or "")
                        if delta_kind in {"thinking_delta", "signature_delta"}:
                            slot = thinking_block_states.setdefault(block_index, {"type": "thinking", "thinking": ""})
                            fk = "thinking" if delta_kind == "thinking_delta" else "signature"
                            slot[fk] = str(slot.get(fk) or "") + str(delta.get(fk) or "")
                        elif delta_kind == "text_delta" and (piece := str(delta.get("text") or "")):
                            if visible_piece := trimmer.push(reasoning_filter.push(piece)):
                                text_buffer += visible_piece
                                yield {"type": "delta", "delta": visible_piece}
                        elif delta_kind == "input_json_delta":
                            tool_block_states.setdefault(block_index, {"id": "", "name": "", "arguments": ""})["arguments"] += str(delta.get("partial_json") or "")
                    elif event_type == "message_delta":
                        delta = event.get("delta") or {}
                        if isinstance(cs := delta.get("stop_reason"), str) and cs.strip():
                            stop_reason, done[0] = cs, True
                        if isinstance(du := event.get("usage"), dict):
                            anthropic_usage_raw.update(du)
                    elif event_type == "message_stop":
                        break
                if tail := trimmer.push(reasoning_filter.flush()):
                    text_buffer += tail
                    yield {"type": "delta", "delta": tail}

        tool_calls = self._ordered_tool_calls(tool_block_states, sort_keys=False)
        if not text_buffer.strip() and not tool_calls:
            if retry_result := await self._anthropic_retry_visible_result(payload, api_key):
                for ev in self._events_from_retry_result(retry_result, stop_reason_override="stop"):
                    yield ev
                return
            if not _url_is_anthropic(self._base_url):
                async for event in self._openai_chat_stream(messages, tools):
                    yield event
                return
        if _looks_like_provider_html_shell(text_buffer):
            if not _url_is_anthropic(self._base_url):
                async for event in self._openai_chat_stream(messages, tools):
                    yield event
                return
            raise RuntimeError(f"Malformed response: {_malformed_provider_html_shell_detail()}")

        thinking_blocks = [block for _, block in sorted(thinking_block_states.items())]
        yield self._finalize_stream_event(
            raw_response={
                "content": [
                    *([{"type": "text", "text": text_buffer}] if text_buffer else []),
                    *[{"type": "tool_use", "id": i["id"], "name": i["name"], "input": i["arguments"]} for i in tool_calls],
                ],
                "stop_reason": stop_reason or ("tool_use" if tool_calls else "end_turn"),
            },
            content=text_buffer,
            tool_calls=tool_calls,
            protocol=self._protocol,
            finish_reason=stop_reason,
            usage=_usage_payload({"usage": anthropic_usage_raw}) if anthropic_usage_raw else None,
            provider_reasoning={"anthropic_blocks": thinking_blocks} if thinking_blocks else None,
        )

    async def _anthropic_post_payload(self, payload: dict[str, Any], api_key: str) -> httpx.Response:
        async with self._async_http_client() as client:
            return await client.post(
                f"{self._anthropic_base_url}/v1/messages", json=payload, headers=self._native_headers("anthropic", api_key)
            )

    async def _anthropic_compatible_openai_fallback(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any] | None:
        if _url_is_anthropic(self._base_url):
            return None
        try:
            return await self._openai_chat_call(messages, tools)
        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "anthropic_compatible_openai_fallback_failed",
                extra={"detail": safe_provider_diagnostic(exc, api_key=self._api_key_for_diagnostics())},
            )
            return None

    async def _anthropic_single_visible_retry(
        self,
        retry_payload: dict[str, Any],
        api_key: str,
        *,
        http_error_log: str,
        exception_log: str,
        raise_on_validation_error: bool,
    ) -> dict[str, Any] | None:
        try:
            response = await self._anthropic_post_payload(retry_payload, api_key)
            if response.status_code >= 400:
                logger.info(http_error_log, extra={"status_code": response.status_code})
                return None
            body = response.json()
            parsed = _parse_anthropic_response(body)
        except Exception as exc:  # noqa: BLE001
            logger.warning(exception_log, extra={"detail": safe_provider_diagnostic(exc, api_key=self._api_key_for_diagnostics())})
            return None
        parsed["content"] = _visible_model_text(parsed.get("content"))
        if raise_on_validation_error:
            return self._validated_result(body, parsed)
        try:
            return self._validated_result(body, parsed)
        except Exception as exc:  # noqa: BLE001
            logger.warning(exception_log, extra={"detail": safe_provider_diagnostic(exc, api_key=self._api_key_for_diagnostics())})
            return None

    async def _anthropic_retry_visible_result(self, payload: dict[str, Any], api_key: str) -> dict[str, Any] | None:
        retry_payload = _anthropic_visible_retry_payload(payload)
        for _ in range(ANTHROPIC_VISIBLE_REPLY_RETRY_ATTEMPTS):
            try:
                return await self._anthropic_single_visible_retry(
                    retry_payload, api_key,
                    http_error_log="anthropic_visible_retry_failed",
                    exception_log="anthropic_visible_retry_exception",
                    raise_on_validation_error=True,
                )
            except ProviderRuntimeResponseError:
                continue
        return None

    # -- Credentials, headers & request defaults -----------------------------

    def _request_defaults(self) -> dict[str, Any]:
        getter = getattr(self._provider_service, "_provider_request_defaults", None)
        raw = getter() if callable(getter) else getattr(getattr(self._provider_service, "_config", None), "request_defaults", None)
        return dict(raw) if isinstance(raw, dict) else {}

    def _extra_headers(self) -> dict[str, str]:
        raw = self._request_defaults().get("extra_headers") or self._request_defaults().get("extraHeaders")
        if not isinstance(raw, dict):
            return {}
        return {str(k).strip(): str(v) for k, v in raw.items() if isinstance(k, str) and isinstance(v, str) and k.strip()}

    def _native_credentials(self, label: str, default_model: str) -> tuple[str, str]:
        api_key = getattr(self._provider_service, "_api_key", None)
        config = getattr(self._provider_service, "_config", None)
        if not isinstance(api_key, str) or not api_key.strip():
            if _allows_keyless_local_provider(config):
                api_key = "local-no-key"
            else:
                raise RuntimeError(f"{label} provider requires an API key.")
        return api_key.strip(), str(getattr(config, "model", None) or default_model).strip()

    def _native_headers(self, family: str, api_key: str) -> dict[str, str]:
        headers = {**self._extra_headers(), "content-type": "application/json"}
        if family == "anthropic":
            return {**headers, "x-api-key": api_key, "anthropic-version": ANTHROPIC_API_VERSION}
        return {**headers, "x-goog-api-key": api_key}

    @staticmethod
    def _merge_record(base: dict[str, Any], override: Any) -> dict[str, Any]:
        if not isinstance(override, dict):
            return base
        merged = dict(base)
        for key, value in override.items():
            if value is not None:
                cur = merged.get(key)
                merged[key] = ProviderAgentBinding._merge_record(cur, value) if isinstance(cur, dict) and isinstance(value, dict) else value
        return merged

    @staticmethod
    def _first_default(defaults: dict[str, Any], *keys: str) -> Any:
        return next((defaults[k] for k in keys if k in defaults and defaults[k] is not None), None)

    @staticmethod
    def _usable_default(value: Any) -> Any:
        return None if isinstance(value, str) and value.strip().lower() in {"", "auto"} else value

    def _apply_alias_defaults(
        self, target: dict[str, Any], defaults: dict[str, Any], alias_map: dict[str, tuple[str, ...]],
        *, raw_keys: set[str] | frozenset[str] = frozenset(),
    ) -> None:
        for output_key, aliases in alias_map.items():
            raw_value = self._first_default(defaults, *aliases)
            value = raw_value if output_key in raw_keys else self._usable_default(raw_value)
            if value is not None:
                target[output_key] = value

    def _apply_effort(self, merged: dict[str, Any], defaults: dict[str, Any], protocol: str) -> dict[str, Any]:
        effort = self._usable_default(self._first_default(defaults, "reasoning_effort", "reasoningEffort"))
        return apply_reasoning_effort_to_payload(merged, effort, protocol) if isinstance(effort, str) else merged

    def _apply_openai_responses_request_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        defaults, merged = self._request_defaults(), dict(payload)
        if extra_headers := self._extra_headers():
            merged["extra_headers"] = extra_headers
        if defaults:
            for dict_key in ("extra_body", "metadata"):
                if isinstance(defaults.get(dict_key), dict):
                    merged[dict_key] = self._merge_record(dict(merged.get(dict_key) or {}), defaults[dict_key])
            if "store" in defaults:
                merged["store"] = defaults["store"]
            self._apply_alias_defaults(
                merged, defaults,
                {
                    "service_tier": ("service_tier", "serviceTier"),
                    "temperature": ("temperature",),
                    "max_output_tokens": ("max_output_tokens", "maxOutputTokens", "maxTokens"),
                },
                raw_keys={"service_tier"},
            )
            merged = self._apply_effort(merged, defaults, "openai_responses")
        explicit_temp = self._usable_default(self._first_default(defaults, "temperature")) if defaults else None
        if explicit_temp is None and isinstance(merged.get("reasoning"), dict) and merged["reasoning"]:
            merged.pop("temperature", None)
        return merged

    def _apply_anthropic_request_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        defaults = self._request_defaults()
        if not defaults:
            return payload
        merged = self._merge_record(dict(payload), defaults["extra_body"]) if isinstance(defaults.get("extra_body"), dict) else dict(payload)
        if isinstance(direct_thinking := defaults.get("thinking"), dict):
            merged["thinking"] = self._merge_record(dict(merged.get("thinking") or {}), direct_thinking)
        self._apply_alias_defaults(
            merged, defaults,
            {
                "max_tokens": ("max_tokens", "maxTokens", "maxOutputTokens"),
                "temperature": ("temperature",),
                "top_p": ("top_p", "topP"),
                "top_k": ("top_k", "topK"),
                "stop_sequences": ("stop_sequences", "stopSequences", "stop"),
            },
        )
        thinking_budget = self._first_default(defaults, "thinking_budget", "thinkingBudget")
        explicit_wire_thinking = isinstance(defaults.get("thinking"), dict) or (
            isinstance(defaults.get("extra_body"), dict) and isinstance(defaults["extra_body"].get("thinking"), dict)
        )
        if not explicit_wire_thinking:
            if isinstance(thinking_budget, int) and thinking_budget > 0:
                merged["thinking"] = {"type": "enabled", "budget_tokens": thinking_budget}
            elif isinstance(thinking_budget, str) and thinking_budget.strip().lower() == "disabled":
                merged.pop("thinking", None)
            else:
                merged = self._apply_effort(merged, defaults, "anthropic_messages")
        merged_thinking = merged.get("thinking")
        if isinstance(merged_thinking, dict) and merged_thinking.get("type") == "enabled":
            if merged.get("temperature") not in (None, 1):
                merged.pop("temperature", None)
            merged.pop("top_k", None)
            if isinstance(top_p := merged.get("top_p"), (int, float)) and top_p < 0.95:
                merged.pop("top_p", None)
            bt = merged_thinking.get("budget_tokens", merged_thinking.get("budgetTokens"))
            merged_max = merged.get("max_tokens")
            if isinstance(bt, int) and not isinstance(bt, bool) and isinstance(merged_max, int) and not isinstance(merged_max, bool) and merged_max <= bt:
                config = getattr(self._provider_service, "_config", None)
                limits_fn = getattr(self._provider_service, "_configured_token_limits", None)
                res = limits_fn(config) if config is not None and callable(limits_fn) else None
                cap = res[1] if isinstance(res, tuple) and len(res) >= 2 else None
                merged = clamp_wire_thinking_budget(merged, cap) if isinstance(cap, int) and cap > 0 else {**merged, "max_tokens": bt + 1024}
        base_url = str(getattr(getattr(self._provider_service, "_config", None), "base_url", "") or "").strip()
        return clamp_anthropic_thinking_budget(merged, enforce_min_budget=(urlsplit(base_url).hostname or "").lower().endswith("anthropic.com"))

    def _apply_gemini_request_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        defaults = self._request_defaults()
        if not defaults:
            return payload
        merged = dict(payload)
        allowed_root = {"safetySettings", "cachedContent", "labels", "toolConfig", "thinkingConfig"}
        if isinstance(defaults.get("extra_body"), dict):
            if extra := {k: v for k, v in defaults["extra_body"].items() if k in allowed_root}:
                merged = self._merge_record(merged, extra)
        gen_cfg = self._merge_record(dict(merged.get("generationConfig") or {}), defaults.get("generationConfig"))
        self._apply_alias_defaults(
            gen_cfg, defaults,
            {
                "maxOutputTokens": ("maxOutputTokens", "maxTokens", "max_output_tokens"),
                "temperature": ("temperature",),
                "topP": ("topP", "top_p"),
                "topK": ("topK", "top_k"),
                "candidateCount": ("candidateCount", "candidate_count"),
                "stopSequences": ("stopSequences", "stop_sequences", "stop"),
            },
        )
        merged["generationConfig"] = gen_cfg
        if not isinstance(gen_cfg.get("thinkingConfig"), dict):
            merged = self._apply_effort(merged, defaults, "gemini_generate_content")
        return clamp_wire_thinking_budget(merged)

    def _gemini_endpoint(self, model: str, *, stream: bool = False) -> str:
        url = getattr(getattr(self._provider_service, "_config", None), "base_url", None)
        base_url = str(url).strip().rstrip("/") if isinstance(url, str) and url.strip() else "https://generativelanguage.googleapis.com/v1beta"
        if base_url.endswith(":generateContent"):
            return f"{base_url[:-len(':generateContent')]}:streamGenerateContent?alt=sse" if stream else base_url
        if base_url.endswith(":streamGenerateContent"):
            return base_url if stream else f"{base_url[:-len(':streamGenerateContent')]}:generateContent"
        suffix = "streamGenerateContent?alt=sse" if stream else "generateContent"
        if "/models/" in base_url:
            return f"{base_url}:{suffix}"
        if not (base_url.endswith("/v1") or base_url.endswith("/v1beta")):
            base_url = f"{base_url}/v1beta"
        return f"{base_url}/models/{quote(model, safe='/-_.')}:{suffix}"

    def _infer_vision_enabled(self) -> bool:
        config = getattr(self._provider_service, "_config", None)
        declared = bool(getattr(getattr(config, "capabilities", None), "vision", False))
        truth = getattr(self._provider_service, "_capability_truth", {})
        verified = truth.get("vision") == "verified" or any(
            getattr(item, "name", "") == "vision" and getattr(item, "state", "") == "verified" and getattr(item, "observed", False) is True
            for item in (getattr(getattr(self._provider_service, "_last_capability_result", None), "capability_evidence", None) or [])
        )
        return attachments_supported(self._protocol, declared and verified)

    def _infer_anthropic_base_url(self) -> str | None:
        url = getattr(getattr(self._provider_service, "_config", None), "base_url", None)
        if isinstance(url, str) and url.strip().startswith("http"):
            stripped = url.strip().rstrip("/")
            return stripped[:-3] if stripped.lower().endswith("/v1") else stripped
        return None


def build_agent_provider_for(
    provider_service: Any,
    *,
    protocol: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
    temperature: float = 0.7,
    max_tokens: int = DEFAULT_COACHING_MAX_OUTPUT_TOKENS,
    emit_activity: bool = False,
) -> tuple[AgentProvider, ProviderAgentBinding]:
    binding = ProviderAgentBinding(
        provider_service=provider_service, protocol=protocol, attachments=attachments,
        temperature=temperature, max_tokens=max_tokens, emit_activity=emit_activity,
    )
    return binding.build_agent_provider(), binding


__all__ = [
    "ANTHROPIC_API_VERSION",
    "ANTHROPIC_VISIBLE_REPLY_RETRY_HINT",
    "DEFAULT_REQUEST_TIMEOUT_SECONDS",
    "OPENAI_VISIBLE_REPLY_RETRY_HINT",
    "ProviderAgentBinding",
    "TRANSPORT_TIMEOUT_MARGIN_SECONDS",
    "attachments_supported",
    "build_agent_provider_for",
    "resolve_agent_protocol",
]
