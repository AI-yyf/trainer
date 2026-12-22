"""Extract token limits and capability hints from provider /models catalog entries."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from typing import Any

from ...core.models import ProviderModelTokenLimit
from .assessment import _as_mapping
from .service_support import extract_model_token_limit, positive_int

_CONTEXT_KEYS = (
    "context_window_tokens",
    "contextWindowTokens",
    "context_window",
    "contextWindow",
    "context_length",
    "contextLength",
    "max_context_length",
    "maxContextLength",
    "max_model_len",
    "maxModelLen",
    "max_sequence_length",
    "maxSequenceLength",
    "input_token_limit",
    "inputTokenLimit",
    "input_tokens",
)
_OUTPUT_KEYS = (
    "max_output_tokens",
    "maxOutputTokens",
    "output_token_limit",
    "outputTokenLimit",
    "max_completion_tokens",
    "maxCompletionTokens",
    "max_tokens",
    "maxTokens",
    "max_new_tokens",
    "maxNewTokens",
)


def extract_catalog_token_limit(value: object | None) -> ProviderModelTokenLimit | None:
    """Read token limits from flat or nested OpenRouter-style `top_provider` records."""
    record = _as_mapping(value)
    if not record:
        return None
    base = extract_model_token_limit(record)
    top_provider = _as_mapping(record.get("top_provider") or record.get("topProvider"))
    if not top_provider:
        return base
    nested_ctx = next((p for k in _CONTEXT_KEYS if (p := positive_int(top_provider.get(k))) is not None), None)
    nested_out = next((p for k in _OUTPUT_KEYS if (p := positive_int(top_provider.get(k))) is not None), None)
    ctx = (base.context_window_tokens if base else None) or nested_ctx
    out = (base.max_output_tokens if base else None) or nested_out
    if ctx is None and out is None:
        return None
    return ProviderModelTokenLimit(contextWindowTokens=ctx, maxOutputTokens=out)


def extract_catalog_capabilities(value: object | None) -> dict[str, bool] | None:
    """Extract only positively attested capability flags from a /models item."""
    record = _as_mapping(value)
    if not record:
        return None
    caps: dict[str, bool] = {}

    arch = _as_mapping(record.get("architecture"))
    input_modalities = arch.get("input_modalities") if arch else None
    if not isinstance(input_modalities, list):
        input_modalities = record.get("input_modalities")
    if isinstance(input_modalities, list) and any(str(m).strip().lower() == "image" for m in input_modalities):
        caps["vision"] = True
    modality = str((arch.get("modality") if arch else "") or record.get("modality") or "").strip().lower()
    if "image->" in modality or "image+" in modality or ("image" in modality and "->" in modality and modality.split("->", 1)[0].find("image") >= 0):
        caps["vision"] = True

    supported = record.get("supported_parameters") or record.get("supportedParameters")
    if isinstance(supported, list):
        params = {str(p).strip().lower() for p in supported}
        if "tools" in params or "tool_choice" in params or "functions" in params:
            caps["tools"] = True
        if "reasoning" in params or "include_reasoning" in params or "reasoning_effort" in params:
            caps["thinking"] = True

    capabilities = _as_mapping(record.get("capabilities"))
    if capabilities:
        if capabilities.get("vision") is True or capabilities.get("image_input") is True:
            caps["vision"] = True
        if capabilities.get("tools") is True or capabilities.get("function_calling") is True:
            caps["tools"] = True
        if capabilities.get("reasoning") is True or capabilities.get("thinking") is True:
            caps["thinking"] = True

    if record.get("supports_vision") is True or record.get("supportsVision") is True:
        caps["vision"] = True
    if record.get("supports_function_calling") is True or record.get("supportsFunctionCalling") is True:
        caps["tools"] = True
    if record.get("supports_reasoning") is True or record.get("supportsReasoning") is True:
        caps["thinking"] = True

    return caps or None


def collect_openai_catalog_metadata(
    items: list[object],
    normalize_id: Callable[[object], str | None],
) -> tuple[list[str], dict[str, ProviderModelTokenLimit], dict[str, dict[str, bool]]]:
    models: list[str] = []
    limits: dict[str, ProviderModelTokenLimit] = {}
    capabilities: dict[str, dict[str, bool]] = {}
    for item in items:
        raw_id = item.get("id") if isinstance(item, dict) else getattr(item, "id", None)
        model_id = normalize_id(raw_id)
        if not model_id:
            continue
        models.append(model_id)
        if (tl := extract_catalog_token_limit(item)) is not None:
            limits[model_id] = tl
        if (caps := extract_catalog_capabilities(item)) is not None:
            capabilities[model_id] = caps
    return models, limits, capabilities


def iter_native_catalog_page(
    body: dict[str, Any],
    *,
    collection_key: str,
    id_key: str,
    normalize_id: Callable[[object], str | None],
    id_prefix: str = "",
) -> Iterator[tuple[str, ProviderModelTokenLimit | None, dict[str, bool] | None]]:
    for item in body.get(collection_key) or []:
        if not isinstance(item, dict):
            continue
        raw_name = normalize_id(item.get(id_key))
        if not raw_name:
            continue
        model_id = raw_name.removeprefix(id_prefix) if id_prefix else raw_name
        yield model_id, extract_catalog_token_limit(item), extract_catalog_capabilities(item)
