"""Optional ProviderConfig metadata preservation for standalone mode."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .core.models import ProviderConfig

_OPTIONAL_MAPPING_KEYS = (
    "capabilities",
    "requestDefaults",
    "modelTokenLimits",
    "modelCapabilities",
    "modelAliases",
)
_OPTIONAL_LIST_KEYS = ("availableModels", "allowedModels", "deniedModels")
_OPTIONAL_INT_KEYS = ("contextWindowTokens", "maxOutputTokens", "cacheTtlSeconds")
_OPTIONAL_STR_KEYS = (
    "embeddingModel",
    "judgeModel",
    "catalogSource",
    "label",
    "mode",
    "profileId",
    "profileLabel",
    "profileMode",
    "connectionType",
    "credentialMode",
)


def extract_standalone_provider_extras(config: Mapping[str, Any]) -> dict[str, Any]:
    """Validate and copy optional ProviderConfig metadata from ``provider.json``."""
    extras: dict[str, Any] = {}
    for key in _OPTIONAL_MAPPING_KEYS:
        if key not in config or config[key] is None:
            continue
        value = config[key]
        if not isinstance(value, dict):
            raise ValueError(f"{key} must be an object")
        extras[key] = dict(value)
    for key in _OPTIONAL_LIST_KEYS:
        if key not in config or config[key] is None:
            continue
        value = config[key]
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            raise ValueError(f"{key} must be a list of strings")
        extras[key] = list(value)
    for key in _OPTIONAL_INT_KEYS:
        if key not in config or config[key] is None:
            continue
        value = config[key]
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(f"{key} must be an integer")
        extras[key] = value
    for key in _OPTIONAL_STR_KEYS:
        if key not in config or config[key] is None:
            continue
        value = config[key]
        if not isinstance(value, str):
            raise ValueError(f"{key} must be a string")
        stripped = value.strip()
        if stripped:
            extras[key] = stripped
    thinking_cfg = config.get("thinkingConfig")
    if isinstance(thinking_cfg, dict):
        # ProviderConfig ignores unknown top-level keys; fold minimal hints into
        # requestDefaults only when the learner did not already configure them.
        mode = str(thinking_cfg.get("mode") or "").strip().lower()
        effort = str(thinking_cfg.get("reasoningEffort") or "").strip()
        if mode or effort:
            req_defaults = dict(extras.get("requestDefaults") or {})
            if effort and "reasoning_effort" not in req_defaults:
                req_defaults["reasoning_effort"] = effort
            if mode == "disabled" and "thinking" not in req_defaults and "extra_body" not in req_defaults:
                req_defaults["extra_body"] = {"thinking": {"type": "disabled"}}
            if req_defaults:
                extras["requestDefaults"] = req_defaults
    return extras


def merge_standalone_request_defaults(
    base_defaults: Mapping[str, Any] | None,
    cli_extra_headers: Mapping[str, str],
) -> dict[str, Any]:
    """Merge file ``requestDefaults`` with CLI ``--provider-extra-headers``."""
    merged = dict(base_defaults) if isinstance(base_defaults, Mapping) else {}
    if cli_extra_headers:
        raw_headers = merged.get("extra_headers")
        combined_headers = dict(raw_headers) if isinstance(raw_headers, Mapping) else {}
        combined_headers.update(cli_extra_headers)
        merged["extra_headers"] = combined_headers
    return merged


def build_standalone_provider_config(
    *,
    base_url: str,
    model: str,
    protocol: str,
    ignore_system_proxy: bool,
    extra_headers: Mapping[str, str],
    provider_extras: Mapping[str, Any],
) -> ProviderConfig:
    """Build a validated ProviderConfig preserving optional standalone metadata."""
    payload: dict[str, Any] = dict(provider_extras)
    payload.update(
        {
            "name": "standalone-provider",
            "baseUrl": base_url,
            # Only this reference belongs in the public provider configuration.
            "apiKeyRef": "trainer.standalone",
            "ignoreSystemProxy": ignore_system_proxy,
            "model": model,
        }
    )
    request_defaults = merge_standalone_request_defaults(
        provider_extras.get("requestDefaults"),
        extra_headers,
    )
    if request_defaults:
        payload["requestDefaults"] = request_defaults
    else:
        payload.pop("requestDefaults", None)
    if protocol:
        payload["protocol"] = protocol
    return ProviderConfig.model_validate(payload)
