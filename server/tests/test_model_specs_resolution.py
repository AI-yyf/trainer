from __future__ import annotations

from app.llm.provider.catalog_metadata import (
    extract_catalog_capabilities,
    extract_catalog_token_limit,
)
from app.llm.provider.context_budget import known_output_token_limit
from app.llm.provider.model_specs import (
    resolve_model_spec,
    sanitize_request_defaults_for_model,
)


def test_major_vendor_specs_and_limits() -> None:
    assert known_output_token_limit("deepseek-chat") == 8192
    assert known_output_token_limit("deepseek-reasoner") == 65536
    assert known_output_token_limit("claude-3-5-sonnet-20241022") == 8192
    assert known_output_token_limit("claude-3-7-sonnet-20250219") == 64000
    assert known_output_token_limit("claude-opus-4-20250514") == 32000
    assert known_output_token_limit("claude-opus-4-5-20251101") == 64000
    assert known_output_token_limit("gemini-2.5-pro") == 65536
    assert known_output_token_limit("o3") == 100000
    assert known_output_token_limit("gpt-4.1") == 32768
    assert known_output_token_limit("gpt-4o") == 16384
    assert known_output_token_limit("unknown-model-xyz") is None


def test_gemini_and_minimax_and_glm_constraints() -> None:
    g25p = resolve_model_spec("gemini-2.5-pro")
    assert g25p is not None and g25p.thinking.can_disable is False
    assert g25p.thinking.budget_min == 128

    g25f = resolve_model_spec("gemini-2.5-flash")
    assert g25f is not None and g25f.thinking.can_disable is True
    assert g25f.thinking.budget_min == 0

    mm = resolve_model_spec("MiniMax-M3.1-Flash")
    assert mm is not None and mm.temperature_range == (0.01, 1.0)
    sanitized = sanitize_request_defaults_for_model(
        {"temperature": 0, "reasoning_effort": "xhigh", "max_tokens": 999999},
        "MiniMax-M3.1-Flash",
    )
    assert sanitized["temperature"] == 0.01
    assert "reasoning_effort" not in sanitized
    assert sanitized["max_tokens"] == mm.max_output_tokens

    glm45 = resolve_model_spec("glm-4.5")
    assert glm45 is not None and glm45.thinking.wire == "glm_thinking_type"
    assert glm45.max_output_tokens == 98304

    o3_clean = sanitize_request_defaults_for_model(
        {"temperature": 0.4, "top_p": 0.9, "reasoning_effort": "xhigh"},
        "o3",
    )
    assert "temperature" not in o3_clean
    assert "top_p" not in o3_clean
    assert o3_clean["reasoning_effort"] == "high"

    claude_clean = sanitize_request_defaults_for_model(
        {"temperature": 0.7, "top_p": 0.9, "top_k": 40},
        "claude-sonnet-4-20250514",
        thinking_enabled=True,
    )
    assert "top_p" not in claude_clean
    assert "top_k" not in claude_clean


def test_catalog_metadata_extracts_nested_top_provider_and_capabilities() -> None:
    record = {
        "id": "openrouter/test-vision-model",
        "top_provider": {"context_length": 200000, "max_completion_tokens": 64000},
        "architecture": {"modality": "text+image->text", "input_modalities": ["text", "image"]},
        "supported_parameters": ["tools", "reasoning"],
    }
    limits = extract_catalog_token_limit(record)
    assert limits is not None
    assert limits.context_window_tokens == 200000
    assert limits.max_output_tokens == 64000
    caps = extract_catalog_capabilities(record)
    assert caps == {"vision": True, "tools": True, "thinking": True}
    assert extract_catalog_capabilities({"id": "plain-model"}) is None
