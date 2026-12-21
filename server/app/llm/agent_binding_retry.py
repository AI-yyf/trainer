"""Bounded transient retry (429 / 5xx / network reset) for agentic LLM bindings."""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import aclosing
from typing import Any, TypeVar

import httpx

from .provider.errors import ProviderRuntimeResponseError

logger = logging.getLogger("trainer.llm.binding")

T = TypeVar("T")

TRANSIENT_HTTP_STATUS_CODES = frozenset({429, 502, 503, 504, 529})
_NON_RETRYABLE_QUOTA_MARKERS = (
    "usage limit reached",
    "insufficient_quota",
    "exceeded your current quota",
    "quota exceeded",
)
MAX_TRANSIENT_ATTEMPTS = 3
TRANSIENT_RETRY_BASE_DELAY_SECONDS = 0.5
TRANSIENT_RETRY_MAX_DELAY_SECONDS = 6.0


def _extract_status_code(exc: BaseException) -> int | None:
    raw = getattr(exc, "status_code", None)
    if isinstance(raw, int) and not isinstance(raw, bool):
        return raw
    resp = getattr(exc, "response", None)
    resp_code = getattr(resp, "status_code", None)
    if isinstance(resp_code, int) and not isinstance(resp_code, bool):
        return resp_code
    return None


def _is_hard_quota_exhaustion(exc: BaseException) -> bool:
    raw_parts = [str(exc)]
    body = getattr(exc, "body", None)
    if body is not None:
        raw_parts.append(str(body))
    resp = getattr(exc, "response", None)
    resp_text = getattr(resp, "text", None)
    if isinstance(resp_text, str):
        raw_parts.append(resp_text)
    lowered = " ".join(raw_parts).lower()
    return any(marker in lowered for marker in _NON_RETRYABLE_QUOTA_MARKERS)


def is_transient_provider_error(exc: BaseException) -> bool:
    """Return True only for transient rate-limit / upstream / connection failures."""
    if isinstance(exc, asyncio.CancelledError):
        return False
    if _is_hard_quota_exhaustion(exc):
        return False
    if isinstance(exc, ProviderRuntimeResponseError):
        return bool(exc.provider_retryable) and exc.provider_error_category in {
            "rate_limit",
            "upstream_unavailable",
        }
    status_code = _extract_status_code(exc)
    if status_code is not None:
        return status_code in TRANSIENT_HTTP_STATUS_CODES
    if isinstance(exc, (httpx.ConnectError, httpx.RemoteProtocolError, httpx.ReadTimeout)):
        return True
    cls_name = exc.__class__.__name__
    if cls_name in {"RateLimitError", "InternalServerError", "APIConnectionError", "APITimeoutError"}:
        return True
    return False


def parse_retry_after_seconds(exc: BaseException) -> float | None:
    """Extract numeric Retry-After seconds from an HTTP error response when present."""
    resp = getattr(exc, "response", None)
    headers = getattr(resp, "headers", None)
    if headers is None:
        return None
    raw = headers.get("retry-after") or headers.get("Retry-After")
    if raw is None:
        return None
    try:
        seconds = float(str(raw).strip())
    except ValueError:
        return None
    if seconds <= 0:
        return None
    return min(seconds, TRANSIENT_RETRY_MAX_DELAY_SECONDS)


def compute_backoff_seconds(attempt_index: int, exc: BaseException) -> float:
    retry_after = parse_retry_after_seconds(exc)
    if retry_after is not None:
        return retry_after
    return min(
        TRANSIENT_RETRY_BASE_DELAY_SECONDS * (2**attempt_index),
        TRANSIENT_RETRY_MAX_DELAY_SECONDS,
    )


async def run_with_transient_retry(
    operation: Callable[[], Awaitable[T]],
    *,
    max_attempts: int = MAX_TRANSIENT_ATTEMPTS,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> T:
    attempts = max(1, int(max_attempts))
    for attempt in range(attempts):
        try:
            return await operation()
        except Exception as exc:  # noqa: BLE001
            if attempt + 1 >= attempts or not is_transient_provider_error(exc):
                raise
            delay = compute_backoff_seconds(attempt, exc)
            logger.info(
                "provider_transient_retry",
                extra={"attempt": attempt + 1, "delay_s": round(delay, 2), "error": exc.__class__.__name__},
            )
            await sleep(delay)
    raise RuntimeError("Unreachable retry exhaustion")


def run_sync_with_transient_retry(
    operation: Callable[[], T],
    *,
    max_attempts: int = 2,
    sleep: Callable[[float], None] = time.sleep,
) -> T:
    attempts = max(1, int(max_attempts))
    for attempt in range(attempts):
        try:
            return operation()
        except Exception as exc:  # noqa: BLE001
            if attempt + 1 >= attempts or not is_transient_provider_error(exc):
                raise
            delay = compute_backoff_seconds(attempt, exc)
            logger.info(
                "provider_transient_retry_sync",
                extra={"attempt": attempt + 1, "delay_s": round(delay, 2), "error": exc.__class__.__name__},
            )
            sleep(delay)
    raise RuntimeError("Unreachable retry exhaustion")


async def stream_with_transient_retry(
    stream_factory: Callable[[], AsyncGenerator[dict[str, Any], None]],
    *,
    max_attempts: int = MAX_TRANSIENT_ATTEMPTS,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> AsyncGenerator[dict[str, Any], None]:
    """Retry transient failures only before any visible delta/final event is emitted."""
    attempts = max(1, int(max_attempts))
    for attempt in range(attempts):
        emitted_output = False
        try:
            async with aclosing(stream_factory()) as stream:
                async for event in stream:
                    if event.get("type") in {"delta", "final"}:
                        emitted_output = True
                    yield event
            return
        except Exception as exc:  # noqa: BLE001
            if emitted_output or attempt + 1 >= attempts or not is_transient_provider_error(exc):
                raise
            delay = compute_backoff_seconds(attempt, exc)
            logger.info(
                "provider_stream_transient_retry",
                extra={"attempt": attempt + 1, "delay_s": round(delay, 2), "error": exc.__class__.__name__},
            )
            await sleep(delay)


_ANTHROPIC_MONOTONIC_USAGE_KEYS = frozenset(
    {"input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"}
)


def merge_anthropic_stream_usage(target: dict[str, Any], delta_usage: dict[str, Any]) -> None:
    """Merge ``message_delta.usage`` without letting zero input/cache fields clobber ``message_start``."""
    for key, value in delta_usage.items():
        if key in _ANTHROPIC_MONOTONIC_USAGE_KEYS:
            if value is None:
                continue
            existing = target.get(key)
            if (
                isinstance(value, (int, float))
                and not isinstance(value, bool)
                and value == 0
                and isinstance(existing, (int, float))
                and not isinstance(existing, bool)
                and existing > 0
            ):
                continue
        target[key] = value
