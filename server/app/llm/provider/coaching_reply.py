"""Non-agentic coaching replies and plain chat completion helpers (Mixin-free)."""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable
from contextlib import aclosing
from inspect import isawaitable
from typing import Any, cast

from ...core.models import ProviderConfig, UserProfile
from ..coaching_recovery import _coaching_active_view_name, _localized_text, _prefers_chinese
from ..coaching_replies import (
    _learner_file_name,
    _stream_holdback_chars,
    _strip_internal_coach_meta,
    enforce_truthful_saved_note_path,
    preserve_streamed_reply_prefix,
)
from ..harness import extract_provider_usage
from ..learner_code_guard import (
    LearnerCode,
    LearnerCodeStreamEmitter,
    is_closed_book_turn,
    learner_code_note,
    redact_learner_code_rewrites,
)
from ..library_practice import (
    build_library_practice,
    library_practice_requested,
)
from ..prompts import build_coaching_messages as _real_build_coaching_messages
from ..provider_protocols import normalize_provider_response
from .context_budget import DEFAULT_COACHING_MAX_OUTPUT_TOKENS
from .errors import ContextBudgetExhaustedError, ProviderRuntimeResponseError
from .redaction import redact_provider_error
from .runtime_shared import (
    _looks_like_provider_html_shell,
    _malformed_provider_html_shell_detail,
    _require_provider_runtime_response,
    _strip_leading_html_shell_artifact,
    logger,
    provider_service_attr,
)
from .streaming import (
    _await_provider_stream_with_cancellation,
    _iterate_provider_stream_with_cancellation,
    _stream_cancel_event,
    extract_non_sse_json_stream_payload,
)
from .text import ReasoningBlockFilter, extract_reasoning_field_text, extract_think_blocks_text


def _extract_chat_response_reasoning(response: Any) -> str:
    choices = response.get("choices") if isinstance(response, dict) else getattr(response, "choices", None)
    first = choices[0] if isinstance(choices, list) and choices else None
    message = first.get("message") if isinstance(first, dict) else getattr(first, "message", None)
    if message is None:
        return ""
    if extracted := extract_reasoning_field_text(message):
        return extracted.strip()
    raw_content = message.get("content") if isinstance(message, dict) else getattr(message, "content", None)
    if isinstance(raw_content, str):
        return extract_think_blocks_text(raw_content)
    return ""


def _leading_whitespace_trimmer() -> Callable[[str], str]:
    emitted_visible = False

    def _trim(text: str) -> str:
        nonlocal emitted_visible
        if emitted_visible:
            return text
        trimmed = text.lstrip()
        if not trimmed:
            return ""
        emitted_visible = True
        return trimmed

    return _trim


def _record_failed_coaching_turn(service: Any, exc: Exception) -> None:
    category, retryable, status_code, provider_reachable, model_supported = service._classify_error(exc)
    logger.warning("Coaching reply failed (category=%s, status=%s)", category, status_code)
    provider_config = service._config or ProviderConfig(
        name="unspecified-provider",
        baseUrl="",
        apiKeyRef="trainer.unspecified",
        model=service._resolve_model(),
    )
    detail = service._detail_from_category(category, provider=provider_config, error=exc)
    service._record_last_reply_failure(
        category=category,
        detail=detail,
        retryable=retryable,
        status_code=status_code,
        provider_reachable=provider_reachable,
        model_supported=model_supported,
        error=exc,
    )


def onboarding_reply_text(response_language: str | None = None) -> str:
    if _prefers_chinese(response_language):
        return "跟我说说你在做什么项目、想学到什么程度，我们直接开始。"
    return "Tell me what you're working on and where you want to start."


def missing_api_key_reply_text(response_language: str | None = None) -> str:
    if _prefers_chinese(response_language):
        return "还没有设置可用的 API 密钥。请到设置里填写模型服务和密钥，然后就可以开始对话。"
    return (
        "Trainer cannot start working yet because there is no usable API key. "
        "Save a large-model provider and API key in Settings, then I can properly start coaching."
    )


