from __future__ import annotations

import asyncio
import sys as _sys
from typing import TYPE_CHECKING, Any, cast

import httpx as _real_httpx

from ...core.models import (
    ProviderConfig,
    UserProfile,
)
from ..coaching_recovery import (
    _coaching_active_view_name,
    _localized_text,
    _prefers_chinese,
)
from ..coaching_replies import (
    _stream_holdback_chars,
    _strip_internal_coach_meta,
    enforce_truthful_saved_note_path,
    preserve_streamed_reply_prefix,
)
from ..coaching_scaffold import (
    _learner_file_name,
)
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
    remove_model_practice,
)
from ..prompts import (
    build_coaching_messages as _real_build_coaching_messages,
)
from ..provider_protocols import (
    normalize_provider_response,
)
from ..vision_challenge import build_vision_challenge as _real_build_vision_challenge
from .context_budget import (
    DEFAULT_COACHING_MAX_OUTPUT_TOKENS,
)
from .context_budget import (
    MIN_CONTEXT_OUTPUT_TOKENS as MIN_CONTEXT_OUTPUT_TOKENS,
)
from .errors import (
    ContextBudgetExhaustedError,
    ProviderRuntimeResponseError,
)
from .model_catalog import (
    _ANTHROPIC_MODELS_PAGE_SIZE as _ANTHROPIC_MODELS_PAGE_SIZE,
)
from .model_catalog import (
    _GEMINI_MODELS_PAGE_SIZE as _GEMINI_MODELS_PAGE_SIZE,
)
from .model_catalog import (
    _NATIVE_MODEL_DISCOVERY_MAX_MODELS as _NATIVE_MODEL_DISCOVERY_MAX_MODELS,
)
from .model_catalog import (
    _NATIVE_MODEL_DISCOVERY_MAX_PAGES as _NATIVE_MODEL_DISCOVERY_MAX_PAGES,
)
from .redaction import redact_provider_error
from .runtime_shared import (
    _looks_like_provider_html_shell,
    _malformed_provider_html_shell_detail,
    _require_provider_runtime_response,
    _strip_leading_html_shell_artifact,
    logger,
)
from .streaming import (
    _await_provider_stream_with_cancellation,
    _iterate_provider_stream_with_cancellation,
    _stream_cancel_event,
    extract_non_sse_json_stream_payload,
)
from .text import (
    ReasoningBlockFilter,
)


class _ProviderHttpxProxy:
    def __getattr__(self, name: str) -> Any:
        ps_mod = _sys.modules.get("app.llm.provider_service")
        target = getattr(ps_mod, "httpx", _real_httpx) if ps_mod is not None else _real_httpx
        return getattr(target, name)


httpx: Any = _ProviderHttpxProxy()


def build_vision_challenge(*args: Any, **kwargs: Any) -> Any:
    ps_mod = _sys.modules.get("app.llm.provider_service")
    fn = getattr(ps_mod, "build_vision_challenge", _real_build_vision_challenge) if ps_mod is not None else _real_build_vision_challenge
    return fn(*args, **kwargs)


def build_coaching_messages(*args: Any, **kwargs: Any) -> Any:
    ps_mod = _sys.modules.get("app.llm.provider_service")
    fn = getattr(ps_mod, "build_coaching_messages", _real_build_coaching_messages) if ps_mod is not None else _real_build_coaching_messages
    return fn(*args, **kwargs)


