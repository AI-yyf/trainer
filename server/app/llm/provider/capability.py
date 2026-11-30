"""Provider capability detection (§五十二: extracted from provider_service.py).

Inspects ProviderConfig attributes to detect loopback/local runtimes and
gateway fingerprinting. Provider-specific thinking injection and model-name
regex special-casing were removed deliberately: the runtime sends no thinking
field unless the user declares one in ``request_defaults``, and protocol-level
constraints are enforced where the wire payload is built.

The only external dependency is ``normalize_provider_connection_type`` from
``provider_gateway``.
"""

from __future__ import annotations

import ipaddress
import re
from typing import Any
from urllib.parse import urlsplit

from ...core.models import ProviderConfig
from ..provider_gateway import normalize_provider_connection_type


def _is_loopback_provider_url(value: object | None) -> bool:
    """Return whether a provider URL is explicitly confined to this machine."""
    try:
        hostname = urlsplit(str(value or "")).hostname
    except ValueError:
        return False
    if not hostname:
        return False

    normalized = hostname.rstrip(".").lower()
    if normalized == "localhost" or normalized.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(normalized).is_loopback
    except ValueError:
        return False


def _allows_keyless_local_provider(provider: Any) -> bool:
    """Return whether a loopback provider explicitly represents a keyless local runtime."""
    if provider is None:
        return False
    base_url = getattr(provider, "base_url", None)
    if not _is_loopback_provider_url(base_url):
        return False
    cred_mode = str(getattr(provider, "credential_mode", "") or "").strip().lower()
    if cred_mode in {"local_no_auth", "none", "anonymous"}:
        return True
    try:
        if urlsplit(str(base_url or "").strip()).port in {11434, 1234}:
            return True
    except ValueError:
        pass
    markers = " ".join(
        str(getattr(provider, attr, "") or "").strip().lower()
        for attr in ("name", "label", "connection_type", "api_key_ref")
    )
    return any(
        token in markers
        for token in (
            "ollama",
            "lmstudio",
            "lm-studio",
            "lm studio",
            "vllm",
            "llamacpp",
            "llama.cpp",
            "localai",
            "mlx",
        )
    )


def _should_fingerprint_gateway(provider: ProviderConfig | None) -> bool:
    if provider is None:
        return False
    if normalize_provider_connection_type(getattr(provider, "connection_type", None)):
        return True
    identity = " ".join(
        str(value or "")
        for value in (
            getattr(provider, "name", None),
            getattr(provider, "base_url", None),
            getattr(provider, "label", None),
        )
    )
    return bool(re.search(r"new[\s_-]*api|one[\s_-]*api", identity, re.I))


def _normalized_provider_request_defaults(provider: ProviderConfig | None) -> dict[str, Any]:
    """Copy the profile's request defaults verbatim.

    The runtime no longer invents or rewrites provider request fields: whatever
    the user declared (``thinking``, budgets, temperatures, …) is what goes on
    the wire, and anything undeclared stays with the model's own default.
    """
    defaults = getattr(provider, "request_defaults", None) if provider is not None else None
    return dict(defaults) if isinstance(defaults, dict) else {}