def provider_error_reply_text(
    service: Any,
    exc: Exception,
    response_language: str | None = None,
) -> str:
    runtime_category = str(getattr(exc, "provider_error_category", "") or "").strip()
    if runtime_category:
        return service.provider_failure_reply(
            runtime_category,
            redact_provider_error(exc, api_key=service._api_key),
            response_language,
        )
    return _localized_text(
        "I could not reach the model service for this reply. Check the provider address, model, and API key in Settings, then try again.",
        "这次没能连上模型服务。请在设置里检查服务地址、模型和 API 密钥后再试一次。",
        response_language,
    )


def visible_empty_reply_guidance_text(
    *,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
) -> str:
    file_path = _learner_file_name(str(current_file.get("path") or "")) if current_file else None
    if file_path:
        return _localized_text(
            f"The model returned an empty response while looking at `{file_path}`. Try re-sending or narrowing your question.",
            f"模型在查看 `{file_path}` 时返回了空内容，请重试或把问题再聚焦一点。",
            response_language,
        )
    return _localized_text(
        "The model returned an empty response. Please try again.",
        "模型返回了空内容，请重试。",
        response_language,
    )


def fallback_empty_reply(
    service: Any,
    *,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
) -> str:
    service._record_last_reply_override(stop_reason="empty_response", fell_back=False)
    return service._visible_empty_reply_guidance(current_file=current_file, response_language=response_language)


def sanitize_agentic_visible_reply(
    content: str,
    *,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    coach_context: dict[str, Any] | None = None,
    tool_events: list[dict[str, Any]] | None = None,
) -> str:
    reply = enforce_truthful_saved_note_path(_strip_internal_coach_meta(content).strip(), tool_events)
    if is_closed_book_turn(coach_context):
        reply = redact_learner_code_rewrites(
            reply,
            LearnerCode.for_turn(current_file=current_file, message=message),
            note=learner_code_note(chinese=_prefers_chinese(response_language)),
        ).strip()
    return reply


def postprocess_coaching_reply(
    service: Any,
    content: str,
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
) -> str:
    reply = _strip_internal_coach_meta(content).strip()
    if is_closed_book_turn(coach_context):
        reply = redact_learner_code_rewrites(
            reply,
            LearnerCode.for_turn(current_file=current_file, message=message),
            note=learner_code_note(chinese=_prefers_chinese(response_language)),
        ).strip()
    if not reply:
        if coach_context is not None and service.peek_last_reply_failure() is None and library_practice_requested(message, coach_context):
            if practice := build_library_practice(coach_context, response_language):
                return practice
        return service._fallback_empty_reply(
            profile=profile,
            message=message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            coach_context=coach_context,
        )
    return reply


def finalize_coaching_reply(
    service: Any,
    content: str,
    *,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    grounded_completion: bool = False,
) -> str:
    visible_content = _strip_internal_coach_meta(content)
    if is_closed_book_turn(coach_context):
        visible_content = redact_learner_code_rewrites(
            visible_content,
            LearnerCode.for_turn(current_file=current_file, message=message),
            note=learner_code_note(chinese=_prefers_chinese(response_language)),
        )
    visible_content = _strip_leading_html_shell_artifact(visible_content)
    if not visible_content.strip():
        if _looks_like_provider_html_shell(content):
            detail = _malformed_provider_html_shell_detail()
            service._record_last_reply_failure(
                category="malformed_response",
                detail=detail,
                retryable=False,
                status_code=200,
                provider_reachable=True,
                model_supported=None,
                error=ValueError(detail),
            )
            return service.provider_failure_reply("malformed_response", detail, response_language)
        if coach_context is not None and library_practice_requested(message, coach_context):
            if practice := build_library_practice(coach_context, response_language):
                return practice
        return service._fallback_empty_reply(
            profile=profile,
            message=message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            coach_context=coach_context,
        )
    reply = service._postprocess_coaching_reply(
        visible_content,
        profile=profile,
        message=message,
        current_file=current_file,
        response_language=response_language,
        answer_mode=answer_mode,
        coach_context=coach_context,
        grounded_completion=grounded_completion,
    )
    return reply


