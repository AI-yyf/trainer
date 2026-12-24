"""Official vendor wire-parameter policy applied at every provider chokepoint."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlsplit

from .model_specs import ModelSpec, clamp_effort_for_spec, resolve_model_spec

_OPENAI_CHAT_PROTOCOLS = {"openai_chat_completions", "openai_chat_completions_compatible"}
_GENERIC_DEFAULT_TEMPERATURE = 0.7


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _has_explicit_temp(explicit_defaults: dict[str, Any] | None) -> bool:
    if not isinstance(explicit_defaults, dict):
        return False
    if _is_number(explicit_defaults.get("temperature")):
        return True
    gen_cfg = explicit_defaults.get("generationConfig")
    return isinstance(gen_cfg, dict) and _is_number(gen_cfg.get("temperature"))


def _has_explicit_key(explicit_defaults: dict[str, Any] | None, *keys: str) -> bool:
    if not isinstance(explicit_defaults, dict):
        return False
    for key in keys:
        if explicit_defaults.get(key) is not None:
            return True
    gen_cfg = explicit_defaults.get("generationConfig")
    if isinstance(gen_cfg, dict):
        for key in keys:
            if gen_cfg.get(key) is not None:
                return True
    return False


def _is_thinking_active(payload: dict[str, Any], proto: str, spec: ModelSpec) -> bool:
    if spec.thinking.wire == "always_on":
        return True
    if proto == "anthropic_messages":
        thinking = payload.get("thinking")
        return isinstance(thinking, dict) and str(thinking.get("type") or "").strip().lower() == "enabled"
    if proto == "gemini_generate_content":
        gen_cfg = payload.get("generationConfig")
        tc = gen_cfg.get("thinkingConfig") if isinstance(gen_cfg, dict) else None
        if not isinstance(tc, dict):
            return False
        budget = tc.get("thinkingBudget", tc.get("thinking_budget"))
        if _is_number(budget) and budget != 0:
            return True
        level = str(tc.get("thinkingLevel") or "").strip().lower()
        return bool(level and level not in {"off", "none", "minimal"})
    raw_extra = payload.get("extra_body")
    extra_body: dict[str, Any] = raw_extra if isinstance(raw_extra, dict) else {}
    if spec.thinking.wire == "qwen_enable_thinking":
        return extra_body.get("enable_thinking") is True or payload.get("enable_thinking") is True
    if spec.thinking.wire in {"glm_thinking_type", "doubao_thinking_type"}:
        thinking = extra_body.get("thinking") or payload.get("thinking")
        return isinstance(thinking, dict) and str(thinking.get("type") or "").strip().lower() == "enabled"
    if spec.thinking.wire == "openai_reasoning_effort":
        if proto == "openai_responses":
            reasoning = payload.get("reasoning")
            effort = str(reasoning.get("effort") or "").strip().lower() if isinstance(reasoning, dict) else ""
        else:
            effort = str(payload.get("reasoning_effort") or "").strip().lower()
        return bool(effort and effort not in {"off", "none"})
    return False


def _apply_output_cap(out: dict[str, Any], proto: str, spec: ModelSpec) -> None:
    max_out = spec.max_output_tokens
    if proto in _OPENAI_CHAT_PROTOCOLS:
        if spec.output_token_param == "max_completion_tokens":
            if "max_tokens" in out and "max_completion_tokens" not in out:
                out["max_completion_tokens"] = out.pop("max_tokens")
            elif "max_tokens" in out and "max_completion_tokens" in out:
                out.pop("max_tokens", None)
        for key in ("max_tokens", "max_completion_tokens"):
            val = out.get(key)
            if isinstance(val, int) and not isinstance(val, bool) and val > max_out:
                out[key] = max_out
        return
    if proto == "openai_responses":
        val = out.get("max_output_tokens")
        if isinstance(val, int) and not isinstance(val, bool) and val > max_out:
            out["max_output_tokens"] = max_out
        return
    if proto == "anthropic_messages":
        val = out.get("max_tokens")
        if isinstance(val, int) and not isinstance(val, bool) and val > max_out:
            out["max_tokens"] = max_out
        return
    if proto == "gemini_generate_content":
        gen_cfg = out.get("generationConfig")
        if isinstance(gen_cfg, dict):
            val = gen_cfg.get("maxOutputTokens")
            if isinstance(val, int) and not isinstance(val, bool) and val > max_out:
                next_gen = dict(gen_cfg)
                next_gen["maxOutputTokens"] = max_out
                out["generationConfig"] = next_gen


def _strip_params(out: dict[str, Any], proto: str, keys: set[str]) -> None:
    if not keys:
        return
    for key in keys:
        out.pop(key, None)
    if isinstance(out.get("extra_body"), dict):
        next_eb = {k: v for k, v in out["extra_body"].items() if k not in keys}
        if next_eb:
            out["extra_body"] = next_eb
        else:
            out.pop("extra_body", None)
    if proto == "gemini_generate_content" and isinstance(out.get("generationConfig"), dict):
        gemini_map = {"top_p": "topP", "top_k": "topK", "presence_penalty": "presencePenalty", "frequency_penalty": "frequencyPenalty"}
        next_gen = dict(out["generationConfig"])
        changed = False
        for key in keys:
            g_key = gemini_map.get(key, key)
            if g_key in next_gen:
                next_gen.pop(g_key, None)
                changed = True
        if changed:
            out["generationConfig"] = next_gen


def _enforce_anthropic_thinking(out: dict[str, Any], spec: ModelSpec) -> None:
    thinking = out.get("thinking")
    if not isinstance(thinking, dict) or str(thinking.get("type") or "").strip().lower() != "enabled":
        return
    if spec.thinking.wire == "none":
        out.pop("thinking", None)
        return
    next_thinking = dict(thinking)
    budget_min = spec.thinking.budget_min or 1024
    reserve = spec.thinking.budget_reserve or 4096
    raw_budget = next_thinking.get("budget_tokens", next_thinking.get("budgetTokens"))
    if isinstance(raw_budget, int) and not isinstance(raw_budget, bool):
        budget = max(budget_min, raw_budget)
        if spec.thinking.budget_max is not None:
            budget = min(budget, spec.thinking.budget_max)
        max_tokens = out.get("max_tokens")
        if isinstance(max_tokens, int) and not isinstance(max_tokens, bool):
            target_max = min(spec.max_output_tokens, max(max_tokens, budget + reserve))
            if target_max <= budget:
                budget = max(budget_min, target_max - reserve)
                if target_max <= budget:
                    budget = max(1, target_max - 1)
            out["max_tokens"] = target_max
        next_thinking.pop("budgetTokens", None)
        next_thinking["budget_tokens"] = budget
    out["thinking"] = next_thinking
    temp = out.get("temperature")
    if temp is not None and temp != 1:
        out.pop("temperature", None)
    out.pop("top_k", None)
    top_p = out.get("top_p")
    if isinstance(top_p, (int, float)) and not isinstance(top_p, bool) and float(top_p) < 0.95:
        out.pop("top_p", None)


def _enforce_gemini_thinking(out: dict[str, Any], spec: ModelSpec) -> None:
    gen_cfg = out.get("generationConfig")
    if not isinstance(gen_cfg, dict):
        return
    tc = gen_cfg.get("thinkingConfig")
    if not isinstance(tc, dict):
        return
    next_tc = dict(tc)
    wire = spec.thinking.wire
    budget = next_tc.get("thinkingBudget", next_tc.get("thinking_budget"))
    if wire == "gemini_budget":
        if budget in (0, "0") and not spec.thinking.can_disable:
            fallback = spec.thinking.budget_min if (spec.thinking.budget_min or 0) > 0 else -1
            next_tc.pop("thinking_budget", None)
            next_tc["thinkingBudget"] = fallback
        elif isinstance(budget, int) and not isinstance(budget, bool) and budget > 0:
            lo = spec.thinking.budget_min if spec.thinking.budget_min is not None else 0
            hi = spec.thinking.budget_max if spec.thinking.budget_max is not None else budget
            next_tc.pop("thinking_budget", None)
            next_tc["thinkingBudget"] = min(hi, max(lo, budget))
    elif wire == "gemini_level":
        if budget in (0, "0") and not spec.thinking.can_disable:
            next_tc.pop("thinkingBudget", None)
            next_tc.pop("thinking_budget", None)
            next_tc["thinkingLevel"] = spec.thinking.default_effort or "high"
        elif isinstance(next_tc.get("thinkingLevel"), str):
            clamped = clamp_effort_for_spec(spec, next_tc["thinkingLevel"])
            if clamped:
                next_tc["thinkingLevel"] = clamped
            else:
                next_tc.pop("thinkingLevel", None)
    elif wire == "none":
        next_tc = {}
    next_gen = dict(gen_cfg)
    if next_tc:
        next_gen["thinkingConfig"] = next_tc
    else:
        next_gen.pop("thinkingConfig", None)
    out["generationConfig"] = next_gen


def _enforce_qwen_non_stream(
    out: dict[str, Any],
    spec: ModelSpec,
    *,
    streaming: bool,
    provider: Any,
) -> None:
    if spec.thinking.wire != "qwen_enable_thinking" or streaming:
        return
    base_url = str(getattr(provider, "base_url", "") or "").lower()
    host = (urlsplit(base_url).hostname or "").lower()
    is_dashscope = "dashscope" in host or "aliyuncs.com" in host
    extra_body = out.get("extra_body")
    if isinstance(extra_body, dict) and extra_body.get("enable_thinking") is True and is_dashscope:
        out["extra_body"] = {**extra_body, "enable_thinking": False}


def _apply_sampling(
    out: dict[str, Any],
    proto: str,
    spec: ModelSpec,
    *,
    thinking_active: bool,
    explicit_defaults: dict[str, Any] | None,
    forbidden: set[str],
) -> None:
    preset = spec.sampling_thinking if thinking_active else spec.sampling_non_thinking
    user_temp = _has_explicit_temp(explicit_defaults)
    target = out
    top_p_key = "top_p"
    if proto == "gemini_generate_content":
        target = dict(out.get("generationConfig") or {}) if isinstance(out.get("generationConfig"), dict) else {}
        top_p_key = "topP"

    if preset is not None:
        if preset.temperature is not None and "temperature" not in forbidden:
            current_temp = target.get("temperature")
            if current_temp is None or (not user_temp and _is_number(current_temp) and float(current_temp) == _GENERIC_DEFAULT_TEMPERATURE):
                target["temperature"] = preset.temperature
        if preset.top_p is not None and "top_p" not in forbidden and not _has_explicit_key(explicit_defaults, "top_p", "topP"):
            if top_p_key not in target and not (spec.exclusive_temperature_top_p and "temperature" in target):
                target[top_p_key] = preset.top_p

    if spec.exclusive_temperature_top_p and "temperature" in target and top_p_key in target:
        target.pop(top_p_key, None)

    if spec.temperature_range is not None and _is_number(target.get("temperature")):
        lo, hi = spec.temperature_range
        target["temperature"] = min(hi, max(lo, float(target["temperature"])))

    if proto == "gemini_generate_content" and target:
        out["generationConfig"] = target


def apply_official_wire_policy(
    payload: dict[str, Any],
    *,
    protocol: str,
    model: str | None = None,
    provider: Any = None,
    explicit_defaults: dict[str, Any] | None = None,
    streaming: bool = False,
) -> dict[str, Any]:
    """Enforce official model wire constraints while preserving explicit user choices."""
    resolved_model = str(model or payload.get("model") or getattr(provider, "model", "") or "").strip()
    spec = resolve_model_spec(resolved_model)
    if spec is None:
        return payload
    proto = str(protocol or "").strip().lower()
    out = dict(payload)

    _apply_output_cap(out, proto, spec)

    thinking_active = _is_thinking_active(out, proto, spec)
    forbidden = set(spec.forbidden_params)
    if thinking_active:
        forbidden.update(spec.forbidden_when_thinking)
    strip_keys = set(spec.strip_params) | forbidden
    _strip_params(out, proto, strip_keys)

    if proto in _OPENAI_CHAT_PROTOCOLS and "reasoning_effort" in out:
        clamped = clamp_effort_for_spec(spec, str(out.get("reasoning_effort") or ""))
        if clamped:
            out["reasoning_effort"] = clamped
        else:
            out.pop("reasoning_effort", None)
    elif proto == "openai_responses" and isinstance(out.get("reasoning"), dict):
        next_reasoning = dict(out["reasoning"])
        if "effort" in next_reasoning:
            clamped = clamp_effort_for_spec(spec, str(next_reasoning.get("effort") or ""))
            if clamped:
                next_reasoning["effort"] = clamped
            else:
                next_reasoning.pop("effort", None)
        if next_reasoning:
            out["reasoning"] = next_reasoning
        else:
            out.pop("reasoning", None)
    elif proto == "anthropic_messages":
        _enforce_anthropic_thinking(out, spec)
    elif proto == "gemini_generate_content":
        _enforce_gemini_thinking(out, spec)

    if proto in _OPENAI_CHAT_PROTOCOLS:
        _enforce_qwen_non_stream(out, spec, streaming=streaming, provider=provider)

    _apply_sampling(
        out,
        proto,
        spec,
        thinking_active=thinking_active,
        explicit_defaults=explicit_defaults,
        forbidden=forbidden,
    )
    return out
