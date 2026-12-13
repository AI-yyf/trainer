"""Unit tests for the platform provider-lane client primitives."""

from __future__ import annotations

import hashlib
from pathlib import Path

import httpx
import pytest
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIResponsesModel
from pydantic_ai.providers.openai import OpenAIProvider

from app.platform import llm_client
from app.platform.llm_client import (
    UnsupportedProviderProtocol,
    build_provider_model,
    count_text_tokens,
    estimate_text_tokens,
    is_openai_protocol,
    is_retryable_transport_error,
    run_with_retry,
)

_GATEWAY = "https://gateway.invalid/v1"


def _status_error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("POST", f"{_GATEWAY}/chat/completions")
    return httpx.HTTPStatusError(
        f"status {status}",
        request=request,
        response=httpx.Response(status, request=request),
    )


class _StatusAttributeError(Exception):
    """A provider SDK error that exposes ``status_code`` without an httpx response."""

    def __init__(self, status_code: int) -> None:
        super().__init__(f"status {status_code}")
        self.status_code = status_code


class _FakeEncoding:
    def __init__(self) -> None:
        self.encoded: list[str] = []

    def encode(self, text: str, *, disallowed_special: object = ()) -> list[int]:
        self.encoded.append(text)
        return [0] * len(text.split())


def _write_cached_blob(cache_dir: Path, encoding_name: str) -> Path:
    url = llm_client.ENCODING_BLOB_URLS[encoding_name]
    blob = cache_dir / hashlib.sha1(url.encode()).hexdigest()
    blob.write_bytes(b"cached")
    return blob


def test_is_openai_protocol_covers_only_the_openai_family() -> None:
    assert is_openai_protocol("openai_chat_completions")
    assert is_openai_protocol("openai_chat_completions_compatible")
    assert is_openai_protocol("openai_responses")
    assert not is_openai_protocol("anthropic_messages")
    assert not is_openai_protocol("gemini_generate_content")
    assert not is_openai_protocol(None)


def test_build_provider_model_selects_the_configured_lane() -> None:
    chat = build_provider_model(
        protocol="openai_chat_completions_compatible",
        model="gpt-4.1-mini",
        base_url=_GATEWAY,
        api_key="sk-test",
    )
    assert isinstance(chat, OpenAIChatModel)
    assert chat.model_name == "gpt-4.1-mini"

    responses = build_provider_model(
        protocol="openai_responses",
        model="gpt-4.1-mini",
        api_key="sk-test",
    )
    assert isinstance(responses, OpenAIResponsesModel)


def test_build_provider_model_wires_base_url_and_credential() -> None:
    model = build_provider_model(
        protocol="openai_chat_completions",
        model="gpt-4.1-mini",
        base_url=_GATEWAY,
        api_key="sk-test",
    )
    provider = model.provider
    assert isinstance(provider, OpenAIProvider)
    assert provider.base_url.startswith(_GATEWAY)
    assert provider.client.api_key == "sk-test"


@pytest.mark.parametrize(
    "protocol",
    ["anthropic_messages", "gemini_generate_content", "unknown_protocol"],
)
def test_build_provider_model_refuses_lanes_without_a_provider_sdk(protocol: str) -> None:
    with pytest.raises(UnsupportedProviderProtocol):
        build_provider_model(protocol=protocol, model="any-model", api_key="sk-test")


def test_is_retryable_transport_error_classifies_transient_failures() -> None:
    assert is_retryable_transport_error(httpx.ConnectError("boom"))
    assert is_retryable_transport_error(httpx.ReadTimeout("slow"))
    assert is_retryable_transport_error(_status_error(429))
    assert is_retryable_transport_error(_status_error(503))
    assert is_retryable_transport_error(_StatusAttributeError(502))
    assert not is_retryable_transport_error(_status_error(400))
    assert not is_retryable_transport_error(_status_error(401))
    assert not is_retryable_transport_error(_StatusAttributeError(404))
    assert not is_retryable_transport_error(ValueError("fatal"))


async def test_run_with_retry_retries_transient_failures_then_succeeds() -> None:
    attempts = {"count": 0}

    async def operation() -> str:
        attempts["count"] += 1
        if attempts["count"] < 3:
            raise httpx.ConnectError("boom")
        return "ok"

    result = await run_with_retry(operation, base_seconds=0.0, max_seconds=0.0)

    assert result == "ok"
    assert attempts["count"] == 3


