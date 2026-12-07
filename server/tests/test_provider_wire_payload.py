from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.models import CapabilityFlags, ProviderConfig, ProviderProtocol
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.provider_service import ProviderService


@pytest.mark.asyncio
async def test_anthropic_wire_thinking_overrides_legacy_budget() -> None:
    config = ProviderConfig(
        name="compatible-minimax",
        baseUrl="https://gateway.example/v1",
        apiKeyRef="trainer.test",
        model="MiniMax-M3",
        protocol="anthropic_messages",
        requestDefaults={
            "thinkingBudget": 2048,
            "thinking": {"type": "disabled"},
        },
    )
    service = ProviderService(config=config, api_key="test-only")
    binding = ProviderAgentBinding(provider_service=service, protocol="anthropic_messages")

    payload = binding._apply_anthropic_request_defaults({
        "model": config.model,
        "messages": [{"role": "user", "content": "hello"}],
        "max_tokens": 128,
    })

    assert payload["thinking"] == {"type": "disabled"}
    assert "budget_tokens" not in payload["thinking"]


@pytest.mark.asyncio
async def test_openai_wire_payload_keeps_defaults_for_stream_and_tools() -> None:
    config = ProviderConfig(
        name="compatible-provider",
        baseUrl="https://gateway.example/v1",
        apiKeyRef="trainer.test",
        model="model-1",
        protocol="openai_chat_completions_compatible",
        requestDefaults={
            "maxOutputTokens": 321,
            "extra_body": {"thinking": {"type": "disabled"}},
        },
    )
    service = ProviderService(config=config, api_key="test-only")
    response = MagicMock()
    response.choices = [SimpleNamespace(message=SimpleNamespace(content="visible"))]
    client = MagicMock()
    client.chat.completions.create = AsyncMock(return_value=response)
    binding = ProviderAgentBinding(provider_service=service)

    with patch.object(service, "_get_client", return_value=client):
        result = await binding.build_agent_provider().call(
            [{"role": "user", "content": "hello"}],
            [{"type": "function", "name": "probe", "parameters": {"type": "object"}}],
        )

    assert result["content"] == "visible"
    kwargs = client.chat.completions.create.call_args.kwargs
    assert kwargs["max_tokens"] == 321
    assert kwargs["extra_body"]["thinking"] == {"type": "disabled"}
    assert kwargs["tools"][0]["function"]["name"] == "probe"


def _binding_with_defaults(protocol: ProviderProtocol, defaults: dict[str, object]) -> ProviderAgentBinding:
    config = ProviderConfig(
        name=f"wire-{protocol}",
        baseUrl="https://gateway.example/v1",
        apiKeyRef="trainer.test",
        model="wire-model",
        protocol=protocol,
        requestDefaults=defaults,
    )
    return ProviderAgentBinding(
        provider_service=ProviderService(config=config, api_key="test-only"),
        protocol=protocol,
        temperature=0.2,
        max_tokens=128,
    )


def test_openai_responses_defaults_map_temperature_stop_and_reasoning() -> None:
    binding = _binding_with_defaults(
        "openai_responses",
        {
            "temperature": 0.4,
            "stopSequences": ["DONE"],
            "reasoningEffort": "high",
            "maxOutputTokens": 512,
            "serviceTier": "auto",
        },
    )
    payload = binding._apply_openai_responses_request_defaults(  # noqa: SLF001
        {"input": [], "temperature": 0.2, "max_output_tokens": 128}
    )
    assert payload["temperature"] == 0.4
    assert "stop" not in payload
    assert payload["reasoning"] == {"effort": "high", "summary": "auto"}
    assert payload["max_output_tokens"] == 512
    assert payload["service_tier"] == "auto"


def test_minimax_explicit_thinking_enabled_survives_request_defaults() -> None:
    config = ProviderConfig(
        name="MiniMax",
        baseUrl="https://api.minimaxi.com/v1",
        apiKeyRef="trainer.test",
        model="MiniMax-M2.7",
        protocol="openai_chat_completions_compatible",
        capabilities=CapabilityFlags(
            chat=True,
            tools=False,
            streaming=False,
            vision=False,
            thinking=True,
        ),
        requestDefaults={"extra_body": {"thinking": {"type": "enabled"}, "option": "keep"}},
    )
    service = ProviderService(config=config, api_key="test-only")
    payload = service._apply_request_defaults(
        {
            "model": config.model,
            "messages": [{"role": "user", "content": "hello"}],
            "extra_body": {"thinking": {"type": "enabled"}},
        },
        config,
    )
    assert payload["extra_body"]["thinking"] == {"type": "enabled"}
    assert payload["extra_body"]["option"] == "keep"
    assert "reasoning_effort" not in payload


