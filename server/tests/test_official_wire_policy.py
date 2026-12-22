from __future__ import annotations

from types import SimpleNamespace

from app.llm.provider.thinking import apply_reasoning_effort_to_payload
from app.llm.provider.wire_policy import apply_official_wire_policy


def test_openai_reasoning_models_enforce_max_completion_tokens_and_strip_temp() -> None:
    out = apply_official_wire_policy(
        {
            "model": "o3",
            "max_tokens": 200000,
            "temperature": 0.4,
            "top_p": 0.9,
            "reasoning_effort": "xhigh",
        },
        protocol="openai_chat_completions_compatible",
    )
    assert "max_tokens" not in out
    assert out["max_completion_tokens"] == 100000
    assert "temperature" not in out
    assert "top_p" not in out
    assert out["reasoning_effort"] == "high"

    gpt52 = apply_official_wire_policy(
        {"model": "gpt-5.2", "max_tokens": 4096, "reasoning_effort": "xhigh"},
        protocol="openai_chat_completions_compatible",
    )
    assert gpt52["max_completion_tokens"] == 4096
    assert gpt52["reasoning_effort"] == "xhigh"

    responses_out = apply_official_wire_policy(
        {"model": "gpt-5", "max_output_tokens": 4096, "reasoning": {"effort": "xhigh"}},
        protocol="openai_responses",
    )
    assert responses_out["reasoning"]["effort"] == "high"


def test_anthropic_extended_thinking_enforces_reserve_and_strips_sampling() -> None:
    out = apply_official_wire_policy(
        {
            "model": "claude-sonnet-4-20250514",
            "max_tokens": 8192,
            "temperature": 0.5,
            "top_p": 0.8,
            "top_k": 40,
            "thinking": {"type": "enabled", "budget_tokens": 6000},
        },
        protocol="anthropic_messages",
    )
    assert out["max_tokens"] == 10096
    assert "temperature" not in out
    assert "top_p" not in out
    assert "top_k" not in out

    c35 = apply_official_wire_policy(
        {
            "model": "claude-3-5-sonnet-20241022",
            "max_tokens": 16384,
            "thinking": {"type": "enabled", "budget_tokens": 2048},
        },
        protocol="anthropic_messages",
    )
    assert "thinking" not in c35
    assert c35["max_tokens"] == 8192