async def run_llm_reply(
    service: Any,
    profile: UserProfile,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
) -> str:
    history_limit, history_token_budget = service._smart_coaching_history_budget()
    msg_builder = provider_service_attr("build_coaching_messages", _real_build_coaching_messages)
    messages = msg_builder(
        profile,
        message,
        current_file,
        response_language=response_language,
        answer_mode=answer_mode,
        coach_context=coach_context,
        history=history,
        history_limit=history_limit,
        history_token_budget=history_token_budget,
    )
    model = service._resolve_model()
    try:
        messages, max_tokens = service._prepare_context_budget(
            messages,
            model=model,
            requested_max_tokens=service._coaching_requested_output_tokens(message, coach_context),
            prefer_configured_output=True,
        )
        if service._plain_completion_uses_agent_binding():
            content = await service._completion_via_agent_binding(
                messages,
                temperature=0.7,
                max_tokens=max_tokens,
                prefer_configured_output=True,
                allow_local_empty_fallback=True,
            )
        else:
            client = service._get_client()
            response, chosen_model = await service._create_chat_completion(
                client=client, model=model, messages=messages, temperature=0.7, max_tokens=max_tokens,
            )
            if (real_usage := extract_provider_usage(response)) is not None:
                service._record_last_reply_usage(real_usage, model=chosen_model or model)
            if extracted_reasoning := _extract_chat_response_reasoning(response):
                service._record_last_reply_reasoning(extracted_reasoning)
            try:
                content = _require_provider_runtime_response(
                    "openai_chat_completions", response, api_key=service._api_key, allow_local_empty_fallback=True,
                )
            except ProviderRuntimeResponseError as exc:
                if getattr(exc, "provider_error_category", None) != "truncated_or_empty":
                    raise
                escalated = service._escalated_reply_budget(max_tokens) or max_tokens
                logger.warning("[provider] coaching reply truncated; retrying once with max_tokens=%s", escalated)
                response, chosen_model = await service._create_chat_completion(
                    client=client, model=model, messages=messages, temperature=0.7, max_tokens=escalated,
                )
                if (real_usage := extract_provider_usage(response)) is not None:
                    service._record_last_reply_usage(real_usage, model=chosen_model or model)
                if extracted_reasoning := _extract_chat_response_reasoning(response):
                    service._record_last_reply_reasoning(extracted_reasoning)
                content = _require_provider_runtime_response(
                    "openai_chat_completions", response, api_key=service._api_key, allow_local_empty_fallback=True,
                )
        return service.finalize_coaching_reply(
            content or "",
            profile=profile,
            message=message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            coach_context=coach_context,
        )
    except ContextBudgetExhaustedError:
        service._record_last_reply_override(
            stop_reason="context_budget_exhausted", fell_back=False, context_budget_exhausted=True,
        )
        return service._context_budget_status_reply(response_language)
    except Exception as exc:
        _record_failed_coaching_turn(service, exc)
        return service._error_reply(exc, response_language=response_language)


async def run_coaching_reply(
    service: Any,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
) -> str:
    service.clear_last_reply_state()
    if not service.has_usable_credential():
        return service._missing_api_key_reply(response_language)
    return await service._llm_reply(
        profile or UserProfile(),
        message,
        current_file,
        response_language,
        answer_mode,
        coach_context=coach_context,
        history=history,
    )


