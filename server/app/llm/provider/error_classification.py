"""Provider error classification helpers (Mixin-free)."""

from __future__ import annotations

import json
import os
import re
import socket
from collections.abc import Iterator

import httpx

from ...core.models import ProviderConfig
from ..coaching_recovery import _localized_text
from .errors import ProviderRuntimeResponseError, provider_error_quota_exhausted
from .failure_copy import provider_quota_reply
from .redaction import redact_provider_error

_PROXY_ENV_KEYS = ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy")
_PROTOCOL_MARKERS = ("/v1/responses", "/v1/messages", ":generatecontent", "generatecontent")
_CATEGORY_TEMPLATES: dict[str, str] = {
    "protocol_mismatch": "Provider returned a response for a different protocol than the configured endpoint.",
    "reasoning_leak": "Provider returned hidden reasoning without a visible coaching reply.",
    "truncated_or_empty": "Provider response ended before Trainer received a complete visible coaching reply.",
    "empty_response": "Provider returned no visible coaching reply.",
    "provider_error": "Provider request failed.",
    "invalid_key_or_permission": "Provider rejected the API key or permissions. Check the key, workspace/project access, and model entitlement.",
    "rate_limit": "Provider rate limited the request. Wait a moment and retry.",
    "malformed_response": "Provider responded with an unexpected or malformed payload.",
}
_PROXY_CATEGORIES: dict[str, str] = {
    "timeout": "Provider request timed out before the endpoint replied.",
    "network": "Trainer could not reach the provider endpoint. Check the base URL and network path.",
    "upstream_unavailable": "Provider endpoint returned an upstream error.",
}


def detect_ambient_proxy_env_keys() -> list[str]:
    """Return active proxy env variable names without reading or exposing values."""
    seen: list[str] = []
    for key in _PROXY_ENV_KEYS:
        if str(os.environ.get(key) or "").strip() and (upper := key.upper()) not in seen:
            seen.append(upper)
    return seen


def ambient_proxy_conflict_hint(
    *,
    provider: ProviderConfig | None,
    response_language: str | None = None,
    bypass_enabled: bool = False,
) -> str | None:
    if bypass_enabled or bool(getattr(provider, "ignore_system_proxy", False)):
        return None
    active_keys = detect_ambient_proxy_env_keys()
    if not active_keys:
        return None
    names = " / ".join(active_keys)
    return _localized_text(
        (
            f"Detected active system proxy environment variable ({names}), which may be "
            "intercepting requests. Enable 'Ignore system proxy (Direct connection)' in "
            "Settings -> Connection and retry."
        ),
        (
            f"检测到当前环境启用了系统代理变量（{names}），请求可能被本机代理拦截。"
            "请在「设置 → 模型连接」中开启「忽略系统代理（直连）」后重试。"
        ),
        response_language,
    )


def _iter_exception_chain(error: BaseException, *, max_depth: int = 6) -> Iterator[BaseException]:
    seen: set[int] = set()
    current: BaseException | None = error
    for _ in range(max_depth):
        if current is None or id(current) in seen:
            break
        seen.add(id(current))
        yield current
        current = current.__cause__ or current.__context__


def is_model_not_supported_error(error: Exception | str) -> bool:
    lowered = str(error).lower()
    return (
        "not supported model" in lowered
        or ("model" in lowered and "param incorrect" in lowered)
        or "unsupported model" in lowered
    )


def is_model_not_found_error(error: Exception | str) -> bool:
    lowered = str(error).lower()
    return (
        "model_not_found" in lowered
        or "no available channel for model" in lowered
        or ("does not exist" in lowered and "model" in lowered)
    )


def looks_like_protocol_mismatch_error(error: Exception | str) -> bool:
    lowered = str(error).lower()
    return any(p in lowered for p in ("invalid url", "invalid_request_error", "not found")) and any(
        m in lowered for m in _PROTOCOL_MARKERS
    )


def extract_status_code(error: Exception) -> int | None:
    for candidate in (getattr(error, "status_code", None), getattr(getattr(error, "response", None), "status_code", None)):
        if isinstance(candidate, int):
            return candidate
    if match := re.search(r"(?:HTTP|status|error code:)\s*(?:status\s*)?(\d{3})", str(error), re.IGNORECASE):
        return int(match.group(1))
    return None


