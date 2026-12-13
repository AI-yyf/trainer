from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import re
import weakref
from contextlib import aclosing
from contextvars import ContextVar
from typing import Any, cast
from urllib.parse import quote, urlsplit

import httpx

# Static on purpose: PyInstaller's analysis only bundles modules it can see, so a
# call-time ``import_module("openai")`` would silently ship a frozen sidecar
# without the OpenAI transport. ``openai`` is a hard dependency (pyproject.toml),
# and the same rule is why evaluator/structural_symbols.py imports tree-sitter statically.
import openai

from ..core.models import (
    ProviderCapabilityEvidence,
    ProviderConfig,
    ProviderModelsResponse,
    ProviderProbeUsage,
    ProviderProtocol,
    ProviderTestResponse,
    UserProfile,
)
from .agent_tool_context import (
    _build_agent_tool_context_extra,
)
from .coaching_recovery import (
    _agentic_resume_thread_text,
    _build_provider_error_recovery_override,
    _build_timeout_recovery_override,
    _coaching_active_view_name,
    _prefers_chinese,
    _trim_sentence,
)
from .coaching_replies import (
    _agent_loop_max_steps,
    _agent_result_visible_text,
    _agentic_completion_continuity,
    _agentic_fallback_continuity,
    _agentic_has_grounded_resource_evidence,
    _agentic_practice_completion_guard,
    _current_file_practice_verification_result,
    _extract_next_step_hint_text,
    _maybe_auto_verify_practice_current_file,
    _normalize_visible_resume_thread_text,
    _prefer_structured_next_step,
    _sanitize_agentic_continuity_text,
    _stream_holdback_chars,
    _streamable_visible_prefix,
    _strip_internal_coach_meta,
    preserve_streamed_reply_prefix,
)
from .harness import estimate_tokens, extract_provider_usage
from .library_practice import (
    build_library_practice,
    library_practice_requested,
    remove_model_practice,
)
from .prompts import (
    _is_rethinkfun_lecture_request,
    build_coaching_messages,
    extract_coaching_context,
    infer_learner_signal,
    normalize_answer_policy,
)
from .provider.agentic_execution import (
    build_agent_provider_with_budget as _build_agent_provider_with_budget_impl,
)
from .provider.agentic_execution import (
    build_agentic_token_usage as _build_agentic_token_usage_impl,
)
from .provider.agentic_execution import (
    record_selected_skill_usage as _record_selected_skill_usage_impl,
)
from .provider.agentic_execution import (
    recover_agentic_stream_final_event as _recover_agentic_stream_final_event_impl,
)
from .provider.agentic_execution import (
    run_coaching_reply_agentic as _run_coaching_reply_agentic_impl,
)
from .provider.agentic_execution import (
    run_coaching_reply_agentic_stream as _run_coaching_reply_agentic_stream_impl,
)
from .provider.agentic_execution import (
    step_to_dict as _step_to_dict_impl,
)
from .provider.agentic_execution import (
    visible_agentic_final_event as _visible_agentic_final_event_impl,
)
from .provider.assessment import (
    _as_mapping,
    _reasoning_budget_exhausted,
    _unusable_visible_reply_category,
)
from .provider.capability import (
    _allows_keyless_local_provider,
    _is_loopback_provider_url,
    _normalized_provider_request_defaults,
    _should_fingerprint_gateway,
)
from .provider.coaching_reply import (
    build_agent_provider_for_service as _build_agent_provider_for_service_impl,
)
from .provider.coaching_reply import (
    fallback_empty_reply as _fallback_empty_reply_impl,
)
from .provider.coaching_reply import (
    finalize_coaching_reply as _finalize_coaching_reply_impl,
)
from .provider.coaching_reply import (
    missing_api_key_reply_text as _missing_api_key_reply_text_impl,
)
from .provider.coaching_reply import (
    onboarding_reply_text as _onboarding_reply_text_impl,
)
from .provider.coaching_reply import (
    postprocess_coaching_reply as _postprocess_coaching_reply_impl,
)
from .provider.coaching_reply import (
    provider_error_reply_text as _provider_error_reply_text_impl,
)
from .provider.coaching_reply import (
    run_chat_completion as _run_chat_completion_impl,
)
from .provider.coaching_reply import (
    run_chat_completion_stream as _run_chat_completion_stream_impl,
)
from .provider.coaching_reply import (
    run_coaching_reply as _run_coaching_reply_impl,
)
from .provider.coaching_reply import (
    run_coaching_reply_stream as _run_coaching_reply_stream_impl,
)
from .provider.coaching_reply import (
    run_coaching_reply_stream_events as _run_coaching_reply_stream_events_impl,
)
from .provider.coaching_reply import (
    run_llm_reply as _run_llm_reply_impl,
)
from .provider.coaching_reply import (
    sanitize_agentic_visible_reply as _sanitize_agentic_visible_reply_impl,
)
from .provider.coaching_reply import (
    visible_empty_reply_guidance_text as _visible_empty_reply_guidance_text_impl,
)
from .provider.connectivity_and_probes import (
    anthropic_base_url as _anthropic_base_url_impl,
)
from .provider.connectivity_and_probes import (
    apply_gemini_native_probe_defaults as _apply_gemini_native_probe_defaults_impl,
)
from .provider.connectivity_and_probes import (
    create_chat_completion_negotiated_async as _create_chat_completion_negotiated_async_impl,
)
from .provider.connectivity_and_probes import (
    create_chat_completion_negotiated_sync as _create_chat_completion_negotiated_sync_impl,
)
from .provider.connectivity_and_probes import (
    gemini_endpoint as _gemini_endpoint_impl,
)
from .provider.connectivity_and_probes import (
    probe_embeddings_capability as _probe_embeddings_capability_impl,
)
from .provider.connectivity_and_probes import (
    probe_model_listing_capability as _probe_model_listing_capability_impl,
)
from .provider.connectivity_and_probes import (
    probe_streaming_capability as _probe_streaming_capability_impl,
)
from .provider.connectivity_and_probes import (
    probe_structured_output_capability as _probe_structured_output_capability_impl,
)
from .provider.connectivity_and_probes import (
    probe_thinking_capability as _probe_thinking_capability_impl,
)
from .provider.connectivity_and_probes import (
    probe_tool_capability as _probe_tool_capability_impl,
)
from .provider.connectivity_and_probes import (
    probe_vision_capability as _probe_vision_capability_impl,
)
from .provider.connectivity_and_probes import (
    run_connectivity_test as _run_connectivity_test_impl,
)
from .provider.connectivity_and_probes import (
    run_provider_test as _run_provider_test_impl,
)
from .provider.connectivity_and_probes import (
    test_anthropic_messages_protocol as _test_anthropic_messages_protocol_impl,
)
from .provider.connectivity_and_probes import (
    test_gemini_generate_content_protocol as _test_gemini_generate_content_protocol_impl,
)
from .provider.connectivity_and_probes import (
    test_native_protocol as _test_native_protocol_impl,
)
from .provider.connectivity_and_probes import (
    test_openai_responses_protocol as _test_openai_responses_protocol_impl,
)
from .provider.connectivity_and_probes import (
    with_capability_truth as _with_capability_truth_impl,
)
from .provider.context_budget import (
    DEFAULT_COACHING_MAX_OUTPUT_TOKENS,
    known_output_token_limit,
)
from .provider.context_budget import (
    MIN_CONTEXT_OUTPUT_TOKENS as MIN_CONTEXT_OUTPUT_TOKENS,
)
from .provider.context_budget import (
    available_output_token_budget as _available_output_token_budget_impl,
)
from .provider.context_budget import (
    compact_messages_for_context_budget as _compact_messages_for_context_budget_impl,
)
from .provider.context_budget import (
    configured_token_limits as _configured_token_limits_impl,
)
from .provider.context_budget import (
    context_budget_agentic_result as _context_budget_agentic_result_impl,
)
from .provider.context_budget import (
    context_budget_status_reply as _context_budget_status_reply_impl,
)
from .provider.context_budget import (
    desired_output_token_budget as _desired_output_token_budget_impl,
)
from .provider.context_budget import (
    effective_output_token_budget as _effective_output_token_budget_impl,
)
from .provider.context_budget import (
    estimate_request_input_tokens as _estimate_request_input_tokens_impl,
)
from .provider.context_budget import (
    prepare_context_budget as _prepare_context_budget_impl,
)
from .provider.context_budget import (
    smart_coaching_history_budget as _smart_coaching_history_budget_impl,
)
from .provider.error_classification import (
    classify_provider_error as _classify_provider_error_impl,
)
from .provider.error_classification import (
    error_detail_from_category as _error_detail_from_category_impl,
)
from .provider.error_classification import (
    extract_status_code as _extract_status_code_impl,
)
from .provider.error_classification import (
    is_model_not_found_error as _is_model_not_found_error_impl,
)
from .provider.error_classification import (
    is_model_not_supported_error as _is_model_not_supported_error_impl,
)
from .provider.error_classification import (
    looks_like_protocol_mismatch_error as _looks_like_protocol_mismatch_error_impl,
)
from .provider.errors import (
    ContextBudgetExhaustedError,
    ProviderRuntimeResponseError,
    provider_http_failure,
)
from .provider.failure_copy import (
    provider_failure_next_step_text,
    provider_failure_summary_text,
    provider_quota_reply,
)
from .provider.model_catalog import (
    _ANTHROPIC_MODELS_PAGE_SIZE as _ANTHROPIC_MODELS_PAGE_SIZE,
)
from .provider.model_catalog import (
    _GEMINI_MODELS_PAGE_SIZE as _GEMINI_MODELS_PAGE_SIZE,
)
from .provider.model_catalog import (
    _NATIVE_MODEL_DISCOVERY_MAX_MODELS as _NATIVE_MODEL_DISCOVERY_MAX_MODELS,
)
from .provider.model_catalog import (
    _NATIVE_MODEL_DISCOVERY_MAX_PAGES as _NATIVE_MODEL_DISCOVERY_MAX_PAGES,
)
from .provider.model_catalog import (
    anthropic_base_url_is_official as _anthropic_base_url_is_official_impl,
)
from .provider.model_catalog import (
    gateway_fingerprint_diagnostics_for as _gateway_fingerprint_diagnostics_impl,
)
from .provider.model_catalog import (
    gemini_base_url_is_google_native as _gemini_base_url_is_google_native_impl,
)
from .provider.model_catalog import (
    list_models_for as _list_models_impl,
)
from .provider.model_catalog import (
    model_candidates_for as _model_candidates_impl,
)
from .provider.model_catalog import (
    provider_cache_key as _provider_cache_key_impl,
)
from .provider.model_catalog import (
    resolve_model_name as _resolve_model_name_impl,
)
from .provider.redaction import _compact_text, redact_provider_error
from .provider.runtime_shared import (
    _NOT_REPAIRED,
    FORMAL_PLAN_OUTPUT_TOKENS,
    GENERATION_CLIENT_TIMEOUT,
    GENERATION_READ_BACKSTOP_SECONDS,
    LECTURE_OUTPUT_TOKENS,
    MIN_OPENAI_CLIENT_TIMEOUT_SECONDS,
    logger,
)
from .provider.runtime_shared import (
    DEFAULT_OPENAI_CLIENT_MAX_RETRIES as DEFAULT_OPENAI_CLIENT_MAX_RETRIES,
)
from .provider.runtime_shared import (
    DEFAULT_OPENAI_CLIENT_TIMEOUT_SECONDS as DEFAULT_OPENAI_CLIENT_TIMEOUT_SECONDS,
)
from .provider.runtime_shared import (
    _looks_like_provider_html_shell as _looks_like_provider_html_shell,
)
from .provider.runtime_shared import (
    _malformed_provider_html_shell_detail as _malformed_provider_html_shell_detail,
)
from .provider.runtime_shared import (
    _require_provider_runtime_response as _require_provider_runtime_response,
)
from .provider.service_support import (
    agent_tool_events as _agent_tool_events,
)
from .provider.service_support import (
    agentic_recoverable_grounded_stop_reason as _agentic_recoverable_grounded_stop_reason,
)
from .provider.service_support import (
    has_successful_agent_tool_result as _has_successful_agent_tool_result,
)
from .provider.service_support import (
    optional_text as _optional_text,
)
from .provider.service_support import (
    positive_int as _positive_int,
)
from .provider.service_support import (
    timeout_recovery_should_replace_content as _timeout_recovery_should_replace_content,
)
from .provider.streaming import (
    _await_provider_stream_with_cancellation,
    _iterate_provider_stream_with_cancellation,
    _stream_cancel_event,
    extract_non_sse_json_stream_payload,
)
from .provider.text import (
    ReasoningBlockFilter,
    _compact_visible_text,
    _has_hidden_reasoning,
    _visible_model_text,
)
from .provider.thinking import (
    ANTHROPIC_ADAPTIVE_THINKING_REPAIR,
    DEFAULT_POLICY,
    ThinkingPolicy,
    anthropic_adaptive_thinking_payload,
    apply_reasoning_effort_to_payload,
    apply_thinking_policy,
    chat_parameter_repairs,
    clamp_anthropic_thinking_budget,
    clamp_wire_thinking_budget,
    declared_thinking,
    learned_param_repairs,
    learned_policy,
    normalize_reasoning_effort,
    remember_param_repairs,
    remember_policy,
    repair_chat_parameters,
    resolve_thinking_policy,
    response_requires_anthropic_adaptive_thinking,
    thinking_rejection_policy,
)
from .provider_protocols import (
    _finish_reason_is_truncated,
    assess_provider_capabilities,
    assess_provider_tool_call_probe,
    normalize_provider_protocol,
    normalize_provider_response,
    provider_protocol_family,
    provider_protocol_required_capability,
)
from .provider_reply_state import ProviderReplyStateMixin
from .vision_challenge import (
    build_vision_challenge,
    openai_responses_input_image_parts,
)