async def run_chat_completion(
    service: Any,
    messages: list[dict[str, str]],
    model: str | None = None,
    temperature: float = 0.7,
    max_tokens: int | None = None,
) -> str:
    if not service.has_usable_credential():
        raise RuntimeError("API key not configured. Please set up your provider API key in settings.")
    model = service._resolve_model(model)
    effective_max_tokens = service.recommended_generation_max_tokens(max_tokens) if max_tokens is not None else None
    if effective_max_tokens is not None:
        _, configured_max_output = service._configured_token_limits(service._config, model)
        if configured_max_output is not None:
            effective_max_tokens = min(effective_max_tokens, configured_max_output)
    try:
        if service._plain_completion_uses_agent_binding():
            return await service._completion_via_agent_binding(cast(Any, messages), temperature=temperature, max_tokens=effective_max_tokens)
        client = service._get_client()
        response, _ = await service._create_chat_completion(
            client=client, model=model, messages=messages, temperature=temperature, max_tokens=effective_max_tokens,
        )
        try:
            return _require_provider_runtime_response("openai_chat_completions", response, api_key=service._api_key)
        except ProviderRuntimeResponseError as exc:
            if getattr(exc, "provider_error_category", None) != "truncated_or_empty":
                raise
            if hasattr(service, "_note_hidden_reasoning"):
                service._note_hidden_reasoning(getattr(service, "_config", None))
            if (escalated := service._escalated_reply_budget(effective_max_tokens)) is None:
                raise
            logger.warning("[provider] truncated reply; retrying once with max_tokens=%s", escalated)
            response, _ = await service._create_chat_completion(
                client=client, model=model, messages=messages, temperature=temperature, max_tokens=escalated,
            )
            return _require_provider_runtime_response("openai_chat_completions", response, api_key=service._api_key)
    except ContextBudgetExhaustedError as exc:
        raise RuntimeError(service._context_budget_status_reply(None)) from exc
    except Exception as exc:
        raise RuntimeError(redact_provider_error(exc, api_key=service._api_key)) from exc


async def run_chat_completion_stream(
    service: Any,
    messages: list[dict[str, str]],
    model: str | None = None,
    temperature: float = 0.7,
    max_tokens: int | None = None,
    cancel_event: asyncio.Event | None = None,
):
    if not service.has_usable_credential():
        raise RuntimeError("API key not configured. Please set up your provider API key in settings.")
    model = service._resolve_model(model)
    try:
        if service._plain_completion_uses_agent_binding():
            async with aclosing(
                service._completion_stream_via_agent_binding(
                    cast(Any, messages), temperature=temperature, max_tokens=max_tokens, cancel_event=cancel_event,
                )
            ) as chunks:
                async for chunk in chunks:
                    yield chunk
            return
        client = service._get_client()
        stream, _ = await _await_provider_stream_with_cancellation(
            service._create_chat_completion(
                client=client, model=model, messages=messages, temperature=temperature, max_tokens=max_tokens, stream=True,
            ),
            cancel_event,
        )
        reasoning_filter, normalize_chunk = ReasoningBlockFilter(), _leading_whitespace_trimmer()
        raw_content = ""
        finish_reason: str | None = None
        done = [False]

        async with aclosing(
            _iterate_provider_stream_with_cancellation(
                stream, cancel_event, finish_seen=lambda d=done: d[0],
            )
        ) as stream_chunks:
            async for chunk in stream_chunks:
                choice = chunk.choices[0] if getattr(chunk, "choices", None) else None
                if isinstance(cf := getattr(choice, "finish_reason", None), str) and cf.strip():
                    finish_reason, done[0] = cf, True
                delta = getattr(choice, "delta", None)
                if delta is not None and getattr(delta, "content", None):
                    if visible := normalize_chunk(reasoning_filter.push(delta.content)):
                        raw_content += visible
                        yield visible
        if tail := normalize_chunk(reasoning_filter.flush()):
            raw_content += tail
            yield tail
        if not raw_content.strip() and (json_fb := extract_non_sse_json_stream_payload(stream)) is not None:
            recovered = _require_provider_runtime_response(
                "openai_chat_completions", json_fb, api_key=service._api_key, allow_local_empty_fallback=True,
            )
            if recovered.strip():
                raw_content, finish_reason = recovered, "stop"
                yield recovered
        if not raw_content.strip():
            escalated = service._escalated_reply_budget(max_tokens) or max_tokens
            logger.warning("[provider] empty stream; retrying once with max_tokens=%s", escalated)
            try:
                retry_resp, _ = await service._create_chat_completion(
                    client=service._get_client(), model=model, messages=messages, temperature=temperature, max_tokens=escalated,
                )
                retry_text = _require_provider_runtime_response("openai_chat_completions", retry_resp, api_key=service._api_key)
            except Exception as exc:  # noqa: BLE001
                logger.debug("Suppressed exception in coaching_reply: %s", exc)
                retry_text = ""
            if retry_text.strip():
                raw_content = retry_text
                yield retry_text
        _require_provider_runtime_response(
            "openai_chat_completions",
            {"choices": [{"message": {"content": raw_content}, "finish_reason": finish_reason}]},
            api_key=service._api_key,
        )
    except ContextBudgetExhaustedError as exc:
        raise RuntimeError(service._context_budget_status_reply(None)) from exc
    except Exception as exc:
        raise RuntimeError(redact_provider_error(exc, api_key=service._api_key)) from exc


