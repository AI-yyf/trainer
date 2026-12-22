"""Stateless wire codecs, response parsers, and stream helpers for ``agent_binding``.

Translates Trainer's canonical OpenAI-format message history into each provider
protocol's wire request shape (OpenAI Chat Completions, OpenAI Responses,
Anthropic Messages, and Gemini GenerateContent) and normalizes provider
responses and incremental reasoning streams back into canonical agent-loop
records.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from inspect import isawaitable
from typing import Any

import httpx

from .harness import extract_provider_usage
from .provider.streaming import (
    STREAM_IDLE_TIMEOUT_SECONDS,
    _iterate_provider_stream_with_cancellation,
)
from .provider.text import (
    extract_dsml_tool_calls,
    extract_reasoning_field_text,
    extract_think_blocks_text,
)
from .provider_protocols import _finish_reason_is_truncated
from .provider_service import _visible_model_text
from .tool_handlers.argument_parsing import (
    coerce_tool_arguments_dict,
    deduplicate_tool_call_ids,
    ensure_json_arguments_str,
    normalize_image_attachment,
)
from .tool_handlers.argument_parsing import (
    extract_message_text_and_images as _extract_message_text_and_images,
)
from .tool_vision import (
    anthropic_tool_result_content,
    collect_active_tool_images,
    expand_tool_image_messages,
)
from .vision_challenge import openai_responses_input_image_parts

logger = logging.getLogger("trainer.llm.agent_binding")

ANTHROPIC_API_VERSION = "2023-06-01"
ANTHROPIC_DEFAULT_MAX_TOKENS = 1024
ANTHROPIC_VISIBLE_REPLY_RETRY_HINT = (
    "Return at least one visible coaching sentence outside any <think>...</think> block. "
    "Do not leave the visible reply empty."
)
ANTHROPIC_PROTOCOL_MISMATCH_STATUS_CODES = frozenset({404, 405, 415, 422})
ANTHROPIC_AUTH_HEADER_MARKERS = (
    "authorization", "authorization header", "bearer", "bearer token",
    "bearer authentication", "x-api-key", "authentication scheme", "anthropic-version", "anthropic version",
)
ANTHROPIC_AUTH_MISMATCH_MARKERS = (
    "expected", "missing", "must use", "required", "requires", "use bearer", "unsupported",
)
OPENAI_VISIBLE_REPLY_RETRY_HINT = (
    "Return at least one visible user-facing coaching sentence outside any <think>...</think> block. "
    "Do not leave the visible reply empty."
)
MAX_STREAM_REASONING_CHARS = 64_000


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
    on_done: Callable[[], None] | None = None,
) -> AsyncGenerator[dict[str, Any], None]:
    """Yield decoded JSON objects from an SSE HTTP response stream.

    Buffers multi-line ``data:`` frames until the blank-line SSE delimiter while
    remaining compatible with compact single-line ``data: {...}`` streams that
    omit blank lines between complete JSON objects.
    """
    event_name: str | None = None
    data_lines: list[str] = []

    def _flush_buffered() -> dict[str, Any] | None:
        nonlocal event_name
        if not data_lines:
            event_name = None
            return None
        payload_text = "\n".join(data_lines).strip()
        current_event = event_name
        data_lines.clear()
        event_name = None
        if not payload_text:
            return None
        if payload_text == "[DONE]":
            if on_done is not None:
                on_done()
            return None
        try:
            parsed = json.loads(payload_text)
        except json.JSONDecodeError:
            if current_event == "error":
                return {"type": "error", "error": {"message": payload_text}, "_sse_event": "error"}
            return None
        if isinstance(parsed, dict):
            if current_event:
                parsed = {**parsed, "_sse_event": current_event}
                if "type" not in parsed:
                    parsed["type"] = current_event
            return parsed
        return None

    async for raw_line in _iterate_provider_stream_with_cancellation(
        response.aiter_lines(),
        None,
        idle_timeout=STREAM_IDLE_TIMEOUT_SECONDS,
        finish_seen=finish_seen,
    ):
        line = raw_line.rstrip("\r\n") if isinstance(raw_line, str) else ""
        if not line:
            if (event := _flush_buffered()) is not None:
                yield event
            continue
        if line.startswith(":"):
            continue
        if line.startswith("event:"):
            if data_lines and (event := _flush_buffered()) is not None:
                yield event
            event_name = line[6:].strip() or None
            continue
        if line.startswith("data:"):
            piece = line[5:]
            if piece.startswith(" "):
                piece = piece[1:]
            if piece.strip() == "[DONE]":
                if (event := _flush_buffered()) is not None:
                    yield event
                if on_done is not None:
                    on_done()
                break
            if data_lines:
                candidate = "\n".join(data_lines).strip()
                try:
                    existing = json.loads(candidate)
                except json.JSONDecodeError:
                    existing = None
                if isinstance(existing, dict) and (event := _flush_buffered()) is not None:
                    yield event
            data_lines.append(piece)

    if (event := _flush_buffered()) is not None:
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
    attr = getattr(value, name, None)
    if attr is not None:
        return attr
    extra = getattr(value, "model_extra", None)
    if not isinstance(extra, dict):
        extra = getattr(value, "__pydantic_extra__", None)
    if isinstance(extra, dict) and name in extra:
        return extra[name]
    return default


def _last_index_with_role(messages: list[dict[str, Any]], role: str) -> int:
    for index in range(len(messages) - 1, -1, -1):
        if str(messages[index].get("role") or "") == role and not messages[index].get("_tool_image_followup"):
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
    return [norm for item in (attachments or []) if (norm := normalize_image_attachment(item)) is not None]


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
    return ensure_json_arguments_str(arguments)


def _coerce_to_dict(arguments: Any) -> dict[str, Any]:
    return coerce_tool_arguments_dict(arguments)


def _url_is_anthropic(base_url: str | None) -> bool:
    return isinstance(base_url, str) and "anthropic.com" in base_url.strip().lower()


def _url_is_google_gemini_native(base_url: str | None) -> bool:
    if not isinstance(base_url, str):
        return False
    lowered = base_url.strip().lower().rstrip("/")
    return (
        "googleapis.com" in lowered
        or lowered.endswith("/v1beta")
        or "/v1beta/" in lowered
        or ":generatecontent" in lowered
        or ":streamgeneratecontent" in lowered
    )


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


class _ReasoningStreamTracker:
    """Tracks incremental reasoning text and elapsed duration during one step."""

    __slots__ = ("_chunks", "_started_at", "_ended_at", "_chars", "_max_chars")

    def __init__(self, *, max_chars: int = MAX_STREAM_REASONING_CHARS) -> None:
        self._chunks: list[str] = []
        self._started_at: float | None = None
        self._ended_at: float | None = None
        self._chars = 0
        self._max_chars = max_chars

    def push(self, piece: str) -> dict[str, Any] | None:
        if not piece:
            return None
        now = time.perf_counter()
        if self._started_at is None:
            self._started_at = now
        self._ended_at = now
        if self._chars < self._max_chars:
            clipped = piece[: self._max_chars - self._chars]
            if clipped:
                self._chunks.append(clipped)
                self._chars += len(clipped)
        return {
            "type": "reasoning_delta",
            "delta": piece,
            "duration_ms": self.duration_ms or 0,
        }

    @property
    def text(self) -> str:
        return "".join(self._chunks).strip()

    @property
    def duration_ms(self) -> int | None:
        if self._started_at is None or self._ended_at is None:
            return None
        return max(0, int((self._ended_at - self._started_at) * 1000))


def _extract_reasoning_field_text(source: Any) -> str:
    return extract_reasoning_field_text(source)


def _extract_responses_reasoning_item_text(item: Any) -> str:
    parts: list[str] = []
    for attr in ("summary", "content"):
        entries = item.get(attr) if isinstance(item, dict) else _get_field(item, attr, None)
        if isinstance(entries, str) and entries.strip():
            parts.append(entries.strip())
        elif isinstance(entries, list):
            for entry in entries:
                if isinstance(entry, str) and entry.strip():
                    parts.append(entry.strip())
                else:
                    text = entry.get("text") if isinstance(entry, dict) else _get_field(entry, "text", None)
                    if isinstance(text, str) and text.strip():
                        parts.append(text.strip())
    return "\n".join(parts).strip()


def _finalize_parsed_response(
    content: str,
    tool_calls: list[dict[str, Any]],
    *,
    usage_source: Any = None,
    provider_reasoning: dict[str, Any] | None = None,
    stop_reason: str | None = None,
    reasoning_text: str | None = None,
    reasoning_duration_ms: int | None = None,
) -> dict[str, Any]:
    parsed: dict[str, Any] = {"content": content, "tool_calls": tool_calls}
    if usage_source is not None and (usage_payload := _usage_payload(usage_source)) is not None:
        parsed["usage"] = usage_payload
    if provider_reasoning:
        parsed["provider_reasoning"] = provider_reasoning
    if stop_reason:
        parsed["stop_reason"] = stop_reason
    cleaned_reasoning = str(reasoning_text or "").strip()
    if cleaned_reasoning:
        parsed["reasoning_text"] = cleaned_reasoning[:MAX_STREAM_REASONING_CHARS]
    if isinstance(reasoning_duration_ms, int) and reasoning_duration_ms >= 0:
        parsed["reasoning_duration_ms"] = reasoning_duration_ms
    return parsed


def _format_openai_messages(
    messages: list[dict[str, Any]], *, attachments: list[dict[str, Any]] | None = None, vision_enabled: bool = False, strict_single_system: bool = False,
) -> list[dict[str, Any]]:
    """Translate canonical OpenAI-format history to the OpenAI SDK shape."""
    messages = expand_tool_image_messages(messages, vision_enabled=vision_enabled)
    formatted: list[dict[str, Any]] = []
    last_user_index = _last_index_with_role(messages, "user")
    image_parts = (
        [{"type": "image_url", "image_url": {"url": f"data:{mime};base64,{data}"}} for mime, data in _iter_image_attachments(attachments)]
        if vision_enabled else []
    )
    saw_system = False
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role == "control":
            formatted.append({"role": "user" if strict_single_system else "system", "content": str(msg.get("content") or "")})
        elif role == "system":
            target_role = "user" if (strict_single_system and (saw_system or bool(formatted))) else "system"
            if target_role == "system":
                saw_system = True
            formatted.append({"role": target_role, "content": str(msg.get("content") or "")})
        elif role == "tool":
            formatted.append({"role": "tool", "tool_call_id": str(msg.get("tool_call_id") or ""), "content": str(msg.get("content") or "")})
        elif role == "assistant" and msg.get("tool_calls"):
            raw_calls = [
                {**c, "type": "function", "function": {"name": str(n or ""), "arguments": _ensure_json_arguments(a)}}
                for c in (msg.get("tool_calls") or []) if isinstance(c, dict) for n, a in [_call_name_and_args(c)]
            ]
            entry: dict[str, Any] = {"role": "assistant", "content": str(msg.get("content") or ""), "tool_calls": raw_calls}
            pr = msg.get("_provider_reasoning")
            rc = pr.get("openai_reasoning_content") if isinstance(pr, dict) else msg.get("reasoning_content")
            if isinstance(rc, str) and rc:
                entry["reasoning_content"] = rc
            formatted.append(entry)
        elif role == "user":
            text_value, inline_images = _extract_message_text_and_images(msg.get("content"))
            user_images = [{"type": "image_url", "image_url": {"url": f"data:{m};base64,{d}"}} for m, d in inline_images] if vision_enabled else []
            if image_parts and index == last_user_index:
                user_images.extend(image_parts)
            formatted.append({"role": "user", "content": ([*([{"type": "text", "text": text_value}] if text_value else []), *user_images] if user_images else text_value)})
        else:
            text_value, _ = _extract_message_text_and_images(msg.get("content"))
            formatted.append({"role": role, "content": text_value})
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
    return deduplicate_tool_call_ids(parsed)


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


def _parse_openai_chat_response(
    response: Any,
    *,
    extract_inline_think: bool = False,
) -> dict[str, Any]:
    if isinstance(response, str):
        return {"content": _visible_model_text(response), "tool_calls": []}
    choices = _get_field(response, "choices", None)
    choice = choices[0] if isinstance(choices, list) and choices else choices
    message = (_get_field(choice, "message", None) if choice is not None else None) or choice or response
    tool_calls = _extract_openai_tool_calls(message)
    if not tool_calls:
        raw_msg_content = _get_field(message, "content", None)
        if isinstance(raw_msg_content, str):
            tool_calls = extract_dsml_tool_calls(raw_msg_content)
    finish_reason: str | None = None
    if choice is not None:
        raw_finish = _get_field(choice, "finish_reason", None)
        if not isinstance(raw_finish, str):
            raw_finish = _get_field(choice, "finishReason", None)
        if isinstance(raw_finish, str) and raw_finish.strip():
            finish_reason = raw_finish.strip()
    rc = _get_field(message, "reasoning_content", None)
    reasoning_text = _extract_reasoning_field_text(message)
    if not reasoning_text and extract_inline_think:
        raw_content = _get_field(message, "content", None)
        if isinstance(raw_content, str):
            reasoning_text = extract_think_blocks_text(raw_content)
    stop_reason = "length" if _finish_reason_is_truncated(finish_reason) else ("tool_calls" if tool_calls else finish_reason)
    return _finalize_parsed_response(
        _openai_chat_visible_text(message), tool_calls, usage_source=response,
        provider_reasoning={"openai_reasoning_content": rc} if isinstance(rc, str) and rc else None,
        stop_reason=stop_reason,
        reasoning_text=reasoning_text or None,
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
    messages = expand_tool_image_messages(messages, vision_enabled=vision_enabled)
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
            text_value, inline_images = _extract_message_text_and_images(msg.get("content"))
            user_urls = [f"data:{m};base64,{d}" for m, d in inline_images] if (role == "user" and vision_enabled) else []
            if role == "user" and index == last_user_index and image_urls:
                user_urls.extend(image_urls)
            if role == "user" and user_urls:
                image_item = openai_responses_input_image_parts(prompt=text_value, image_url=user_urls[0])[0]
                image_item["content"].extend({"type": "input_image", "image_url": url} for url in user_urls[1:])
                input_items.append(image_item)
            else:
                input_items.append({"role": role, "content": text_value})
    return "\n\n".join(instructions), input_items


def _parse_openai_responses_response(
    response: Any,
    *,
    extract_inline_think: bool = False,
) -> dict[str, Any]:
    direct_text = _get_field(response, "output_text", None)
    message_text_parts: list[str] = []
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
                    message_text_parts.append(str(_get_field(ci, "text", "") or ""))
        elif item_type in {"function_call", "tool_call"} and (name := str(_get_field(item, "name", "") or "")):
            call_id = str(_get_field(item, "call_id", None) or _get_field(item, "id", None) or "")
            tool_calls.append({"id": call_id, "name": name, "arguments": _get_field(item, "arguments", None) or "{}"})
    tool_calls = deduplicate_tool_call_ids(tool_calls)
    raw_joined = "".join(message_text_parts) if message_text_parts else (str(direct_text) if isinstance(direct_text, str) else "")
    reasoning_segments = [
        seg for item in reasoning_items if (seg := _extract_responses_reasoning_item_text(item))
    ]
    if not reasoning_segments and extract_inline_think:
        if think_text := extract_think_blocks_text(raw_joined):
            reasoning_segments.append(think_text)
    status = str(_get_field(response, "status", "") or "").strip().lower()
    incomplete_details = _get_field(response, "incomplete_details", None)
    incomplete_reason = _get_field(incomplete_details, "reason", None) if incomplete_details is not None else None
    truncated = status == "incomplete" or _finish_reason_is_truncated(
        str(incomplete_reason) if isinstance(incomplete_reason, str) else None
    )
    return _finalize_parsed_response(
        _visible_model_text(raw_joined), tool_calls, usage_source=response,
        provider_reasoning={"responses_reasoning_items": reasoning_items} if reasoning_items else None,
        stop_reason="length" if truncated else ("tool_calls" if tool_calls else None),
        reasoning_text="\n\n".join(reasoning_segments) if reasoning_segments else None,
    )


def _format_gemini_payload(
    messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None, *,
    temperature: float = 0.7, max_tokens: int = 1024,
    attachments: list[dict[str, Any]] | None = None, vision_enabled: bool = False,
) -> dict[str, Any]:
    messages = expand_tool_image_messages(messages, vision_enabled=vision_enabled)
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
            tool_call_id = str(msg.get("tool_call_id") or "").strip()
            fn_resp: dict[str, Any] = {"name": str(msg.get("name") or tool_call_id or ""), "response": {"content": str(msg.get("content") or "")}, **({"id": tool_call_id} if tool_call_id else {})}
            fn_part = {"functionResponse": fn_resp}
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
                call_id = str(call.get("id") or "").strip() if isinstance(call, dict) else ""
                fc_part: dict[str, Any] = {"functionCall": {"name": str(name or ""), "args": _coerce_to_dict(arguments), **({"id": call_id} if call_id else {})}}
                if isinstance(sigs, list) and call_idx < len(sigs) and isinstance(sigs[call_idx], str) and sigs[call_idx]:
                    fc_part["thoughtSignature"] = sigs[call_idx]
                parts.append(fc_part)
            if parts:
                contents.append({"role": "model", "parts": parts})
        elif role == "user":
            text_value, inline_images = _extract_message_text_and_images(msg.get("content"))
            user_images = [{"inlineData": {"mimeType": m, "data": d}} for m, d in inline_images] if vision_enabled else []
            if image_parts and index == last_user_index:
                user_images.extend(image_parts)
            user_parts: list[dict[str, Any]] = [{"text": text_value}] if (text_value or not user_images) else []
            user_parts.extend(user_images)
            contents.append({"role": "user", "parts": user_parts})
    payload: dict[str, Any] = {"contents": contents, "generationConfig": {"temperature": temperature, "maxOutputTokens": max_tokens}}
    if system_parts:
        payload["systemInstruction"] = {"parts": [{"text": "\n\n".join(system_parts)}]}
    if tools:
        payload["tools"] = [{"functionDeclarations": tools}]
    return payload


def _parse_gemini_response(
    payload: dict[str, Any],
    *,
    extract_inline_think: bool = False,
) -> dict[str, Any]:
    text_parts: list[str] = []
    thought_parts: list[str] = []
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
            if not isinstance(part, dict):
                continue
            if part.get("thought") is True:
                if isinstance(part.get("text"), str) and part["text"]:
                    thought_parts.append(part["text"])
                continue
            if isinstance(part.get("text"), str):
                text_parts.append(part["text"])
                continue
            fc = part.get("functionCall") or part.get("function_call")
            if isinstance(fc, dict) and (name := str(fc.get("name") or "")):
                sig = part.get("thoughtSignature") or part.get("thought_signature")
                thought_signatures.append(str(sig) if isinstance(sig, str) and sig else None)
                tool_calls.append({"id": str(fc.get("id") or "").strip(), "name": name, "arguments": fc.get("args") or {}})
    tool_calls = deduplicate_tool_call_ids(tool_calls)
    raw_joined = "".join(text_parts)
    reasoning_text = "".join(thought_parts).strip()
    if not reasoning_text and extract_inline_think:
        reasoning_text = extract_think_blocks_text(raw_joined)
    return _finalize_parsed_response(
        _visible_model_text(raw_joined), tool_calls, usage_source=payload,
        provider_reasoning={"gemini_thought_signatures": thought_signatures} if any(thought_signatures) else None,
        stop_reason="length" if _finish_reason_is_truncated(finish_reason) else ("tool_calls" if tool_calls else None),
        reasoning_text=reasoning_text or None,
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
    if merge_tool_results and converted and converted[-1].get("role") == "user" and isinstance(converted[-1].get("content"), list):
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
    active_tool_imgs = collect_active_tool_images(messages) if vision_enabled else {}
    for index, msg in enumerate(messages):
        role = str(msg.get("role") or "")
        if role == "control":
            if ctrl_text := str(msg.get("content") or "").strip():
                _append_anthropic_user_blocks(converted, [{"type": "text", "text": ctrl_text}], merge_tool_results=True)
        elif role == "system":
            system_parts.append(str(msg.get("content") or ""))
        elif role == "tool":
            _append_anthropic_user_blocks(
                converted, [{"type": "tool_result", "tool_use_id": str(msg.get("tool_call_id") or msg.get("name") or ""), "content": anthropic_tool_result_content(str(msg.get("content") or ""), active_tool_imgs.get(index))}],
                merge_tool_results=True,
            )
        elif role == "assistant":
            blocks: list[dict[str, Any]] = []
            pr = msg.get("_provider_reasoning")
            if isinstance(pr, dict) and isinstance(pr.get("anthropic_blocks"), list):
                for tb in pr["anthropic_blocks"]:
                    if not isinstance(tb, dict):
                        continue
                    bt = tb.get("type")
                    if bt == "thinking" and isinstance(tb.get("signature"), str) and tb["signature"]:
                        blocks.append(dict(tb))
                    elif bt == "redacted_thinking" and isinstance(tb.get("data"), str):
                        blocks.append(dict(tb))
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
            text_value, inline_images = _extract_message_text_and_images(msg.get("content"))
            user_blocks: list[dict[str, Any]] = [{"type": "text", "text": text_value}] if text_value else []
            if vision_enabled and inline_images:
                user_blocks.extend({"type": "image", "source": {"type": "base64", "media_type": m, "data": d}} for m, d in inline_images)
            if image_blocks and index == last_user_index:
                user_blocks.extend(image_blocks)
            if user_blocks:
                prev_has_tool_result = bool(
                    converted
                    and converted[-1].get("role") == "user"
                    and isinstance(converted[-1].get("content"), list)
                    and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in converted[-1]["content"])
                )
                _append_anthropic_user_blocks(converted, user_blocks, merge_tool_results=prev_has_tool_result)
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
        tier_boundary = "\n\n## Learner Profile"
        if tier_boundary in system_text:
            prefix_part, learner_part = system_text.split(tier_boundary, 1)
            system_blocks: list[dict[str, Any]] = []
            if prefix_part.strip():
                system_blocks.append({"type": "text", "text": prefix_part, "cache_control": {"type": "ephemeral"}})
            system_blocks.append({"type": "text", "text": f"{tier_boundary[2:]}{learner_part}", "cache_control": {"type": "ephemeral"}})
            payload["system"] = system_blocks
        else:
            payload["system"] = [{"type": "text", "text": system_text, "cache_control": {"type": "ephemeral"}}]
    if tools:
        payload["tools"] = tools
    if stream:
        payload["stream"] = True
    return payload


def _parse_anthropic_response(
    payload: dict[str, Any],
    *,
    extract_inline_think: bool = False,
) -> dict[str, Any]:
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
        elif bt == "tool_use" and (tname := str(block.get("name") or "")):
            tool_calls.append({"id": str(block.get("id") or ""), "name": tname, "arguments": block.get("input") or {}})
    tool_calls = deduplicate_tool_call_ids(tool_calls)
    sr = payload.get("stop_reason")
    raw_joined = "".join(text_parts)
    thinking_text = "\n\n".join(
        str(tb.get("thinking") or "").strip()
        for tb in thinking_blocks
        if tb.get("type") == "thinking" and str(tb.get("thinking") or "").strip()
    )
    if not thinking_text and extract_inline_think:
        thinking_text = extract_think_blocks_text(raw_joined)
    return _finalize_parsed_response(
        _visible_model_text(raw_joined), tool_calls, usage_source=payload,
        provider_reasoning={"anthropic_blocks": thinking_blocks} if thinking_blocks else None,
        stop_reason="length" if isinstance(sr, str) and _finish_reason_is_truncated(sr) else ("tool_calls" if tool_calls else None),
        reasoning_text=thinking_text or None,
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