class ProviderService(ProviderReplyStateMixin):
    _MODEL_CACHE_TTL_SECONDS = 30.0

    def __init__(
        self,
        config: ProviderConfig | None = None,
        api_key: str | None = None,
    ) -> None:
        self._config = config
        self._api_key = api_key
        self._client: Any | None = None
        self._client_loop_ref: weakref.ref[asyncio.AbstractEventLoop] | None = None
        self._models_cache: dict[tuple[str, str], tuple[float, ProviderModelsResponse]] = {}
        self._capability_truth: dict[str, str] = {}
        # Models on this transport that already answered a probe with hidden
        # reasoning. A service instance is per (config, api key), so this is
        # scoped to the connection it was observed on.
        self._reasoning_observed_models: set[str] = set()
        self._last_reply_failure: ContextVar[dict[str, Any] | None] = ContextVar(
            f"provider_service_last_reply_failure_{id(self)}",
            default=None,
        )
        self._last_reply_override: ContextVar[dict[str, Any] | None] = ContextVar(
            f"provider_service_last_reply_override_{id(self)}",
            default=None,
        )
        self._last_stream_finalization: ContextVar[tuple[str, str] | None] = ContextVar(
            f"provider_service_last_stream_finalization_{id(self)}",
            default=None,
        )
        self._last_reply_usage: ContextVar[dict[str, Any] | None] = ContextVar(
            f"provider_service_last_reply_usage_{id(self)}",
            default=None,
        )
        self._last_reply_reasoning: ContextVar[dict[str, Any] | None] = ContextVar(
            f"provider_service_last_reply_reasoning_{id(self)}",
            default=None,
        )
        self._agent_context_budget_states: dict[
            int,
            dict[str, ContextBudgetExhaustedError | None],
        ] = {}

    def apply_observed_capability_states(self, states: dict[str, str] | None) -> None:
        if not states:
            return
        observed: dict[str, str] = {}
        for raw_name, raw_state in states.items():
            name = str(raw_name or "").strip().lower()
            state = str(raw_state or "").strip().lower()
            if name and state:
                observed[name] = state
        if observed:
            self._capability_truth = {**self._capability_truth, **observed}

    def replace_observed_capability_states(self, states: dict[str, str] | None) -> None:
        """Replace last-test truth from the sidecar cache snapshot.

        Merge would keep a prior tools=verified overlay after a failed retest.
        """
        observed: dict[str, str] = {}
        for raw_name, raw_state in (states or {}).items():
            name = str(raw_name or "").strip().lower()
            state = str(raw_state or "").strip().lower()
            if name and state:
                observed[name] = state
        self._capability_truth = observed

    def _note_hidden_reasoning(self, provider: ProviderConfig | None) -> None:
        """Remember that this connection's model answered with hidden reasoning.

        A model whose small probe budget was spent on reasoning is promoted by
        live evidence: the remaining probes of this and later tests start from
        the generous tier instead of re-paying the same blank attempt.
        """
        if provider is None:
            return
        model = str(getattr(provider, "model", "") or "").strip().lower()
        if model:
            self._reasoning_observed_models.add(model)

    def _visible_probe_budget(self, provider: ProviderConfig | None, default: int = 96) -> int:
        """Output cap for a probe that must yield one short visible token."""
        model = str(getattr(provider, "model", "") or "").strip().lower()
        if model and model in self._reasoning_observed_models:
            return max(default, 1024)
        return default

    def _probe_retry_budget(self, provider: ProviderConfig, base: int) -> int | None:
        """One-shot larger output cap for a probe that reasoning cut short.

        Never exceeds the model's configured output limit, so the retry cannot
        be rejected for asking for more output than the model allows.
        """
        escalated = self._escalated_chat_budget(base)
        if not escalated:
            return None
        _, max_output_tokens = self._configured_token_limits(provider)
        if isinstance(max_output_tokens, int) and max_output_tokens > 0:
            escalated = min(escalated, max_output_tokens)
        known_limit = known_output_token_limit(getattr(provider, "model", None))
        if known_limit is not None:
            escalated = min(escalated, known_limit)
        return escalated if escalated > base else None

    def supports_executable_tools(self) -> bool:
        """Return whether this live connection can run the tool loop.

        Template flags may pin ``tools`` false for OpenAI-compatible defaults.
        A successful connection test that recorded tools as verified overlays
        that pin so coach/library/plan loops can run.
        """
        if not self.has_api_key and not _is_loopback_provider_url(
            getattr(self._config, "base_url", None)
        ):
            return False
        capabilities = getattr(self._config, "capabilities", None)
        tools_override = getattr(capabilities, "tools_override", None)
        if tools_override is False:
            return False
        if tools_override is True:
            return True
        truth = str(self._capability_truth.get("tools") or "").strip().lower()
        if truth == "verified":
            return True
        if truth in {"unsupported", "disabled"}:
            return False
        return bool(capabilities is not None and getattr(capabilities, "tools", False))

    @property
    def has_api_key(self) -> bool:
        return bool(self._api_key)

    def has_usable_credential(
        self,
        provider: ProviderConfig | None = None,
        api_key: str | None = None,
    ) -> bool:
        effective_key = self._api_key if api_key is None else api_key
        if bool((effective_key or "").strip()):
            return True
        target = provider or self._config
        return _allows_keyless_local_provider(target)

    @staticmethod
    def _effective_wire_api_key(provider: ProviderConfig | None, api_key: str | None) -> str:
        stripped = (api_key or "").strip() if isinstance(api_key, str) else ""
        if stripped:
            return stripped
        if _allows_keyless_local_provider(provider):
            return "local-no-key"
        return ""

    def _load_openai_module(self) -> Any:
        return openai

    def _get_async_openai_class(self) -> Any:
        openai_module = self._load_openai_module()
        return openai_module.AsyncOpenAI

    def _get_sync_openai_class(self) -> Any:
        openai_module = self._load_openai_module()
        return openai_module.OpenAI

    def _uses_loopback_transport(self, provider: ProviderConfig | None = None) -> bool:
        config = provider or self._config
        return _is_loopback_provider_url(getattr(config, "base_url", None))

    def _should_bypass_system_proxy(self, provider: ProviderConfig | None = None) -> bool:
        config = provider or self._config
        return bool(getattr(config, "ignore_system_proxy", False)) or self._uses_loopback_transport(
            config
        )

    def _direct_http_client(self, provider: ProviderConfig, *, timeout: float) -> httpx.Client:
        return httpx.Client(
            timeout=timeout,
            # Bypass ambient proxy for loopback endpoints or when direct connection is configured.
            trust_env=not self._should_bypass_system_proxy(provider),
        )

    def _normalized_openai_compatible_base_url(
        self,
        provider: ProviderConfig | None = None,
    ) -> str | None:
        config = provider or self._config
        if config is None:
            return None
        raw_base_url = str(getattr(config, "base_url", "") or "").strip()
        if not raw_base_url:
            return None

        protocol = normalize_provider_protocol(getattr(config, "protocol", None))
        lowered = raw_base_url.lower().rstrip("/")
        if protocol == "gemini_generate_content" and self._gemini_base_url_is_google_native(config):
            return raw_base_url
        if protocol == "anthropic_messages" and "anthropic.com" in lowered:
            return raw_base_url

        parsed = urlsplit(raw_base_url)
        path = (parsed.path or "").strip()
        lowered_path = path.lower().rstrip("/")
        if lowered_path.endswith("/v1") or lowered_path.endswith("/v1beta"):
            return raw_base_url

        needs_openai_compatible_root = protocol in {
            "openai_chat_completions",
            "openai_chat_completions_compatible",
            "openai_responses",
        } or (
            protocol == "gemini_generate_content" and not self._gemini_base_url_is_google_native(config)
        ) or (
            protocol == "anthropic_messages" and "anthropic.com" not in lowered
        )
        if not needs_openai_compatible_root:
            return raw_base_url
        if lowered_path not in {"", "/"}:
            return raw_base_url
        return f"{raw_base_url.rstrip('/')}/v1"

    def _get_client(self) -> Any:
        try:
            running_loop: asyncio.AbstractEventLoop | None = asyncio.get_running_loop()
        except RuntimeError:
            running_loop = None
        if self._client is not None and running_loop is not None and self._client_loop_ref is not None:
            previous_loop = self._client_loop_ref()
            if previous_loop is None or previous_loop is not running_loop or previous_loop.is_closed():
                # Avoid reusing an AsyncOpenAI/httpx.AsyncClient pool bound to another
                # or already-closed event loop (even if CPython reuses its memory address).
                self._client = None
                self._client_loop_ref = None
        if self._client is None:
            async_openai_cls = self._get_async_openai_class()
            base_url = self._normalized_openai_compatible_base_url()
            client_kwargs: dict[str, Any] = {
                "api_key": self._effective_wire_api_key(self._config, self._api_key),
                "base_url": base_url,
                # Generation client: no designed read ceiling beyond the
                # transport backstop (see GENERATION_CLIENT_TIMEOUT). Probe and
                # control callers that share this client pass a per-request
                # bounded timeout instead.
                "timeout": GENERATION_CLIENT_TIMEOUT,
                "max_retries": self._provider_client_max_retries(),
            }
            if self._should_bypass_system_proxy():
                client_kwargs["http_client"] = httpx.AsyncClient(trust_env=False)
            self._client = async_openai_cls(**client_kwargs)
            self._client_loop_ref = (
                weakref.ref(running_loop) if running_loop is not None else None
            )
        return self._client

    def reset_transport_client(self) -> None:
        """Drop the pooled async HTTP client after a transport/connection failure."""
        client = self._client
        self._client = None
        self._client_loop_ref = None
        if client is None:
            return
        close_fn = getattr(client, "aclose", None) or getattr(client, "close", None)
        if not callable(close_fn):
            return
        try:
            result = close_fn()
        except Exception as exc:
            logger.debug("Closing async transport client raised: %s", exc)
            return
        if not asyncio.iscoroutine(result):
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            result.close()
        else:
            task = loop.create_task(result)
            task.add_done_callback(
                lambda finished: finished.exception() if not finished.cancelled() else None
            )

    def _create_sync_client(self, provider: ProviderConfig, api_key: str) -> Any:
        openai_cls = self._get_sync_openai_class()
        client_kwargs: dict[str, Any] = {
            "api_key": self._effective_wire_api_key(provider, api_key),
            "base_url": self._normalized_openai_compatible_base_url(provider),
            # The sync client only serves bounded capability probes.
            "timeout": self._probe_client_timeout_seconds(provider),
            "max_retries": self._provider_client_max_retries(provider),
        }
        if self._should_bypass_system_proxy(provider):
            client_kwargs["http_client"] = httpx.Client(trust_env=False)
        return openai_cls(**client_kwargs)

    def _provider_request_defaults(self, provider: ProviderConfig | None = None) -> dict[str, Any]:
        config = provider or self._config
        if config is None:
            return {}
        copied = _normalized_provider_request_defaults(config)
        if extra_headers := self._extra_headers_from_defaults(config):
            copied["extra_headers"] = extra_headers
        context_window_tokens, max_output_tokens = self._configured_token_limits(config)
        if context_window_tokens is None and max_output_tokens is None:
            return copied

        output_token_keys = {
            "max_tokens",
            "maxTokens",
            "max_output_tokens",
            "maxOutputTokens",
            "max_completion_tokens",
            "maxCompletionTokens",
        }
        for key in output_token_keys:
            copied.pop(key, None)
        generation_config = copied.get("generationConfig")
        if isinstance(generation_config, dict):
            filtered_generation_config = {
                key: value
                for key, value in generation_config.items()
                if key not in {"maxOutputTokens", "maxTokens", "max_output_tokens", "max_tokens"}
            }
            if filtered_generation_config:
                copied["generationConfig"] = filtered_generation_config
            else:
                copied.pop("generationConfig", None)
        return copied

    @staticmethod
    def _raw_provider_request_defaults(provider: ProviderConfig | None) -> dict[str, Any]:
        return _normalized_provider_request_defaults(provider)

    @staticmethod
    def _request_default_number(value: object | None) -> float | None:
        if isinstance(value, bool) or value is None:
            return None
        if isinstance(value, (int, float)):
            return float(value)
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return None
            try:
                return float(stripped)
            except ValueError:
                return None
        return None

    @staticmethod
    def _probe_client_timeout_seconds(provider: ProviderConfig | None = None) -> float:
        """Bounded wall for short probe/control calls (never generation).

        Providers may declare their own bound via request defaults; anything
        slower than the default is treated as the default so a misconfigured
        provider cannot disable the probe's liveness bound.
        """
        defaults = _normalized_provider_request_defaults(provider)
        for key in (
            "clientTimeoutSeconds",
            "client_timeout_seconds",
            "timeoutSeconds",
            "timeout_seconds",
            "timeout",
        ):
            value = defaults.get(key)
            if isinstance(value, (int, float)) and not isinstance(value, bool):
                return max(MIN_OPENAI_CLIENT_TIMEOUT_SECONDS, float(value))
        return DEFAULT_OPENAI_CLIENT_TIMEOUT_SECONDS

    @staticmethod
    def _mapping_declares_thinking(record: dict[str, Any] | None) -> bool:
        if not isinstance(record, dict) or not record:
            return False
        for key in ("reasoning_effort", "reasoningEffort"):
            effort = normalize_reasoning_effort(record.get(key))
            if effort is not None and effort != "off":
                return True
        for key in ("enable_thinking", "enableThinking"):
            if record.get(key) is True:
                return True
        thinking = record.get("thinking")
        if thinking is True:
            return True
        if isinstance(thinking, dict):
            t_type = str(thinking.get("type") or thinking.get("mode") or "").strip().lower()
            if t_type in {"enabled", "adaptive"}:
                return True
            budget = _positive_int(thinking.get("budget_tokens") or thinking.get("budgetTokens"))
            if budget is not None:
                return True
        reasoning = record.get("reasoning")
        if isinstance(reasoning, dict):
            effort = normalize_reasoning_effort(reasoning.get("effort"))
            if effort is not None and effort != "off":
                return True
            if _positive_int(reasoning.get("max_tokens") or reasoning.get("maxTokens")) is not None:
                return True
        gen_cfg = record.get("generationConfig")
        if isinstance(gen_cfg, dict):
            tc = gen_cfg.get("thinkingConfig")
            if isinstance(tc, dict):
                if _positive_int(tc.get("thinkingBudget") or tc.get("thinking_budget")) is not None:
                    return True
                effort = normalize_reasoning_effort(tc.get("thinkingLevel") or tc.get("thinking_level"))
                if effort is not None and effort != "off":
                    return True
        extra_body = record.get("extra_body")
        if isinstance(extra_body, dict) and ProviderService._mapping_declares_thinking(extra_body):
            return True
        return False

    @classmethod
    def _provider_has_declared_thinking(cls, provider: ProviderConfig | None) -> bool:
        if provider is None:
            return False
        if bool(getattr(getattr(provider, "capabilities", None), "thinking", False)):
            return True
        model = str(getattr(provider, "model", "") or "").strip().lower()
        model_caps = getattr(provider, "model_capabilities", None)
        if model and isinstance(model_caps, dict):
            for name, caps in model_caps.items():
                if str(name or "").strip().lower() == model and bool(getattr(caps, "thinking", False)):
                    return True
        thinking_cfg = getattr(provider, "thinking_config", None) or getattr(provider, "thinkingConfig", None)
        if isinstance(thinking_cfg, dict):
            mode = str(thinking_cfg.get("mode") or "").strip().lower()
            if mode in {"enabled", "adaptive"}:
                return True
            effort = normalize_reasoning_effort(
                thinking_cfg.get("reasoning_effort") or thinking_cfg.get("reasoningEffort")
            )
            if effort is not None and effort != "off":
                return True
            if _positive_int(thinking_cfg.get("budget_tokens") or thinking_cfg.get("budgetTokens")) is not None:
                return True
        defaults = _normalized_provider_request_defaults(provider)
        return cls._mapping_declares_thinking(defaults)

    def _agent_loop_timeout_kwargs(self) -> dict[str, float | None]:
        # Thinking-enabled models (declared via capability flag, thinkingConfig,
        # request defaults such as reasoning_effort/thinking, or observed live
        # on this connection) think for as long as the task needs — measured
        # runs blow past fixed tiers as false timeouts. Steps carry no designed
        # wall-clock; liveness comes from the stream idle watchdog (60 s), the
        # first-output restart guard (20 s), and user cancellation.
        model = str(getattr(self._config, "model", "") or "").strip().lower()
        if self._provider_has_declared_thinking(self._config) or (
            model and model in self._reasoning_observed_models
        ):
            return {"step_timeout": math.inf, "first_step_timeout": math.inf}
        return {}

    def _provider_client_max_retries(self, provider: ProviderConfig | None = None) -> int:
        defaults = self._provider_request_defaults(provider)
        for key in (
            "clientMaxRetries",
            "client_max_retries",
            "maxRetries",
            "max_retries",
        ):
            resolved = self._request_default_number(defaults.get(key))
            if resolved is not None:
                return max(0, int(resolved))
        return DEFAULT_OPENAI_CLIENT_MAX_RETRIES

    @staticmethod
    def _merge_request_records(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
        merged = dict(base)
        for key, value in override.items():
            current = merged.get(key)
            if isinstance(current, dict) and isinstance(value, dict):
                merged[key] = ProviderService._merge_request_records(current, value)
            else:
                merged[key] = value
        return merged

    def _apply_request_defaults(
        self,
        payload: dict[str, Any],
        provider: ProviderConfig | None = None,
    ) -> dict[str, Any]:
        request_defaults = self._provider_request_defaults(provider)

        merged = {**payload}
        chat_key_aliases = {
            "maxOutputTokens": "max_tokens",
            "max_output_tokens": "max_tokens",
            "maxTokens": "max_tokens",
            "stopSequences": "stop",
            "reasoningEffort": "reasoning_effort",
            "serviceTier": "service_tier",
            "topP": "top_p",
            "presencePenalty": "presence_penalty",
            "frequencyPenalty": "frequency_penalty",
            "logitBias": "logit_bias",
            "responseFormat": "response_format",
            "parallelToolCalls": "parallel_tool_calls",
            "promptCacheKey": "prompt_cache_key",
            "promptCacheRetention": "prompt_cache_retention",
            "safetyIdentifier": "safety_identifier",
            "streamOptions": "stream_options",
            "topLogprobs": "top_logprobs",
            "webSearchOptions": "web_search_options",
        }
        chat_allowed_keys = {
            "audio",
            "extra_headers",
            "extra_query",
            "frequency_penalty",
            "function_call",
            "functions",
            "logit_bias",
            "logprobs",
            "max_completion_tokens",
            "max_tokens",
            "metadata",
            "modalities",
            "moderation",
            "n",
            "parallel_tool_calls",
            "prediction",
            "presence_penalty",
            "prompt_cache_key",
            "prompt_cache_retention",
            "reasoning_effort",
            "response_format",
            "safety_identifier",
            "seed",
            "service_tier",
            "stop",
            "store",
            "stream_options",
            "temperature",
            "timeout",
            "top_logprobs",
            "top_p",
            "user",
            "verbosity",
            "web_search_options",
        }
        skipped_values = {"auto", ""}
        for key, value in request_defaults.items():
            if value is None:
                continue
            if key == "extra_body" and isinstance(value, dict):
                existing = merged.get("extra_body")
                existing_record = existing if isinstance(existing, dict) else {}
                merged["extra_body"] = self._merge_request_records(dict(value), existing_record)
                continue
            normalized_key = chat_key_aliases.get(key, key)
            if normalized_key not in chat_allowed_keys:
                continue
            if isinstance(value, str) and value.strip().lower() in skipped_values:
                continue
            if normalized_key == "stop" and key == "stopSequences":
                merged[normalized_key] = value
                continue
            if normalized_key == "reasoning_effort":
                normalized_effort = normalize_reasoning_effort(value)
                if normalized_effort == "off":
                    merged.pop("reasoning_effort", None)
                elif normalized_effort is not None:
                    merged["reasoning_effort"] = normalized_effort
                elif isinstance(value, str) and value.strip():
                    merged["reasoning_effort"] = value.strip()
                continue
            merged[normalized_key] = value

        # Apply the negotiated thinking policy here, on the central chokepoint
        # every chat request passes through. Without this the policy learned
        # from a gateway rejection is never re-applied, so every later turn
        # re-pays the same HTTP 400 round trip before succeeding. The chat wire
        # cannot carry the profile's top-level ``thinking`` marker (the SDK
        # rejects unknown kwargs, and the key filter above drops it), so the
        # declared policy is also read from the defaults themselves: an explicit
        # "off" still reaches the gateway, while an undeclared profile sends
        # nothing and keeps the model's own default (the composer's "auto").
        scope = self._thinking_scope(provider)
        declared = declared_thinking(merged) or declared_thinking(request_defaults)
        applied = apply_thinking_policy(
            merged,
            resolve_thinking_policy(merged, scope, declared=declared),
        )
        known_repairs = learned_param_repairs(scope)
        if known_repairs:
            repaired = repair_chat_parameters(applied, known_repairs)
            if repaired is not None:
                applied = repaired
        return clamp_wire_thinking_budget(applied)


    @staticmethod
    def _count_image_attachments(attachments: list[dict[str, Any]] | None) -> int:
        if not attachments:
            return 0
        count = 0
        for item in attachments:
            if not isinstance(item, dict):
                continue
            if str(item.get("kind") or "image").strip().lower() == "image":
                count += 1
        return count

    def describe_attachment_delivery(
        self,
        *,
        attachments: list[dict[str, Any]] | None = None,
        protocol: str | None = None,
        use_agent_loop: bool,
    ) -> dict[str, Any]:
        normalized_attachments = list(attachments or [])
        attachments_present = bool(normalized_attachments)
        image_attachment_count = self._count_image_attachments(normalized_attachments)
        config = self._config
        if protocol is None and config is not None:
            protocol = getattr(config, "protocol", None)
        if not attachments_present:
            return {
                "attachments_present": False,
                "image_attachment_count": 0,
                "attachments_delivered_to_model": False,
                "attachments_delivery_path": "not_sent",
                "attachments_delivery_reason": "no_attachments",
            }

        vision_override = getattr(getattr(config, "capabilities", None), "vision_override", None)
        if config is not None and (
            vision_override is False
            or (vision_override is not True and self._capability_truth.get("vision") != "verified")
        ):
            return {
                "attachments_present": True,
                "image_attachment_count": image_attachment_count,
                "attachments_delivered_to_model": False,
                "attachments_delivery_path": "not_sent",
                "attachments_delivery_reason": "vision_not_available",
            }

        if image_attachment_count <= 0:
            return {
                "attachments_present": True,
                "image_attachment_count": 0,
                "attachments_delivered_to_model": False,
                "attachments_delivery_path": "not_sent",
                "attachments_delivery_reason": "non_image_attachments_not_supported",
            }

        if not use_agent_loop:
            return {
                "attachments_present": True,
                "image_attachment_count": image_attachment_count,
                "attachments_delivered_to_model": False,
                "attachments_delivery_path": "not_sent",
                "attachments_delivery_reason": "agent_loop_disabled",
            }

        delivered = False
        try:
            from .agent_binding import ProviderAgentBinding

            binding = ProviderAgentBinding(
                provider_service=self,
                protocol=protocol,
                attachments=normalized_attachments,
            )
            delivered = bool(binding.attachments_will_be_sent())
        except Exception as exc:
            logger.debug("Attachment delivery probe failed: %s", exc)
            delivered = False

        return {
            "attachments_present": True,
            "image_attachment_count": image_attachment_count,
            "attachments_delivered_to_model": delivered,
            "attachments_delivery_path": "vision" if delivered else "not_sent",
            "attachments_delivery_reason": "image_sent_to_model" if delivered else "vision_not_available",
        }


    async def _create_chat_completion(
        self,
        *,
        client: Any,
        messages: list[dict[str, Any]],
        model: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        stream: bool = False,
    ) -> tuple[Any, str]:
        last_error: Exception | None = None
        last_model = self._resolve_model(model)

        for candidate in self._model_candidates(model):
            last_model = candidate
            try:
                prepared_messages, effective_max_tokens = self._prepare_context_budget(
                    messages,
                    model=candidate,
                    requested_max_tokens=max_tokens,
                    prefer_configured_output=True,
                )
                request_payload = self._apply_request_defaults(
                    {
                        "model": candidate,
                        "messages": cast(Any, prepared_messages),
                        "temperature": temperature,
                        "max_tokens": effective_max_tokens,
                        "stream": stream,
                        **({"stream_options": {"include_usage": True}} if stream else {}),
                    }
                )
                try:
                    response = await self._create_chat_completion_negotiated_async(
                        client, request_payload
                    )
                except Exception as stream_exc:
                    if stream and "stream_options" in request_payload and "stream_options" in str(stream_exc).lower():
                        fallback_payload = {k: v for k, v in request_payload.items() if k != "stream_options"}
                        response = await self._create_chat_completion_negotiated_async(
                            client, fallback_payload
                        )
                    else:
                        raise
                return response, candidate
            except Exception as exc:
                last_error = exc
                if not self._is_model_not_supported_error(exc):
                    raise

        if last_error is not None:
            raise last_error

        raise RuntimeError(f"Unable to resolve a usable model for {last_model}.")


    def _configured_protocol(self, provider: ProviderConfig) -> ProviderProtocol | None:
        return normalize_provider_protocol(getattr(provider, "protocol", None))

    def _has_thinking_headroom(self, provider: ProviderConfig | None = None) -> bool:
        target = provider or self._config
        if target is None:
            return False
        if self._provider_has_declared_thinking(target):
            return True
        model = str(getattr(target, "model", "") or "").strip().lower()
        return bool(model and model in self._reasoning_observed_models)

    def recommended_generation_max_tokens(
        self,
        default: int,
        *,
        provider: ProviderConfig | None = None,
    ) -> int:
        """Thinking-enabled or runtime-observed reasoning models can spend the
        whole default budget on hidden reasoning before any visible content
        appears, so grant them headroom without vendor-name hardcoding."""
        if self._has_thinking_headroom(provider):
            return max(default, 8192)
        return default

    def _coaching_requested_output_tokens(
        self,
        message: str,
        coach_context: dict[str, Any] | None = None,
        *,
        analysis_requested: bool = False,
        agent_loop_enabled: bool = False,
    ) -> int | None:
        """Grant sufficient output headroom for deep RethinkFun lectures,
        formal-plan updates, library analysis, and thinking/observed-reasoning
        agentic turns without inflating fast Q&A or hardcoding vendor names."""
        generous_model = self._has_thinking_headroom()
        if (coach_context or {}).get("formal_plan_mutation") is True:
            base = FORMAL_PLAN_OUTPUT_TOKENS
            if generous_model:
                return max(base, DEFAULT_COACHING_MAX_OUTPUT_TOKENS)
            return self.recommended_generation_max_tokens(base)
        if analysis_requested or _is_rethinkfun_lecture_request(message):
            base = LECTURE_OUTPUT_TOKENS
            if generous_model:
                return max(base, DEFAULT_COACHING_MAX_OUTPUT_TOKENS)
            return self.recommended_generation_max_tokens(base)
        if agent_loop_enabled and generous_model:
            return DEFAULT_COACHING_MAX_OUTPUT_TOKENS
        return None

    @staticmethod
    def _escalated_chat_budget(requested: int | None) -> int | None:
        """One-shot budget escalation for truncated reasoning replies.

        Reasoning-first models can spend several thousand tokens thinking
        before any visible text; a 4x jump from the coaching default (1024)
        still truncated on measured runs, so the single retry grants the
        reasoned headroom directly. It only fires after an explicit truncation,
        so models that answer within the normal budget never pay for it.
        """
        base = _positive_int(requested) or DEFAULT_COACHING_MAX_OUTPUT_TOKENS
        escalated = min(max(int(base) * 4, 8192), 16384)
        return escalated if escalated > int(base) else None

    def _escalated_reply_budget(self, requested: int | None) -> int | None:
        """The one-shot larger budget for a reply, within what the model can take.

        None when there is no larger budget to ask for: the model's documented
        maximum is already in use. A caller that retries at the same budget
        for a transient cut keeps that decision to itself.
        """

        escalated = self._escalated_chat_budget(requested)
        if not escalated:
            return None
        known_limit = known_output_token_limit(getattr(self._config, "model", None))
        if known_limit is not None:
            escalated = min(escalated, known_limit)
        base = _positive_int(requested) or DEFAULT_COACHING_MAX_OUTPUT_TOKENS
        return escalated if escalated > int(base) else None

    def _plain_completion_protocol(self) -> str | None:
        provider = self._config or ProviderConfig(
            name="unspecified-provider",
            baseUrl="",
            apiKeyRef="trainer.unspecified",
            model=self._resolve_model(),
        )
        return self._configured_protocol(provider)

    def _plain_completion_uses_agent_binding(self) -> bool:
        protocol = self._plain_completion_protocol()
        if (
            protocol == "gemini_generate_content"
            and self._config is not None
            and not self._gemini_base_url_is_google_native(self._config)
        ):
            return False
        return protocol not in {
            "openai_chat_completions",
            "openai_chat_completions_compatible",
        }

    async def _completion_via_agent_binding(
        self,
        messages: list[dict[str, Any]],
        *,
        temperature: float,
        max_tokens: int | None = None,
        prefer_configured_output: bool = False,
        allow_local_empty_fallback: bool = False,
    ) -> str:
        prepared_messages, effective_max_tokens = self._prepare_context_budget(
            messages,
            requested_max_tokens=max_tokens,
            prefer_configured_output=prefer_configured_output,
        )
        provider, _binding = self.build_agent_provider(
            protocol=self._plain_completion_protocol(),
            temperature=temperature,
            max_tokens=effective_max_tokens,
        )
        try:
            result = await provider.call(prepared_messages, None)
        except ProviderRuntimeResponseError as exc:
            if allow_local_empty_fallback and exc.provider_error_category in {
                "empty_response",
                "reasoning_leak",
            }:
                return ""
            raise
        if isinstance(result, dict):
            if result.get("usage"):
                self._record_last_reply_usage(result.get("usage"))
            if result.get("reasoning_text"):
                self._record_last_reply_reasoning(
                    result.get("reasoning_text"),
                    result.get("reasoning_duration_ms")
                    if isinstance(result.get("reasoning_duration_ms"), int)
                    else None,
                )
        return _visible_model_text(result.get("content"))

    async def _completion_stream_events_via_agent_binding(
        self,
        messages: list[dict[str, Any]],
        *,
        temperature: float,
        max_tokens: int | None = None,
        prefer_configured_output: bool = False,
        allow_local_empty_fallback: bool = False,
        cancel_event: asyncio.Event | None = None,
    ):
        prepared_messages, effective_max_tokens = self._prepare_context_budget(
            messages,
            requested_max_tokens=max_tokens,
            prefer_configured_output=prefer_configured_output,
        )
        provider, _binding = self.build_agent_provider(
            protocol=self._plain_completion_protocol(),
            temperature=temperature,
            max_tokens=effective_max_tokens,
        )
        emitted = ""
        emitted_reasoning = False
        stream_call = provider.call_stream
        if stream_call is None:
            raise RuntimeError("The configured agent provider does not support streaming.")
        try:
            async with aclosing(
                _iterate_provider_stream_with_cancellation(
                    stream_call(prepared_messages, None),
                    cancel_event,
                )
            ) as stream_events:
                async for event in stream_events:
                    event_type = str(event.get("type") or "")
                    if event_type == "reasoning_delta":
                        r_delta = str(event.get("delta") or "")
                        if r_delta:
                            emitted_reasoning = True
                            raw_duration = event.get("duration_ms")
                            yield {
                                "type": "reasoning_delta",
                                "delta": r_delta,
                                "duration_ms": (
                                    raw_duration
                                    if isinstance(raw_duration, int) and not isinstance(raw_duration, bool)
                                    else None
                                ),
                            }
                        continue
                    if event_type in {"delta", "text"}:
                        chunk = str(event.get("delta") or event.get("chunk") or "")
                        if chunk:
                            emitted += chunk
                            yield {"type": "text", "delta": chunk}
                        continue
                    if event_type != "final":
                        continue
                    if event.get("usage"):
                        self._record_last_reply_usage(event.get("usage"))
                    final_reasoning = event.get("reasoning_text")
                    final_reasoning_ms = (
                        event.get("reasoning_duration_ms")
                        if isinstance(event.get("reasoning_duration_ms"), int)
                        and not isinstance(event.get("reasoning_duration_ms"), bool)
                        else None
                    )
                    if isinstance(final_reasoning, str) and final_reasoning.strip():
                        self._record_last_reply_reasoning(final_reasoning, final_reasoning_ms)
                        if not emitted_reasoning:
                            emitted_reasoning = True
                            yield {
                                "type": "reasoning_delta",
                                "delta": final_reasoning.strip(),
                                "duration_ms": final_reasoning_ms or 0,
                            }
                    final_content = _visible_model_text(event.get("content"))
                    if not final_content:
                        continue
                    if not emitted:
                        emitted = final_content
                        yield {"type": "text", "delta": final_content}
                    elif final_content.startswith(emitted):
                        suffix = final_content[len(emitted) :]
                        if suffix:
                            emitted = final_content
                            yield {"type": "text", "delta": suffix}
        except ProviderRuntimeResponseError as exc:
            if allow_local_empty_fallback and exc.provider_error_category in {
                "empty_response",
                "reasoning_leak",
            }:
                return
            raise

    async def _completion_stream_via_agent_binding(
        self,
        messages: list[dict[str, Any]],
        *,
        temperature: float,
        max_tokens: int | None = None,
        prefer_configured_output: bool = False,
        allow_local_empty_fallback: bool = False,
        cancel_event: asyncio.Event | None = None,
    ):
        async for event in self._completion_stream_events_via_agent_binding(
            messages,
            temperature=temperature,
            max_tokens=max_tokens,
            prefer_configured_output=prefer_configured_output,
            allow_local_empty_fallback=allow_local_empty_fallback,
            cancel_event=cancel_event,
        ):
            if event.get("type") == "text":
                chunk = str(event.get("delta") or "")
                if chunk:
                    yield chunk

    def _native_probe_preview(self, content: object | None) -> str:
        return _compact_visible_text(content, limit=240)

    def _native_provider_empty_response(
        self,
        *,
        protocol: str,
        provider: ProviderConfig,
        diagnostics: list[str],
        hidden_reasoning_observed: bool = False,
        reasoning_budget_exhausted: bool = False,
    ) -> ProviderTestResponse:
        if hidden_reasoning_observed:
            diagnostics = [*diagnostics, "Native probe returned hidden reasoning without visible text."]
        error_category = _unusable_visible_reply_category(
            hidden_reasoning_observed=hidden_reasoning_observed,
            reasoning_budget_exhausted=reasoning_budget_exhausted,
        )
        detail = (
            f"Provider reachable, but the native {protocol} probe returned no usable visible reply "
            f"for model {provider.model}."
        )
        if error_category == "reasoning_budget_exhausted":
            detail = (
                f"Provider reachable, but the native {protocol} probe's hidden reasoning consumed the "
                f"entire output budget for model {provider.model}. Retry, or choose a non-reasoning "
                "model for short probes."
            )
        return ProviderTestResponse(
            ok=False,
            detail=detail,
            error_category=error_category,
            retryable=True,
            status_code=200,
            diagnostics=diagnostics,
            provider_reachable=True,
            model_supported=True,
        )

    def _native_protocol_probe_preview(
        self,
        *,
        protocol: str,
        provider: ProviderConfig,
        api_key: str,
        prompt: str,
        system: str | None = None,
        max_tokens: int = 96,
    ) -> str:
        max_tokens = self._visible_probe_budget(provider, max_tokens)
        if protocol == "openai_responses":
            client = self._create_sync_client(provider, api_key)
            try:
                payload: dict[str, Any] = {
                    "model": provider.model,
                    "input": prompt,
                    "max_output_tokens": max_tokens,
                }
                payload["temperature"] = 0
                if system:
                    payload["instructions"] = system
                payload = self._apply_openai_responses_probe_defaults(payload, provider)
                try:
                    response = client.responses.create(**payload)
                except Exception as temp_exc:  # noqa: BLE001
                    if "temperature" in payload and "temperature" in str(temp_exc).lower():
                        payload.pop("temperature", None)
                        response = client.responses.create(**payload)
                    else:
                        raise
                return self._native_probe_preview(getattr(response, "output_text", ""))
            finally:
                self._close_sync_client(client)

        if protocol == "anthropic_messages":
            payload = {
                "model": provider.model,
                "max_tokens": max(64, max_tokens),
                "system": system
                or "Return visible text in the message content. Do not answer only with hidden reasoning.",
                "messages": [{"role": "user", "content": prompt}],
            }
            payload = self._apply_anthropic_native_probe_defaults(payload, provider)
            with self._direct_http_client(provider, timeout=60.0) as client:
                response = client.post(
                    f"{self._anthropic_base_url(provider)}/v1/messages",
                    json=payload,
                    headers=self._anthropic_probe_headers(provider, api_key),
                )
                if response_requires_anthropic_adaptive_thinking(response.status_code, response.text):
                    remember_param_repairs(provider, (ANTHROPIC_ADAPTIVE_THINKING_REPAIR,))
                    response = client.post(
                        f"{self._anthropic_base_url(provider)}/v1/messages",
                        json=anthropic_adaptive_thinking_payload(payload),
                        headers=self._anthropic_probe_headers(provider, api_key),
                    )
            if response.status_code >= 400:
                raise provider_http_failure(
                    response,
                    detail=redact_provider_error(
                        {"upstream_body": response.text},
                        api_key=api_key,
                        fallback=f"Anthropic Messages probe failed (HTTP {response.status_code})",
                    )
                )
            body = response.json()
            text_parts = [
                str(block.get("text") or "")
                for block in body.get("content") or []
                if isinstance(block, dict) and str(block.get("type") or "") == "text"
            ]
            return self._native_probe_preview("".join(text_parts))

        if protocol == "gemini_generate_content":
            payload = {
                "contents": [
                    {
                        "role": "user",
                        "parts": [{"text": prompt}],
                    }
                ],
                "generationConfig": {"temperature": 0, "maxOutputTokens": max(256, max_tokens)},
            }
            if system:
                payload["systemInstruction"] = {"parts": [{"text": system}]}
            payload = self._apply_gemini_native_probe_defaults(payload, provider)
            with self._direct_http_client(provider, timeout=60.0) as client:
                response = client.post(
                    self._gemini_endpoint(provider),
                    json=payload,
                    headers=self._gemini_probe_headers(provider, api_key),
                )
            if response.status_code >= 400:
                raise provider_http_failure(
                    response,
                    detail=redact_provider_error(
                        {"upstream_body": response.text},
                        api_key=api_key,
                        fallback=f"Gemini GenerateContent probe failed (HTTP {response.status_code})",
                    )
                )
            body = response.json()
            text_parts: list[str] = []
            for candidate in body.get("candidates") or []:
                if not isinstance(candidate, dict):
                    continue
                content = candidate.get("content") or {}
                for part in content.get("parts") or []:
                    if (
                        isinstance(part, dict)
                        and part.get("thought") is not True
                        and isinstance(part.get("text"), str)
                    ):
                        text_parts.append(part["text"])
            return self._native_probe_preview("".join(text_parts))

        raise RuntimeError(f"Unsupported native protocol probe for {protocol}.")

    def _finalize_native_protocol_test(
        self,
        *,
        protocol: str,
        provider: ProviderConfig,
        api_key: str,
        preview: str,
        diagnostics: list[str],
        hidden_reasoning_observed: bool = False,
        reasoning_budget_exhausted: bool = False,
        response_language: str | None = None,
    ) -> ProviderTestResponse:
        if hidden_reasoning_observed:
            self._note_hidden_reasoning(provider)
        if not preview:
            # One visible-text retry at the budget that fits this model's
            # reasoning: a thinking model can spend the compact probe's small
            # cap on hidden reasoning before its first visible token.
            preview = self._native_visible_text_retry(
                protocol=protocol,
                provider=provider,
                api_key=api_key,
                response_language=response_language,
            )
            if preview:
                diagnostics.append(
                    "Native probe returned no visible text on the compact attempts, "
                    "so Trainer retried once with a larger output budget."
                )
            else:
                return self._native_provider_empty_response(
                    protocol=protocol,
                    provider=provider,
                    diagnostics=diagnostics,
                    hidden_reasoning_observed=hidden_reasoning_observed,
                    reasoning_budget_exhausted=reasoning_budget_exhausted,
                )
        return ProviderTestResponse(
            ok=True,
            detail=(
                f"Provider reachable. Native {protocol} probe succeeded with model "
                f"{provider.model}. Response: {preview}"
            ),
            diagnostics=diagnostics,
            provider_reachable=True,
            model_supported=True,
        )

    def _native_visible_text_retry(
        self,
        *,
        protocol: str,
        provider: ProviderConfig,
        api_key: str,
        response_language: str | None = None,
    ) -> str:
        try:
            return self._native_protocol_probe_preview(
                protocol=protocol,
                provider=provider,
                api_key=api_key,
                prompt=self._native_probe_prompts(response_language)[1],
                max_tokens=self._probe_retry_budget(provider, 64) or 256,
            )
        except Exception as exc:  # noqa: BLE001 - the empty compact reply stays the finding
            logger.debug("Native visible-text retry failed: %s", exc)
            return ""

    def _native_probe_prompts(self, response_language: str | None = None) -> list[str]:
        if _prefers_chinese(response_language):
            return [
                "只返回一个可见中文短句：provider ready。",
                (
                    "请只输出可见文字：provider ready。"
                    "不要只返回 reasoning、tool call 或 hidden text。"
                ),
            ]
        return [
            "Reply with exactly: pong",
            (
                "Return one short visible sentence only: provider ready. "
                "Do not return only reasoning, tool calls, or hidden text."
            ),
        ]

    @staticmethod
    def _extra_headers_from_defaults(provider: ProviderConfig) -> dict[str, str]:
        defaults = _normalized_provider_request_defaults(provider)
        raw = defaults.get("extra_headers") or defaults.get("extraHeaders")
        headers = (
            {
                str(k).strip(): str(v)
                for k, v in raw.items()
                if isinstance(k, str) and isinstance(v, str) and k.strip()
            }
            if isinstance(raw, dict)
            else {}
        )
        hostname = (
            urlsplit(str(getattr(provider, "base_url", "") or "").strip()).hostname or ""
        ).lower()
        if hostname == "opencode.ai" or hostname.endswith(".opencode.ai"):
            if not any(k.lower() == "x-opencode-session" for k in headers):
                seed = "|".join(
                    [
                        hostname,
                        str(getattr(provider, "name", "") or "").strip(),
                        str(getattr(provider, "api_key_ref", "") or "").strip(),
                    ]
                )
                digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()[:16]
                headers["x-opencode-session"] = f"trainer-oc-{digest}"
        return headers

    def _anthropic_probe_headers(self, provider: ProviderConfig, api_key: str) -> dict[str, str]:
        return {
            **self._extra_headers_from_defaults(provider),
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }

    def _gemini_probe_headers(self, provider: ProviderConfig, api_key: str) -> dict[str, str]:
        return {
            **self._extra_headers_from_defaults(provider),
            "x-goog-api-key": api_key,
            "content-type": "application/json",
        }

    def _apply_openai_responses_probe_defaults(
        self,
        payload: dict[str, Any],
        provider: ProviderConfig,
    ) -> dict[str, Any]:
        defaults = self._provider_request_defaults(provider)
        merged = dict(payload)
        extra_headers = self._extra_headers_from_defaults(provider)
        if extra_headers:
            merged["extra_headers"] = extra_headers
        if defaults:
            if isinstance(defaults.get("extra_body"), dict):
                merged["extra_body"] = self._merge_request_records(
                    dict(merged.get("extra_body") or {}),
                    defaults["extra_body"],
                )
            if "store" in defaults:
                merged["store"] = defaults["store"]
            service_tier = defaults.get("service_tier", defaults.get("serviceTier"))
            if service_tier is not None:
                merged["service_tier"] = service_tier
            effort = defaults.get("reasoning_effort", defaults.get("reasoningEffort"))
            if isinstance(effort, str) and effort.strip() and effort.strip().lower() != "auto":
                normalized_effort = normalize_reasoning_effort(effort)
                if normalized_effort is not None:
                    merged = apply_reasoning_effort_to_payload(
                        merged,
                        normalized_effort,
                        "openai_responses",
                    )
                else:
                    existing = merged.get("reasoning")
                    merged["reasoning"] = {
                        **(dict(existing) if isinstance(existing, dict) else {}),
                        "effort": effort.strip(),
                    }
        if isinstance(merged.get("reasoning"), dict) and merged["reasoning"]:
            merged.pop("temperature", None)
        return merged

    @staticmethod
    def _close_sync_client(client: Any) -> None:
        close = getattr(client, "close", None)
        if callable(close):
            try:
                close()
            except Exception as exc:
                logger.debug("Provider sync HTTP client close raised: %s", exc)

    def _apply_anthropic_native_probe_defaults(
        self,
        payload: dict[str, Any],
        provider: ProviderConfig,
    ) -> dict[str, Any]:
        defaults = self._provider_request_defaults(provider)
        merged = dict(payload)
        if defaults:
            extra_body = defaults.get("extra_body")
            if isinstance(extra_body, dict):
                merged.update(extra_body)
            max_tokens = defaults.get("max_tokens", defaults.get("maxTokens"))
            if isinstance(max_tokens, int) and max_tokens > 0:
                merged["max_tokens"] = min(max_tokens, max(64, int(merged.get("max_tokens") or 64)))
            for key in ("temperature", "top_p", "top_k", "stop_sequences"):
                if key in defaults and defaults[key] is not None:
                    merged[key] = defaults[key]
            if not self._anthropic_base_url_is_official(provider):
                merged = apply_thinking_policy(
                    merged, resolve_thinking_policy(merged, provider)
                )
            else:
                thinking_budget = defaults.get("thinking_budget", defaults.get("thinkingBudget"))
                if isinstance(thinking_budget, int) and thinking_budget > 0:
                    merged["thinking"] = {"type": "enabled", "budget_tokens": thinking_budget}
                elif isinstance(thinking_budget, str) and thinking_budget.strip().lower() == "disabled":
                    merged.pop("thinking", None)
        if isinstance(merged.get("extra_body"), dict):
            raw_extra = merged.pop("extra_body")
            if isinstance(raw_extra.get("thinking"), dict) and "thinking" not in merged:
                merged["thinking"] = raw_extra["thinking"]
        return clamp_anthropic_thinking_budget(merged)

    # --- thinking re-negotiation ------------------------------------------------
    # A gateway may reject the `thinking` request field outright (mandatory-
    # thinking models answer HTTP 400 "requires adaptive thinking"). Rather than
    # failing the turn, replay once with the policy the gateway actually accepts
    # and remember it for this (base_url, model) so later requests go out right.

    @staticmethod
    def _retry_payload_for_thinking(
        payload: dict[str, Any],
        provider: ProviderConfig | None,
        attempted: str,
        policy: str,
    ) -> dict[str, Any] | None:
        """Rebuild ``payload`` under a different thinking policy, or ``None``.

        Returns ``None`` when a user-declared ``enabled`` opt-in is in play — we
        never silently downgrade a choice the user made themselves.
        """
        if declared_thinking(payload) == "enabled" and policy != "enabled":
            return None
        resolved_policy = cast(ThinkingPolicy, policy)
        candidate = apply_thinking_policy(payload, resolved_policy)
        if candidate.get("thinking") == payload.get("thinking") and (
            candidate.get("extra_body") or {}
        ) == (payload.get("extra_body") or {}):
            return None
        if provider is not None:
            remember_policy(provider, resolved_policy)
        return candidate

    def _thinking_scope(self, provider: ProviderConfig | None) -> ProviderConfig | None:
        """The provider identity a learned thinking policy is cached under."""
        return provider or self._config

    def _create_chat_completion_negotiated(
        self, client: Any, payload: dict[str, Any], provider: ProviderConfig | None = None
    ) -> Any:
        return _create_chat_completion_negotiated_sync_impl(self, client, payload, provider)

    # -- Delegations to Mixin-free provider modules -------------------------

    @staticmethod
    def _is_model_not_supported_error(error: Exception | str) -> bool:
        return _is_model_not_supported_error_impl(error)

    @staticmethod
    def _is_model_not_found_error(error: Exception | str) -> bool:
        return _is_model_not_found_error_impl(error)

    @staticmethod
    def _looks_like_protocol_mismatch_error(error: Exception | str) -> bool:
        return _looks_like_protocol_mismatch_error_impl(error)

    @staticmethod
    def _extract_status_code(error: Exception) -> int | None:
        return _extract_status_code_impl(error)

    @staticmethod
    def _classify_error(error: Exception) -> tuple[str, bool, int | None, bool, bool | None]:
        return _classify_provider_error_impl(error)

    def _detail_from_category(
        self, category: str, *, provider: ProviderConfig, error: Exception | None = None, response_language: str | None = None
    ) -> str:
        return _error_detail_from_category_impl(
            category,
            provider=provider,
            error=error,
            response_language=response_language,
            api_key=self._api_key,
            bypass_system_proxy=self._should_bypass_system_proxy(provider),
        )


    def _configured_token_limits(self, provider: ProviderConfig | None = None, model: str | None = None) -> tuple[int | None, int | None]:
        return _configured_token_limits_impl(self, provider, model)

    @staticmethod
    def _estimate_request_input_tokens(messages: list[dict[str, Any]] | None) -> int:
        return _estimate_request_input_tokens_impl(messages)

    def _desired_output_token_budget(self, **kwargs: Any) -> int:
        return _desired_output_token_budget_impl(self, **kwargs)

    def _smart_coaching_history_budget(self, **kwargs: Any) -> tuple[int, int]:
        return _smart_coaching_history_budget_impl(self, **kwargs)

    @staticmethod
    def _available_output_token_budget(messages: list[dict[str, Any]] | None, *, desired_output_tokens: int, context_window_tokens: int) -> int:
        return _available_output_token_budget_impl(messages, desired_output_tokens=desired_output_tokens, context_window_tokens=context_window_tokens)

    @staticmethod
    def _compact_messages_for_context_budget(messages: list[dict[str, Any]], **kwargs: Any) -> list[dict[str, Any]]:
        return _compact_messages_for_context_budget_impl(messages, **kwargs)

    def _prepare_context_budget(self, messages: list[dict[str, Any]], **kwargs: Any) -> tuple[list[dict[str, Any]], int]:
        return _prepare_context_budget_impl(self, messages, **kwargs)

    def _effective_output_token_budget(self, messages: list[dict[str, Any]] | None, **kwargs: Any) -> int:
        return _effective_output_token_budget_impl(self, messages, **kwargs)

    def _context_budget_status_reply(self, response_language: str | None) -> str:
        return _context_budget_status_reply_impl(response_language)

    def _context_budget_agentic_result(self, *, response_language: str | None, attachment_delivery: dict[str, Any]) -> dict[str, Any]:
        return _context_budget_agentic_result_impl(response_language=response_language, attachment_delivery=attachment_delivery)

    @staticmethod
    def _provider_cache_key(provider: ProviderConfig, api_key: str | None) -> tuple[str, str]:
        return _provider_cache_key_impl(provider, api_key)


    def _resolve_model(self, override: str | None = None) -> str:
        return _resolve_model_name_impl(self._config, override)

    def _model_candidates(self, override: str | None = None) -> list[str]:
        return _model_candidates_impl(self._config, override)


    def _gateway_fingerprint_diagnostics(self, provider: ProviderConfig, api_key: str) -> list[str]:
        return _gateway_fingerprint_diagnostics_impl(self, provider, api_key)

    def list_models(self, provider: ProviderConfig, api_key: str | None, *, skip_cache: bool = False) -> ProviderModelsResponse:
        return _list_models_impl(self, provider, api_key, skip_cache=skip_cache)

    async def _create_chat_completion_negotiated_async(self, client: Any, payload: dict[str, Any], provider: ProviderConfig | None = None) -> Any:
        return await _create_chat_completion_negotiated_async_impl(self, client, payload, provider)

    def _apply_gemini_native_probe_defaults(self, payload: dict[str, Any], provider: ProviderConfig) -> dict[str, Any]:
        return _apply_gemini_native_probe_defaults_impl(self, payload, provider)

    def _anthropic_base_url(self, provider: ProviderConfig) -> str:
        return _anthropic_base_url_impl(provider)

    @staticmethod
    def _anthropic_base_url_is_official(provider: ProviderConfig) -> bool:
        return _anthropic_base_url_is_official_impl(provider)

    def _gemini_endpoint(self, provider: ProviderConfig) -> str:
        return _gemini_endpoint_impl(provider)

    @staticmethod
    def _gemini_base_url_is_google_native(provider: ProviderConfig) -> bool:
        return _gemini_base_url_is_google_native_impl(provider)

    def _test_openai_responses_protocol(self, provider: ProviderConfig, api_key: str, response_language: str | None = None) -> ProviderTestResponse:
        return _test_openai_responses_protocol_impl(self, provider, api_key, response_language)

    def _test_anthropic_messages_protocol(self, provider: ProviderConfig, api_key: str, response_language: str | None = None) -> ProviderTestResponse:
        return _test_anthropic_messages_protocol_impl(self, provider, api_key, response_language)

    def _test_gemini_generate_content_protocol(self, provider: ProviderConfig, api_key: str, response_language: str | None = None) -> ProviderTestResponse:
        return _test_gemini_generate_content_protocol_impl(self, provider, api_key, response_language)

    def _test_native_protocol(self, provider: ProviderConfig, api_key: str, response_language: str | None = None) -> ProviderTestResponse | None:
        return _test_native_protocol_impl(self, provider, api_key, response_language)

    def _probe_vision_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_vision_capability_impl(self, provider, api_key)

    def _probe_tool_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_tool_capability_impl(self, provider, api_key)

    def _probe_thinking_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_thinking_capability_impl(self, provider, api_key)

    def _probe_streaming_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_streaming_capability_impl(self, provider, api_key)

    def _probe_embeddings_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_embeddings_capability_impl(self, provider, api_key)

    def _probe_structured_output_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_structured_output_capability_impl(self, provider, api_key)

    def _probe_model_listing_capability(self, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
        return _probe_model_listing_capability_impl(self, provider, api_key)

    def _with_capability_truth(self, result: ProviderTestResponse, provider: ProviderConfig, api_key: str | None) -> ProviderTestResponse:
        return _with_capability_truth_impl(self, result, provider, api_key)

    def test(self, provider: ProviderConfig, api_key: str | None, *, response_language: str | None = None) -> ProviderTestResponse:
        return _run_provider_test_impl(self, provider, api_key, response_language=response_language)

    def _test_connectivity(self, provider: ProviderConfig, api_key: str | None, response_language: str | None = None) -> ProviderTestResponse:
        return _run_connectivity_test_impl(self, provider, api_key, response_language)

    async def coaching_reply(
        self, profile: UserProfile | None, message: str, current_file: dict[str, object] | None = None,
        response_language: str | None = None, answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None, history: list[dict[str, str]] | None = None,
    ) -> str:
        return await _run_coaching_reply_impl(
            self, profile, message, current_file, response_language, answer_mode, coach_context, history,
        )

    async def _llm_reply(
        self, profile: UserProfile, message: str, current_file: dict[str, object] | None = None,
        response_language: str | None = None, answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None, history: list[dict[str, str]] | None = None,
    ) -> str:
        return await _run_llm_reply_impl(
            self, profile, message, current_file, response_language, answer_mode, coach_context, history,
        )

    async def coaching_reply_stream(
        self, profile: UserProfile | None, message: str, current_file: dict[str, object] | None = None,
        response_language: str | None = None, answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None, history: list[dict[str, str]] | None = None,
        cancel_event: asyncio.Event | None = None,
    ):
        async for chunk in _run_coaching_reply_stream_impl(
            self, profile, message, current_file, response_language, answer_mode, coach_context, history, cancel_event,
        ):
            yield chunk

    async def coaching_reply_stream_events(
        self, profile: UserProfile | None, message: str, current_file: dict[str, object] | None = None,
        response_language: str | None = None, answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None, history: list[dict[str, str]] | None = None,
        cancel_event: asyncio.Event | None = None,
    ):
        async for event in _run_coaching_reply_stream_events_impl(
            self, profile, message, current_file, response_language, answer_mode, coach_context, history, cancel_event,
        ):
            yield event

    def finalize_coaching_reply(self, content: str, **kwargs: Any) -> str:
        return _finalize_coaching_reply_impl(self, content, **kwargs)

    def _postprocess_coaching_reply(self, content: str, **kwargs: Any) -> str:
        kwargs.pop("grounded_completion", None)
        return _postprocess_coaching_reply_impl(self, content, **kwargs)

    @staticmethod
    def _sanitize_agentic_visible_reply(
        content: str,
        *,
        profile: UserProfile | None = None,
        message: str = "",
        current_file: dict[str, object] | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None,
        tool_events: list[dict[str, Any]] | None = None,
    ) -> str:
        _ = (profile, answer_mode)
        return _sanitize_agentic_visible_reply_impl(
            content, message=message, current_file=current_file,
            response_language=response_language, coach_context=coach_context, tool_events=tool_events,
        )

    @staticmethod
    def _onboarding_reply(response_language: str | None = None) -> str:
        return _onboarding_reply_text_impl(response_language)

    def _error_reply(self, exc: Exception, response_language: str | None = None) -> str:
        return _provider_error_reply_text_impl(self, exc, response_language)

    @staticmethod
    def _missing_api_key_reply(response_language: str | None = None) -> str:
        return _missing_api_key_reply_text_impl(response_language)

    def _fallback_empty_reply(self, **kwargs: Any) -> str:
        return _fallback_empty_reply_impl(
            self, current_file=kwargs.get("current_file"), response_language=kwargs.get("response_language"),
        )

    @staticmethod
    def _visible_empty_reply_guidance(**kwargs: Any) -> str:
        return _visible_empty_reply_guidance_text_impl(
            current_file=kwargs.get("current_file"), response_language=kwargs.get("response_language"),
        )

    async def chat_completion(
        self, messages: list[dict[str, str]], model: str | None = None,
        temperature: float = 0.7, max_tokens: int | None = None,
    ) -> str:
        return await _run_chat_completion_impl(self, messages, model=model, temperature=temperature, max_tokens=max_tokens)

    async def chat_completion_stream(
        self, messages: list[dict[str, str]], model: str | None = None,
        temperature: float = 0.7, max_tokens: int | None = None, cancel_event: asyncio.Event | None = None,
    ):
        async with aclosing(
            _run_chat_completion_stream_impl(
                self, messages, model=model, temperature=temperature, max_tokens=max_tokens, cancel_event=cancel_event,
            )
        ) as chunks:
            async for chunk in chunks:
                yield chunk

    def build_agent_provider(
        self, *, attachments: list[dict[str, Any]] | None = None, protocol: str | None = None,
        temperature: float = 0.7, max_tokens: int | None = None, messages: list[dict[str, Any]] | None = None,
    ):
        return _build_agent_provider_for_service_impl(
            self, attachments=attachments, protocol=protocol, temperature=temperature, max_tokens=max_tokens, messages=messages,
        )

    @staticmethod
    def _build_agentic_token_usage(messages: list[dict[str, Any]], final_text: str, tool_events: list[dict[str, Any]] | None) -> dict[str, Any]:
        return _build_agentic_token_usage_impl(messages, final_text, tool_events)

    @staticmethod
    def _record_selected_skill_usage(runtime_obj: Any, workspace_id: str, session_id: str | None, selected_skills: list[Any], **kwargs: Any) -> None:
        _record_selected_skill_usage_impl(runtime_obj, workspace_id, session_id, selected_skills, **kwargs)


    def _build_agent_provider_with_budget(self, **kwargs: Any):
        return _build_agent_provider_with_budget_impl(self, **kwargs)

    @staticmethod
    def _step_to_dict(step: Any) -> dict[str, Any]:
        return _step_to_dict_impl(step)

    async def _recover_agentic_stream_final_event(self, event: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        return await _recover_agentic_stream_final_event_impl(self, event, **kwargs)

    def _visible_agentic_final_event(self, event: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        return _visible_agentic_final_event_impl(self, event, **kwargs)

    async def coaching_reply_agentic(
        self, profile: UserProfile | None, message: str, current_file: dict[str, object] | None = None,
        response_language: str | None = None, answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None, attachments: list[dict[str, Any]] | None = None,
        protocol: str | None = None, max_steps: int | None = None, history: list[dict[str, str]] | None = None,
    ) -> dict[str, Any]:
        return await _run_coaching_reply_agentic_impl(
            self, profile, message, current_file, response_language, answer_mode,
            coach_context, attachments, protocol, max_steps, history,
        )

    async def coaching_reply_agentic_stream(
        self, profile: UserProfile | None, message: str, current_file: dict[str, object] | None = None,
        response_language: str | None = None, answer_mode: str | None = None,
        coach_context: dict[str, Any] | None = None, attachments: list[dict[str, Any]] | None = None,
        protocol: str | None = None, max_steps: int | None = None, history: list[dict[str, str]] | None = None,
    ):
        async with aclosing(
            _run_coaching_reply_agentic_stream_impl(
                self, profile, message, current_file, response_language, answer_mode,
                coach_context, attachments, protocol, max_steps, history,
            )
        ) as events:
            async for event in events:
                yield event


__all__ = [
    'ProviderService',
    'asyncio',
    'json',
    'logging',
    'math',
    're',
    'quote',
    'urlsplit',
    'httpx',
    'openai',
    'ProviderCapabilityEvidence',
    'ProviderConfig',
    'ProviderModelsResponse',
    'ProviderProbeUsage',
    'ProviderProtocol',
    'ProviderTestResponse',
    'UserProfile',
    '_build_agent_tool_context_extra',
    '_maybe_auto_verify_practice_current_file',
    '_normalize_visible_resume_thread_text',
    '_agentic_resume_thread_text',
    '_build_provider_error_recovery_override',
    '_build_timeout_recovery_override',
    '_coaching_active_view_name',
    '_prefers_chinese',
    '_trim_sentence',
    '_agentic_completion_continuity',
    '_agentic_fallback_continuity',
    '_agentic_practice_completion_guard',
    '_current_file_practice_verification_result',
    '_extract_next_step_hint_text',
    '_prefer_structured_next_step',
    '_sanitize_agentic_continuity_text',
    '_stream_holdback_chars',
    '_streamable_visible_prefix',
    '_strip_internal_coach_meta',
    'preserve_streamed_reply_prefix',
    '_agent_loop_max_steps',
    '_agent_result_visible_text',
    '_agentic_has_grounded_resource_evidence',
    'estimate_tokens',
    'extract_provider_usage',
    'build_library_practice',
    'library_practice_requested',
    'remove_model_practice',
    '_is_rethinkfun_lecture_request',
    'build_coaching_messages',
    'extract_coaching_context',
    'infer_learner_signal',
    'normalize_answer_policy',
    '_as_mapping',
    '_reasoning_budget_exhausted',
    '_unusable_visible_reply_category',
    '_allows_keyless_local_provider',
    '_is_loopback_provider_url',
    '_normalized_provider_request_defaults',
    '_should_fingerprint_gateway',
    'DEFAULT_COACHING_MAX_OUTPUT_TOKENS',
    'MIN_CONTEXT_OUTPUT_TOKENS',
    'ContextBudgetExhaustedError',
    'ProviderRuntimeResponseError',
    'provider_http_failure',
    'provider_failure_next_step_text',
    'provider_failure_summary_text',
    '_ANTHROPIC_MODELS_PAGE_SIZE',
    '_GEMINI_MODELS_PAGE_SIZE',
    '_NATIVE_MODEL_DISCOVERY_MAX_MODELS',
    '_NATIVE_MODEL_DISCOVERY_MAX_PAGES',
    'provider_quota_reply',
    '_compact_text',
    'redact_provider_error',
    '_agent_tool_events',
    '_agentic_recoverable_grounded_stop_reason',
    '_has_successful_agent_tool_result',
    '_optional_text',
    '_positive_int',
    '_timeout_recovery_should_replace_content',
    '_await_provider_stream_with_cancellation',
    '_iterate_provider_stream_with_cancellation',
    '_stream_cancel_event',
    'extract_non_sse_json_stream_payload',
    'ReasoningBlockFilter',
    '_compact_visible_text',
    '_has_hidden_reasoning',
    '_visible_model_text',
    'DEFAULT_POLICY',
    'apply_thinking_policy',
    'chat_parameter_repairs',
    'clamp_anthropic_thinking_budget',
    'clamp_wire_thinking_budget',
    'declared_thinking',
    'learned_param_repairs',
    'learned_policy',
    'remember_param_repairs',
    'remember_policy',
    'repair_chat_parameters',
    'resolve_thinking_policy',
    'thinking_rejection_policy',
    '_finish_reason_is_truncated',
    'assess_provider_capabilities',
    'assess_provider_tool_call_probe',
    'normalize_provider_protocol',
    'normalize_provider_response',
    'provider_protocol_family',
    'provider_protocol_required_capability',
    'build_vision_challenge',
    'openai_responses_input_image_parts',
    '_NOT_REPAIRED',
    'FORMAL_PLAN_OUTPUT_TOKENS',
    'GENERATION_CLIENT_TIMEOUT',
    'GENERATION_READ_BACKSTOP_SECONDS',
    'LECTURE_OUTPUT_TOKENS',
    'MIN_OPENAI_CLIENT_TIMEOUT_SECONDS',
    'logger',
    'DEFAULT_OPENAI_CLIENT_MAX_RETRIES',
    'DEFAULT_OPENAI_CLIENT_TIMEOUT_SECONDS',
    '_looks_like_provider_html_shell',
    '_malformed_provider_html_shell_detail',
    '_require_provider_runtime_response',
]