def build_agent_provider_for_service(
    service: Any,
    *,
    attachments: list[dict[str, Any]] | None = None,
    protocol: str | None = None,
    temperature: float = 0.7,
    max_tokens: int | None = None,
    messages: list[dict[str, Any]] | None = None,
):
    from ..agent_binding import build_agent_provider_for

    if protocol is None and service._config is not None:
        protocol = getattr(service._config, "protocol", None)
    effective_max_tokens = service.recommended_generation_max_tokens(
        service._effective_output_token_budget(messages or [], requested_max_tokens=max_tokens, prefer_configured_output=True, attachments=attachments)
    )
    provider_obj, binding = build_agent_provider_for(
        service,
        protocol=protocol,
        attachments=attachments,
        temperature=temperature,
        max_tokens=effective_max_tokens,
        emit_activity=True,
    )
    binding._max_tokens = effective_max_tokens  # noqa: SLF001
    original_call, original_call_stream = provider_obj.call, provider_obj.call_stream
    context_budget_state: dict[str, ContextBudgetExhaustedError | None] = {"error": None}
    service._agent_context_budget_states[id(provider_obj)] = context_budget_state

    def record_transport_failure(error: Exception) -> None:
        category, retryable, status, reachable, supported = service._classify_error(error)
        if category in {"network", "timeout", "upstream_unavailable", "unknown"}:
            service.reset_transport_client()
        provider_obj.last_failure = {
            "error_category": category, "retryable": retryable, "status_code": status,
            "provider_reachable": reachable, "model_supported": supported,
        }

    async def guarded_call(call_messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None) -> dict[str, Any]:
        try:
            prepared, call_max = service._prepare_context_budget(
                call_messages, requested_max_tokens=effective_max_tokens, prefer_configured_output=True, attachments=attachments,
            )
        except ContextBudgetExhaustedError as exc:
            context_budget_state["error"] = exc
            return {"content": "", "tool_calls": []}
        prev = binding._max_tokens  # noqa: SLF001
        binding._max_tokens = call_max  # noqa: SLF001
        try:
            provider_obj.last_failure = None
            return await original_call(prepared, tools)
        except Exception as exc:
            record_transport_failure(exc)
            raise
        finally:
            binding._max_tokens = prev  # noqa: SLF001

    if original_call_stream is not None:

        async def guarded_call_stream(call_messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None):
            try:
                prepared, call_max = service._prepare_context_budget(
                    call_messages, requested_max_tokens=effective_max_tokens, prefer_configured_output=True, attachments=attachments,
                )
            except ContextBudgetExhaustedError as exc:
                context_budget_state["error"] = exc
                yield {"type": "final", "content": "", "tool_calls": [], "stop_reason": "context_budget_exhausted"}
                return
            prev = binding._max_tokens  # noqa: SLF001
            binding._max_tokens = call_max  # noqa: SLF001
            try:
                provider_obj.last_failure = None
                inner_stream = original_call_stream(prepared, tools)
                try:
                    async for event in inner_stream:
                        if tools and str(event.get("type") or "") in {"delta", "text"}:
                            yield {**event, "safe_to_stream": True}
                        else:
                            yield event
                finally:
                    aclose = getattr(inner_stream, "aclose", None)
                    if callable(aclose):
                        outcome = aclose()
                        if isawaitable(outcome):
                            await outcome
            except Exception as exc:
                record_transport_failure(exc)
                raise
            finally:
                binding._max_tokens = prev  # noqa: SLF001

        provider_obj.call_stream = guarded_call_stream

    provider_obj.call = guarded_call
    return provider_obj, binding


