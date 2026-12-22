"""Bind :class:`~app.llm.provider_service.ProviderService` to
:class:`~app.llm.agent_loop.CoachAgentLoop`.

Translates Trainer's canonical OpenAI-format history into each provider protocol's
native request (OpenAI Chat Completions, OpenAI Responses, Anthropic Messages,
and Gemini GenerateContent) and normalizes responses + SSE streams back into
canonical agent-loop events.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing
from typing import Any, cast
from urllib.parse import quote, urlsplit

import httpx as httpx

from .agent_binding_codecs import (
    ANTHROPIC_API_VERSION,
    ANTHROPIC_VISIBLE_REPLY_RETRY_HINT,
    MAX_STREAM_REASONING_CHARS,
    OPENAI_VISIBLE_REPLY_RETRY_HINT,
    _anthropic_image_blocks,  # noqa: F401
    _anthropic_response_indicates_protocol_mismatch,
    _anthropic_visible_retry_payload,
    _ensure_json_arguments,
    _extract_reasoning_field_text,
    _extract_responses_reasoning_item_text,
    _format_anthropic_payload,
    _format_gemini_payload,
    _format_openai_messages,
    _format_openai_responses_input,
    _get_field,
    _iter_sse_json_events,
    _iterate_and_close_provider_stream,
    _openai_tool_payload,
    _openai_visible_retry_messages,
    _parse_anthropic_response,
    _parse_gemini_response,
    _parse_openai_chat_response,
    _parse_openai_responses_response,
    _ReasoningStreamTracker,
    _requested_protocol_is_gemini,
    _serialize_responses_reasoning_item,
    _split_anthropic_messages,  # noqa: F401
    _StreamWhitespaceTrimmer,
    _url_is_anthropic,
    _url_is_google_gemini_native,
    _usage_payload,
    attachments_supported,
    resolve_agent_protocol,
)
from .agent_binding_retry import merge_anthropic_stream_usage
from .agent_loop import AgentProvider, CoachAgentLoop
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
    ANTHROPIC_ADAPTIVE_THINKING_REPAIR,
    GEMINI_INCLUDE_THOUGHTS_OMIT_REPAIR,
    OPENAI_RESPONSES_REASONING_OMIT_REPAIR,
    OPENAI_RESPONSES_SUMMARY_OMIT_REPAIR,
    anthropic_adaptive_thinking_payload,
    apply_reasoning_effort_to_payload,
    clamp_anthropic_thinking_budget,
    clamp_wire_thinking_budget,
    learned_param_repairs,
    remember_param_repairs,
    response_rejects_gemini_include_thoughts,
    response_rejects_responses_reasoning,
    response_rejects_responses_reasoning_summary,
    response_requires_anthropic_adaptive_thinking,
)
from .provider.wire_policy import apply_official_wire_policy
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
from .tool_handlers.argument_parsing import deduplicate_tool_call_ids

logger = logging.getLogger("trainer.llm.agent_binding")

TRANSPORT_TIMEOUT_MARGIN_SECONDS = 5.0
# The agent loop owns cancellation; native transport timeouts must not preempt it.
DEFAULT_REQUEST_TIMEOUT_SECONDS = CoachAgentLoop.MAX_STEP_TIMEOUT_SECONDS + TRANSPORT_TIMEOUT_MARGIN_SECONDS
ANTHROPIC_VISIBLE_REPLY_RETRY_ATTEMPTS = 2
OPENAI_VISIBLE_REPLY_RETRY_ATTEMPTS = 2
#: Ceiling for recovering truncated reasoning or tool arguments in one retry.
OPENAI_TRUNCATED_OUTPUT_RETRY_MAX_TOKENS = 32768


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
        assessment = assess_provider_error(self._protocol, body, status_code=status_code, api_key=self._api_key_for_diagnostics())
        category, retryable = assessment.category, assessment.retryable
        if category == "provider_error":
            if status_code in {401, 403}:
                category, retryable = "invalid_key_or_permission", False
            elif status_code == 402:
                category, retryable = "quota_exhausted", False
            elif status_code == 429:
                category, retryable = "rate_limit", True
        detail = assessment.diagnostic if category == "protocol_mismatch" else f"Provider request failed (HTTP {status_code})."
        return ProviderRuntimeResponseError(category=category, detail=detail, retryable=retryable, status_code=status_code)

    def _sse_error_failure(self, event: dict[str, Any], *, protocol: str) -> ProviderRuntimeResponseError:
        raw_error = event.get("error")
        err_dict = raw_error if isinstance(raw_error, dict) else {}
        raw_code = err_dict.get("code")
        status_code = int(raw_code) if isinstance(raw_code, int) and not isinstance(raw_code, bool) and raw_code >= 400 else None
        assessment = assess_provider_error(protocol, event, status_code=status_code, api_key=self._api_key_for_diagnostics())
        category, retryable = assessment.category, assessment.retryable
        err_type = str(err_dict.get("type") or err_dict.get("status") or event.get("type") or "").strip().lower()
        if category == "provider_error":
            if err_type in {"rate_limit_error", "resource_exhausted"} or status_code == 429:
                category, retryable = "rate_limit", True
            elif err_type in {"overloaded_error", "unavailable", "internal", "api_error"} or (status_code is not None and status_code >= 500):
                category, retryable = "upstream_unavailable", True
            elif err_type in {"authentication_error", "permission_error", "permission_denied", "unauthenticated"} or status_code in {401, 403}:
                category, retryable = "invalid_key_or_permission", False
        raw_message = str(err_dict.get("message") or "").strip() if err_dict else (str(raw_error).strip() if isinstance(raw_error, str) else "")
        safe_message = safe_provider_diagnostic(raw_message, api_key=self._api_key_for_diagnostics()) if raw_message else ""
        detail = safe_message or assessment.diagnostic or f"Provider {protocol} stream reported an error."
        return ProviderRuntimeResponseError(category=category, detail=detail, retryable=retryable, status_code=status_code)

    @staticmethod
    def _premature_eof_failure(*, protocol: str) -> ProviderRuntimeResponseError:
        return ProviderRuntimeResponseError(
            category="truncated_or_empty",
            detail=f"Provider {protocol} stream ended unexpectedly before completion.",
            retryable=True,
        )

    # -- protocol dispatch ---------------------------------------------------

    async def _call(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None) -> dict[str, Any]:
        from .agent_binding_retry import run_with_transient_retry

        dispatch = {
            "anthropic_messages": self._anthropic_call,
            "openai_responses": self._openai_responses_call,
            "gemini_generate_content": self._gemini_call,
        }.get(self._protocol, self._openai_chat_call)
        return await run_with_transient_retry(lambda: dispatch(messages, tools))

    async def _call_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncGenerator[dict[str, Any], None]:
        from .agent_binding_retry import stream_with_transient_retry

        dispatch = {
            "anthropic_messages": self._anthropic_stream,
            "openai_responses": self._openai_responses_stream,
            "gemini_generate_content": self._gemini_stream,
        }.get(self._protocol, self._openai_chat_stream)
        async with aclosing(stream_with_transient_retry(lambda: dispatch(messages, tools))) as stream:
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
        return deduplicate_tool_call_ids(
            [{"id": item["id"] or item["name"], "name": item["name"], "arguments": item["arguments"]} for item in items if item["name"]]
        )

    def _drain_filter_reasoning(
        self,
        reasoning_filter: ReasoningBlockFilter,
        reasoning_tracker: _ReasoningStreamTracker,
        emitted_reasoning: bool,
    ) -> tuple[bool, list[dict[str, Any]]]:
        events: list[dict[str, Any]] = []
        if (think_piece := reasoning_filter.consume_reasoning()) and self._emit_activity:
            if not emitted_reasoning:
                emitted_reasoning = True
                events.append({"type": "provider_activity", "phase": "model_reasoning"})
            if r_event := reasoning_tracker.push(think_piece):
                events.append(r_event)
        return emitted_reasoning, events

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
        reasoning_text: str | None = None,
        reasoning_duration_ms: int | None = None,
    ) -> dict[str, Any]:
        normalized = self._validated_result(
            raw_response, {"content": content, "tool_calls": tool_calls}, protocol=protocol
        )
        is_truncated = _finish_reason_is_truncated(finish_reason) if truncated is None else truncated
        event: dict[str, Any] = {
            "type": "final",
            "content": normalized["content"],
            "tool_calls": tool_calls,
            "stop_reason": "length" if is_truncated else ("tool_calls" if tool_calls else "stop"),
        }
        if usage is not None:
            event["usage"] = usage
        if provider_reasoning:
            event["provider_reasoning"] = provider_reasoning
        cleaned_reasoning = str(reasoning_text or "").strip()
        if cleaned_reasoning:
            event["reasoning_text"] = cleaned_reasoning[:MAX_STREAM_REASONING_CHARS]
        if isinstance(reasoning_duration_ms, int) and reasoning_duration_ms >= 0:
            event["reasoning_duration_ms"] = reasoning_duration_ms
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

    async def _responses_without_rejected_temp(
        self,
        fn: Callable[..., Awaitable[Any]],
        candidate: str,
        kwargs: dict[str, Any],
    ) -> Any:
        attempt_kwargs = dict(kwargs)
        for _ in range(3):
            try:
                return await fn(model=candidate, **attempt_kwargs)
            except Exception as exc:  # noqa: BLE001
                if "temperature" in attempt_kwargs and "temperature" in str(exc).lower():
                    attempt_kwargs.pop("temperature", None)
                    continue
                reasoning_cfg = attempt_kwargs.get("reasoning")
                if (
                    isinstance(reasoning_cfg, dict)
                    and "summary" in reasoning_cfg
                    and response_rejects_responses_reasoning_summary(exc)
                ):
                    remember_param_repairs(
                        getattr(self._provider_service, "_config", None),
                        (OPENAI_RESPONSES_SUMMARY_OMIT_REPAIR,),
                    )
                    next_reasoning = {k: v for k, v in reasoning_cfg.items() if k != "summary"}
                    if next_reasoning:
                        attempt_kwargs["reasoning"] = next_reasoning
                    else:
                        attempt_kwargs.pop("reasoning", None)
                    continue
                if "reasoning" in attempt_kwargs and response_rejects_responses_reasoning(exc):
                    remember_param_repairs(
                        getattr(self._provider_service, "_config", None),
                        (OPENAI_RESPONSES_REASONING_OMIT_REPAIR,),
                    )
                    attempt_kwargs.pop("reasoning", None)
                    continue
                raise
        return await fn(model=candidate, **attempt_kwargs)

    async def _openai_responses_call(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        client = self._provider_service._get_client()  # noqa: SLF001
        kwargs = self._responses_request_kwargs(messages, tools)
        model = self._provider_service._resolve_model()  # noqa: SLF001

        async def _attempt(candidate: str) -> dict[str, Any]:
            response = await self._responses_without_rejected_temp(client.responses.create, candidate, kwargs)
            return self._validated_result(
                response,
                _parse_openai_responses_response(response, extract_inline_think=self._emit_activity),
            )

        return await self._run_openai_candidates(model, _attempt, label="OpenAI Responses")

    async def _openai_responses_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncGenerator[dict[str, Any], None]:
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
        reasoning_tracker = _ReasoningStreamTracker()
        emitted_reasoning, emitted_tool_drafts = False, set()
        reasoning_items: list[dict[str, Any]] = []
        tool_call_state: dict[int, dict[str, Any]] = {}
        saw_incomplete = False
        saw_terminal_event = False
        saw_any_event = False
        final_response: Any = None
        try:
            async for event in _iterate_provider_stream_with_cancellation(
                response_stream, None, idle_timeout=STREAM_IDLE_TIMEOUT_SECONDS
            ):
                saw_any_event = True
                event_type = str(getattr(event, "type", "") or "")
                if "reasoning" in event_type:
                    if not emitted_reasoning:
                        emitted_reasoning = True
                        if self._emit_activity:
                            yield {"type": "provider_activity", "phase": "model_reasoning"}
                    raw_rdelta = getattr(event, "delta", None)
                    if isinstance(raw_rdelta, str) and raw_rdelta:
                        if r_event := reasoning_tracker.push(raw_rdelta):
                            yield r_event
                    elif event_type.endswith(".done") and not reasoning_tracker.text:
                        raw_done_text = getattr(event, "text", None)
                        if isinstance(raw_done_text, str) and raw_done_text:
                            if r_event := reasoning_tracker.push(raw_done_text):
                                yield r_event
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
                                if not reasoning_tracker.text:
                                    if item_text := _extract_responses_reasoning_item_text(serialized):
                                        if r_event := reasoning_tracker.push(item_text):
                                            yield r_event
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
                    if isinstance(arguments, str) and arguments:
                        slot["arguments"] = arguments
                    elif arguments is not None and not isinstance(arguments, str):
                        slot["arguments"] = _ensure_json_arguments(arguments)
                elif event_type == "response.output_text.delta":
                    if piece := str(getattr(event, "delta", "") or ""):
                        filtered_piece = reasoning_filter.push(piece)
                        emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
                        for r_ev in r_evs:
                            yield r_ev
                        if visible_piece := trimmer.push(filtered_piece):
                            text_buffer += visible_piece
                            yield {"type": "delta", "delta": visible_piece}
                elif event_type == "response.function_call_arguments.delta":
                    if piece := str(getattr(event, "delta", "") or ""):
                        index = int(getattr(event, "output_index", 0) or 0)
                        tool_call_state.setdefault(index, {"id": "", "name": "", "arguments": ""})["arguments"] += piece
                elif event_type == "response.function_call_arguments.done":
                    done_args = getattr(event, "arguments", None)
                    if isinstance(done_args, str) and done_args:
                        index = int(getattr(event, "output_index", 0) or 0)
                        tool_call_state.setdefault(index, {"id": "", "name": "", "arguments": ""})["arguments"] = done_args
                elif event_type == "response.completed":
                    saw_terminal_event = True
                    final_response = getattr(event, "response", None) or final_response
                    break
                elif event_type == "response.incomplete":
                    saw_terminal_event = True
                    saw_incomplete = True
                    final_response = getattr(event, "response", None) or final_response
                    break
                elif event_type in {"response.failed", "error"}:
                    resp_obj = getattr(event, "response", None)
                    err_obj = getattr(event, "error", None) or (
                        _get_field(resp_obj, "error", None) if resp_obj is not None else None
                    )
                    err_payload: dict[str, Any] = {"type": event_type}
                    if isinstance(err_obj, dict):
                        err_payload["error"] = err_obj
                    elif err_obj is not None:
                        err_payload["error"] = {
                            "type": str(_get_field(err_obj, "type", "") or _get_field(err_obj, "code", "") or event_type),
                            "message": str(_get_field(err_obj, "message", "") or str(err_obj)),
                        }
                    else:
                        err_payload["error"] = {"type": event_type, "message": str(getattr(event, "message", "") or "Response failed.")}
                    raise self._sse_error_failure(err_payload, protocol="openai_responses")
            if saw_terminal_event:
                final_response = await response_stream.get_final_response() or final_response
        finally:
            await response_stream_cm.__aexit__(None, None, None)

        flushed_piece = reasoning_filter.flush()
        emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
        for r_ev in r_evs:
            yield r_ev
        if tail := trimmer.push(flushed_piece):
            text_buffer += tail
            yield {"type": "delta", "delta": tail}
        final_status = str(_get_field(final_response, "status", "") or "").strip().lower()
        if not saw_terminal_event and final_status not in {"completed", "incomplete"} and (saw_any_event or text_buffer or tool_call_state):
            raise self._premature_eof_failure(protocol="openai_responses")
        tool_calls = self._ordered_tool_calls(tool_call_state, sort_keys=True)
        if not tool_calls and tools:
            tool_calls = reasoning_filter.consume_captured_tool_calls()
        if not reasoning_items and final_response is not None:
            final_pr = _parse_openai_responses_response(final_response).get("provider_reasoning")
            if isinstance(final_pr, dict) and isinstance(final_pr.get("responses_reasoning_items"), list):
                reasoning_items = list(final_pr["responses_reasoning_items"])
        final_reasoning_text = reasoning_tracker.text
        if not final_reasoning_text and reasoning_items:
            final_reasoning_text = "\n\n".join(
                seg for ri in reasoning_items if (seg := _extract_responses_reasoning_item_text(ri))
            )
        incomplete_details = _get_field(final_response, "incomplete_details", None)
        incomplete_reason = (
            _get_field(incomplete_details, "reason", None)
            if incomplete_details is not None
            else None
        )
        responses_truncated = (
            saw_incomplete
            or final_status == "incomplete"
            or _finish_reason_is_truncated(
                str(incomplete_reason) if isinstance(incomplete_reason, str) else None
            )
        )
        yield self._finalize_stream_event(
            raw_response=final_response,
            content=_visible_model_text(text_buffer),
            tool_calls=tool_calls,
            protocol="openai_responses",
            truncated=responses_truncated,
            usage=_usage_payload(final_response),
            provider_reasoning={"responses_reasoning_items": reasoning_items} if reasoning_items else None,
            reasoning_text=final_reasoning_text or None,
            reasoning_duration_ms=reasoning_tracker.duration_ms,
        )

    # -- Gemini GenerateContent ----------------------------------------------

    @staticmethod
    def _gemini_without_include_thoughts(payload: dict[str, Any]) -> dict[str, Any] | None:
        gen_cfg = payload.get("generationConfig")
        if not isinstance(gen_cfg, dict):
            return None
        tc = gen_cfg.get("thinkingConfig")
        if not isinstance(tc, dict) or "includeThoughts" not in tc:
            return None
        next_tc = {k: v for k, v in tc.items() if k != "includeThoughts"}
        next_gen_cfg = dict(gen_cfg)
        if next_tc:
            next_gen_cfg["thinkingConfig"] = next_tc
        else:
            next_gen_cfg.pop("thinkingConfig", None)
        return {**payload, "generationConfig": next_gen_cfg}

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
            if (
                response.status_code >= 400
                and response_rejects_gemini_include_thoughts(response.status_code, response.text)
                and (fallback_payload := self._gemini_without_include_thoughts(payload)) is not None
            ):
                remember_param_repairs(
                    getattr(self._provider_service, "_config", None),
                    (GEMINI_INCLUDE_THOUGHTS_OMIT_REPAIR,),
                )
                payload = fallback_payload
                response = await client.post(
                    self._gemini_endpoint(model), json=payload, headers=self._native_headers("gemini", api_key)
                )
        if response.status_code >= 400:
            raise self._http_failure(status_code=response.status_code, body=response.text)
        body = response.json()
        return self._validated_result(
            body,
            _parse_gemini_response(body, extract_inline_think=self._emit_activity),
        )

    async def _gemini_stream(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncGenerator[dict[str, Any], None]:
        api_key, model = self._native_credentials("Gemini GenerateContent", "gemini-2.0-flash")
        payload = self._apply_gemini_request_defaults(
            _format_gemini_payload(
                messages, tools, temperature=self._temperature, max_tokens=self._max_tokens,
                attachments=self._attachments, vision_enabled=self._vision_enabled,
            )
        )
        text_buffer, reasoning_filter, trimmer = "", ReasoningBlockFilter(), _StreamWhitespaceTrimmer()
        reasoning_tracker = _ReasoningStreamTracker()
        emitted_reasoning = False
        finish_reason: str | None = None
        done = [False]
        saw_done_marker = [False]
        last_usage_event: dict[str, Any] | None = None
        tool_call_entries: list[dict[str, Any]] = []
        thought_signatures: list[str | None] = []
        async with self._async_http_client() as client:
            for _attempt in range(2):
                async with client.stream(
                    "POST", self._gemini_endpoint(model, stream=True),
                    json=payload, headers=self._native_headers("gemini", api_key),
                ) as response:
                    if response.status_code >= 400:
                        body = await response.aread()
                        body_text = body.decode("utf-8", errors="replace")
                        if (
                            _attempt == 0
                            and response_rejects_gemini_include_thoughts(response.status_code, body_text)
                            and (fallback_payload := self._gemini_without_include_thoughts(payload)) is not None
                        ):
                            remember_param_repairs(
                                getattr(self._provider_service, "_config", None),
                                (GEMINI_INCLUDE_THOUGHTS_OMIT_REPAIR,),
                            )
                            payload = fallback_payload
                            continue
                        raise self._http_failure(status_code=response.status_code, body=body_text)
                    async with aclosing(
                        _iter_sse_json_events(
                            response,
                            finish_seen=lambda d=done: d[0],
                            on_done=lambda m=saw_done_marker: m.__setitem__(0, True),
                        )
                    ) as sse_events:
                        async for event in sse_events:
                            if event.get("_sse_event") == "error" or event.get("error") is not None:
                                raise self._sse_error_failure(event, protocol="gemini_generate_content")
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
                                        thought_text = part.get("text")
                                        if isinstance(thought_text, str) and thought_text:
                                            if r_event := reasoning_tracker.push(thought_text):
                                                yield r_event
                                        continue
                                    piece = part.get("text")
                                    if isinstance(piece, str) and piece:
                                        filtered_piece = reasoning_filter.push(piece)
                                        emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
                                        for r_ev in r_evs:
                                            yield r_ev
                                        if visible_piece := trimmer.push(filtered_piece):
                                            text_buffer += visible_piece
                                            yield {"type": "delta", "delta": visible_piece}
                                    fc = part.get("functionCall") or part.get("function_call")
                                    if not isinstance(fc, dict) or not (name := str(fc.get("name") or "")):
                                        continue
                                    call_id = str(fc.get("id") or "")
                                    args = fc.get("args") if fc.get("args") is not None else fc.get("arguments")
                                    sig = part.get("thoughtSignature") or part.get("thought_signature")
                                    resolved_sig = str(sig) if isinstance(sig, str) and sig else None
                                    matched_pair = (
                                        next(((idx, e) for idx, e in enumerate(tool_call_entries) if call_id and e.get("id") == call_id), None)
                                        if call_id else None
                                    )
                                    if matched_pair is None:
                                        tool_call_entries.append({
                                            "id": call_id, "name": name,
                                            "arguments": dict(args) if isinstance(args, dict) else (str(args) if args is not None else {}),
                                        })
                                        thought_signatures.append(resolved_sig)
                                        if self._emit_activity:
                                            yield {"type": "provider_activity", "phase": "tool_drafting", "name": name}
                                    else:
                                        m_idx, matched = matched_pair
                                        if resolved_sig and not thought_signatures[m_idx]:
                                            thought_signatures[m_idx] = resolved_sig
                                        if isinstance(args, dict):
                                            cur = matched.get("arguments")
                                            matched["arguments"] = self._merge_record(cur, args) if isinstance(cur, dict) else dict(args)
                                        elif args is not None:
                                            matched["arguments"] = str(args)
                    flushed_piece = reasoning_filter.flush()
                    emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
                    for r_ev in r_evs:
                        yield r_ev
                    if tail := trimmer.push(flushed_piece):
                        text_buffer += tail
                        yield {"type": "delta", "delta": tail}
                    break

        if finish_reason is None and not saw_done_marker[0]:
            raise self._premature_eof_failure(protocol="gemini_generate_content")

        tool_calls = deduplicate_tool_call_ids([
            {"id": item["id"], "name": item["name"], "arguments": item["arguments"] if item["arguments"] is not None else {}}
            for item in tool_call_entries if item["name"]
        ])
        if not tool_calls and tools:
            tool_calls = reasoning_filter.consume_captured_tool_calls()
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
            reasoning_text=reasoning_tracker.text or None,
            reasoning_duration_ms=reasoning_tracker.duration_ms,
        )

    # -- OpenAI Chat Completions ---------------------------------------------

    async def _create_openai_negotiated(self, client: Any, payload: dict[str, Any]) -> Any:
        negotiated = getattr(self._provider_service, "_create_chat_completion_negotiated_async", None)
        if callable(negotiated):
            return await cast(Callable[..., Awaitable[Any]], negotiated)(client, payload)
        return await client.chat.completions.create(**payload)

    @staticmethod
    def _events_from_retry_result(
        result: dict[str, Any],
        *,
        stop_reason_override: str | None = None,
        emit_activity: bool = False,
    ) -> list[dict[str, Any]]:
        text, tools = str(result.get("content") or ""), list(result.get("tool_calls") or [])
        events: list[dict[str, Any]] = []
        raw_reasoning_text = result.get("reasoning_text")
        cleaned_reasoning = (
            raw_reasoning_text.strip()
            if isinstance(raw_reasoning_text, str) and raw_reasoning_text.strip()
            else ""
        )
        raw_duration_ms = result.get("reasoning_duration_ms")
        duration_ms = (
            int(raw_duration_ms)
            if isinstance(raw_duration_ms, int) and not isinstance(raw_duration_ms, bool) and raw_duration_ms >= 0
            else 0
        )
        if cleaned_reasoning:
            if emit_activity:
                events.append({"type": "provider_activity", "phase": "model_reasoning"})
            events.append(
                {
                    "type": "reasoning_delta",
                    "delta": cleaned_reasoning,
                    "duration_ms": duration_ms,
                }
            )
        if text:
            events.append({"type": "delta", "delta": text})
        resolved_stop = (
            stop_reason_override
            if stop_reason_override is not None
            else str(result.get("stop_reason") or "stop")
        )
        final_event: dict[str, Any] = {
            "type": "final",
            "content": text,
            "tool_calls": tools,
            "stop_reason": (
                "length"
                if _finish_reason_is_truncated(resolved_stop)
                else ("tool_calls" if tools else resolved_stop)
            ),
        }
        for optional_key in ("usage", "provider_reasoning"):
            if isinstance(result.get(optional_key), dict):
                final_event[optional_key] = result[optional_key]
        if cleaned_reasoning:
            final_event["reasoning_text"] = cleaned_reasoning
        if isinstance(raw_duration_ms, int) and not isinstance(raw_duration_ms, bool):
            final_event["reasoning_duration_ms"] = raw_duration_ms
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
                return self._validated_result(
                    response,
                    _parse_openai_chat_response(response, extract_inline_think=self._emit_activity),
                    protocol="openai_chat_completions",
                )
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
            return self._validated_result(
                response,
                _parse_openai_chat_response(response, extract_inline_think=self._emit_activity),
                protocol="openai_chat_completions",
            )
        except ProviderRuntimeResponseError:
            return None

    async def _openai_chat_call(
        self, messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        strict_single = bool(self._base_url) and "api.openai.com" not in self._base_url.lower()
        formatted = _format_openai_messages(messages, attachments=self._attachments, vision_enabled=self._vision_enabled, strict_single_system=strict_single)
        client = self._provider_service._get_client()  # noqa: SLF001
        kwargs = self._provider_service._apply_request_defaults({  # noqa: SLF001
            "messages": formatted, "temperature": self._temperature,
            "max_tokens": self._max_tokens, **_openai_tool_payload(tools),
        })
        model = self._provider_service._resolve_model()  # noqa: SLF001

        async def _attempt(candidate: str) -> dict[str, Any]:
            response = await self._create_openai_negotiated(client, {"model": candidate, **kwargs})
            parsed = _parse_openai_chat_response(response, extract_inline_think=self._emit_activity)
            if not tools and parsed.get("tool_calls"):
                parsed = {**parsed, "tool_calls": []}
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
    ) -> AsyncGenerator[dict[str, Any], None]:
        client = self._provider_service._get_client()  # noqa: SLF001
        strict_single = bool(self._base_url) and "api.openai.com" not in self._base_url.lower()
        formatted = _format_openai_messages(messages, attachments=self._attachments, vision_enabled=self._vision_enabled, strict_single_system=strict_single)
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
        reasoning_tracker = _ReasoningStreamTracker()
        emitted_reasoning, emitted_tool_drafts = False, set()
        tool_call_state: dict[int, dict[str, Any]] = {}
        raw_index_to_slot: dict[int, int] = {}
        call_id_to_slot: dict[str, int] = {}
        finish_reason: str | None = None
        saw_any_chunk = False
        done = [False]
        reasoning_content_parts: list[str] = []
        stream_usage_payload: dict[str, Any] | None = None

        async for chunk in _iterate_and_close_provider_stream(stream, finish_seen=lambda d=done: d[0]):
            saw_any_chunk = True
            if _get_field(chunk, "usage", None) is not None and (cu := _usage_payload(chunk)):
                stream_usage_payload = cu
            choices = _get_field(chunk, "choices", None)
            choice = choices[0] if isinstance(choices, list) and choices else None
            if choice is None:
                continue
            if isinstance(cf := _get_field(choice, "finish_reason", None), str) and cf.strip():
                finish_reason, done[0] = cf, True
            delta = _get_field(choice, "delta", None)
            if delta is None:
                continue
            if isinstance(rc := _get_field(delta, "reasoning_content", None), str) and rc:
                reasoning_content_parts.append(rc)
            delta_reasoning = _extract_reasoning_field_text(delta)
            if delta_reasoning:
                if not emitted_reasoning:
                    emitted_reasoning = True
                    if self._emit_activity:
                        yield {"type": "provider_activity", "phase": "model_reasoning"}
                if r_event := reasoning_tracker.push(delta_reasoning):
                    yield r_event
            elif not emitted_reasoning and any(bool(_get_field(delta, f, None)) for f in ("reasoning_content", "reasoning", "thinking")):
                emitted_reasoning = True
                if self._emit_activity:
                    yield {"type": "provider_activity", "phase": "model_reasoning"}
            piece = _get_field(delta, "content", None)
            if isinstance(piece, str) and piece:
                filtered_piece = reasoning_filter.push(piece)
                emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
                for r_ev in r_evs:
                    yield r_ev
                if visible_piece := trimmer.push(filtered_piece):
                    text_buffer += visible_piece
                    yield {"type": "delta", "delta": visible_piece}
                elif not emitted_reasoning and ("<think" in piece.lower() or not trimmer.emitted_visible):
                    emitted_reasoning = True
                    if self._emit_activity:
                        yield {"type": "provider_activity", "phase": "model_reasoning"}
            for delta_call in _get_field(delta, "tool_calls", None) or []:
                raw_index = _get_field(delta_call, "index", None)
                delta_id = str(_get_field(delta_call, "id", None) or "")
                fn = _get_field(delta_call, "function", None)
                delta_name = str(_get_field(fn, "name", None) or "") if fn is not None else ""
                if delta_id and delta_id in call_id_to_slot:
                    index = call_id_to_slot[delta_id]
                elif raw_index is not None:
                    ri = int(raw_index)
                    mapped = raw_index_to_slot.get(ri, ri)
                    existing = tool_call_state.get(mapped)
                    if existing and delta_id and existing.get("id") and existing["id"] != delta_id:
                        index = (max(tool_call_state) + 1) if tool_call_state else 0
                    else:
                        index = mapped
                    raw_index_to_slot[ri] = index
                else:
                    last_idx = max(tool_call_state) if tool_call_state else 0
                    last_slot = tool_call_state.get(last_idx)
                    starts_new = bool(
                        last_slot and (
                            (delta_id and last_slot.get("id") not in {"", delta_id})
                            or (not delta_id and delta_name and last_slot.get("name") and str(last_slot.get("arguments") or "").strip().endswith("}"))
                        )
                    )
                    index = last_idx + 1 if starts_new else last_idx
                slot = tool_call_state.setdefault(index, {"id": "", "name": "", "arguments": ""})
                if delta_id:
                    slot["id"] = delta_id
                    call_id_to_slot[delta_id] = index
                if fn is None:
                    continue
                if delta_name:
                    slot["name"] = delta_name
                    if index not in emitted_tool_drafts:
                        emitted_tool_drafts.add(index)
                        if self._emit_activity:
                            yield {"type": "provider_activity", "phase": "tool_drafting", "name": slot["name"]}
                if (delta_args := _get_field(fn, "arguments", None)) is not None and delta_args != "":
                    slot["arguments"] += str(delta_args)

        flushed_piece = reasoning_filter.flush()
        emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
        for r_ev in r_evs:
            yield r_ev
        if tail := trimmer.push(flushed_piece):
            text_buffer += tail
            yield {"type": "delta", "delta": tail}

        tool_calls = self._ordered_tool_calls(tool_call_state, sort_keys=True)
        if not tool_calls and tools:
            tool_calls = reasoning_filter.consume_captured_tool_calls()
        if not text_buffer.strip() and not tool_calls:
            if (json_fallback := extract_non_sse_json_stream_payload(stream)) is not None:
                parsed_json = _parse_openai_chat_response(json_fallback, extract_inline_think=self._emit_activity)
                json_text = trimmer.push(str(parsed_json.get("content") or ""))
                json_tools = list(parsed_json.get("tool_calls") or [])
                if json_text.strip() or json_tools:
                    for ev in self._events_from_retry_result(
                        {**parsed_json, "content": json_text, "tool_calls": json_tools},
                        emit_activity=self._emit_activity,
                    ):
                        yield ev
                    return
            if retry_result := await self._openai_visible_retry_result(client, messages=formatted, tools=tools, model=chosen_model):
                for ev in self._events_from_retry_result(
                    retry_result,
                    stop_reason_override="stop",
                    emit_activity=self._emit_activity,
                ):
                    yield ev
                return
        if not text_buffer.strip() and (not tool_calls or _finish_reason_is_truncated(finish_reason)):
            if budget_result := await self._openai_truncated_budget_retry(client, messages=formatted, tools=tools, model=chosen_model):
                for ev in self._events_from_retry_result(
                    budget_result,
                    emit_activity=self._emit_activity,
                ):
                    yield ev
                return

        if finish_reason is None and saw_any_chunk and (text_buffer.strip() or tool_calls):
            raise self._premature_eof_failure(protocol="openai_chat_completions")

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
            reasoning_text=reasoning_tracker.text or None,
            reasoning_duration_ms=reasoning_tracker.duration_ms,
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
            if adaptive_payload := self._maybe_anthropic_adaptive_retry_payload(
                payload, response.status_code, response.text
            ):
                payload = adaptive_payload
                response = await self._anthropic_post_payload(payload, api_key)
        if response.status_code >= 400:
            if _anthropic_response_indicates_protocol_mismatch(response.status_code, response.text):
                logger.info("anthropic_messages_protocol_mismatch_falling_back", extra={"status_code": response.status_code})
                if fallback_result := await self._anthropic_compatible_openai_fallback(messages, tools):
                    return fallback_result
            raise self._http_failure(status_code=response.status_code, body=response.text)
        try:
            body = response.json()
            parsed = _parse_anthropic_response(body, extract_inline_think=self._emit_activity)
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
    ) -> AsyncGenerator[dict[str, Any], None]:
        api_key, model = self._native_credentials("Anthropic", "claude-3-5-sonnet-latest")
        payload = self._apply_anthropic_request_defaults(
            _format_anthropic_payload(
                messages, tools or None, model=model, max_tokens=self._max_tokens,
                attachments=self._attachments, vision_enabled=self._vision_enabled, stream=True,
            )
        )
        text_buffer, reasoning_filter, trimmer = "", ReasoningBlockFilter(), _StreamWhitespaceTrimmer()
        reasoning_tracker = _ReasoningStreamTracker()
        emitted_reasoning = False
        tool_block_states: dict[int, dict[str, Any]] = {}
        thinking_block_states: dict[int, dict[str, Any]] = {}
        anthropic_usage_raw: dict[str, Any] = {}
        stop_reason: str | None = None
        done = [False]
        saw_message_stop = False
        saw_any_event = False

        async with self._async_http_client() as client:
            for _attempt in range(2):
                async with client.stream(
                    "POST", f"{self._anthropic_base_url}/v1/messages",
                    json=payload, headers=self._native_headers("anthropic", api_key),
                ) as response:
                    if response.status_code >= 400:
                        body_text = (await response.aread()).decode("utf-8", errors="replace")
                        if _attempt == 0 and (
                            adaptive_payload := self._maybe_anthropic_adaptive_retry_payload(
                                payload, response.status_code, body_text
                            )
                        ):
                            payload = adaptive_payload
                            continue
                        if _anthropic_response_indicates_protocol_mismatch(response.status_code, body_text):
                            logger.info("anthropic_messages_protocol_mismatch_falling_back", extra={"status_code": response.status_code})
                            if not _url_is_anthropic(self._base_url):
                                async with aclosing(self._openai_chat_stream(messages, tools)) as fallback_stream:
                                    async for event in fallback_stream:
                                        yield event
                                return
                        raise self._http_failure(status_code=response.status_code, body=body_text)
                    async with aclosing(
                        _iter_sse_json_events(response, finish_seen=lambda d=done: d[0])
                    ) as sse_events:
                        async for event in sse_events:
                            saw_any_event = True
                            event_type = str(event.get("type") or "")
                            if (
                                event_type == "error"
                                or event.get("_sse_event") == "error"
                                or event.get("error") is not None
                            ):
                                raise self._sse_error_failure(event, protocol="anthropic_messages")
                            if event_type == "message_start":
                                msg_obj = event.get("message")
                                if isinstance(msg_obj, dict) and isinstance(msg_obj.get("usage"), dict):
                                    anthropic_usage_raw.update(msg_obj["usage"])
                            elif event_type == "content_block_start":
                                block = event.get("content_block") or {}
                                block_type, block_index = str(block.get("type") or ""), int(event.get("index") or 0)
                                if block_type == "thinking":
                                    initial_thinking = str(block.get("thinking") or "")
                                    thinking_block_states[block_index] = {
                                        "type": "thinking",
                                        "thinking": initial_thinking,
                                        **({"signature": str(block["signature"])} if isinstance(block.get("signature"), str) and block["signature"] else {}),
                                    }
                                    if not emitted_reasoning:
                                        emitted_reasoning = True
                                        if self._emit_activity:
                                            yield {"type": "provider_activity", "phase": "model_reasoning"}
                                    if initial_thinking:
                                        if r_event := reasoning_tracker.push(initial_thinking):
                                            yield r_event
                                elif block_type == "redacted_thinking":
                                    thinking_block_states[block_index] = {
                                        "type": "redacted_thinking",
                                        **({"data": str(block["data"])} if isinstance(block.get("data"), str) else {}),
                                    }
                                elif block_type == "tool_use":
                                    block_name = str(block.get("name") or "")
                                    raw_input = block.get("input")
                                    init_args = _ensure_json_arguments(raw_input) if isinstance(raw_input, dict) and raw_input else ""
                                    tool_block_states[block_index] = {"id": str(block.get("id") or ""), "name": block_name, "arguments": init_args}
                                    if block_name and self._emit_activity:
                                        yield {"type": "provider_activity", "phase": "tool_drafting", "name": block_name}
                            elif event_type == "content_block_delta":
                                delta, block_index = event.get("delta") or {}, int(event.get("index") or 0)
                                delta_kind = str(delta.get("type") or "")
                                if delta_kind in {"thinking_delta", "signature_delta"}:
                                    slot = thinking_block_states.setdefault(block_index, {"type": "thinking", "thinking": ""})
                                    fk = "thinking" if delta_kind == "thinking_delta" else "signature"
                                    delta_val = str(delta.get(fk) or "")
                                    slot[fk] = str(slot.get(fk) or "") + delta_val
                                    if delta_kind == "thinking_delta" and delta_val:
                                        if not emitted_reasoning:
                                            emitted_reasoning = True
                                            if self._emit_activity:
                                                yield {"type": "provider_activity", "phase": "model_reasoning"}
                                        if r_event := reasoning_tracker.push(delta_val):
                                            yield r_event
                                elif delta_kind == "text_delta" and (piece := str(delta.get("text") or "")):
                                    filtered_piece = reasoning_filter.push(piece)
                                    emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
                                    for r_ev in r_evs:
                                        yield r_ev
                                    if visible_piece := trimmer.push(filtered_piece):
                                        text_buffer += visible_piece
                                        yield {"type": "delta", "delta": visible_piece}
                                elif delta_kind == "input_json_delta":
                                    tool_block_states.setdefault(block_index, {"id": "", "name": "", "arguments": ""})["arguments"] += str(delta.get("partial_json") or "")
                            elif event_type == "message_delta":
                                delta = event.get("delta") or {}
                                if isinstance(cs := delta.get("stop_reason"), str) and cs.strip():
                                    stop_reason, done[0] = cs, True
                                if isinstance(du := event.get("usage"), dict):
                                    merge_anthropic_stream_usage(anthropic_usage_raw, du)
                            elif event_type == "message_stop":
                                saw_message_stop = True
                                done[0] = True
                                break
                    flushed_piece = reasoning_filter.flush()
                    emitted_reasoning, r_evs = self._drain_filter_reasoning(reasoning_filter, reasoning_tracker, emitted_reasoning)
                    for r_ev in r_evs:
                        yield r_ev
                    if tail := trimmer.push(flushed_piece):
                        text_buffer += tail
                        yield {"type": "delta", "delta": tail}
                    break

        if not saw_message_stop and stop_reason is None:
            if saw_any_event or text_buffer or tool_block_states or _url_is_anthropic(self._base_url):
                raise self._premature_eof_failure(protocol="anthropic_messages")

        tool_calls = self._ordered_tool_calls(tool_block_states, sort_keys=True)
        if not tool_calls and tools:
            tool_calls = reasoning_filter.consume_captured_tool_calls()
        if not text_buffer.strip() and not tool_calls:
            if retry_result := await self._anthropic_retry_visible_result(payload, api_key):
                for ev in self._events_from_retry_result(
                    retry_result,
                    stop_reason_override="stop",
                    emit_activity=self._emit_activity,
                ):
                    yield ev
                return
            if not _url_is_anthropic(self._base_url):
                async with aclosing(self._openai_chat_stream(messages, tools)) as fallback_stream:
                    async for event in fallback_stream:
                        yield event
                return
        if _looks_like_provider_html_shell(text_buffer):
            if not _url_is_anthropic(self._base_url):
                async with aclosing(self._openai_chat_stream(messages, tools)) as fallback_stream:
                    async for event in fallback_stream:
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
            reasoning_text=reasoning_tracker.text or None,
            reasoning_duration_ms=reasoning_tracker.duration_ms,
        )

    def _anthropic_adaptive_effort(self) -> object:
        return self._usable_default(
            self._first_default(self._request_defaults(), "reasoning_effort", "reasoningEffort")
        )

    def _maybe_anthropic_adaptive_retry_payload(
        self, payload: dict[str, Any], status_code: int, body_text: str
    ) -> dict[str, Any] | None:
        thinking = payload.get("thinking")
        if not (isinstance(thinking, dict) and str(thinking.get("type") or "").strip().lower() == "enabled"):
            return None
        if not response_requires_anthropic_adaptive_thinking(status_code, body_text):
            return None
        remember_param_repairs(
            getattr(self._provider_service, "_config", None),
            (ANTHROPIC_ADAPTIVE_THINKING_REPAIR,),
        )
        return anthropic_adaptive_thinking_payload(payload, effort=self._anthropic_adaptive_effort())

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
            parsed = _parse_anthropic_response(body, extract_inline_think=self._emit_activity)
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

    def _apply_effort(
        self,
        merged: dict[str, Any],
        defaults: dict[str, Any],
        protocol: str,
        *,
        clamp: bool = True,
    ) -> dict[str, Any]:
        effort = self._usable_default(self._first_default(defaults, "reasoning_effort", "reasoningEffort"))
        return (
            apply_reasoning_effort_to_payload(merged, effort, protocol, clamp=clamp)
            if isinstance(effort, str)
            else merged
        )

    def _effective_output_cap(self) -> int | None:
        caps: list[int] = []
        config = getattr(self._provider_service, "_config", None)
        limits_fn = getattr(self._provider_service, "_configured_token_limits", None)
        res = limits_fn(config) if config is not None and callable(limits_fn) else None
        if isinstance(res, tuple) and len(res) >= 2:
            cap = res[1]
            if isinstance(cap, int) and not isinstance(cap, bool) and cap > 0:
                caps.append(cap)
        model_name = getattr(config, "model", None) if config is not None else None
        known_cap = known_output_token_limit(model_name if isinstance(model_name, str) else None)
        if isinstance(known_cap, int) and known_cap > 0:
            caps.append(known_cap)
        return min(caps) if caps else None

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
        provider_cfg = getattr(self._provider_service, "_config", None)
        repairs = learned_param_repairs(provider_cfg)
        if OPENAI_RESPONSES_REASONING_OMIT_REPAIR in repairs:
            merged.pop("reasoning", None)
        elif isinstance(merged.get("reasoning"), dict):
            next_reasoning = dict(merged["reasoning"])
            if OPENAI_RESPONSES_SUMMARY_OMIT_REPAIR in repairs:
                next_reasoning.pop("summary", None)
            elif next_reasoning.get("effort"):
                next_reasoning.setdefault("summary", "auto")
            merged["reasoning"] = next_reasoning
        explicit_temp = self._usable_default(self._first_default(defaults, "temperature")) if defaults else None
        if explicit_temp is None and isinstance(merged.get("reasoning"), dict) and merged["reasoning"]:
            merged.pop("temperature", None)
        return apply_official_wire_policy(
            merged, protocol="openai_responses", provider=provider_cfg, explicit_defaults=defaults
        )

    def _apply_anthropic_request_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        defaults = self._request_defaults()
        if not defaults:
            return apply_official_wire_policy(payload, protocol="anthropic_messages", provider=getattr(self._provider_service, "_config", None), explicit_defaults={})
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
                merged = self._apply_effort(merged, defaults, "anthropic_messages", clamp=False)
        merged_thinking = merged.get("thinking")
        provider_cfg = getattr(self._provider_service, "_config", None)
        if (
            isinstance(merged_thinking, dict)
            and str(merged_thinking.get("type") or "").strip().lower() == "enabled"
            and ANTHROPIC_ADAPTIVE_THINKING_REPAIR in learned_param_repairs(provider_cfg)
        ):
            merged = anthropic_adaptive_thinking_payload(merged, effort=self._anthropic_adaptive_effort())
            merged_thinking = merged.get("thinking")
        if isinstance(merged_thinking, dict) and merged_thinking.get("type") == "enabled":
            bt = merged_thinking.get("budget_tokens", merged_thinking.get("budgetTokens"))
            merged_max = merged.get("max_tokens")
            cap = self._effective_output_cap()
            if isinstance(bt, int) and not isinstance(bt, bool):
                if isinstance(cap, int) and cap > 0:
                    merged = clamp_wire_thinking_budget(merged, cap)
                    if isinstance(merged_max, int) and not isinstance(merged_max, bool) and merged_max > cap:
                        merged["max_tokens"] = cap
                        merged_max = cap
                    clamped_thinking = merged.get("thinking")
                    clamped_bt = clamped_thinking.get("budget_tokens", clamped_thinking.get("budgetTokens")) if isinstance(clamped_thinking, dict) else None
                    if isinstance(clamped_bt, int) and not isinstance(clamped_bt, bool) and isinstance(merged_max, int) and not isinstance(merged_max, bool) and merged_max <= clamped_bt:
                        merged["max_tokens"] = min(cap, max(merged_max, clamped_bt + 1024))
                elif isinstance(merged_max, int) and not isinstance(merged_max, bool) and merged_max <= bt:
                    merged = {**merged, "max_tokens": bt + 1024}
        merged = apply_official_wire_policy(
            merged, protocol="anthropic_messages", provider=provider_cfg, explicit_defaults=defaults
        )
        base_url = str(getattr(getattr(self._provider_service, "_config", None), "base_url", "") or "").strip()
        return clamp_anthropic_thinking_budget(merged, enforce_min_budget=(urlsplit(base_url).hostname or "").lower().endswith("anthropic.com"))

    def _apply_gemini_request_defaults(self, payload: dict[str, Any]) -> dict[str, Any]:
        defaults = self._request_defaults()
        if not defaults:
            return apply_official_wire_policy(payload, protocol="gemini_generate_content", provider=getattr(self._provider_service, "_config", None), explicit_defaults={})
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
            merged = self._apply_effort(merged, defaults, "gemini_generate_content", clamp=False)
        provider_cfg = getattr(self._provider_service, "_config", None)
        merged_gen_cfg = merged.get("generationConfig")
        if isinstance(merged_gen_cfg, dict) and isinstance(merged_gen_cfg.get("thinkingConfig"), dict):
            next_tc = dict(merged_gen_cfg["thinkingConfig"])
            if GEMINI_INCLUDE_THOUGHTS_OMIT_REPAIR in learned_param_repairs(provider_cfg):
                next_tc.pop("includeThoughts", None)
            elif next_tc.get("thinkingBudget") not in (0, "0"):
                next_tc.setdefault("includeThoughts", True)
            merged["generationConfig"] = {**merged_gen_cfg, "thinkingConfig": next_tc}
        cap = self._effective_output_cap()
        if isinstance(cap, int) and cap > 0:
            merged = clamp_wire_thinking_budget(merged, cap)
        merged = apply_official_wire_policy(
            merged, protocol="gemini_generate_content", provider=provider_cfg, explicit_defaults=defaults
        )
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
        capabilities = getattr(config, "capabilities", None)
        vision_override = getattr(capabilities, "vision_override", None)
        if vision_override is False:
            return False
        if vision_override is True:
            return attachments_supported(self._protocol, True)
        declared = bool(getattr(capabilities, "vision", False))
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