async def test_run_with_retry_reraises_a_non_retryable_failure_immediately() -> None:
    attempts = {"count": 0}

    async def operation() -> str:
        attempts["count"] += 1
        raise ValueError("fatal")

    with pytest.raises(ValueError):
        await run_with_retry(operation, base_seconds=0.0, max_seconds=0.0)

    assert attempts["count"] == 1


async def test_run_with_retry_stops_after_the_attempt_budget() -> None:
    attempts = {"count": 0}

    async def operation() -> str:
        attempts["count"] += 1
        raise httpx.ReadTimeout("slow")

    with pytest.raises(httpx.ReadTimeout):
        await run_with_retry(operation, attempts=2, base_seconds=0.0, max_seconds=0.0)

    assert attempts["count"] == 2


async def test_run_with_retry_awaits_a_plain_callable_that_returns_an_awaitable() -> None:
    """``tenacity`` only awaits coroutine functions; a lambda must still be awaited."""
    calls = {"count": 0}

    async def _inner() -> str:
        calls["count"] += 1
        return "ok"

    assert await run_with_retry(lambda: _inner(), base_seconds=0.0, max_seconds=0.0) == "ok"
    assert calls["count"] == 1


async def test_run_with_retry_retries_a_plain_callable_that_returns_an_awaitable() -> None:
    calls = {"count": 0}

    async def _inner() -> str:
        calls["count"] += 1
        if calls["count"] < 3:
            raise httpx.ConnectError("boom")
        return "ok"

    assert await run_with_retry(lambda: _inner(), base_seconds=0.0, max_seconds=0.0) == "ok"
    assert calls["count"] == 3


def test_build_provider_model_pins_the_legacy_chat_wire_only_when_asked() -> None:
    default = build_provider_model(
        protocol="openai_chat_completions", model="gpt-4.1-mini", api_key="sk-test"
    )
    assert default.profile.get("openai_chat_send_back_thinking_parts") != "field"

    legacy = build_provider_model(
        protocol="openai_chat_completions", model="gpt-4.1-mini", api_key="sk-test", legacy_wire=True
    )
    assert legacy.profile.get("openai_chat_supports_max_completion_tokens") is False
    assert legacy.profile.get("openai_chat_send_back_thinking_parts") == "field"
    assert legacy.profile.get("openai_chat_thinking_field") == "reasoning_content"


def test_build_provider_model_never_applies_the_chat_profile_to_the_responses_lane() -> None:
    responses = build_provider_model(
        protocol="openai_responses", model="gpt-5", api_key="sk-test", legacy_wire=True
    )
    assert responses.profile.get("openai_chat_thinking_field") != "reasoning_content"


def test_estimate_text_tokens_counts_wide_and_narrow_characters() -> None:
    assert estimate_text_tokens("") == 0
    assert estimate_text_tokens("中文") == 2
    assert estimate_text_tokens("abcd") == 1
    assert estimate_text_tokens("abcde") == 2


def test_count_text_tokens_uses_a_cached_encoding(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    encoding = _FakeEncoding()
    monkeypatch.setenv("TIKTOKEN_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(llm_client.tiktoken, "get_encoding", lambda name: encoding)
    _write_cached_blob(tmp_path, "o200k_base")

    assert count_text_tokens("one two three") == 3
    assert encoding.encoded == ["one two three"]


def test_count_text_tokens_never_fetches_an_uncached_encoding(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _explode(name: str) -> object:
        raise AssertionError("token counting must never download an encoding")

    monkeypatch.setenv("TIKTOKEN_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(llm_client.tiktoken, "get_encoding", _explode)

    assert count_text_tokens("abcd") == estimate_text_tokens("abcd")


def test_count_text_tokens_degrades_when_the_cached_blob_is_corrupt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def _fail(name: str) -> object:
        raise ValueError("corrupt cache entry")

    monkeypatch.setenv("TIKTOKEN_CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(llm_client.tiktoken, "get_encoding", _fail)
    _write_cached_blob(tmp_path, "o200k_base")

    assert count_text_tokens("中文") == 2


def test_count_text_tokens_returns_zero_for_empty_text_without_touching_encodings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def _explode(name: str) -> object:
        raise AssertionError("empty text must not resolve an encoding")

    monkeypatch.setattr(llm_client.tiktoken, "get_encoding", _explode)

    assert count_text_tokens("") == 0


def test_encoding_candidates_prefer_the_model_then_the_fallbacks() -> None:
    assert llm_client._encoding_candidates("gpt-4o")[0] == "o200k_base"
    assert llm_client._encoding_candidates(None) == llm_client.FALLBACK_ENCODINGS
    assert llm_client._encoding_candidates("totally-unknown-model") == llm_client.FALLBACK_ENCODINGS