def test_gemini_never_disables_mandatory_thinking_and_recommends_temp_1() -> None:
    off_payload = apply_reasoning_effort_to_payload(
        {"model": "gemini-2.5-pro", "generationConfig": {"maxOutputTokens": 4096}},
        "off",
        "gemini_generate_content",
    )
    assert off_payload["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 128

    pro = apply_official_wire_policy(
        {
            "model": "gemini-2.5-pro",
            "generationConfig": {"temperature": 0.7, "thinkingConfig": {"thinkingBudget": 0}},
        },
        protocol="gemini_generate_content",
    )
    assert pro["generationConfig"]["temperature"] == 1.0
    assert pro["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 128

    explicit = apply_official_wire_policy(
        {
            "model": "gemini-2.5-pro",
            "generationConfig": {"temperature": 0.35},
        },
        protocol="gemini_generate_content",
        explicit_defaults={"generationConfig": {"temperature": 0.35}},
    )
    assert explicit["generationConfig"]["temperature"] == 0.35


def test_deepseek_qwen_minimax_glm_kimi_policies() -> None:
    ds_chat = apply_official_wire_policy(
        {"model": "deepseek-chat", "max_tokens": 16384, "reasoning_effort": "high"},
        protocol="openai_chat_completions_compatible",
    )
    assert ds_chat["max_tokens"] == 8192
    assert "reasoning_effort" not in ds_chat
    assert ds_chat["temperature"] == 1.0

    ds_r = apply_official_wire_policy(
        {"model": "deepseek-reasoner", "max_tokens": 80000, "temperature": 0.6, "top_p": 0.9},
        protocol="openai_chat_completions_compatible",
    )
    assert ds_r["max_tokens"] == 65536
    assert "temperature" not in ds_r
    assert "top_p" not in ds_r

    qwen_think = apply_official_wire_policy(
        {
            "model": "qwen3-235b-a22b",
            "extra_body": {"enable_thinking": True},
        },
        protocol="openai_chat_completions_compatible",
        provider=SimpleNamespace(base_url="https://dashscope.aliyuncs.com/compatible-mode/v1", model="qwen3-235b-a22b"),
        streaming=False,
    )
    assert qwen_think["extra_body"]["enable_thinking"] is False

    qwen_stream = apply_official_wire_policy(
        {
            "model": "qwen3-235b-a22b",
            "extra_body": {"enable_thinking": True},
        },
        protocol="openai_chat_completions_compatible",
        streaming=True,
    )
    assert qwen_stream["temperature"] == 0.6
    assert qwen_stream["top_p"] == 0.95

    mm = apply_official_wire_policy(
        {"model": "MiniMax-M3.1-Flash", "temperature": 0, "reasoning_effort": "xhigh"},
        protocol="openai_chat_completions_compatible",
    )
    assert mm["temperature"] == 0.01
    assert "reasoning_effort" not in mm

    kimi_t = apply_official_wire_policy(
        {"model": "kimi-k2-thinking"},
        protocol="openai_chat_completions_compatible",
    )
    assert kimi_t["temperature"] == 1.0

    kimi_c = apply_official_wire_policy(
        {"model": "kimi-k2-0905-preview"},
        protocol="openai_chat_completions_compatible",
    )
    assert kimi_c["temperature"] == 0.6

    glm45 = apply_official_wire_policy(
        {"model": "glm-4.5", "reasoning_effort": "high"},
        protocol="openai_chat_completions_compatible",
    )
    assert "reasoning_effort" not in glm45
    assert glm45["temperature"] == 0.6


def test_claude_3_7_sonnet_uses_official_64k_output_maximum() -> None:
    from app.core.models import ProviderConfig
    from app.llm.agent_binding import ProviderAgentBinding
    from app.llm.provider_service import ProviderService

    provider = ProviderConfig(
        name="Anthropic",
        baseUrl="https://api.anthropic.example/v1",
        apiKeyRef="test",
        model="claude-3-7-sonnet-latest",
        protocol="anthropic_messages",
    )
    service = ProviderService(config=provider, api_key="sk-test")
    assert ProviderAgentBinding(provider_service=service, max_tokens=32_000)._max_tokens == 32_000
    assert service._desired_output_token_budget(model="claude-3-7-sonnet-latest") == 16_384


def test_chat_defaults_never_inject_generation_config_for_gemini_gateway() -> None:
    from app.core.models import ProviderConfig
    from app.llm.provider_service import ProviderService

    provider = ProviderConfig(
        name="Gateway",
        baseUrl="https://gateway.example/v1",
        apiKeyRef="test",
        model="gemini-2.5-pro",
        protocol="gemini_generate_content",
    )
    service = ProviderService(config=provider, api_key="sk-test")
    out = service._apply_request_defaults(
        {"model": "gemini-2.5-pro", "messages": [{"role": "user", "content": "hi"}]},
        provider,
    )
    assert "generationConfig" not in out
    assert out["temperature"] == 1.0


def test_agent_binding_applies_official_policy_without_request_defaults() -> None:
    from app.core.models import ProviderConfig
    from app.llm.agent_binding import ProviderAgentBinding

    config = ProviderConfig(
        name="Anthropic",
        baseUrl="https://api.anthropic.example/v1",
        apiKeyRef="test",
        model="claude-3-5-sonnet-20241022",
        protocol="anthropic_messages",
    )
    binding = ProviderAgentBinding(provider_service=SimpleNamespace(_config=config, _api_key="sk-test"))
    out = binding._apply_anthropic_request_defaults(
        {"model": "claude-3-5-sonnet-20241022", "max_tokens": 16384}
    )
    assert out["max_tokens"] == 8192