async def run_coaching_reply_stream_events(
    service: Any,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
    cancel_event: asyncio.Event | None = None,
):
    service.clear_last_reply_state()
    cancel_event = cancel_event or _stream_cancel_event(
        coach_context.get("stream_cancel_event") if isinstance(coach_context, dict) else None
    )
    if not service.has_usable_credential():
        yield {"type": "text", "delta": service._missing_api_key_reply(response_language)}
        return
    profile = profile or UserProfile()
    learner = (
        LearnerCode.for_turn(current_file=current_file, message=message)
        if is_closed_book_turn(coach_context)
        else LearnerCode(names=frozenset(), sources=())
    )
    note = learner_code_note(chinese=_prefers_chinese(response_language))
    model = service._resolve_model()
    history_limit, history_token_budget = service._smart_coaching_history_budget(model=model)
    msg_builder = provider_service_attr("build_coaching_messages", _real_build_coaching_messages)
    messages = msg_builder(
        profile, message, current_file,
        response_language=response_language, answer_mode=answer_mode,
        coach_context=coach_context, history=history,
        history_limit=history_limit, history_token_budget=history_token_budget,
    )
    resource_intent = coach_context.get("resource_composer_intent") if coach_context else None
    analysis_requested = (
        _coaching_active_view_name(coach_context) == "resources"
        and isinstance(resource_intent, dict)
        and resource_intent.get("mode") == "analyze"
    )
    output_budget = (
        service._coaching_requested_output_tokens(message, coach_context, analysis_requested=analysis_requested)
        or service.recommended_generation_max_tokens(DEFAULT_COACHING_MAX_OUTPUT_TOKENS)
    )
    emitter = LearnerCodeStreamEmitter(learner, note=note, holdback_chars=_stream_holdback_chars(response_language))
    raw_content, yielded_visible = "", False
    try:
        messages, max_tokens = service._prepare_context_budget(
            messages, model=model, requested_max_tokens=output_budget, prefer_configured_output=True,
        )
        if service._plain_completion_uses_agent_binding():
            raw_legacy = getattr(type(service), "_completion_stream_via_agent_binding", None)
            legacy_patched = (
                "_completion_stream_via_agent_binding" in getattr(service, "__dict__", {})
                or getattr(raw_legacy, "__module__", "") != "app.llm.provider_service"
            )
            use_event_binding = (
                not legacy_patched
                and callable(getattr(service, "_completion_stream_events_via_agent_binding", None))
            )
            if use_event_binding:
                async with aclosing(
                    service._completion_stream_events_via_agent_binding(
                        messages, temperature=0.7, max_tokens=max_tokens,
                        prefer_configured_output=True, allow_local_empty_fallback=True, cancel_event=cancel_event,
                    )
                ) as events:
                    async for event in events:
                        ev_type = str(event.get("type") or "")
                        if ev_type == "reasoning_delta":
                            r_delta = str(event.get("delta") or "")
                            if r_delta:
                                yield {
                                    "type": "reasoning_delta",
                                    "delta": r_delta,
                                    "duration_ms": event.get("duration_ms"),
                                }
                            continue
                        if ev_type == "text":
                            chunk = str(event.get("delta") or "")
                            if chunk:
                                raw_content += chunk
                                if safe_prefix := emitter.push(raw_content):
                                    yielded_visible = True
                                    yield {"type": "text", "delta": safe_prefix}
            else:
                async with aclosing(
                    service._completion_stream_via_agent_binding(
                        messages, temperature=0.7, max_tokens=max_tokens,
                        prefer_configured_output=True, allow_local_empty_fallback=True, cancel_event=cancel_event,
                    )
                ) as chunks:
                    async for chunk in chunks:
                        raw_content += chunk
                        if safe_prefix := emitter.push(raw_content):
                            yielded_visible = True
                            yield {"type": "text", "delta": safe_prefix}
        else:
            client = service._get_client()
            stream, chosen_model = await _await_provider_stream_with_cancellation(
                service._create_chat_completion(
                    client=client, model=model, messages=messages, temperature=0.7, max_tokens=max_tokens, stream=True,
                ),
                cancel_event,
            )
            reasoning_filter, normalize_chunk = ReasoningBlockFilter(), _leading_whitespace_trimmer()
            reasoning_chunks: list[str] = []
            reasoning_started_at: float | None = None
            reasoning_ended_at: float | None = None
            finish_reason: str | None = None
            done = [False]

            def _track_reasoning_event(piece: str) -> dict[str, Any]:
                nonlocal reasoning_started_at, reasoning_ended_at
                now_ts = time.perf_counter()
                if reasoning_started_at is None:
                    reasoning_started_at = now_ts
                reasoning_ended_at = now_ts
                reasoning_chunks.append(piece)
                r_ms = max(0, int((reasoning_ended_at - reasoning_started_at) * 1000))
                return {"type": "reasoning_delta", "delta": piece, "duration_ms": r_ms}

            async for chunk in _iterate_provider_stream_with_cancellation(stream, cancel_event, finish_seen=lambda d=done: d[0]):
                if (chunk_usage := extract_provider_usage(chunk)) is not None:
                    service._record_last_reply_usage(chunk_usage, model=chosen_model or model)
                choice = chunk.choices[0] if getattr(chunk, "choices", None) else None
                if isinstance(cf := getattr(choice, "finish_reason", None), str) and cf.strip():
                    finish_reason, done[0] = cf, True
                delta = getattr(choice, "delta", None)
                if delta is not None:
                    if delta_reasoning := extract_reasoning_field_text(delta):
                        yield _track_reasoning_event(delta_reasoning)
                if delta is not None and getattr(delta, "content", None):
                    filtered = reasoning_filter.push(delta.content)
                    if think_piece := reasoning_filter.consume_reasoning():
                        yield _track_reasoning_event(think_piece)
                    if text := normalize_chunk(filtered):
                        raw_content += text
                        if safe_prefix := emitter.push(raw_content):
                            yielded_visible = True
                            yield {"type": "text", "delta": safe_prefix}
            flushed_tail = reasoning_filter.flush()
            if think_tail := reasoning_filter.consume_reasoning():
                yield _track_reasoning_event(think_tail)
            if tail := normalize_chunk(flushed_tail):
                raw_content += tail
            if reasoning_chunks:
                r_ms = (
                    max(0, int((reasoning_ended_at - reasoning_started_at) * 1000))
                    if reasoning_started_at is not None and reasoning_ended_at is not None
                    else None
                )
                service._record_last_reply_reasoning("".join(reasoning_chunks), r_ms)
            if not raw_content.strip() and finish_reason is None and (json_fb := extract_non_sse_json_stream_payload(stream)) is not None:
                if (fb_usage := extract_provider_usage(json_fb)) is not None:
                    service._record_last_reply_usage(fb_usage, model=chosen_model or model)
                if fb_reasoning := _extract_chat_response_reasoning(json_fb):
                    service._record_last_reply_reasoning(fb_reasoning)
                    if not reasoning_chunks:
                        yield {"type": "reasoning_delta", "delta": fb_reasoning, "duration_ms": 0}
                recovered = _require_provider_runtime_response(
                    "openai_chat_completions", json_fb, api_key=service._api_key, allow_local_empty_fallback=True,
                )
                if recovered.strip():
                    raw_content, finish_reason = recovered, "stop"
                    emitter.restart()

            def stream_response() -> dict[str, Any]:
                return {"choices": [{"message": {"content": raw_content}, "finish_reason": finish_reason}]}

            assessment = normalize_provider_response("openai_chat_completions", stream_response(), api_key=service._api_key)
            if not yielded_visible and (assessment.truncated or not raw_content.strip()):
                escalated = service._escalated_reply_budget(max_tokens) or max_tokens
                if cancel_event is not None and cancel_event.is_set():
                    raise asyncio.CancelledError
                logger.warning("[provider] coaching stream %s; retrying once with max_tokens=%s", assessment.outcome, escalated)
                try:
                    retry_resp, retry_model = await _await_provider_stream_with_cancellation(
                        service._create_chat_completion(
                            client=client, model=model, messages=messages, temperature=0.7, max_tokens=escalated,
                        ),
                        cancel_event,
                    )
                    if (retry_usage := extract_provider_usage(retry_resp)) is not None:
                        service._record_last_reply_usage(retry_usage, model=retry_model or model)
                    if retry_reasoning := _extract_chat_response_reasoning(retry_resp):
                        service._record_last_reply_reasoning(retry_reasoning)
                        if not reasoning_chunks:
                            yield {"type": "reasoning_delta", "delta": retry_reasoning, "duration_ms": 0}
                    retry_text = _require_provider_runtime_response(
                        "openai_chat_completions", retry_resp, api_key=service._api_key, allow_local_empty_fallback=True,
                    )
                except Exception as exc:  # noqa: BLE001
                    logger.debug("Suppressed exception in coaching_reply: %s", exc)
                    retry_text = ""
                if retry_text.strip():
                    raw_content, finish_reason = retry_text, "stop"
                    emitter.restart()
            _require_provider_runtime_response(
                "openai_chat_completions", stream_response(), api_key=service._api_key, allow_local_empty_fallback=True,
            )

        if rest := emitter.finish(raw_content):
            yielded_visible = True
            yield {"type": "text", "delta": rest}
        streamed = emitter.shown
        final_content = service.finalize_coaching_reply(
            raw_content, profile=profile, message=message, current_file=current_file,
            response_language=response_language, answer_mode=answer_mode, coach_context=coach_context,
        )
        if yielded_visible and streamed and service.peek_last_reply_failure() is None:
            final_content = preserve_streamed_reply_prefix(
                streamed, final_content, streamed, response_language=response_language,
            )
        service._record_stream_finalization(streamed, final_content)
        if not raw_content and final_content:
            yield {"type": "text", "delta": final_content}
        elif final_content.startswith(streamed) and final_content != streamed:
            yield {"type": "text", "delta": final_content[len(streamed) :]}
    except ContextBudgetExhaustedError:
        service._record_last_reply_override(
            stop_reason="context_budget_exhausted", fell_back=False, context_budget_exhausted=True,
        )
        yield {"type": "text", "delta": service._context_budget_status_reply(response_language)}
    except Exception as exc:
        _record_failed_coaching_turn(service, exc)
        yield {"type": "text", "delta": service._error_reply(exc, response_language=response_language)}


async def run_coaching_reply_stream(
    service: Any,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
    cancel_event: asyncio.Event | None = None,
):
    async for event in run_coaching_reply_stream_events(
        service,
        profile,
        message,
        current_file=current_file,
        response_language=response_language,
        answer_mode=answer_mode,
        coach_context=coach_context,
        history=history,
        cancel_event=cancel_event,
    ):
        if event.get("type") == "text":
            chunk = str(event.get("delta") or "")
            if chunk:
                yield chunk
