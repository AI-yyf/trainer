"""Canonical model spec resolver backed by model_specs.json (synced from shared/src/modelSpecs.json)."""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

_SPEC_PATH = Path(__file__).with_name("model_specs.json")
_VENDOR_PREFIX_RE = re.compile(
    r"^(?:(?:us|eu|ap|apac|global|ca|us-gov)\.)?(?:anthropic|meta|mistral|deepseek|google|openai|xai|amazon|cohere)\.",
    re.IGNORECASE,
)
_BEDROCK_VERSION_SUFFIX_RE = re.compile(r"-v\d+:\d+$", re.IGNORECASE)
_KNOWN_TAG_SUFFIX_RE = re.compile(
    r":(?:free|beta|extended|online|nitro|floor|thinking|exacto|fast|latest)$",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class NormalizedModelId:
    raw: str
    normalized_id: str
    thinking_variant: bool


@dataclass(frozen=True)
class ModelSamplingPreset:
    temperature: float | None = None
    top_p: float | None = None
    top_k: int | None = None


@dataclass(frozen=True)
class ModelThinkingSpec:
    wire: str
    supported: bool
    can_disable: bool
    efforts: tuple[str, ...] = ()
    default_effort: str | None = None
    off_value: str | None = None
    budget_min: int | None = None
    budget_max: int | None = None
    budget_reserve: int | None = None
    stream_only: bool = False


@dataclass(frozen=True)
class ModelSpec:
    id: str
    family: str
    pattern: str
    context_window_tokens: int
    max_output_tokens: int
    vision: bool
    tools: bool
    thinking: ModelThinkingSpec
    confidence: str
    source: str
    protocol_hint: str | None = None
    output_token_param: str | None = None
    temperature_range: tuple[float, float] | None = None
    exclusive_temperature_top_p: bool = False
    sampling_thinking: ModelSamplingPreset | None = None
    sampling_non_thinking: ModelSamplingPreset | None = None
    forbidden_params: tuple[str, ...] = ()
    forbidden_when_thinking: tuple[str, ...] = ()
    strip_params: tuple[str, ...] = ()


@dataclass(frozen=True)
class OfficialCapabilityVerdict:
    vision: bool
    tools: bool
    thinking: bool
    confidence: str
    spec_id: str | None = None
    family: str | None = None


def _parse_sampling(raw: object) -> ModelSamplingPreset | None:
    if not isinstance(raw, dict):
        return None
    temp = raw.get("temperature")
    top_p = raw.get("topP")
    top_k = raw.get("topK")
    return ModelSamplingPreset(
        temperature=float(temp) if isinstance(temp, (int, float)) and not isinstance(temp, bool) else None,
        top_p=float(top_p) if isinstance(top_p, (int, float)) and not isinstance(top_p, bool) else None,
        top_k=int(top_k) if isinstance(top_k, int) and not isinstance(top_k, bool) else None,
    )


def _load_spec_table() -> tuple[int, int, tuple[tuple[ModelSpec, re.Pattern[str]], ...]]:
    data = json.loads(_SPEC_PATH.read_text(encoding="utf-8"))
    defaults = data.get("unknownDefaults") or {}
    default_ctx = int(defaults.get("contextWindowTokens", 131072))
    default_out = int(defaults.get("maxOutputTokens", 16384))
    compiled: list[tuple[ModelSpec, re.Pattern[str]]] = []
    for entry in data.get("specs") or []:
        t = entry.get("thinking") or {}
        sampling = entry.get("sampling") or {}
        raw_range = entry.get("temperatureRange")
        temp_range = (
            (float(raw_range[0]), float(raw_range[1]))
            if isinstance(raw_range, list) and len(raw_range) == 2
            else None
        )
        spec = ModelSpec(
            id=str(entry["id"]),
            family=str(entry["family"]),
            pattern=str(entry["pattern"]),
            context_window_tokens=int(entry["contextWindowTokens"]),
            max_output_tokens=int(entry["maxOutputTokens"]),
            vision=bool(entry["vision"]),
            tools=bool(entry["tools"]),
            protocol_hint=str(entry["protocolHint"]) if entry.get("protocolHint") else None,
            output_token_param=str(entry["outputTokenParam"]) if entry.get("outputTokenParam") else None,
            temperature_range=temp_range,
            exclusive_temperature_top_p=bool(entry.get("exclusiveTemperatureTopP", False)),
            sampling_thinking=_parse_sampling(sampling.get("thinking")),
            sampling_non_thinking=_parse_sampling(sampling.get("nonThinking")),
            forbidden_params=tuple(str(item) for item in (entry.get("forbiddenParams") or ())),
            forbidden_when_thinking=tuple(str(item) for item in (entry.get("forbiddenWhenThinking") or ())),
            strip_params=tuple(str(item) for item in (entry.get("stripParams") or ())),
            thinking=ModelThinkingSpec(
                wire=str(t.get("wire") or "none"),
                supported=bool(t.get("supported", False)),
                can_disable=bool(t.get("canDisable", True)),
                efforts=tuple(str(item) for item in (t.get("efforts") or ())),
                default_effort=str(t["defaultEffort"]) if t.get("defaultEffort") else None,
                off_value=str(t["offValue"]) if t.get("offValue") else None,
                budget_min=int(t["budgetMin"]) if isinstance(t.get("budgetMin"), int) else None,
                budget_max=int(t["budgetMax"]) if isinstance(t.get("budgetMax"), int) else None,
                budget_reserve=int(t["budgetReserve"]) if isinstance(t.get("budgetReserve"), int) else None,
                stream_only=bool(t.get("streamOnly", False)),
            ),
            confidence=str(entry.get("confidence") or "inferred"),
            source=str(entry.get("source") or ""),
        )
        compiled.append((spec, re.compile(spec.pattern, re.IGNORECASE)))
    return default_ctx, default_out, tuple(compiled)


UNKNOWN_MODEL_CONTEXT_WINDOW_TOKENS, UNKNOWN_MODEL_MAX_OUTPUT_TOKENS, _COMPILED_SPECS = _load_spec_table()


def normalize_model_id(raw: str | None) -> NormalizedModelId:
    original = str(raw or "").strip()
    value = original.lower()
    if not value:
        return NormalizedModelId(raw=original, normalized_id="", thinking_variant=False)
    value = value.split("?", 1)[0].split("#", 1)[0].strip()
    slash_index = value.rfind("/")
    if slash_index >= 0:
        value = value[slash_index + 1 :]
    value = _VENDOR_PREFIX_RE.sub("", value)
    value = value.replace("@", "-")
    thinking_variant = False
    while True:
        tag_match = _KNOWN_TAG_SUFFIX_RE.search(value)
        if tag_match is not None:
            if tag_match.group(0) == ":thinking":
                thinking_variant = True
            value = value[: -len(tag_match.group(0))]
            continue
        if _BEDROCK_VERSION_SUFFIX_RE.search(value) is not None:
            value = _BEDROCK_VERSION_SUFFIX_RE.sub("", value)
            continue
        break
    return NormalizedModelId(raw=original, normalized_id=value.strip(), thinking_variant=thinking_variant)


def resolve_model_spec(raw_model: str | None) -> ModelSpec | None:
    normalized = normalize_model_id(raw_model).normalized_id
    if not normalized:
        return None
    for spec, pattern in _COMPILED_SPECS:
        if pattern.search(normalized):
            return spec
    return None


def clamp_effort_for_spec(spec: ModelSpec | None, effort: str | None) -> str | None:
    normalized = str(effort or "").strip().lower()
    if spec is None or not normalized:
        return None
    thinking = spec.thinking
    efforts = thinking.efforts
    if not efforts:
        return None
    if normalized in efforts:
        return normalized
    if normalized in {"none", "off"}:
        if not thinking.can_disable:
            return thinking.default_effort or efforts[0]
        if thinking.off_value and thinking.off_value in efforts:
            return thinking.off_value
        return None
    if normalized == "xhigh":
        return "high" if "high" in efforts else efforts[-1]
    if normalized == "minimal":
        return "low" if "low" in efforts else efforts[0]
    if normalized in {"max", "ultra"}:
        return efforts[-1]
    if thinking.default_effort and thinking.default_effort in efforts:
        return thinking.default_effort
    return efforts[0]


def sanitize_request_defaults_for_model(
    defaults: dict[str, Any] | None,
    raw_model: str | None,
    *,
    thinking_enabled: bool | None = None,
) -> dict[str, Any]:
    if not isinstance(defaults, dict):
        return {}
    result = dict(defaults)
    spec = resolve_model_spec(raw_model)
    if spec is None:
        return result
    to_delete = set(spec.forbidden_params) | set(spec.strip_params)
    thinking_block = result.get("thinking")
    thinking_active = (
        thinking_enabled is True
        or spec.thinking.wire == "always_on"
        or (isinstance(thinking_block, dict) and thinking_block.get("type") == "enabled")
    )
    if thinking_active:
        to_delete.update(spec.forbidden_when_thinking)
    for key in to_delete:
        result.pop(key, None)
    if spec.exclusive_temperature_top_p and "temperature" in result and "top_p" in result:
        result.pop("top_p", None)
    if spec.temperature_range is not None and "temperature" in result:
        raw_temp = result.get("temperature")
        if isinstance(raw_temp, (int, float)) and not isinstance(raw_temp, bool):
            lo, hi = spec.temperature_range
            result["temperature"] = min(hi, max(lo, float(raw_temp)))
        else:
            result.pop("temperature", None)
    if "reasoning_effort" in result:
        clamped = clamp_effort_for_spec(spec, str(result.get("reasoning_effort") or ""))
        if clamped:
            result["reasoning_effort"] = clamped
        else:
            result.pop("reasoning_effort", None)
    for key in ("max_tokens", "max_completion_tokens", "max_output_tokens"):
        val = result.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and val > spec.max_output_tokens:
            result[key] = spec.max_output_tokens
    return result


def official_capability(raw_model: str | None) -> OfficialCapabilityVerdict:
    spec = resolve_model_spec(raw_model)
    if spec is None:
        return OfficialCapabilityVerdict(vision=False, tools=False, thinking=False, confidence="unknown")
    return OfficialCapabilityVerdict(
        vision=spec.vision,
        tools=spec.tools,
        thinking=spec.thinking.supported,
        confidence=spec.confidence,
        spec_id=spec.id,
        family=spec.family,
    )
