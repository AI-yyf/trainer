from __future__ import annotations

import json
from pathlib import Path

from app.llm.provider.model_specs import (
    clamp_effort_for_spec,
    normalize_model_id,
    official_capability,
    resolve_model_spec,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
TS_SPEC_PATH = REPO_ROOT / "shared" / "src" / "modelSpecs.json"
PY_SPEC_PATH = REPO_ROOT / "server" / "app" / "llm" / "provider" / "model_specs.json"

PARITY_FIXTURES = [
    ("openai/gpt-5", "gpt-5", "openai-gpt-5", True, True),
    ("deepseek-ai/DeepSeek-V3", "deepseek-v3", "deepseek-chat-v3", False, True),
    ("Qwen/Qwen3-235B-A22B", "qwen3-235b-a22b", "qwen3-hybrid", False, True),
    ("accounts/fireworks/models/llama-v3p3-70b-instruct", "llama-v3p3-70b-instruct", "llama-3-3", False, True),
    ("us.anthropic.claude-sonnet-4-20250514-v1:0", "claude-sonnet-4-20250514", "anthropic-claude-sonnet-4-plus", True, True),
    ("anthropic/claude-3.7-sonnet:thinking", "claude-3.7-sonnet", "anthropic-claude-3-7", True, True),
    ("MiniMax-M3.1-Flash", "minimax-m3.1-flash", "minimax-m-series", False, True),
    ("hy4-flash", "hy4-flash", "hunyuan-general", False, True),
    ("glm-4.5", "glm-4.5", "glm-4-5", False, True),
    ("kimi-k2-0905-preview", "kimi-k2-0905-preview", "kimi-k2", False, True),
]


def test_python_and_ts_spec_json_identical() -> None:
    ts_data = json.loads(TS_SPEC_PATH.read_text(encoding="utf-8"))
    py_data = json.loads(PY_SPEC_PATH.read_text(encoding="utf-8"))
    assert ts_data == py_data
    assert ts_data["schemaVersion"] == 1
    assert ts_data["unknownDefaults"] == {"contextWindowTokens": 131072, "maxOutputTokens": 16384}


def test_parity_fixtures_match_expected_ids_and_capabilities() -> None:
    for raw, normalized, expected_spec_id, vision, tools in PARITY_FIXTURES:
        norm = normalize_model_id(raw)
        assert norm.normalized_id == normalized
        spec = resolve_model_spec(raw)
        assert spec is not None, raw
        assert spec.id == expected_spec_id
        cap = official_capability(raw)
        assert cap.vision is vision
        assert cap.tools is tools


def test_thinking_variant_suffix_recorded() -> None:
    norm = normalize_model_id("anthropic/claude-3.7-sonnet:thinking")
    assert norm.thinking_variant is True
    assert norm.normalized_id == "claude-3.7-sonnet"


def test_effort_clamping_parity() -> None:
    gpt5 = resolve_model_spec("gpt-5")
    gpt52 = resolve_model_spec("gpt-5.2")
    o3 = resolve_model_spec("o3")
    grok3_mini = resolve_model_spec("grok-3-mini")
    assert clamp_effort_for_spec(gpt5, "xhigh") == "high"
    assert clamp_effort_for_spec(gpt5, "none") == "minimal"
    assert clamp_effort_for_spec(gpt52, "xhigh") == "xhigh"
    assert clamp_effort_for_spec(gpt52, "none") == "none"
    assert clamp_effort_for_spec(o3, "none") == "medium"
    assert clamp_effort_for_spec(grok3_mini, "medium") == "low"
