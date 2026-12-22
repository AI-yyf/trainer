"""Provider connectivity testing and capability probing (Mixin-free)."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Callable
from typing import Any
from urllib.parse import quote

from ...core.models import ProviderCapabilityEvidence, ProviderConfig, ProviderTestResponse
from ..agent_binding_retry import run_sync_with_transient_retry, run_with_transient_retry
from ..provider_protocols import (
    _finish_reason_is_truncated,
    assess_provider_capabilities,
    assess_provider_tool_call_probe,
    normalize_provider_response,
    provider_protocol_family,
    provider_protocol_required_capability,
)
from ..vision_challenge import (
    build_vision_challenge as _real_build_vision_challenge,
)
from ..vision_challenge import (
    openai_responses_input_image_parts,
)
from .assessment import _reasoning_budget_exhausted, _unusable_visible_reply_category
from .capability import _should_fingerprint_gateway
from .errors import provider_http_failure
from .model_catalog import gemini_base_url_is_google_native
from .param_repair import (
    MAX_PARAM_REPAIRS_PER_REQUEST,
    classify_parameter_rejection,
    remember_output_cap,
)
from .redaction import redact_provider_error
from .runtime_shared import (
    _TOOL_CAPABILITY_PROBE_NAME,
    _TOOL_CAPABILITY_PROBE_PROMPT,
    _TOOL_PROBE_OUTPUT_TOKENS,
    _probe_usage_payload,
    provider_service_attr,
)
from .text import ReasoningBlockFilter, _has_hidden_reasoning, _visible_model_text
from .thinking import (
    ANTHROPIC_ADAPTIVE_THINKING_REPAIR,
    DEFAULT_POLICY,
    ThinkingPolicy,
    anthropic_adaptive_thinking_payload,
    clamp_anthropic_thinking_budget,
    clamp_wire_thinking_budget,
    declared_thinking,
    learned_policy,
    remember_param_repairs,
    response_requires_anthropic_adaptive_thinking,
    thinking_rejection_policy,
)
from .wire_policy import apply_official_wire_policy

logger = logging.getLogger(__name__)


def negotiate_next_chat_payload(
    service: Any, exc: Exception, current_payload: dict[str, Any], first_error: Exception,
    scope: ProviderConfig | None, attempted: ThinkingPolicy, *, allow_param_repair: bool = True,
) -> tuple[dict[str, Any], ThinkingPolicy, bool] | None:
    """Resolve parameter-repair or thinking-policy retry payload after a chat failure."""
    if allow_param_repair:
        repaired, repairs, cap = classify_parameter_rejection(exc, current_payload)
        if repaired is not None:
            if scope is not None:
                if repairs:
                    remember_param_repairs(scope, repairs)
                if cap is not None:
                    remember_output_cap(scope, cap)
            return repaired, attempted, True
    if (policy := thinking_rejection_policy(exc, attempted)) is not None:
        if (retry_payload := service._retry_payload_for_thinking(current_payload, scope, attempted, policy)) is not None:
            return retry_payload, policy, False
    if first_error is not exc:
        raise first_error from exc
    return None


async def create_chat_completion_negotiated_async(
    service: Any, client: Any, payload: dict[str, Any], provider: ProviderConfig | None = None
) -> Any:
    """Async ``chat.completions.create`` with bounded parameter and thinking repair."""
    scope, current_payload, first_error, param_repairs = service._thinking_scope(provider), dict(payload), None, 0
    attempted = declared_thinking(current_payload) or (learned_policy(scope) if scope else None) or DEFAULT_POLICY
    for _ in range(4):
        try:
            return await run_with_transient_retry(lambda p=current_payload: client.chat.completions.create(**p), max_attempts=2)
        except Exception as exc:
            first_error = first_error or exc
            next_step = negotiate_next_chat_payload(service, exc, current_payload, first_error, scope, attempted, allow_param_repair=param_repairs < MAX_PARAM_REPAIRS_PER_REQUEST)
            if next_step is None:
                raise
            current_payload, attempted, used_param = next_step
            param_repairs += int(used_param)
    assert first_error is not None
    raise first_error


def create_chat_completion_negotiated_sync(
    service: Any, client: Any, payload: dict[str, Any], provider: ProviderConfig | None = None,
) -> Any:
    """Sync ``chat.completions.create`` with bounded parameter and thinking repair."""
    scope, current_payload, first_error, param_repairs = service._thinking_scope(provider), dict(payload), None, 0
    attempted = declared_thinking(current_payload) or (learned_policy(scope) if scope else None) or DEFAULT_POLICY
    for _ in range(4):
        try:
            return run_sync_with_transient_retry(lambda p=current_payload: client.chat.completions.create(**p), max_attempts=2)
        except Exception as exc:
            first_error = first_error or exc
            next_step = negotiate_next_chat_payload(service, exc, current_payload, first_error, scope, attempted, allow_param_repair=param_repairs < MAX_PARAM_REPAIRS_PER_REQUEST)
            if next_step is None:
                raise
            current_payload, attempted, used_param = next_step
            param_repairs += int(used_param)
    assert first_error is not None
    raise first_error


def apply_gemini_native_probe_defaults(
    service: Any,
    payload: dict[str, Any],
    provider: ProviderConfig,
) -> dict[str, Any]:
    defaults = service._provider_request_defaults(provider)
    merged = dict(payload)
    if defaults:
        extra_body = defaults.get("extra_body")
        allowed_root = {"safetySettings", "cachedContent", "labels", "toolConfig", "thinkingConfig"}
        if isinstance(extra_body, dict):
            for key, value in extra_body.items():
                if key in allowed_root:
                    merged[key] = value
        gen_cfg = dict(merged.get("generationConfig") or {})
        if isinstance(defaults.get("generationConfig"), dict):
            gen_cfg.update(defaults["generationConfig"])
        max_tokens = defaults.get("maxOutputTokens", defaults.get("maxTokens"))
        if isinstance(max_tokens, int) and max_tokens > 0:
            gen_cfg["maxOutputTokens"] = max(max_tokens, int(gen_cfg.get("maxOutputTokens") or 256), 256)
        for key in ("temperature", "topP", "topK", "candidateCount", "stopSequences"):
            if key in defaults and defaults[key] is not None:
                gen_cfg[key] = defaults[key]
        merged["generationConfig"] = gen_cfg
    merged = apply_official_wire_policy(merged, protocol="gemini_generate_content", model=provider.model, provider=provider, explicit_defaults=defaults)
    return clamp_wire_thinking_budget(merged)


def anthropic_base_url(provider: ProviderConfig) -> str:
    base_url = str(provider.base_url or "").strip().rstrip("/")
    if base_url.lower().endswith("/v1"):
        base_url = base_url[: -len("/v1")]
    return base_url or "https://api.anthropic.com"


def gemini_endpoint(provider: ProviderConfig) -> str:
    base_url = str(provider.base_url or "").strip().rstrip("/") or "https://generativelanguage.googleapis.com/v1beta"
    if base_url.endswith(":generateContent"):
        return base_url
    if "/models/" in base_url:
        return f"{base_url}:generateContent"
    if not (base_url.endswith("/v1") or base_url.endswith("/v1beta")):
        base_url = f"{base_url}/v1beta"
    return f"{base_url}/models/{quote(provider.model, safe='/-_.')}:generateContent"


def _error_test_response(
    service: Any,
    provider: ProviderConfig,
    api_key: str | None,
    exc: Exception,
    diagnostics: list[str],
) -> ProviderTestResponse:
    category, retryable, status_code, provider_reachable, model_supported = service._classify_error(exc)
    return ProviderTestResponse(
        ok=False,
        detail=service._detail_from_category(category, provider=provider, error=exc),
        error_category=category,
        retryable=retryable,
        status_code=status_code,
        diagnostics=[*diagnostics, redact_provider_error(exc, api_key=api_key)],
        provider_reachable=provider_reachable,
        model_supported=model_supported,
    )


def test_openai_responses_protocol(
    service: Any,
    provider: ProviderConfig,
    api_key: str,
    response_language: str | None = None,
) -> ProviderTestResponse:
    diagnostics = ["Using native openai_responses probe."]
    try:
        client = service._create_sync_client(provider, api_key)
        try:
            last_error: Exception | None = None
            response = None
            chosen_model = provider.model
            preview = ""
            hidden_reasoning_observed = False
            reasoning_budget_exhausted = False
            probe_output_budget = service._visible_probe_budget(provider, default=32)
            for candidate in service._model_candidates(provider.model):
                chosen_model = candidate
                try:
                    for attempt, prompt in enumerate(service._native_probe_prompts(response_language), start=1):
                        attempt_budget = (
                            probe_output_budget
                            if attempt == 1
                            else (service._probe_retry_budget(provider, probe_output_budget) or max(probe_output_budget * 2, 128))
                        )
                        req_kwargs = service._apply_openai_responses_probe_defaults(
                            {"model": candidate, "input": prompt, "max_output_tokens": attempt_budget, "temperature": 0},
                            provider,
                        )
                        try:
                            response = client.responses.create(**req_kwargs)
                        except Exception as temp_exc:  # noqa: BLE001
                            if "temperature" in req_kwargs and "temperature" in str(temp_exc).lower():
                                req_kwargs.pop("temperature", None)
                                response = client.responses.create(**req_kwargs)
                            else:
                                raise
                        hidden_reasoning_observed = _has_hidden_reasoning(response)
                        reasoning_budget_exhausted = reasoning_budget_exhausted or _reasoning_budget_exhausted(
                            response, max_tokens=attempt_budget
                        )
                        preview = service._native_probe_preview(getattr(response, "output_text", ""))
                        if preview:
                            if attempt > 1:
                                diagnostics.append("Responses probe returned visible text after empty first attempt.")
                            break
                        diagnostics.append(f"Responses probe returned no visible text on attempt {attempt}.")
                    break
                except Exception as exc:  # noqa: BLE001
                    last_error = exc
                    if not service._is_model_not_supported_error(exc):
                        raise
            if response is None:
                raise last_error or RuntimeError(f"Unable to resolve model {provider.model}.")
        finally:
            service._close_sync_client(client)
        diagnostics.append(f"Responses probe succeeded with model {chosen_model}.")
        return service._finalize_native_protocol_test(
            protocol="openai_responses",
            provider=provider,
            api_key=api_key,
            preview=preview,
            diagnostics=diagnostics,
            hidden_reasoning_observed=hidden_reasoning_observed,
            reasoning_budget_exhausted=reasoning_budget_exhausted,
            response_language=response_language,
        )
    except Exception as exc:
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return _error_test_response(service, provider, api_key, exc, diagnostics)


def test_anthropic_messages_protocol(
    service: Any,
    provider: ProviderConfig,
    api_key: str,
    response_language: str | None = None,
) -> ProviderTestResponse:
    diagnostics = ["Using native anthropic_messages probe."]
    try:
        preview = ""
        hidden_reasoning_observed = False
        with service._direct_http_client(provider, timeout=60.0) as client:
            for attempt, prompt in enumerate(service._native_probe_prompts(response_language), start=1):
                payload = service._apply_anthropic_native_probe_defaults(
                    {
                        "model": provider.model,
                        "max_tokens": service._visible_probe_budget(provider, default=64),
                        "system": "Return visible text in the message content. Do not answer only with hidden reasoning.",
                        "messages": [{"role": "user", "content": prompt}],
                    },
                    provider,
                )
                response = client.post(
                    f"{anthropic_base_url(provider)}/v1/messages",
                    json=payload,
                    headers=service._anthropic_probe_headers(provider, api_key),
                )
                if response.status_code >= 400:
                    raise provider_http_failure(
                        response,
                        detail=redact_provider_error(
                            {"upstream_body": response.text}, api_key=api_key,
                            fallback=f"Anthropic Messages probe failed (HTTP {response.status_code})",
                        ),
                    )
                body = response.json()
                hidden_reasoning_observed = hidden_reasoning_observed or _has_hidden_reasoning(body)
                text_parts = [
                    str(b.get("text") or "")
                    for b in body.get("content") or []
                    if isinstance(b, dict) and str(b.get("type") or "") == "text"
                ]
                preview = service._native_probe_preview("".join(text_parts))
                if preview:
                    if attempt > 1:
                        diagnostics.append("Anthropic Messages probe returned visible text after empty first attempt.")
                    break
                diagnostics.append(f"Anthropic Messages probe returned no visible text on attempt {attempt}.")
        diagnostics.append("Anthropic Messages probe reached /v1/messages.")
        return service._finalize_native_protocol_test(
            protocol="anthropic_messages",
            provider=provider,
            api_key=api_key,
            preview=preview,
            diagnostics=diagnostics,
            hidden_reasoning_observed=hidden_reasoning_observed,
            response_language=response_language,
        )
    except Exception as exc:
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return _error_test_response(service, provider, api_key, exc, diagnostics)


def test_gemini_generate_content_protocol(
    service: Any,
    provider: ProviderConfig,
    api_key: str,
    response_language: str | None = None,
) -> ProviderTestResponse:
    diagnostics = ["Using native gemini_generate_content probe."]
    try:
        preview = ""
        hidden_reasoning_observed = False
        with service._direct_http_client(provider, timeout=60.0) as client:
            for attempt, prompt in enumerate(service._native_probe_prompts(response_language), start=1):
                payload = service._apply_gemini_native_probe_defaults(
                    {
                        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
                        "generationConfig": {"temperature": 0, "maxOutputTokens": 256},
                    },
                    provider,
                )
                response = client.post(
                    gemini_endpoint(provider),
                    json=payload,
                    headers=service._gemini_probe_headers(provider, api_key),
                )
                if response.status_code >= 400:
                    raise provider_http_failure(
                        response,
                        detail=redact_provider_error(
                            {"upstream_body": response.text}, api_key=api_key,
                            fallback=f"Gemini GenerateContent probe failed (HTTP {response.status_code})",
                        ),
                    )
                body = response.json()
                hidden_reasoning_observed = hidden_reasoning_observed or _has_hidden_reasoning(body)
                text_parts = [
                    part["text"]
                    for candidate in body.get("candidates") or []
                    if isinstance(candidate, dict)
                    for part in (candidate.get("content") or {}).get("parts") or []
                    if isinstance(part, dict) and part.get("thought") is not True and isinstance(part.get("text"), str)
                ]
                preview = service._native_probe_preview("".join(text_parts))
                if preview:
                    if attempt > 1:
                        diagnostics.append("Gemini GenerateContent probe returned visible text after empty first attempt.")
                    break
                diagnostics.append(f"Gemini GenerateContent probe returned no visible text on attempt {attempt}.")
        diagnostics.append("Gemini GenerateContent probe reached generateContent.")
        return service._finalize_native_protocol_test(
            protocol="gemini_generate_content",
            provider=provider,
            api_key=api_key,
            preview=preview,
            diagnostics=diagnostics,
            hidden_reasoning_observed=hidden_reasoning_observed,
            response_language=response_language,
        )
    except Exception as exc:
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return _error_test_response(service, provider, api_key, exc, diagnostics)


def test_native_protocol(
    service: Any,
    provider: ProviderConfig,
    api_key: str,
    response_language: str | None = None,
) -> ProviderTestResponse | None:
    protocol = service._configured_protocol(provider)
    if protocol == "openai_responses":
        return service._test_openai_responses_protocol(provider, api_key, response_language)
    if protocol == "anthropic_messages":
        return service._test_anthropic_messages_protocol(provider, api_key, response_language)
    if protocol == "gemini_generate_content" and gemini_base_url_is_google_native(provider):
        return service._test_gemini_generate_content_protocol(provider, api_key, response_language)
    return None


def _tool_probe_schema() -> dict[str, object]:
    return {
        "type": "object",
        "properties": {"probe": {"type": "string", "enum": ["ok"]}},
        "required": ["probe"],
        "additionalProperties": False,
    }


def _tool_probe_response(
    service: Any,
    provider: ProviderConfig,
    api_key: str,
    *,
    max_tokens: int | None = None,
) -> tuple[str, object]:
    protocol = service._configured_protocol(provider)
    schema = _tool_probe_schema()
    budget = max_tokens if isinstance(max_tokens, int) and max_tokens > 0 else service._visible_probe_budget(provider, _TOOL_PROBE_OUTPUT_TOKENS)
    if protocol == "anthropic_messages":
        payload: dict[str, Any] = service._apply_anthropic_native_probe_defaults(
            {"model": provider.model, "max_tokens": budget, "messages": [{"role": "user", "content": _TOOL_CAPABILITY_PROBE_PROMPT}]},
            provider,
        )
        thinking_obj = payload.get("thinking")
        if isinstance(thinking_obj, dict) and str(thinking_obj.get("type") or "").lower() == "enabled":
            payload.pop("thinking", None)
        payload["tools"] = [{"name": _TOOL_CAPABILITY_PROBE_NAME, "description": "Internal capability probe. Do not perform any action.", "input_schema": schema}]
        payload["tool_choice"] = {"type": "tool", "name": _TOOL_CAPABILITY_PROBE_NAME}
        with service._direct_http_client(provider, timeout=30.0) as client:
            response = client.post(
                f"{anthropic_base_url(provider)}/v1/messages",
                json=payload,
                headers=service._anthropic_probe_headers(provider, api_key),
            )
        if response.status_code >= 400:
            raise RuntimeError(f"Anthropic Messages tool probe failed (HTTP {response.status_code}).")
        return protocol, response.json()

    if protocol == "openai_responses":
        client = service._create_sync_client(provider, api_key)
        try:
            req = service._apply_openai_responses_probe_defaults(
                {
                    "model": provider.model,
                    "input": _TOOL_CAPABILITY_PROBE_PROMPT,
                    "tools": [{"type": "function", "name": _TOOL_CAPABILITY_PROBE_NAME, "description": "Internal capability probe. Do not perform any action.", "parameters": schema}],
                    "tool_choice": {"type": "function", "name": _TOOL_CAPABILITY_PROBE_NAME},
                    "max_output_tokens": budget,
                },
                provider,
            )
            return protocol, client.responses.create(**req)
        finally:
            service._close_sync_client(client)

    if protocol == "gemini_generate_content" and gemini_base_url_is_google_native(provider):
        payload = service._apply_gemini_native_probe_defaults(
            {"contents": [{"role": "user", "parts": [{"text": _TOOL_CAPABILITY_PROBE_PROMPT}]}], "generationConfig": {"temperature": 0, "maxOutputTokens": budget}},
            provider,
        )
        payload["tools"] = [{"functionDeclarations": [{"name": _TOOL_CAPABILITY_PROBE_NAME, "description": "Internal capability probe. Do not perform any action.", "parameters": schema}]}]
        payload["toolConfig"] = {"functionCallingConfig": {"mode": "ANY", "allowedFunctionNames": [_TOOL_CAPABILITY_PROBE_NAME]}}
        with service._direct_http_client(provider, timeout=30.0) as client:
            response = client.post(gemini_endpoint(provider), json=payload, headers=service._gemini_probe_headers(provider, api_key))
        if response.status_code >= 400:
            raise RuntimeError(f"Gemini GenerateContent tool probe failed (HTTP {response.status_code}).")
        return protocol, response.json()

    client = service._create_sync_client(provider, api_key)
    try:
        payload = service._apply_request_defaults(
            {"model": provider.model, "messages": [{"role": "user", "content": _TOOL_CAPABILITY_PROBE_PROMPT}], "temperature": 0, "max_tokens": budget},
            provider,
        )
        payload["tools"] = [{"type": "function", "function": {"name": _TOOL_CAPABILITY_PROBE_NAME, "description": "Internal capability probe. Do not perform any action.", "parameters": schema}}]
        payload["tool_choice"] = {"type": "function", "function": {"name": _TOOL_CAPABILITY_PROBE_NAME}}
        return "openai_chat_completions_compatible", service._create_chat_completion_negotiated(client, payload, provider)
    finally:
        service._close_sync_client(client)


def probe_vision_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    protocol = service._configured_protocol(provider)
    if protocol not in {
        "openai_responses", "openai_chat_completions", "openai_chat_completions_compatible",
        "anthropic_messages", "gemini_generate_content",
    }:
        return None, "Vision probe is unsupported for this provider protocol."
    challenge_fn = provider_service_attr("build_vision_challenge", _real_build_vision_challenge)
    challenge = challenge_fn()
    effective_protocol = protocol

    def _run_vision_attempt(budget: int) -> tuple[str, object | None, tuple[bool | None, str] | None]:
        eff_proto = protocol
        if protocol == "openai_responses":
            client = service._create_sync_client(provider, api_key)
            try:
                req = service._apply_openai_responses_probe_defaults(
                    {
                        "model": provider.model,
                        "input": openai_responses_input_image_parts(prompt=challenge.prompt, image_url=challenge.image_url),
                        "temperature": 0,
                        "max_output_tokens": budget,
                    },
                    provider,
                )
                try:
                    resp = client.responses.create(**req)
                except Exception as temp_exc:  # noqa: BLE001
                    if "temperature" in req and "temperature" in str(temp_exc).lower():
                        req.pop("temperature", None)
                        resp = client.responses.create(**req)
                    else:
                        raise
            finally:
                service._close_sync_client(client)
            return eff_proto, resp, None
        if protocol in {"openai_chat_completions", "openai_chat_completions_compatible"} or (
            protocol == "gemini_generate_content" and not gemini_base_url_is_google_native(provider)
        ):
            eff_proto = "openai_chat_completions_compatible" if protocol == "gemini_generate_content" else protocol
            client = service._create_sync_client(provider, api_key)
            try:
                payload = service._apply_request_defaults(
                    {
                        "model": provider.model,
                        "messages": [{"role": "user", "content": [{"type": "text", "text": challenge.prompt}, {"type": "image_url", "image_url": {"url": challenge.image_url}}]}],
                        "temperature": 0,
                        "max_tokens": budget,
                    },
                    provider,
                )
                resp = service._create_chat_completion_negotiated(client, payload, provider)
            finally:
                service._close_sync_client(client)
            return eff_proto, resp, None
        if protocol == "anthropic_messages":
            from ..agent_binding import _anthropic_image_blocks

            image_block = _anthropic_image_blocks([{"kind": "image", "mime_type": "image/png", "data_base64": challenge.image_url.split(",", 1)[1]}])[0]
            payload = service._apply_anthropic_native_probe_defaults(
                {"model": provider.model, "max_tokens": budget, "messages": [{"role": "user", "content": [{"type": "text", "text": challenge.prompt}, image_block]}]},
                provider,
            )
            with service._direct_http_client(provider, timeout=60.0) as client:
                http_resp = client.post(f"{anthropic_base_url(provider)}/v1/messages", json=payload, headers=service._anthropic_probe_headers(provider, api_key))
            if http_resp.status_code >= 400:
                return eff_proto, None, (False, "Vision probe was rejected by the provider.")
            return eff_proto, http_resp.json(), None
        image_data = challenge.image_url.split(",", 1)[1]
        payload = service._apply_gemini_native_probe_defaults(
            {
                "contents": [{"role": "user", "parts": [{"text": challenge.prompt}, {"inlineData": {"mimeType": "image/png", "data": image_data}}]}],
                "generationConfig": {"temperature": 0, "maxOutputTokens": budget},
            },
            provider,
        )
        with service._direct_http_client(provider, timeout=60.0) as client:
            http_resp = client.post(gemini_endpoint(provider), json=payload, headers=service._gemini_probe_headers(provider, api_key))
        if http_resp.status_code >= 400:
            return eff_proto, None, (False, "Vision probe was rejected by the provider.")
        return eff_proto, http_resp.json(), None

    base_default = (
        256
        if protocol in {"openai_chat_completions", "openai_chat_completions_compatible"}
        or (protocol == "gemini_generate_content" and not gemini_base_url_is_google_native(provider))
        else 96
    )
    initial_budget = service._visible_probe_budget(provider, base_default)
    try:
        effective_protocol, response, early_result = _run_vision_attempt(initial_budget)
        if early_result is not None:
            return early_result
        assessment = normalize_provider_response(effective_protocol, response, api_key=api_key)
        if not assessment.has_visible_text and assessment.truncated:
            service._note_hidden_reasoning(provider)
            retry_budget = service._probe_retry_budget(provider, initial_budget) or max(initial_budget * 2, 1024)
            if retry_budget > initial_budget:
                effective_protocol, retry_response, retry_early = _run_vision_attempt(retry_budget)
                if retry_early is None:
                    assessment = normalize_provider_response(effective_protocol, retry_response, api_key=api_key)
    except Exception as exc:
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Vision capability probe could not complete safely."
    visible = assessment.content.strip()
    if assessment.has_visible_text and challenge.matches(visible):
        return True, "Vision probe correctly read randomized image content."
    if assessment.has_visible_text:
        return False, "Vision probe did not correctly read the randomized image content."
    if assessment.outcome == "reasoning_only":
        return None, "Vision probe returned hidden reasoning instead of a visible token."
    if assessment.outcome in {"protocol_mismatch", "provider_error"}:
        return False, "Vision probe was rejected by the provider."
    return None, "Vision probe did not return a trustworthy visible result."


def probe_tool_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    try:
        protocol, response = _tool_probe_response(service, provider, api_key)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Tool-call capability probe could not complete safely."
    assessment = assess_provider_tool_call_probe(protocol, response, expected_tool_name=_TOOL_CAPABILITY_PROBE_NAME, api_key=api_key)
    if assessment.observed is None:
        reply = normalize_provider_response(protocol, response, api_key=api_key)
        if reply.hidden_reasoning_observed or reply.truncated:
            service._note_hidden_reasoning(provider)
            if retry_budget := service._probe_retry_budget(provider, _TOOL_PROBE_OUTPUT_TOKENS):
                try:
                    protocol, retry_response = _tool_probe_response(service, provider, api_key, max_tokens=retry_budget)
                except Exception as exc:  # noqa: BLE001
                    logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
                    return assessment.observed, assessment.diagnostic
                assessment = assess_provider_tool_call_probe(protocol, retry_response, expected_tool_name=_TOOL_CAPABILITY_PROBE_NAME, api_key=api_key)
                if assessment.observed is True:
                    return True, "Provider returned the requested structured tool call after a larger output budget."
    return assessment.observed, assessment.diagnostic


def probe_thinking_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    protocol = service._configured_protocol(provider)
    prompt = "Reply with exactly THINKING_OK and no other text."
    try:
        effective_protocol = protocol
        if protocol == "openai_responses":
            client = service._create_sync_client(provider, api_key)
            try:
                req = service._apply_openai_responses_probe_defaults(
                    {"model": provider.model, "input": prompt, "reasoning": {"effort": "low"}, "max_output_tokens": 128},
                    provider,
                )
                response = client.responses.create(**req)
            finally:
                service._close_sync_client(client)
        elif protocol in {"openai_chat_completions", "openai_chat_completions_compatible"} or (
            protocol == "gemini_generate_content" and not gemini_base_url_is_google_native(provider)
        ):
            effective_protocol = "openai_chat_completions_compatible" if protocol == "gemini_generate_content" else protocol
            client = service._create_sync_client(provider, api_key)
            try:
                payload = service._apply_request_defaults(
                    {"model": provider.model, "messages": [{"role": "user", "content": prompt}], "temperature": 0, "max_tokens": 128, "reasoning_effort": "low"},
                    provider,
                )
                if "reasoning_effort" in payload:
                    payload.pop("temperature", None)
                response = service._create_chat_completion_negotiated(client, payload, provider)
            finally:
                service._close_sync_client(client)
        elif protocol == "anthropic_messages":
            payload = clamp_anthropic_thinking_budget(
                service._apply_anthropic_native_probe_defaults(
                    {"model": provider.model, "max_tokens": 2048, "thinking": {"type": "enabled", "budget_tokens": 1024}, "messages": [{"role": "user", "content": prompt}]},
                    provider,
                )
            )
            with service._direct_http_client(provider, timeout=60.0) as client:
                http_resp = client.post(f"{anthropic_base_url(provider)}/v1/messages", json=payload, headers=service._anthropic_probe_headers(provider, api_key))
                if response_requires_anthropic_adaptive_thinking(http_resp.status_code, http_resp.text):
                    remember_param_repairs(provider, (ANTHROPIC_ADAPTIVE_THINKING_REPAIR,))
                    adaptive_payload = anthropic_adaptive_thinking_payload(payload)
                    http_resp = client.post(f"{anthropic_base_url(provider)}/v1/messages", json=adaptive_payload, headers=service._anthropic_probe_headers(provider, api_key))
            if http_resp.status_code >= 400:
                return False, "Thinking probe was rejected by the provider."
            response = http_resp.json()
        elif protocol == "gemini_generate_content":
            payload = service._apply_gemini_native_probe_defaults(
                {"contents": [{"role": "user", "parts": [{"text": prompt}]}], "generationConfig": {"temperature": 0, "maxOutputTokens": 4096, "thinkingConfig": {"thinkingBudget": 512}}},
                provider,
            )
            with service._direct_http_client(provider, timeout=60.0) as client:
                response = client.post(gemini_endpoint(provider), json=payload, headers=service._gemini_probe_headers(provider, api_key))
            if response.status_code >= 400:
                return False, "Thinking probe was rejected by the provider."
            response = response.json()
        else:
            return None, "Thinking probe is unsupported for this provider protocol."
        assessment = normalize_provider_response(effective_protocol, response, api_key=api_key)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Thinking capability probe could not complete safely."
    if assessment.has_visible_text and assessment.content.strip() == "THINKING_OK":
        return True, "Thinking probe returned the expected visible token."
    if assessment.outcome in {"protocol_mismatch", "provider_error"}:
        return False, "Thinking probe was rejected by the provider."
    return None, "Thinking probe did not return a trustworthy visible result."


def _streaming_probe_attempt(service: Any, provider: ProviderConfig, api_key: str, max_tokens: int) -> tuple[bool, bool] | None:
    client = None
    stream = None
    try:
        client = service._create_sync_client(provider, api_key)
        payload = service._apply_request_defaults(
            {"model": provider.model, "messages": [{"role": "user", "content": "Reply with one short visible word: OK."}], "temperature": 0, "max_tokens": max_tokens, "stream": True},
            provider,
        )
        stream = service._create_chat_completion_negotiated(client, payload, provider)
        reasoning_filter, observed, reasoning_limited = ReasoningBlockFilter(), False, False
        for chunk in stream:
            choice = chunk.choices[0] if getattr(chunk, "choices", None) else None
            if choice is None:
                continue
            if _finish_reason_is_truncated(getattr(choice, "finish_reason", None)):
                reasoning_limited = True
            if (delta := getattr(choice, "delta", None)) is None:
                continue
            if any(isinstance(getattr(delta, fn, None), str) and getattr(delta, fn).strip() for fn in ("reasoning_content", "reasoning", "thinking")):
                reasoning_limited = True
            if isinstance(content := getattr(delta, "content", None), str):
                if "<think" in content.lower():
                    reasoning_limited = True
                if reasoning_filter.push(content).strip():
                    observed = True
        if reasoning_filter.flush().strip():
            observed = True
        return observed, reasoning_limited
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None
    finally:
        for res in (stream, client):
            if res is not None and callable(close := getattr(res, "close", None)):
                close()


def probe_streaming_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    protocol = service._configured_protocol(provider)
    uses_default_stream = getattr(service.chat_completion_stream, "__func__", None) is getattr(type(service), "chat_completion_stream", None)
    if uses_default_stream and protocol in {"openai_chat_completions", "openai_chat_completions_compatible"}:
        max_tokens = service._visible_probe_budget(provider, 16)
        outcome = _streaming_probe_attempt(service, provider, api_key, max_tokens)
        if outcome is None:
            return None, "Streaming capability probe could not complete safely."
        observed, reasoning_limited = outcome
        if not observed and reasoning_limited:
            service._note_hidden_reasoning(provider)
            escalated = service._probe_retry_budget(provider, max_tokens)
            retry = _streaming_probe_attempt(service, provider, api_key, escalated) if escalated else None
            if retry is not None and retry[0]:
                return True, "Streaming probe returned visible incremental content after a larger output budget."
            return None, "Streaming probe returned only hidden reasoning within its output budget; streaming support remains unverified."
        if observed:
            return True, "Streaming probe returned visible incremental content."
        return False, "Streaming probe completed without visible incremental content."

    async def consume(max_tokens: int) -> bool:
        target = service if service._config is provider and service._api_key == api_key else type(service)(config=provider, api_key=api_key)
        stream = target.chat_completion_stream(
            [{"role": "user", "content": "Reply with one short visible word: OK."}],
            model=provider.model, temperature=0, max_tokens=max_tokens,
        )
        try:
            async for chunk in stream:
                if isinstance(chunk, str) and chunk.strip():
                    return True
            return False
        finally:
            await stream.aclose()

    def consume_from_event_loop(max_tokens: int) -> bool:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return asyncio.run(consume(max_tokens))
        import concurrent.futures

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(asyncio.run, consume(max_tokens)).result()

    max_tokens = service._visible_probe_budget(provider, 16)
    budgets = [max_tokens, *([esc] if (esc := service._probe_retry_budget(provider, max_tokens)) else [])]
    try:
        for index, budget in enumerate(budgets):
            if consume_from_event_loop(budget):
                return True, (
                    "Streaming probe returned visible incremental content."
                    if index == 0
                    else "Streaming probe returned visible incremental content after a larger output budget."
                )
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Streaming capability probe could not complete safely."
    return None, "Streaming probe returned no visible incremental content within its output budget; streaming support remains unverified."


def probe_embeddings_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    embedding_model = str(getattr(provider, "embedding_model", None) or getattr(provider, "model", "") or "").strip()
    if not embedding_model:
        return False, "Embeddings probe has no model to call."
    try:
        client = service._create_sync_client(provider, api_key)
        try:
            embed_kwargs: dict[str, Any] = {"model": embedding_model, "input": "ok"}
            if extra_headers := service._extra_headers_from_defaults(provider):
                embed_kwargs["extra_headers"] = extra_headers
            response = client.embeddings.create(**embed_kwargs)
        finally:
            service._close_sync_client(client)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Embeddings capability probe could not complete safely."
    data = getattr(response, "data", None)
    if data is None and isinstance(response, dict):
        data = response.get("data")
    if isinstance(data, list) and data:
        first = data[0]
        embedding = getattr(first, "embedding", None) if not isinstance(first, dict) else first.get("embedding")
        if isinstance(embedding, list) and embedding and all(isinstance(i, (int, float)) for i in embedding[:8]):
            return True, "Embeddings probe returned a numeric vector."
    return False, "Embeddings probe did not return embedding vectors."


def probe_structured_output_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    protocol = service._configured_protocol(provider)
    if protocol not in {"openai_chat_completions", "openai_chat_completions_compatible", "openai_responses"}:
        return None, "Structured output probe is unsupported for this provider protocol."
    try:
        client = service._create_sync_client(provider, api_key)
        try:
            if protocol == "openai_responses":
                req = service._apply_openai_responses_probe_defaults(
                    {"model": provider.model, "input": 'Reply with JSON object {"ok": true} only.', "temperature": 0, "max_output_tokens": 32, "text": {"format": {"type": "json_object"}}},
                    provider,
                )
                content = str(getattr(client.responses.create(**req), "output_text", "") or "")
            else:
                payload = service._apply_request_defaults(
                    {"model": provider.model, "messages": [{"role": "user", "content": 'Reply with JSON object {"ok": true} only.'}], "temperature": 0, "max_tokens": 32, "response_format": {"type": "json_object"}},
                    provider,
                )
                resp = service._create_chat_completion_negotiated(client, payload, provider)
                msg = resp.choices[0].message if getattr(resp, "choices", None) else None
                content = str(getattr(msg, "content", "") or "")
        finally:
            service._close_sync_client(client)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Structured output capability probe could not complete safely."
    try:
        parsed = json.loads(content)
    except (TypeError, ValueError):
        return False, "Structured output probe did not return parseable JSON."
    return (True, "Structured output probe returned JSON object content.") if isinstance(parsed, dict) else (False, "Structured output probe did not return a JSON object.")


def probe_model_listing_capability(service: Any, provider: ProviderConfig, api_key: str) -> tuple[bool | None, str]:
    try:
        result = service.list_models(provider, api_key, skip_cache=True)
    except Exception as exc:  # noqa: BLE001
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return None, "Model listing capability probe could not complete safely."
    ids = [str(item).strip() for item in (result.available_models or []) if isinstance(item, str) and str(item).strip()]
    if result.ok and result.listed and ids:
        return True, "Model listing returned live model ids."
    return (False, "Model listing was rejected by the provider.") if result.error_category else (False, "Model listing completed without usable model ids.")


def retry_indeterminate_capability_probe(probe: Callable[[], tuple[bool | None, str]]) -> tuple[bool | None, str]:
    observed, diagnostic = probe()
    if observed is not None:
        return observed, diagnostic
    retried_observed, retried_diagnostic = probe()
    if retried_observed is not None:
        return retried_observed, f"{retried_diagnostic} The initial probe was inconclusive and was retried once."
    return None, f"{retried_diagnostic} The capability remains unverified after one retry."


def with_capability_truth(
    service: Any,
    result: ProviderTestResponse,
    provider: ProviderConfig,
    api_key: str | None,
) -> ProviderTestResponse:
    protocol = service._configured_protocol(provider)
    openai_chat_family = protocol in {"openai_chat_completions", "openai_chat_completions_compatible"}
    observations: dict[str, bool | None] = {}
    if result.ok and (req_cap := provider_protocol_required_capability(protocol)):
        observations[req_cap] = True

    caps = provider.capabilities
    probe_table: list[tuple[str, str, bool, Callable[[], tuple[bool | None, str]], bool]] = [
        ("tools", "Tool", bool(caps.tools) or openai_chat_family, lambda: service._probe_tool_capability(provider, api_key or ""), True),
        ("streaming", "Streaming", bool(caps.streaming), lambda: service._probe_streaming_capability(provider, api_key or ""), True),
        ("thinking", "Thinking", bool(caps.thinking), lambda: service._probe_thinking_capability(provider, api_key or ""), True),
        ("vision", "Vision", bool(caps.vision), lambda: service._probe_vision_capability(provider, api_key or ""), True),
        ("embeddings", "Embeddings", bool(caps.embeddings), lambda: service._probe_embeddings_capability(provider, api_key or ""), True),
        ("structured_output", "Structured output", bool(caps.structured_output or caps.json_schema), lambda: service._probe_structured_output_capability(provider, api_key or ""), True),
        ("model_listing", "Model listing", True, lambda: service._probe_model_listing_capability(provider, api_key or ""), bool(api_key)),
    ]

    retry_probe = getattr(service, "_retry_indeterminate_capability_probe", retry_indeterminate_capability_probe)
    probe_diags: dict[str, tuple[str, str | None]] = {}
    for cap_name, label, enabled, probe_fn, always_report_unprobed in probe_table:
        if not enabled:
            continue
        if result.ok and api_key:
            observations[cap_name], diag = retry_probe(probe_fn)
            if cap_name == "structured_output" and caps.json_schema:
                observations["json_schema"] = observations["structured_output"]
            probe_diags[cap_name] = (label, diag)
        elif always_report_unprobed:
            prefix = "Tool-call" if cap_name == "tools" else label
            probe_diags[cap_name] = (label, f"{prefix} capability was not probed because the base provider check did not complete.")

    assessment = assess_provider_capabilities(protocol, caps, observations)
    evidence = [
        ProviderCapabilityEvidence(name=i.name, declared=i.declared, observed=i.observed, state=i.state)
        for i in assessment.evidence
    ]
    diagnostics = list(result.diagnostics)
    for cap_name, (label, diag) in probe_diags.items():
        if diag:
            cap_ev = assessment.for_capability(cap_name)
            diag_label = "Tool" if cap_name == "tools" else label
            diagnostics.append(f"{diag_label} capability {cap_ev.state if cap_ev else 'unverified'}. {diag}")
    if api_key and openai_chat_family and _should_fingerprint_gateway(provider):
        diagnostics.extend(service._gateway_fingerprint_diagnostics(provider, api_key))
    service._capability_truth = {item.name: item.state for item in evidence}

    tools, streaming, thinking, vision = (assessment.for_capability(n) for n in ("tools", "streaming", "thinking", "vision"))
    return result.model_copy(
        update={
            "diagnostics": diagnostics,
            "capability_evidence": evidence,
            "tools_ready": bool(tools and tools.state == "verified"),
            "tool_probe_status": tools.state if tools else "unverified",
            "streaming_ready": bool(streaming and streaming.state == "verified"),
            "stream_probe_status": streaming.state if streaming else "unverified",
            "thinking_ready": bool(thinking and thinking.state == "verified"),
            "thinking_probe_status": thinking.state if thinking else "unverified",
            "vision_ready": bool(vision and vision.state == "verified"),
            "vision_probe_status": vision.state if vision else "unverified",
        }
    )


def run_provider_test(
    service: Any,
    provider: ProviderConfig,
    api_key: str | None,
    *,
    response_language: str | None = None,
) -> ProviderTestResponse:
    result = service._test_connectivity(provider, api_key, response_language=response_language)
    effective_key = service._effective_wire_api_key(provider, api_key) or api_key
    result = service._with_capability_truth(result, provider, effective_key)
    protocol = service._configured_protocol(provider)
    return result.model_copy(
        update={
            "configured": bool(provider.name and provider.base_url and provider.model),
            "api_key_supplied": bool(api_key),
            "success": result.ok,
            "provider_name": provider.name or None,
            "base_url": provider.base_url or None,
            "model": provider.model or None,
            "protocol": protocol,
            "protocol_family": provider_protocol_family(protocol),
            "status": result.error_category or ("connected" if result.ok else "failed"),
        }
    )


def run_connectivity_test(
    service: Any,
    provider: ProviderConfig,
    api_key: str | None,
    response_language: str | None = None,
) -> ProviderTestResponse:
    effective_key = service._effective_wire_api_key(provider, api_key)
    if not effective_key:
        return ProviderTestResponse(
            ok=False,
            detail="Provider config is saved, but no API key is available. Trainer cannot work until you add one.",
            error_category="missing_api_key",
            retryable=False,
            diagnostics=["No API key supplied for provider test."],
            provider_reachable=False,
        )
    if (native_result := service._test_native_protocol(provider, effective_key, response_language)) is not None:
        return native_result
    try:
        client = service._create_sync_client(provider, effective_key)
        try:
            chosen_model: str | None = None
            response = None
            compact_probe, visible_probe = service._native_probe_prompts(response_language)
            diagnostics: list[str] = []
            hidden_reasoning_observed = False
            probe_max_tokens = service._visible_probe_budget(provider)
            probe_retry_max_tokens = service._escalated_chat_budget(probe_max_tokens) or probe_max_tokens
            if service._configured_protocol(provider) == "gemini_generate_content" and not gemini_base_url_is_google_native(provider):
                diagnostics.append("Using OpenAI-compatible chat probe for a Gemini-compatible non-Google gateway.")
            for candidate in service._model_candidates(provider.model):
                chosen_model = candidate
                try:
                    req = service._apply_request_defaults(
                        {"model": candidate, "messages": [{"role": "user", "content": compact_probe}], "temperature": 0, "max_tokens": probe_max_tokens},
                        provider,
                    )
                    response = service._create_chat_completion_negotiated(client, req, provider)
                    break
                except Exception as chat_exc:
                    if not service._is_model_not_supported_error(chat_exc):
                        raise
                    response = None
            if response is None:
                raise Exception(f"Not supported model {provider.model}. Tried: {', '.join(service._model_candidates(provider.model))}")
            latest_probe_response = response
            message = response.choices[0].message if response.choices else None
            hidden_reasoning_observed = _has_hidden_reasoning(message)
            preview = _visible_model_text(message.content if message is not None else None)
            diagnostics.append(f"Chat probe succeeded with model {chosen_model or provider.model}.")
            if not preview:
                for attempt in range(3):
                    if attempt > 0:
                        diagnostics.append(f"Trainer retried the compact chat probe after blank visible text (attempt {attempt + 1}).")
                        retry_req = service._apply_request_defaults(
                            {"model": chosen_model or provider.model, "messages": [{"role": "user", "content": compact_probe}], "temperature": 0, "max_tokens": probe_retry_max_tokens},
                            provider,
                        )
                        latest_probe_response = service._create_chat_completion_negotiated(client, retry_req, provider)
                        msg = latest_probe_response.choices[0].message if latest_probe_response.choices else None
                        hidden_reasoning_observed = hidden_reasoning_observed or _has_hidden_reasoning(msg)
                        if preview := _visible_model_text(msg.content if msg is not None else None):
                            break
                    diagnostics.append("Compact chat probe returned no visible text, so Trainer retried with a visible-text probe.")
                    vis_req = service._apply_request_defaults(
                        {"model": chosen_model or provider.model, "messages": [{"role": "user", "content": visible_probe}], "temperature": 0, "max_tokens": probe_retry_max_tokens},
                        provider,
                    )
                    latest_probe_response = service._create_chat_completion_negotiated(client, vis_req, provider)
                    v_msg = latest_probe_response.choices[0].message if latest_probe_response.choices else None
                    hidden_reasoning_observed = hidden_reasoning_observed or _has_hidden_reasoning(v_msg)
                    if preview := _visible_model_text(v_msg.content if v_msg is not None else None):
                        break
                    diagnostics.append("Visible-text probe also returned no usable text.")
                if not preview:
                    reasoning_budget_exhausted = _reasoning_budget_exhausted(
                        latest_probe_response, max_tokens=max(probe_max_tokens, probe_retry_max_tokens),
                    )
                    if hidden_reasoning_observed:
                        diagnostics.append("Chat probe returned hidden reasoning without visible text.")
                    if reasoning_budget_exhausted and hidden_reasoning_observed:
                        diagnostics.append("Probe usage reported the entire output budget consumed, so hidden reasoning exhausted it.")
                        detail = service._detail_from_category("reasoning_budget_exhausted", provider=provider, response_language=response_language)
                    else:
                        detail = f"Provider reachable, but the chat probe returned no usable visible reply for model {chosen_model or provider.model}."
                    return ProviderTestResponse(
                        ok=False,
                        detail=detail,
                        error_category=_unusable_visible_reply_category(
                            hidden_reasoning_observed=hidden_reasoning_observed,
                            reasoning_budget_exhausted=reasoning_budget_exhausted,
                        ),
                        retryable=True,
                        status_code=200,
                        diagnostics=diagnostics,
                        provider_reachable=True,
                        model_supported=True,
                        probeUsage=_probe_usage_payload(latest_probe_response),
                    )
            if hidden_reasoning_observed:
                service._note_hidden_reasoning(provider)
            diagnostics.append(f"Probe response preview: {preview}")
            return ProviderTestResponse(
                ok=True,
                detail=f"Provider reachable. Chat probe succeeded with model {chosen_model or provider.model}. Response: {preview}",
                diagnostics=diagnostics,
                provider_reachable=True,
                model_supported=True,
                probeUsage=_probe_usage_payload(latest_probe_response),
            )
        except Exception as chat_exc:
            logger.debug("Suppressed exception in connectivity_and_probes: %s", chat_exc)
            category, retryable, status_code, provider_reachable, model_supported = service._classify_error(chat_exc)
            if category in {"model_unsupported", "model_not_found"}:
                return ProviderTestResponse(
                    ok=False,
                    detail=service._detail_from_category(category, provider=provider, error=chat_exc),
                    error_category=category,
                    retryable=retryable,
                    status_code=status_code,
                    diagnostics=[f"Tried model candidates: {', '.join(service._model_candidates(provider.model))}", redact_provider_error(chat_exc, api_key=api_key)],
                    provider_reachable=provider_reachable,
                    model_supported=model_supported,
                )
            models_result = service.list_models(provider, api_key)
            if models_result.ok:
                listing_detail = f"Provider reachable and listed {len(models_result.available_models)} models, but the chat probe did not verify a usable reply for model {provider.model}."
                if models_result.resolved_model:
                    listing_detail += f" The configured model resolves to {models_result.resolved_model}."
                detail = listing_detail if category == "unknown" else service._detail_from_category(category, provider=provider, error=chat_exc)
                diag = ["Chat probe failed; model listing does not prove the selected model is usable.", listing_detail, redact_provider_error(chat_exc, api_key=api_key), *models_result.diagnostics]
            else:
                detail = service._detail_from_category(category, provider=provider, error=chat_exc)
                diag = ["Chat probe failed.", redact_provider_error(chat_exc, api_key=api_key), *models_result.diagnostics]
            return ProviderTestResponse(
                ok=False,
                detail=detail,
                error_category="model_not_tested" if models_result.ok and category == "unknown" else category,
                retryable=retryable,
                status_code=status_code,
                diagnostics=diag,
                provider_reachable=models_result.ok or provider_reachable,
                model_supported=model_supported,
            )
    except Exception as exc:  # pragma: no cover
        logger.debug("Suppressed exception in connectivity_and_probes: %s", exc)
        return _error_test_response(
            service, provider, api_key, exc,
            ["Provider test failed before any successful probe completed."],
        )