def test_anthropic_defaults_map_native_aliases_and_explicit_thinking_wins() -> None:
    binding = _binding_with_defaults(
        "anthropic_messages",
        {
            "temperature": 0.3,
            "topP": 0.8,
            "topK": 12,
            "stopSequences": ["DONE"],
            "maxOutputTokens": 700,
            "thinkingBudget": 2048,
            "thinking": {"type": "disabled"},
        },
    )
    payload = binding._apply_anthropic_request_defaults(  # noqa: SLF001
        {"model": "wire-model", "messages": [], "max_tokens": 128}
    )
    assert payload["temperature"] == 0.3
    assert payload["top_p"] == 0.8
    assert payload["top_k"] == 12
    assert payload["stop_sequences"] == ["DONE"]
    assert payload["max_tokens"] == 700
    assert payload["thinking"] == {"type": "disabled"}


def test_provider_request_defaults_pass_through_verbatim_regardless_of_vendor_name() -> None:
    """The runtime neither invents nor strips thinking fields for any vendor.

    Whatever the profile declares in ``request_defaults`` is exactly what the
    normalizer returns — including for MiniMax-named gateways and unknown
    models.
    """
    from app.llm.provider_service import _normalized_provider_request_defaults

    minimax_named = ProviderConfig(
        name="MiniMax",
        baseUrl="http://minimax-gateway.test/v1",
        apiKeyRef="trainer.test",
        model="MiniMax-M2.7",
        protocol="openai_chat_completions_compatible",
        capabilities=CapabilityFlags(chat=True, thinking=True),
        requestDefaults={"extra_body": {"thinking": {"type": "enabled"}}},
    )
    defaults = _normalized_provider_request_defaults(minimax_named)
    assert defaults["extra_body"]["thinking"] == {"type": "enabled"}

    unknown_model = ProviderConfig(
        name="MiniMax",
        baseUrl="http://minimax-gateway.test/v1",
        apiKeyRef="trainer.test",
        model="mystery-custom-7b",
        protocol="openai_chat_completions_compatible",
        requestDefaults={"extra_body": {"thinking": {"type": "enabled"}, "keep": "yes"}},
    )
    defaults = _normalized_provider_request_defaults(unknown_model)
    assert defaults["extra_body"]["thinking"] == {"type": "enabled"}
    assert defaults["extra_body"]["keep"] == "yes"

    undeclared = ProviderConfig(
        name="MiniMax",
        baseUrl="http://minimax-gateway.test/v1",
        apiKeyRef="trainer.test",
        model="MiniMax-M2.7",
        protocol="openai_chat_completions_compatible",
    )
    assert _normalized_provider_request_defaults(undeclared) == {}


def test_anthropic_http_defaults_keep_declared_extra_body_thinking() -> None:
    config = ProviderConfig(
        name="MiniMax",
        baseUrl="http://gateway.example/v1",
        apiKeyRef="trainer.test",
        model="MiniMax-M3",
        protocol="anthropic_messages",
        requestDefaults={"extra_body": {"thinking": {"type": "disabled"}, "option": "keep"}},
    )
    binding = ProviderAgentBinding(
        provider_service=ProviderService(config=config, api_key="test-only"),
        protocol="anthropic_messages",
    )
    payload = binding._apply_anthropic_request_defaults(
        {
            "model": config.model,
            "messages": [{"role": "user", "content": "hello"}],
            "max_tokens": 64,
            "extra_body": {"thinking": {"type": "disabled"}},
        }
    )
    # The declared record is honoured on the wire; nothing invents or drops it.
    assert payload["thinking"] == {"type": "disabled"}


def test_gemini_defaults_map_snake_and_camel_aliases_into_generation_config() -> None:
    binding = _binding_with_defaults(
        "gemini_generate_content",
        {
            "temperature": 0.5,
            "top_p": 0.7,
            "top_k": 9,
            "candidate_count": 2,
            "stop_sequences": ["DONE"],
            "max_output_tokens": 600,
        },
    )
    payload = binding._apply_gemini_request_defaults(  # noqa: SLF001
        {"contents": [], "generationConfig": {"temperature": 0.2}}
    )
    assert payload["generationConfig"] == {
        "temperature": 0.5,
        "topP": 0.7,
        "topK": 9,
        "candidateCount": 2,
        "stopSequences": ["DONE"],
        "maxOutputTokens": 600,
    }