def classify_provider_error(error: Exception) -> tuple[str, bool, int | None, bool, bool | None]:
    runtime_category = getattr(error, "provider_error_category", None)
    if isinstance(runtime_category, str) and runtime_category:
        status_code = getattr(error, "status_code", None)
        return (
            runtime_category,
            bool(getattr(error, "provider_retryable", False)),
            status_code if isinstance(status_code, int) else None,
            bool(getattr(error, "provider_reachable", True)),
            getattr(error, "model_supported", True),
        )
    lowered = str(error).strip().lower()
    status_code = extract_status_code(error)

    if status_code == 402 or provider_error_quota_exhausted(error):
        return ("quota_exhausted", False, status_code, True, None)
    if is_model_not_found_error(error):
        return ("model_not_found", False, status_code or 503, True, False)
    if is_model_not_supported_error(error):
        return ("model_unsupported", False, status_code or 400, True, False)
    if status_code in {401, 403} or any(
        m in lowered
        for m in ("invalid api key", "incorrect api key", "permission denied", "forbidden", "invalid token", "not authorized")
    ):
        return ("invalid_key_or_permission", False, status_code or 401, True, None)
    if status_code in {400, 404, 405, 415, 422} and looks_like_protocol_mismatch_error(error):
        return ("malformed_response", False, status_code, True, None)
    if status_code == 429 or "rate limit" in lowered or "too many requests" in lowered:
        return ("rate_limit", True, status_code or 429, True, None)
    chain = list(_iter_exception_chain(error))
    chain_lowered = " | ".join(str(item).strip().lower() for item in chain if str(item).strip())
    chain_names = {type(item).__name__ for item in chain}
    if (
        any(isinstance(item, (TimeoutError, socket.timeout, httpx.TimeoutException)) for item in chain)
        or "APITimeoutError" in chain_names
        or "timeout" in chain_lowered
        or "timed out" in chain_lowered
    ):
        return ("timeout", True, status_code, False, None)
    if (
        any(isinstance(item, (OSError, httpx.TransportError)) for item in chain)
        or "APIConnectionError" in chain_names
        or any(
            m in chain_lowered
            for m in (
                "connection refused", "connection error", "connection reset", "server disconnected",
                "all connection attempts failed", "name or service not known", "temporary failure in name resolution",
            )
        )
    ):
        return ("network", True, status_code, False, None)
    if (
        any(isinstance(item, json.JSONDecodeError) for item in chain)
        or "JSONDecodeError" in chain_names
        or any(m in lowered for m in ("malformed", "invalid json", "unexpected response"))
    ):
        return ("malformed_response", False, status_code, True, None)
    if status_code and 500 <= status_code <= 599:
        # 5xx proves the endpoint answered even though its own upstream failed.
        return ("upstream_unavailable", True, status_code, True, None)
    if status_code and 400 <= status_code <= 499:
        return ("unknown", False, status_code, True, None)
    return ("unknown", False, status_code, False, None)


def error_detail_from_category(
    category: str,
    *,
    provider: ProviderConfig,
    error: Exception | None = None,
    response_language: str | None = None,
    api_key: str | None = None,
    bypass_system_proxy: bool = False,
) -> str:
    if category == "quota_exhausted":
        return provider_quota_reply(response_language)
    error_message = (
        error.safe_detail
        if isinstance(error, ProviderRuntimeResponseError)
        else (redact_provider_error(error, api_key=api_key) if error else "")
    )
    if category == "reasoning_budget_exhausted":
        return (
            _localized_text(
                (
                    "Provider is reachable, but the model spent its entire output budget on hidden "
                    "reasoning and returned no visible coaching reply. Retry the request, or choose "
                    "a non-reasoning model for short probes and health checks. "
                ),
                (
                    "provider 已连通，但模型把全部输出额度都花在了隐藏思考上，没有返回可见的教练回复。"
                    "请重试该请求，或为短探测与健康检查改用非思考（non-reasoning）模型。 "
                ),
                response_language,
            )
            + error_message
        ).strip()
    if category in _CATEGORY_TEMPLATES:
        return f"{_CATEGORY_TEMPLATES[category]} {error_message}".strip()
    if category in _PROXY_CATEGORIES:
        base = f"{_PROXY_CATEGORIES[category]} {error_message}".strip()
        proxy_hint = ambient_proxy_conflict_hint(
            provider=provider,
            response_language=response_language,
            bypass_enabled=bypass_system_proxy,
        )
        return f"{base} {proxy_hint}".strip() if proxy_hint else base
    if category == "model_unsupported":
        return f"Provider reached, but the chat model '{provider.model}' is not accepted by the endpoint. {error_message}".strip()
    if category == "model_not_found":
        return f"Provider reached, but there is currently no available gateway channel for chat model '{provider.model}'. {error_message}".strip()
    return f"Provider test failed: {error_message}".strip()

