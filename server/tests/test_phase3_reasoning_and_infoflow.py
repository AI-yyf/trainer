"""Phase 3 regressions: unified request-level reasoning_effort across protocols."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.core.models import ProviderConfig, ProviderProtocol
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.provider.text import extract_reasoning_field_text
from app.llm.provider.thinking import (
    GEMINI_INCLUDE_THOUGHTS_OMIT_REPAIR,
    OPENAI_RESPONSES_SUMMARY_OMIT_REPAIR,
    REASONING_EFFORT_BUDGET_TOKENS,
    apply_reasoning_effort_to_payload,
    normalize_reasoning_effort,
    remember_param_repairs,
    reset_learned_policies,
    response_rejects_gemini_include_thoughts,
    response_rejects_responses_reasoning_summary,
)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("off", "off"),
        ("none", "off"),
        ("disabled", "off"),
        ("false", "off"),
        ("0", "off"),
        ("low", "low"),
        ("minimal", "low"),
        ("medium", "medium"),
        ("med", "medium"),
        ("balanced", "medium"),
        ("high", "high"),
        ("max", "high"),
        ("deep", "high"),
        ("xhigh", "xhigh"),
        ("extra_high", "xhigh"),
        ("extra-high", "xhigh"),
        ("very_high", "xhigh"),
        ("ultra", "xhigh"),
        ("auto", None),
        ("default", None),
        ("", None),
        (None, None),
    ],
)
def test_normalize_reasoning_effort(raw: object, expected: str | None) -> None:
    assert normalize_reasoning_effort(raw) == expected


def test_apply_reasoning_effort_maps_all_four_protocols() -> None:
    assert REASONING_EFFORT_BUDGET_TOKENS == {
        "off": 0,
        "low": 2048,
        "medium": 8192,
        "high": 24576,
        "xhigh": 49152,
    }

    # OpenAI Chat Completions
    chat_high = apply_reasoning_effort_to_payload({"model": "o3-mini"}, "high", "openai_chat_completions")
    assert chat_high["reasoning_effort"] == "high"
    chat_xhigh = apply_reasoning_effort_to_payload({"model": "o3-mini"}, "xhigh", "openai_chat_completions")
    assert chat_xhigh["reasoning_effort"] == "xhigh"
    chat_compat_xhigh = apply_reasoning_effort_to_payload(
        {"model": "deepseek-reasoner"}, "ultra", "openai_chat_completions_compatible"
    )
    assert chat_compat_xhigh["reasoning_effort"] == "xhigh"
    chat_off = apply_reasoning_effort_to_payload({"model": "o3-mini", "reasoning_effort": "high"}, "off", "openai_chat_completions")
    assert "reasoning_effort" not in chat_off

    # OpenAI Responses
    resp_med = apply_reasoning_effort_to_payload({"model": "o3-mini"}, "medium", "openai_responses")
    assert resp_med["reasoning"] == {"effort": "medium", "summary": "auto"}
    resp_xhigh = apply_reasoning_effort_to_payload({"model": "o3-mini"}, "xhigh", "openai_responses")
    assert resp_xhigh["reasoning"] == {"effort": "xhigh", "summary": "auto"}
    resp_off = apply_reasoning_effort_to_payload({"model": "o3-mini", "reasoning": {"effort": "high"}}, "off", "openai_responses")
    assert "reasoning" not in resp_off

    # Anthropic Messages
    anth_low = apply_reasoning_effort_to_payload({"model": "claude-sonnet-4-5"}, "low", "anthropic_messages")
    assert anth_low["thinking"] == {"type": "enabled", "budget_tokens": REASONING_EFFORT_BUDGET_TOKENS["low"]}
    anth_xhigh = apply_reasoning_effort_to_payload({"model": "claude-sonnet-4-5"}, "xhigh", "anthropic_messages")
    assert anth_xhigh["thinking"] == {"type": "enabled", "budget_tokens": 49152}
    anth_off = apply_reasoning_effort_to_payload({"model": "claude-sonnet-4-5"}, "off", "anthropic_messages")
    assert anth_off["thinking"] == {"type": "disabled"}

    # Gemini GenerateContent
    gem_high = apply_reasoning_effort_to_payload({"generationConfig": {"maxOutputTokens": 32768}}, "high", "gemini_generate_content")
    assert gem_high["generationConfig"]["thinkingConfig"]["thinkingBudget"] == REASONING_EFFORT_BUDGET_TOKENS["high"]
    assert gem_high["generationConfig"]["thinkingConfig"]["includeThoughts"] is True
    gem_xhigh = apply_reasoning_effort_to_payload({"generationConfig": {"maxOutputTokens": 65536}}, "xhigh", "gemini_generate_content")
    assert gem_xhigh["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 49152
    assert gem_xhigh["generationConfig"]["thinkingConfig"]["includeThoughts"] is True
    gem_off = apply_reasoning_effort_to_payload({"generationConfig": {"maxOutputTokens": 4096}}, "off", "gemini_generate_content")
    assert gem_off["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 0
    assert "includeThoughts" not in gem_off["generationConfig"]["thinkingConfig"]


def test_agent_binding_applies_reasoning_effort_to_anthropic_and_gemini_and_responses() -> None:
    def _binding(
        protocol: ProviderProtocol,
        effort: str,
        *,
        max_output_cap: int | None = None,
    ) -> ProviderAgentBinding:
        config = ProviderConfig(
            name="phase3-effort",
            baseUrl="https://api.example.com/v1",
            apiKeyRef="trainer.phase3",
            model="demo-model",
            protocol=protocol,
            requestDefaults={"reasoning_effort": effort},
        )
        fake_service = SimpleNamespace(_config=config, _api_key="sk-test")
        if max_output_cap is not None:
            fake_service._configured_token_limits = lambda _cfg: (200_000, max_output_cap)
        return ProviderAgentBinding(provider_service=fake_service)

    anth_payload = _binding("anthropic_messages", "medium")._apply_anthropic_request_defaults(
        {"model": "claude-sonnet-4-5", "max_tokens": 16384}
    )
    assert anth_payload["thinking"] == {"type": "enabled", "budget_tokens": 8192}

    anth_xhigh_payload = _binding("anthropic_messages", "xhigh")._apply_anthropic_request_defaults(
        {"model": "claude-sonnet-4-5", "max_tokens": 65536}
    )
    assert anth_xhigh_payload["thinking"] == {"type": "enabled", "budget_tokens": 49152}

    # Clamping: when configured output cap is below 49152, xhigh budget is clamped below cap
    anth_clamped = _binding(
        "anthropic_messages",
        "xhigh",
        max_output_cap=32768,
    )._apply_anthropic_request_defaults({"model": "claude-sonnet-4-5", "max_tokens": 32768})
    assert anth_clamped["thinking"]["type"] == "enabled"
    assert 1024 <= anth_clamped["thinking"]["budget_tokens"] < 32768
    assert anth_clamped["max_tokens"] > anth_clamped["thinking"]["budget_tokens"]

    anth_off_payload = _binding("anthropic_messages", "off")._apply_anthropic_request_defaults(
        {"model": "claude-sonnet-4-5", "max_tokens": 4096}
    )
    assert anth_off_payload["thinking"] == {"type": "disabled"}

    gem_payload = _binding("gemini_generate_content", "low")._apply_gemini_request_defaults(
        {"generationConfig": {"maxOutputTokens": 8192}}
    )
    assert gem_payload["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 2048

    gem_xhigh_payload = _binding("gemini_generate_content", "xhigh")._apply_gemini_request_defaults(
        {"generationConfig": {"maxOutputTokens": 65536}}
    )
    assert gem_xhigh_payload["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 49152

    # Clamping: Gemini thinkingBudget stays strictly below maxOutputTokens
    gem_clamped = _binding("gemini_generate_content", "xhigh")._apply_gemini_request_defaults(
        {"generationConfig": {"maxOutputTokens": 16384}}
    )
    assert 0 < gem_clamped["generationConfig"]["thinkingConfig"]["thinkingBudget"] < 16384

    resp_payload = _binding("openai_responses", "high")._apply_openai_responses_request_defaults(
        {"model": "o3-mini"}
    )
    assert resp_payload["reasoning"] == {"effort": "high", "summary": "auto"}

    resp_xhigh_payload = _binding("openai_responses", "xhigh")._apply_openai_responses_request_defaults(
        {"model": "o3-mini"}
    )
    assert resp_xhigh_payload["reasoning"] == {"effort": "high", "summary": "auto"}

    resp_gpt52_xhigh = _binding("openai_responses", "xhigh")._apply_openai_responses_request_defaults(
        {"model": "gpt-5.2"}
    )
    assert resp_gpt52_xhigh["reasoning"] == {"effort": "xhigh", "summary": "auto"}

    chat_xhigh_payload = _binding("openai_chat_completions", "xhigh")._apply_effort(
        {"model": "o3-mini"},
        {"reasoning_effort": "xhigh"},
        "openai_chat_completions",
    )
    assert chat_xhigh_payload["reasoning_effort"] == "xhigh"


def test_extract_reasoning_field_text_supports_structured_details_and_model_extra() -> None:
    assert extract_reasoning_field_text({"reasoning_content": "alpha"}) == "alpha"
    assert (
        extract_reasoning_field_text(
            {
                "reasoning_details": [
                    {"type": "reasoning.text", "text": "part 1 "},
                    {"type": "reasoning.summary", "summary": "part 2"},
                ]
            }
        )
        == "part 1 part 2"
    )
    assert extract_reasoning_field_text({"thought": True, "reasoning": {"text": "nested"}}) == "nested"
    pydantic_like = SimpleNamespace(model_extra={"reasoning_content": "from extra"})
    assert extract_reasoning_field_text(pydantic_like) == "from extra"


def test_responses_summary_and_gemini_include_thoughts_learned_repairs() -> None:
    reset_learned_policies()
    try:
        assert response_rejects_responses_reasoning_summary(
            RuntimeError("400 Unsupported parameter: reasoning.summary is not allowed")
        )
        assert response_rejects_gemini_include_thoughts(
            400, '{"error": {"message": "Unknown name includeThoughts in thinkingConfig"}}'
        )
        resp_cfg = ProviderConfig(
            name="resp-repair",
            baseUrl="https://relay.example.com/v1",
            apiKeyRef="trainer.phase3.resp",
            model="o3-mini",
            protocol="openai_responses",
            requestDefaults={"reasoning_effort": "high"},
        )
        remember_param_repairs(resp_cfg, (OPENAI_RESPONSES_SUMMARY_OMIT_REPAIR,))
        resp_binding = ProviderAgentBinding(
            provider_service=SimpleNamespace(_config=resp_cfg, _api_key="sk-test")
        )
        repaired_resp = resp_binding._apply_openai_responses_request_defaults({"model": "o3-mini"})
        assert repaired_resp["reasoning"] == {"effort": "high"}

        gem_cfg = ProviderConfig(
            name="gem-repair",
            baseUrl="https://generativelanguage.googleapis.com/v1beta",
            apiKeyRef="trainer.phase3.gem",
            model="gemini-2.5-pro",
            protocol="gemini_generate_content",
            requestDefaults={"reasoning_effort": "high"},
        )
        remember_param_repairs(gem_cfg, (GEMINI_INCLUDE_THOUGHTS_OMIT_REPAIR,))
        gem_binding = ProviderAgentBinding(
            provider_service=SimpleNamespace(_config=gem_cfg, _api_key="sk-test")
        )
        repaired_gem = gem_binding._apply_gemini_request_defaults(
            {"generationConfig": {"maxOutputTokens": 32768}}
        )
        assert repaired_gem["generationConfig"]["thinkingConfig"]["thinkingBudget"] == 24576
        assert "includeThoughts" not in repaired_gem["generationConfig"]["thinkingConfig"]
    finally:
        reset_learned_policies()
