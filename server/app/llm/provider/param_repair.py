"""Wire-level HTTP 400/422 parameter rejection classifier and learned output caps."""

from __future__ import annotations

import re
from typing import Any

from .thinking import (
    _LEARNED_STATE_GUARD,
    _REJECTION_RE,
    _error_text,
    _lru_put,
    _status_code,
    model_key,
)

MAX_PARAM_REPAIRS_PER_REQUEST = 2
MAX_COMPLETION_TOKENS_UNSUPPORTED = "max_completion_tokens_unsupported"

_OUTPUT_LIMIT_CONTEXT_RE = re.compile(
    r"maximum\s+context\s+length\s+is\s*(\d+).*?(\d+)\s+(?:tokens?\s+)?in\s+the\s+messages",
    re.IGNORECASE | re.DOTALL,
)
_OUTPUT_LIMIT_RES = (
    re.compile(r"(?:must\s+be|should\s+be)\s*(?:<=|less\s+than\s+or\s+equal\s+to|at\s+most)\s*(\d+)", re.IGNORECASE),
    re.compile(r"maximum\s+(?:allowed\s+|value\s+)?(?:is\s+|of\s+)?(\d+)", re.IGNORECASE),
    re.compile(r"max(?:imum)?_?(?:completion_)?tokens[^\d]{0,40}(\d{3,7})", re.IGNORECASE),
)
_MAX_TOKENS_PARAM_RE = re.compile(r"\bmax_tokens\b", re.IGNORECASE)
_MAX_COMPLETION_TOKENS_PARAM_RE = re.compile(r"\bmax_completion_tokens\b", re.IGNORECASE)
_USE_MAX_COMPLETION_RE = re.compile(r"use\s+['\"]?max_completion_tokens['\"]?", re.IGNORECASE)
_TEMP_RANGE_RE = re.compile(
    r"temperature[^\n]{0,80}?between\s*([0-9]+(?:\.[0-9]+)?)\s*(?:and|to)\s*([0-9]+(?:\.[0-9]+)?)",
    re.IGNORECASE,
)

_STRIPPABLE_PARAMS: tuple[tuple[str, re.Pattern[str], tuple[str, ...]], ...] = (
    ("stream_options", re.compile(r"\bstream_options\b", re.IGNORECASE), ("stream_options",)),
    ("top_p", re.compile(r"\btop_p\b", re.IGNORECASE), ("top_p",)),
    ("top_k", re.compile(r"\btop_k\b", re.IGNORECASE), ("top_k",)),
    ("presence_penalty", re.compile(r"\bpresence_penalty\b", re.IGNORECASE), ("presence_penalty",)),
    ("frequency_penalty", re.compile(r"\bfrequency_penalty\b", re.IGNORECASE), ("frequency_penalty",)),
    ("reasoning_effort", re.compile(r"\b(?:reasoning_effort|reasoningEffort)\b", re.IGNORECASE), ("reasoning_effort", "reasoningEffort")),
    ("enable_thinking", re.compile(r"\benable_thinking\b", re.IGNORECASE), ("enable_thinking",)),
    ("parallel_tool_calls", re.compile(r"\bparallel_tool_calls\b", re.IGNORECASE), ("parallel_tool_calls",)),
    ("temperature", re.compile(r"\btemperature\b", re.IGNORECASE), ("temperature",)),
)
_STRIPPABLE_KEYS_BY_NAME = {name: keys for name, _, keys in _STRIPPABLE_PARAMS}

_learned_output_caps: dict[tuple[str, str, str], int] = {}


def learned_output_cap(provider: Any) -> int | None:
    if provider is None:
        return None
    key = model_key(provider)
    with _LEARNED_STATE_GUARD:
        cap = _learned_output_caps.pop(key, None)
        if cap is None:
            return None
        _learned_output_caps[key] = cap
        return cap


def remember_output_cap(provider: Any, cap: int | None) -> None:
    if provider is None or not isinstance(cap, int) or isinstance(cap, bool) or cap < 64:
        return
    key = model_key(provider)
    with _LEARNED_STATE_GUARD:
        existing = _learned_output_caps.get(key)
        resolved = cap if existing is None else min(existing, cap)
        _lru_put(_learned_output_caps, key, resolved)


def reset_learned_output_caps() -> None:
    with _LEARNED_STATE_GUARD:
        _learned_output_caps.clear()


