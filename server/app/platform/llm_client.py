"""Provider-lane client primitives: ``pydantic-ai`` models, ``tenacity`` retries, ``tiktoken`` counting.

``platform/`` is infrastructure only. This module builds the ``pydantic-ai`` model
for a configured protocol lane, retries transient transport failures with a
bounded exponential backoff, and counts tokens. It never decides pedagogy, never
reads learner state and never issues a request on its own: the caller owns the
HTTP client, the payload and the cancellation scope.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import tempfile
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any, TypeVar, cast

import httpx
import tiktoken
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel
from pydantic_ai.providers.openai import OpenAIProvider
from tenacity import AsyncRetrying, retry_if_exception, stop_after_attempt, wait_exponential

T = TypeVar("T")

OPENAI_CHAT_PROTOCOLS: frozenset[str] = frozenset(
    {"openai_chat_completions", "openai_chat_completions_compatible"}
)
OPENAI_RESPONSES_PROTOCOLS: frozenset[str] = frozenset({"openai_responses"})

DEFAULT_RETRY_ATTEMPTS = 3
DEFAULT_RETRY_BASE_SECONDS = 0.5
DEFAULT_RETRY_MAX_SECONDS = 8.0
RETRYABLE_STATUS_CODES: frozenset[int] = frozenset({408, 409, 425, 429, 500, 502, 503, 504})

# tiktoken downloads its BPE blob on first use. A packaged sidecar must never
# reach the network just to count tokens, so an encoding is used only when its
# blob already sits in the local cache; otherwise the deterministic estimator
# answers and the caller sees the same number on every machine.
ENCODING_BLOB_URLS: dict[str, str] = {
    "o200k_base": "https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken",
    "cl100k_base": "https://openaipublic.blob.core.windows.net/encodings/cl100k_base.tiktoken",
}
FALLBACK_ENCODINGS: tuple[str, ...] = ("o200k_base", "cl100k_base")

# Wide scripts cost roughly one token per character; everything else about four.
_WIDE_RANGES: tuple[tuple[int, int], ...] = (
    (0x1100, 0x11FF),  # Hangul Jamo
    (0x2E80, 0x303F),  # CJK radicals, Kangxi radicals, CJK symbols
    (0x3040, 0x30FF),  # Kana
    (0x3130, 0x318F),  # Hangul compatibility Jamo
    (0x3400, 0x4DBF),  # CJK unified ideographs extension A
    (0x4E00, 0x9FFF),  # CJK unified ideographs
    (0xA000, 0xA4CF),  # Yi syllables and radicals
    (0xAC00, 0xD7AF),  # Hangul syllables
    (0xF900, 0xFAFF),  # CJK compatibility ideographs
    (0xFF00, 0xFFEF),  # Halfwidth and fullwidth forms
)


class UnsupportedProviderProtocol(ValueError):
    """Raised when no ``pydantic-ai`` model can serve the configured protocol."""


def is_openai_protocol(protocol: str | None) -> bool:
    """True when the lane is served by an OpenAI-family ``pydantic-ai`` model."""
    return protocol in OPENAI_CHAT_PROTOCOLS or protocol in OPENAI_RESPONSES_PROTOCOLS


def build_provider_model(
    *,
    protocol: str,
    model: str,
    base_url: str | None = None,
    api_key: str | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> OpenAIChatModel | OpenAIResponsesModel:
    """Return the ``pydantic-ai`` model that serves one OpenAI-family protocol lane.

    Native lanes (``anthropic_messages``, ``gemini_generate_content``) raise
    ``UnsupportedProviderProtocol`` until their provider SDK is declared, so a
    half-migrated lane fails loudly instead of silently losing its protocol.
    """
    provider = _openai_provider(base_url, api_key, http_client)
    if protocol in OPENAI_RESPONSES_PROTOCOLS:
        return OpenAIResponsesModel(model, provider=provider)
    if protocol in OPENAI_CHAT_PROTOCOLS:
        return OpenAIChatModel(model, provider=provider)
    raise UnsupportedProviderProtocol(f"no pydantic-ai model serves protocol {protocol!r}")


def _openai_provider(
    base_url: str | None,
    api_key: str | None,
    http_client: httpx.AsyncClient | None,
) -> OpenAIProvider:
    return OpenAIProvider(
        base_url=base_url or None,
        api_key=api_key or None,
        http_client=http_client,
    )


def is_retryable_transport_error(error: BaseException) -> bool:
    """True for transient transport or server-side failures worth one more attempt."""
    if isinstance(error, httpx.HTTPStatusError):
        return error.response.status_code in RETRYABLE_STATUS_CODES
    if isinstance(error, httpx.TransportError):
        return True
    status = getattr(error, "status_code", None)
    return isinstance(status, int) and status in RETRYABLE_STATUS_CODES


async def run_with_retry(
    operation: Callable[[], Awaitable[T]],
    *,
    attempts: int = DEFAULT_RETRY_ATTEMPTS,
    base_seconds: float = DEFAULT_RETRY_BASE_SECONDS,
    max_seconds: float = DEFAULT_RETRY_MAX_SECONDS,
    retryable: Callable[[BaseException], bool] = is_retryable_transport_error,
) -> T:
    """Await ``operation`` with a bounded exponential backoff on transient failures.

    The last failure is re-raised unchanged (``reraise``), so callers keep their
    existing error classification instead of seeing a wrapper type.
    """
    retrying = AsyncRetrying(
        retry=retry_if_exception(retryable),
        stop=stop_after_attempt(max(1, attempts)),
        wait=wait_exponential(multiplier=base_seconds, max=max_seconds),
        reraise=True,
    )
    return cast(T, await retrying(_await_operation, operation))


async def _await_operation(operation: Callable[[], Awaitable[T]]) -> T:
    """Await whatever the operation returns.

    ``tenacity`` only awaits a coroutine *function*; a plain callable that
    returns an awaitable (a lambda wrapping an async call) would otherwise be
    handed back un-awaited.
    """
    return await operation()


def count_text_tokens(text: str, *, model: str | None = None) -> int:
    """Count tokens with tiktoken when its blob is cached, else estimate offline."""
    if not text:
        return 0
    for name in _encoding_candidates(model):
        encoding = _cached_encoding(name)
        if encoding is not None:
            return len(encoding.encode(text, disallowed_special=()))
    return estimate_text_tokens(text)


def text_token_units(text: str) -> int:
    """Quarter-token units: 4 for wide (CJK/Kana/Hangul) characters, 1 otherwise."""
    if not text:
        return 0
    return sum(4 if _is_wide(character) else 1 for character in text)


def estimate_text_tokens(text: str) -> int:
    """Deterministic offline estimate: one token per wide character, four narrow ones."""
    if not text:
        return 0
    wide = sum(1 for character in text if _is_wide(character))
    return wide + math.ceil((len(text) - wide) / 4)


IMAGE_TOKEN_ESTIMATE = 1200
_DATA_URL_IMAGE_RE = re.compile(r"data:image/[^;\"'\s,]+;base64,[A-Za-z0-9+/=_-]+", re.IGNORECASE)
_IMAGE_CHANNEL_KEYS: frozenset[str] = frozenset({"_tool_images", "_llm_images"})


def count_image_attachments(attachments: list[Any] | None) -> int:
    """Count image-bearing attachments without inspecting or inflating base64 bytes."""
    if not attachments:
        return 0
    count = 0
    for item in attachments:
        if isinstance(item, dict):
            kind = str(item.get("kind") or "").strip().lower()
            mime = str(item.get("mime_type") or item.get("mimeType") or "").strip().lower()
        else:
            kind = str(getattr(item, "kind", "") or "").strip().lower()
            mime = str(getattr(item, "mime_type", "") or "").strip().lower()
        if kind == "image" or (not kind and mime.startswith("image/")):
            count += 1
    return count


def _strip_images_and_count(value: Any) -> tuple[Any, int]:
    """Strip image channels and inline base64 payloads, returning ``(sanitized, image_count)``."""
    if isinstance(value, str):
        return _DATA_URL_IMAGE_RE.sub("[image]", value), 0
    if isinstance(value, list):
        items: list[Any] = []
        total = 0
        for elem in value:
            cleaned, count = _strip_images_and_count(elem)
            items.append(cleaned)
            total += count
        return items, total
    if not isinstance(value, dict):
        return value, 0
    block_type = str(value.get("type") or "").strip().lower()
    if block_type in {"image_url", "input_image"}:
        return {"type": block_type}, 1
    if block_type == "image" and isinstance(value.get("source"), dict):
        return {"type": "image"}, 1
    cleaned_dict: dict[str, Any] = {}
    total = 0
    for key, val in value.items():
        if key in _IMAGE_CHANNEL_KEYS:
            if isinstance(val, list):
                total += sum(1 for entry in val if entry)
            elif val:
                total += 1
            continue
        if key == "inlineData" and isinstance(val, dict):
            total += 1
            cleaned_dict[key] = "[image]"
            continue
        cleaned_val, count = _strip_images_and_count(val)
        cleaned_dict[key] = cleaned_val
        total += count
    return cleaned_dict, total


def estimate_messages_tokens(messages: list[dict[str, Any]] | None) -> int:
    """Canonical offline token estimate for a chat message list (image-aware)."""
    if not messages:
        return 0
    estimated = 32
    for message in messages:
        sanitized, image_count = _strip_images_and_count(message)
        try:
            serialized = json.dumps(sanitized, ensure_ascii=False, default=str)
        except (TypeError, ValueError):
            serialized = str(sanitized)
        estimated += estimate_text_tokens(serialized) + (image_count * IMAGE_TOKEN_ESTIMATE) + 16
    return estimated


def _encoding_candidates(model: str | None) -> tuple[str, ...]:
    names: list[str] = []
    if model:
        try:
            names.append(tiktoken.encoding_name_for_model(model))
        except KeyError:
            pass
    for fallback in FALLBACK_ENCODINGS:
        if fallback not in names:
            names.append(fallback)
    return tuple(names)


def _cached_encoding(name: str) -> tiktoken.Encoding | None:
    """Return a tiktoken encoding only when its BPE blob is already cached locally."""
    url = ENCODING_BLOB_URLS.get(name)
    if url is None:
        return None
    blob = _tiktoken_cache_dir() / hashlib.sha1(url.encode()).hexdigest()
    if not blob.is_file():
        return None
    try:
        return tiktoken.get_encoding(name)
    except Exception:
        # A truncated or corrupt cache entry must degrade to the estimator, never
        # reach the network and never break token accounting.
        return None


def _tiktoken_cache_dir() -> Path:
    for variable in ("TIKTOKEN_CACHE_DIR", "DATA_GYM_CACHE_DIR"):
        configured = os.environ.get(variable)
        if configured:
            return Path(configured)
    return Path(tempfile.gettempdir()) / "data-gym-cache"


def _is_wide(character: str) -> bool:
    code = ord(character)
    return any(low <= code <= high for low, high in _WIDE_RANGES)