class CoachingReplyMixin:
    if TYPE_CHECKING:
        _agent_context_budget_states: Any
        _api_key: Any
        _classify_error: Any
        _coaching_requested_output_tokens: Any
        _completion_stream_via_agent_binding: Any
        _completion_via_agent_binding: Any
        _config: Any
        _configured_token_limits: Any
        _context_budget_status_reply: Any
        _create_chat_completion: Any
        _detail_from_category: Any
        _effective_output_token_budget: Any
        _escalated_reply_budget: Any
        _get_client: Any
        _plain_completion_uses_agent_binding: Any
        _prepare_context_budget: Any
        _record_last_reply_failure: Any
        _record_last_reply_override: Any
        _resolve_model: Any
        _smart_coaching_history_budget: Any
        clear_last_reply_state: Any
        has_usable_credential: Any
        peek_last_reply_failure: Any
        provider_failure_reply: Any
        recommended_generation_max_tokens: Any
        reset_transport_client: Any

    async def coaching_reply(
        self,
        profile: UserProfile | None,
        message: str,
        current_file: dict[str, object] | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None,
        history: list[dict[str, str]] | None = None,
    ) -> str:
        self.clear_last_reply_state()
        if not self.has_usable_credential():
            return self._missing_api_key_reply(response_language)
        if not profile:
            return self._onboarding_reply(response_language)
        return await self._llm_reply(
            profile,
            message,
            current_file,
            response_language,
            answer_mode,
            coach_context=coach_context,
            history=history,
        )

    async def _llm_reply(
        self,
        profile: UserProfile,
        message: str,
        current_file: dict[str, object] | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None,
        history: list[dict[str, str]] | None = None,
    ) -> str:
        history_limit, history_token_budget = self._smart_coaching_history_budget()
        messages = build_coaching_messages(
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
        model = self._resolve_model()
        try:
            messages, max_tokens = self._prepare_context_budget(
                messages,
                model=model,
                requested_max_tokens=self._coaching_requested_output_tokens(message, coach_context),
                prefer_configured_output=True,
            )
            if self._plain_completion_uses_agent_binding():
                content = await self._completion_via_agent_binding(
                    messages,
                    temperature=0.7,
                    max_tokens=max_tokens,
                    prefer_configured_output=True,
                    allow_local_empty_fallback=True,
                )
                return self.finalize_coaching_reply(
                    content or "",
                    profile=profile,
                    message=message,
                    current_file=current_file,
                    response_language=response_language,
                    answer_mode=answer_mode,
                    coach_context=coach_context,
                )
            client = self._get_client()
            response, _ = await self._create_chat_completion(
                client=client,
                model=model,
                messages=messages,
                temperature=0.7,
                max_tokens=max_tokens,
            )
            try:
                content = _require_provider_runtime_response(
                    "openai_chat_completions",
                    response,
                    api_key=self._api_key,
                    allow_local_empty_fallback=True,
                )
            except ProviderRuntimeResponseError as exc:
                # Hidden reasoning can exhaust the coaching budget
                # (truncated_or_empty). Retry once before falling back; nothing
                # visible was produced yet. With no escalation headroom left
                # the same generous budget is retried once for transient cuts.
                if getattr(exc, "provider_error_category", None) != "truncated_or_empty":
                    raise
                escalated = self._escalated_reply_budget(max_tokens) or max_tokens
                logger.warning(
                    "[provider] coaching reply truncated; retrying once with max_tokens=%s",
                    escalated,
                )
                response, _ = await self._create_chat_completion(
                    client=client,
                    model=model,
                    messages=messages,
                    temperature=0.7,
                    max_tokens=escalated,
                )
                content = _require_provider_runtime_response(
                    "openai_chat_completions",
                    response,
                    api_key=self._api_key,
                    allow_local_empty_fallback=True,
                )
            return self.finalize_coaching_reply(
                content or "",
                profile=profile,
                message=message,
                current_file=current_file,
                response_language=response_language,
                answer_mode=answer_mode,
                coach_context=coach_context,
            )
        except ContextBudgetExhaustedError:
            self._record_last_reply_override(
                stop_reason="context_budget_exhausted",
                fell_back=False,
                context_budget_exhausted=True,
            )
            return self._context_budget_status_reply(response_language)
        except Exception as exc:
            category, retryable, status_code, provider_reachable, model_supported = self._classify_error(exc)
            logger.warning("Coaching reply failed (category=%s, status=%s)", category, status_code)
            provider_config = self._config or ProviderConfig(
                name="unspecified-provider",
                baseUrl="",
                apiKeyRef="trainer.unspecified",
                model=self._resolve_model(),
            )
            detail = self._detail_from_category(
                category,
                provider=provider_config,
                error=exc,
            )
            self._record_last_reply_failure(
                category=category,
                detail=detail,
                retryable=retryable,
                status_code=status_code,
                provider_reachable=provider_reachable,
                model_supported=model_supported,
                error=exc,
            )
            return self._error_reply(exc, response_language=response_language)

    def finalize_coaching_reply(
        self,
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
                self._record_last_reply_failure(
                    category="malformed_response",
                    detail=detail,
                    retryable=False,
                    status_code=200,
                    provider_reachable=True,
                    model_supported=None,
                    error=ValueError(detail),
                )
                return self.provider_failure_reply(
                    "malformed_response",
                    detail,
                    response_language,
                )
            return self._fallback_empty_reply(
                profile=profile,
                message=message,
                current_file=current_file,
                response_language=response_language,
                answer_mode=answer_mode,
                coach_context=coach_context,
            )
        reply = self._postprocess_coaching_reply(
            visible_content,
            profile=profile,
            message=message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            coach_context=coach_context,
            grounded_completion=grounded_completion,
        )
        if coach_context is not None and library_practice_requested(message, coach_context):
            practice = build_library_practice(coach_context, response_language)
            if practice and self.peek_last_reply_failure() is None:
                analysis = remove_model_practice(reply)
                return "\n\n".join(part for part in (analysis, practice) if part)
        return reply

    def _postprocess_coaching_reply(
        self,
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
        _ = grounded_completion
        reply = _strip_internal_coach_meta(content).strip()
        if is_closed_book_turn(coach_context):
            reply = redact_learner_code_rewrites(
                reply,
                LearnerCode.for_turn(current_file=current_file, message=message),
                note=learner_code_note(chinese=_prefers_chinese(response_language)),
            ).strip()
        if not reply:
            return self._fallback_empty_reply(
                profile=profile,
                message=message,
                current_file=current_file,
                response_language=response_language,
                answer_mode=answer_mode,
                coach_context=coach_context,
            )
        return reply

    def _sanitize_agentic_visible_reply(
        self,
        content: str,
        *,
        profile: UserProfile,
        message: str,
        current_file: dict[str, object] | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None,
        tool_events: list[dict[str, Any]] | None = None,
    ) -> str:
        _ = (profile, answer_mode)
        reply = _strip_internal_coach_meta(content).strip()
        reply = enforce_truthful_saved_note_path(reply, tool_events)
        if is_closed_book_turn(coach_context):
            reply = redact_learner_code_rewrites(
                reply,
                LearnerCode.for_turn(current_file=current_file, message=message),
                note=learner_code_note(chinese=_prefers_chinese(response_language)),
            ).strip()
        return reply

    def _onboarding_reply(self, response_language: str | None = None) -> str:
        if _prefers_chinese(response_language):
            return "跟我说说你在做什么项目、想学到什么程度，我们直接开始。"
        return "Tell me what you're working on and where you want to start."

    def _error_reply(self, exc: Exception, response_language: str | None = None) -> str:
        runtime_category = str(getattr(exc, "provider_error_category", "") or "").strip()
        if runtime_category:
            return self.provider_failure_reply(
                runtime_category,
                redact_provider_error(exc, api_key=self._api_key),
                response_language,
            )
        detail = redact_provider_error(exc, api_key=self._api_key)
        if _prefers_chinese(response_language):
            return f"模型连接暂时失败（{detail}）。请检查设置里的服务配置后重试。"
        return f"Could not reach the coaching provider ({detail}). Please check your provider settings and try again."

    def _missing_api_key_reply(self, response_language: str | None = None) -> str:
        if _prefers_chinese(response_language):
            return "还没有设置可用的 API 密钥。请到设置里填写模型服务和密钥，然后就可以开始对话。"
        return "Trainer cannot start working yet because there is no usable API key. Save a large-model provider and API key in Settings, then I can properly start coaching."

    def _fallback_empty_reply(
        self,
        *,
        profile: UserProfile | None = None,
        message: str = "",
        current_file: dict[str, object] | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None,
    ) -> str:
        self._record_last_reply_override(
            stop_reason="empty_response",
            fell_back=False,
        )
        return self._visible_empty_reply_guidance(
            profile=profile,
            message=message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            coach_context=coach_context,
        )

    def _visible_empty_reply_guidance(
        self,
        *,
        profile: UserProfile | None = None,
        message: str = "",
        current_file: dict[str, object] | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None,
    ) -> str:
        _ = (profile, message, answer_mode, coach_context)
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

    async def chat_completion(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
    ) -> str:
        if not self.has_usable_credential():
            raise RuntimeError(
                "API key not configured. Please set up your provider API key in settings."
            )
        model = self._resolve_model(model)
        effective_max_tokens = (
            self.recommended_generation_max_tokens(max_tokens)
            if max_tokens is not None
            else None
        )
        if effective_max_tokens is not None:
            _, configured_max_output = self._configured_token_limits(self._config, model)
            if configured_max_output is not None:
                effective_max_tokens = min(effective_max_tokens, configured_max_output)
        try:
            if self._plain_completion_uses_agent_binding():
                return await self._completion_via_agent_binding(
                    cast(Any, messages),
                    temperature=temperature,
                    max_tokens=effective_max_tokens,
                )
            client = self._get_client()
            response, _ = await self._create_chat_completion(
                client=client,
                model=model,
                messages=messages,
                temperature=temperature,
                max_tokens=effective_max_tokens,
            )
            try:
                return _require_provider_runtime_response(
                    "openai_chat_completions",
                    response,
                    api_key=self._api_key,
                )
            except ProviderRuntimeResponseError as exc:
                # Reasoning-first models can spend the whole budget on hidden
                # reasoning and end with no visible text (truncated_or_empty).
                # Escalate once before surfacing a provider failure: adaptive,
                # so non-reasoning models never pay for it.
                if getattr(exc, "provider_error_category", None) != "truncated_or_empty":
                    raise
                escalated = self._escalated_reply_budget(effective_max_tokens)
                if escalated is None:
                    raise
                logger.warning(
                    "[provider] truncated reply; retrying once with max_tokens=%s",
                    escalated,
                )
                response, _ = await self._create_chat_completion(
                    client=client,
                    model=model,
                    messages=messages,
                    temperature=temperature,
                    max_tokens=escalated,
                )
                return _require_provider_runtime_response(
                    "openai_chat_completions",
                    response,
                    api_key=self._api_key,
                )
        except ContextBudgetExhaustedError as exc:
            raise RuntimeError(self._context_budget_status_reply(None)) from exc
        except Exception as exc:
            raise RuntimeError(redact_provider_error(exc, api_key=self._api_key)) from exc

    async def chat_completion_stream(
        self,
        messages: list[dict[str, str]],
        model: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        cancel_event: asyncio.Event | None = None,
    ):
        if not self.has_usable_credential():
            raise RuntimeError(
                "API key not configured. Please set up your provider API key in settings."
            )
        model = self._resolve_model(model)
        try:
            if self._plain_completion_uses_agent_binding():
                async for chunk in self._completion_stream_via_agent_binding(
                    cast(Any, messages),
                    temperature=temperature,
                    max_tokens=max_tokens,
                    cancel_event=cancel_event,
                ):
                    yield chunk
                return
            client = self._get_client()
            stream, _ = await _await_provider_stream_with_cancellation(
                self._create_chat_completion(
                    client=client,
                    model=model,
                    messages=messages,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    stream=True,
                ),
                cancel_event,
            )
            reasoning_filter = ReasoningBlockFilter()
            emitted_visible = False

            def _normalize_stream_chunk(text: str) -> str:
                nonlocal emitted_visible
                if emitted_visible:
                    return text
                trimmed = text.lstrip()
                if not trimmed:
                    return ""
                emitted_visible = True
                return trimmed

            raw_content = ""
            finish_reason: str | None = None

            def _finish_seen() -> bool:
                return finish_reason is not None

            async for chunk in _iterate_provider_stream_with_cancellation(
                stream,
                cancel_event,
                finish_seen=_finish_seen,
            ):
                choice = chunk.choices[0] if getattr(chunk, "choices", None) else None
                candidate_finish_reason = getattr(choice, "finish_reason", None)
                if isinstance(candidate_finish_reason, str) and candidate_finish_reason.strip():
                    finish_reason = candidate_finish_reason
                delta = getattr(choice, "delta", None)
                if delta is not None and getattr(delta, "content", None):
                    visible_chunk = _normalize_stream_chunk(
                        reasoning_filter.push(delta.content)
                    )
                    if visible_chunk:
                        raw_content += visible_chunk
                        yield visible_chunk
            tail = _normalize_stream_chunk(reasoning_filter.flush())
            if tail:
                raw_content += tail
                yield tail
            if not raw_content.strip():
                json_fallback = extract_non_sse_json_stream_payload(stream)
                if json_fallback is not None:
                    recovered_json_text = _require_provider_runtime_response(
                        "openai_chat_completions",
                        json_fallback,
                        api_key=self._api_key,
                        allow_local_empty_fallback=True,
                    )
                    if recovered_json_text.strip():
                        raw_content = recovered_json_text
                        finish_reason = "stop"
                        yield recovered_json_text
            if not raw_content.strip():
                # Nothing visible was emitted, so a retry cannot duplicate
                # content: recover hidden-reasoning truncation here instead of
                # surfacing an empty/failed stream. Without escalation headroom
                # the same generous budget is retried once.
                escalated = self._escalated_reply_budget(max_tokens) or max_tokens
                logger.warning(
                    "[provider] empty stream; retrying once with max_tokens=%s",
                    escalated,
                )
                try:
                    retry_response, _ = await self._create_chat_completion(
                        client=self._get_client(),
                        model=model,
                        messages=messages,
                        temperature=temperature,
                        max_tokens=escalated,
                    )
                    retry_text = _require_provider_runtime_response(
                        "openai_chat_completions",
                        retry_response,
                        api_key=self._api_key,
                    )
                except Exception as exc:  # noqa: BLE001 - fall through to the honest error
                    logger.debug("Suppressed exception in coaching_reply_mixin: %s", exc)
                    retry_text = ""
                if retry_text.strip():
                    raw_content = retry_text
                    yield retry_text
            _require_provider_runtime_response(
                "openai_chat_completions",
                {
                    "choices": [
                        {
                            "message": {"content": raw_content},
                            "finish_reason": finish_reason,
                        }
                    ]
                },
                api_key=self._api_key,
            )
        except ContextBudgetExhaustedError as exc:
            raise RuntimeError(self._context_budget_status_reply(None)) from exc
        except Exception as exc:
            raise RuntimeError(redact_provider_error(exc, api_key=self._api_key)) from exc


    # ------------------------------------------------------------------
    # Agent-loop based coaching
    # ------------------------------------------------------------------

    def build_agent_provider(
        self,
        *,
        attachments: list[dict[str, Any]] | None = None,
        protocol: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        messages: list[dict[str, Any]] | None = None,
    ):
        """Return a (AgentProvider, binding) tuple for this provider instance.

        Imported lazily so the heavy ``agent_binding`` module is only loaded
        when an agent loop turn actually runs.
        """
        from ..agent_binding import build_agent_provider_for

        if protocol is None and self._config is not None:
            protocol = getattr(self._config, "protocol", None)
        effective_max_tokens = self._effective_output_token_budget(
            messages or [],
            requested_max_tokens=max_tokens,
            prefer_configured_output=True,
        )
        # Reasoning-first models can spend the whole coaching budget on hidden
        # thought before the visible answer (or after tool results). Give the
        # agent loop the same generous headroom the one-shot probes use.
        effective_max_tokens = self.recommended_generation_max_tokens(effective_max_tokens)
        provider_obj, binding = build_agent_provider_for(
            self,
            protocol=protocol,
            attachments=attachments,
            temperature=temperature,
            max_tokens=effective_max_tokens,
            emit_activity=True,
        )
        binding._max_tokens = effective_max_tokens  # noqa: SLF001 - request budget is set per call below
        original_call = provider_obj.call
        original_call_stream = provider_obj.call_stream
        context_budget_state: dict[str, ContextBudgetExhaustedError | None] = {"error": None}
        self._agent_context_budget_states[id(provider_obj)] = context_budget_state

        def record_transport_failure(error: Exception) -> None:
            category, retryable, status, reachable, supported = self._classify_error(error)
            if category in {"network", "timeout", "upstream_unavailable", "unknown"}:
                self.reset_transport_client()
            provider_obj.last_failure = {
                "error_category": category,
                "retryable": retryable,
                "status_code": status,
                "provider_reachable": reachable,
                "model_supported": supported,
            }

        async def guarded_call(
            call_messages: list[dict[str, Any]],
            tools: list[dict[str, Any]] | None,
        ) -> dict[str, Any]:
            try:
                prepared_messages, call_max_tokens = self._prepare_context_budget(
                    call_messages,
                    requested_max_tokens=effective_max_tokens,
                    prefer_configured_output=True,
                )
            except ContextBudgetExhaustedError as exc:
                context_budget_state["error"] = exc
                return {"content": "", "tool_calls": []}
            previous_max_tokens = binding._max_tokens  # noqa: SLF001 - binding owns protocol payloads
            binding._max_tokens = call_max_tokens  # noqa: SLF001 - binding owns protocol payloads
            try:
                provider_obj.last_failure = None
                return await original_call(prepared_messages, tools)
            except Exception as exc:
                record_transport_failure(exc)
                raise
            finally:
                binding._max_tokens = previous_max_tokens  # noqa: SLF001 - restore this binding for callers

        if original_call_stream is not None:

            async def guarded_call_stream(
                call_messages: list[dict[str, Any]],
                tools: list[dict[str, Any]] | None,
            ):
                try:
                    prepared_messages, call_max_tokens = self._prepare_context_budget(
                        call_messages,
                        requested_max_tokens=effective_max_tokens,
                        prefer_configured_output=True,
                    )
                except ContextBudgetExhaustedError as exc:
                    context_budget_state["error"] = exc
                    yield {
                        "type": "final",
                        "content": "",
                        "tool_calls": [],
                        "stop_reason": "context_budget_exhausted",
                    }
                    return
                previous_max_tokens = binding._max_tokens  # noqa: SLF001 - binding owns protocol payloads
                binding._max_tokens = call_max_tokens  # noqa: SLF001 - binding owns protocol payloads
                try:
                    provider_obj.last_failure = None
                    async for event in original_call_stream(prepared_messages, tools):
                        # AgentLoop only forwards tool-capable text deltas when
                        # the binding has explicitly identified them as
                        # visible model output. Tool argument fragments remain
                        # untouched and are handled by the binding's final
                        # tool-call envelope.
                        if tools and str(event.get("type") or "") in {"delta", "text"}:
                            yield {**event, "safe_to_stream": True}
                        else:
                            yield event
                except Exception as exc:
                    record_transport_failure(exc)
                    raise
                finally:
                    binding._max_tokens = previous_max_tokens  # noqa: SLF001 - restore this binding

            provider_obj.call_stream = guarded_call_stream

        provider_obj.call = guarded_call
        return provider_obj, binding


async def _provider_service_coaching_reply_stream(
    self,
    profile: UserProfile | None,
    message: str,
    current_file: dict[str, object] | None = None,
    response_language: str | None = None,
    answer_mode: str | None = None,
    coach_context: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
    cancel_event: asyncio.Event | None = None,
):
    self.clear_last_reply_state()
    cancel_event = cancel_event or _stream_cancel_event(
        coach_context.get("stream_cancel_event") if isinstance(coach_context, dict) else None
    )
    if not self.has_usable_credential():
        yield self._missing_api_key_reply(response_language)
        return
    if not profile:
        yield self._onboarding_reply(response_language)
        return

    learner = (
        LearnerCode.for_turn(current_file=current_file, message=message)
        if is_closed_book_turn(coach_context)
        else LearnerCode(names=frozenset(), sources=())
    )
    note = learner_code_note(chinese=_prefers_chinese(response_language))

    model = self._resolve_model()
    history_limit, history_token_budget = self._smart_coaching_history_budget(model=model)
    messages = build_coaching_messages(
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
    resource_intent = coach_context.get("resource_composer_intent") if coach_context else None
    analysis_requested = (
        _coaching_active_view_name(coach_context) == "resources"
        and isinstance(resource_intent, dict)
        and resource_intent.get("mode") == "analyze"
    )
    output_budget = (
        self._coaching_requested_output_tokens(
            message,
            coach_context,
            analysis_requested=analysis_requested,
        )
        or self.recommended_generation_max_tokens(DEFAULT_COACHING_MAX_OUTPUT_TOKENS)
    )
    try:
        messages, max_tokens = self._prepare_context_budget(
            messages,
            model=model,
            requested_max_tokens=output_budget,
            prefer_configured_output=True,
        )
        if self._plain_completion_uses_agent_binding():
            raw_content = ""
            yielded_visible = False
            emitter = LearnerCodeStreamEmitter(
                learner,
                note=note,
                holdback_chars=_stream_holdback_chars(response_language),
            )
            async for chunk in self._completion_stream_via_agent_binding(
                messages,
                temperature=0.7,
                max_tokens=max_tokens,
                prefer_configured_output=True,
                allow_local_empty_fallback=True,
                cancel_event=cancel_event,
            ):
                raw_content += chunk
                safe_prefix = emitter.push(raw_content)
                if safe_prefix:
                    yielded_visible = True
                    yield safe_prefix
            rest = emitter.finish(raw_content)
            if rest:
                yielded_visible = True
                yield rest
            streamed = emitter.shown
            final_content = self.finalize_coaching_reply(
                raw_content,
                profile=profile,
                message=message,
                current_file=current_file,
                response_language=response_language,
                answer_mode=answer_mode,
                coach_context=coach_context,
            )
            if yielded_visible and streamed and self.peek_last_reply_failure() is None:
                final_content = preserve_streamed_reply_prefix(
                    streamed,
                    final_content,
                    streamed,
                    response_language=response_language,
                )
            self._record_stream_finalization(streamed, final_content)
            if not raw_content and final_content:
                yield final_content
                return
            if final_content.startswith(streamed) and final_content != streamed:
                yield final_content[len(streamed) :]
            return
        client = self._get_client()
        stream, _ = await _await_provider_stream_with_cancellation(
            self._create_chat_completion(
                client=client,
                model=model,
                messages=messages,
                temperature=0.7,
                max_tokens=max_tokens,
                stream=True,
            ),
            cancel_event,
        )
        reasoning_filter = ReasoningBlockFilter()
        emitted_visible = False
        yielded_visible = False

        def _normalize_stream_chunk(text: str) -> str:
            nonlocal emitted_visible
            if emitted_visible:
                return text
            trimmed = text.lstrip()
            if not trimmed:
                return ""
            emitted_visible = True
            return trimmed

        raw_content = ""
        emitter = LearnerCodeStreamEmitter(
            learner,
            note=note,
            holdback_chars=_stream_holdback_chars(response_language),
        )
        finish_reason: str | None = None

        def _finish_seen() -> bool:
            return finish_reason is not None

        async for chunk in _iterate_provider_stream_with_cancellation(
            stream,
            cancel_event,
            finish_seen=_finish_seen,
        ):
            choice = chunk.choices[0] if getattr(chunk, "choices", None) else None
            candidate_finish_reason = getattr(choice, "finish_reason", None)
            if isinstance(candidate_finish_reason, str) and candidate_finish_reason.strip():
                finish_reason = candidate_finish_reason
            delta = getattr(choice, "delta", None)
            if delta is not None and getattr(delta, "content", None):
                text = _normalize_stream_chunk(reasoning_filter.push(delta.content))
                if not text:
                    continue
                raw_content += text
                safe_prefix = emitter.push(raw_content)
                if safe_prefix:
                    yielded_visible = True
                    yield safe_prefix
        tail = _normalize_stream_chunk(reasoning_filter.flush())
        if tail:
            raw_content += tail
        if not raw_content.strip() and finish_reason is None:
            json_fallback = extract_non_sse_json_stream_payload(stream)
            if json_fallback is not None:
                recovered_json_text = _require_provider_runtime_response(
                    "openai_chat_completions",
                    json_fallback,
                    api_key=self._api_key,
                    allow_local_empty_fallback=True,
                )
                if recovered_json_text.strip():
                    raw_content = recovered_json_text
                    emitter.restart()
                    finish_reason = "stop"
        def stream_response() -> dict[str, Any]:
            return {"choices": [{"message": {"content": raw_content}, "finish_reason": finish_reason}]}

        assessment = normalize_provider_response(
            "openai_chat_completions", stream_response(), api_key=self._api_key,
        )
        if not yielded_visible and (assessment.truncated or not raw_content.strip()):
            # The held-back prefix has not been emitted. A single retry can
            # replace it without duplicating text in the learner's reply.
            escalated = self._escalated_reply_budget(max_tokens) or max_tokens
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError
            logger.warning(
                "[provider] coaching stream %s; retrying once with max_tokens=%s",
                assessment.outcome, escalated,
            )
            try:
                retry_response, _ = await _await_provider_stream_with_cancellation(
                    self._create_chat_completion(
                        client=client,
                        model=model,
                        messages=messages,
                        temperature=0.7,
                        max_tokens=escalated,
                    ),
                    cancel_event,
                )
                retry_text = _require_provider_runtime_response(
                    "openai_chat_completions",
                    retry_response,
                    api_key=self._api_key,
                    allow_local_empty_fallback=True,
                )
            except Exception as exc:  # noqa: BLE001 - fall through to the honest error
                logger.debug("Suppressed exception in coaching_reply_mixin: %s", exc)
                retry_text = ""
            if retry_text.strip():
                raw_content = retry_text
                emitter.restart()
                # The recovered reply is complete: the original stream's
                # truncated finish_reason must not mark it as truncated.
                finish_reason = "stop"
        _require_provider_runtime_response(
            "openai_chat_completions",
            stream_response(),
            api_key=self._api_key,
            allow_local_empty_fallback=True,
        )
        rest = emitter.finish(raw_content)
        if rest:
            yielded_visible = True
            yield rest
        streamed = emitter.shown
        final_content = self.finalize_coaching_reply(
            raw_content,
            profile=profile,
            message=message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            coach_context=coach_context,
        )
        if yielded_visible and streamed and self.peek_last_reply_failure() is None:
            final_content = preserve_streamed_reply_prefix(
                streamed,
                final_content,
                streamed,
                response_language=response_language,
            )
        self._record_stream_finalization(streamed, final_content)
        if not raw_content and final_content:
            yield final_content
            return
        if final_content.startswith(streamed) and final_content != streamed:
            yield final_content[len(streamed) :]
    except ContextBudgetExhaustedError:
        self._record_last_reply_override(
            stop_reason="context_budget_exhausted",
            fell_back=False,
            context_budget_exhausted=True,
        )
        yield self._context_budget_status_reply(response_language)
    except Exception as exc:
        category, retryable, status_code, provider_reachable, model_supported = self._classify_error(exc)
        logger.warning("Coaching stream failed (category=%s, status=%s)", category, status_code)
        provider_config = self._config or ProviderConfig(
            name="unspecified-provider",
            baseUrl="",
            apiKeyRef="trainer.unspecified",
            model=self._resolve_model(),
        )
        detail = self._detail_from_category(
            category,
            provider=provider_config,
            error=exc,
        )
        self._record_last_reply_failure(
            category=category,
            detail=detail,
            retryable=retryable,
            status_code=status_code,
            provider_reachable=provider_reachable,
            model_supported=model_supported,
            error=exc,
        )
        yield self._error_reply(exc, response_language=response_language)