def _extract_output_cap(text: str) -> int | None:
    ctx_match = _OUTPUT_LIMIT_CONTEXT_RE.search(text)
    if ctx_match is not None:
        ctx_limit = int(ctx_match.group(1))
        prompt_tokens = int(ctx_match.group(2))
        remainder = ctx_limit - prompt_tokens - 256
        return remainder if remainder >= 64 else None
    mentions_tokens = bool(
        _MAX_TOKENS_PARAM_RE.search(text)
        or _MAX_COMPLETION_TOKENS_PARAM_RE.search(text)
        or "output" in text.lower()
        or "completion" in text.lower()
    )
    if not mentions_tokens:
        return None
    for regex in _OUTPUT_LIMIT_RES:
        if match := regex.search(text):
            parsed = int(match.group(1))
            if parsed >= 64:
                return parsed
    return None


def _clamp_payload_output_cap(payload: dict[str, Any], cap: int) -> dict[str, Any] | None:
    out = dict(payload)
    changed = False
    for key in ("max_tokens", "max_completion_tokens"):
        val = out.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and val > cap:
            out[key] = cap
            changed = True
    return out if changed else None


def chat_parameter_repairs(error: BaseException) -> tuple[str, ...]:
    """Parameters an upstream HTTP 400/422 explicitly named as unsupported."""
    status = _status_code(error)
    if status is not None and status not in {400, 422}:
        return ()
    text = _error_text(error)
    if not text or not _REJECTION_RE.search(text):
        return ()
    repairs: list[str] = []
    if _MAX_COMPLETION_TOKENS_PARAM_RE.search(text) and not _USE_MAX_COMPLETION_RE.search(text):
        repairs.append(MAX_COMPLETION_TOKENS_UNSUPPORTED)
    elif _MAX_TOKENS_PARAM_RE.search(text) or _USE_MAX_COMPLETION_RE.search(text):
        repairs.append("max_tokens")
    for name, regex, _ in _STRIPPABLE_PARAMS:
        if regex.search(text):
            repairs.append(name)
    return tuple(repairs)


def repair_chat_parameters(
    payload: dict[str, Any],
    repairs: tuple[str, ...],
) -> dict[str, Any] | None:
    """Rebuild ``payload`` with the named unsupported parameters repaired or stripped."""
    if not repairs:
        return None
    out = dict(payload)
    changed = False
    if MAX_COMPLETION_TOKENS_UNSUPPORTED in repairs and "max_completion_tokens" in out and "max_tokens" not in out:
        out["max_tokens"] = out.pop("max_completion_tokens")
        changed = True
    elif "max_tokens" in repairs and "max_tokens" in out and "max_completion_tokens" not in out:
        out["max_completion_tokens"] = out.pop("max_tokens")
        changed = True
    for name in repairs:
        keys = _STRIPPABLE_KEYS_BY_NAME.get(name)
        if not keys:
            continue
        for key in keys:
            if key in out:
                out.pop(key, None)
                changed = True
        if isinstance(raw_eb := out.get("extra_body"), dict):
            eb = {k: v for k, v in raw_eb.items() if k not in keys}
            if len(eb) != len(raw_eb):
                changed = True
                if eb:
                    out["extra_body"] = eb
                else:
                    out.pop("extra_body", None)
    return out if changed else None


def apply_learned_output_cap(payload: dict[str, Any], provider: Any) -> dict[str, Any]:
    cap = learned_output_cap(provider)
    if cap is None:
        return payload
    return _clamp_payload_output_cap(payload, cap) or payload


def classify_parameter_rejection(
    error: BaseException,
    payload: dict[str, Any],
) -> tuple[dict[str, Any] | None, tuple[str, ...], int | None]:
    """Classify an HTTP 400/422 parameter rejection into ``(repaired, repairs, learned_cap)``."""
    status = _status_code(error)
    if status is not None and status not in {400, 422}:
        return None, (), None
    text = _error_text(error)
    if not text:
        return None, (), None

    if (cap := _extract_output_cap(text)) is not None:
        if (clamped := _clamp_payload_output_cap(payload, cap)) is not None:
            return clamped, (), cap

    if (range_match := _TEMP_RANGE_RE.search(text)) is not None and "temperature" in payload:
        raw_temp = payload.get("temperature")
        if isinstance(raw_temp, (int, float)) and not isinstance(raw_temp, bool):
            lo = float(range_match.group(1))
            hi = float(range_match.group(2))
            if lo <= hi:
                target = max(lo, min(hi, float(raw_temp)))
                if target != float(raw_temp):
                    return {**payload, "temperature": target}, (), None

    repairs = chat_parameter_repairs(error)
    repaired = repair_chat_parameters(payload, repairs) if repairs else None
    return repaired, repairs, None
