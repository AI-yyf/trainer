"""Single unified capability resolution rule across backend and native runtimes."""

from __future__ import annotations

from typing import Any, Literal

from .model_specs import official_capability

CapabilityName = Literal["vision", "tools"]
CapabilitySource = Literal[
    "override_false",
    "observed_unsupported",
    "override_true",
    "verified_probe",
    "catalog",
    "official_spec",
    "none",
]


def _lookup_catalog_flag(provider: Any, capability: CapabilityName) -> bool | None:
    if provider is None:
        return None
    model = str(getattr(provider, "model", "") or "").strip()
    model_caps = getattr(provider, "model_capabilities", None)
    if not model or not isinstance(model_caps, dict):
        return None
    entry = model_caps.get(model)
    if entry is None:
        lower = model.lower()
        for key, val in model_caps.items():
            if str(key or "").strip().lower() == lower:
                entry = val
                break
    if entry is None:
        return None
    if isinstance(entry, dict):
        raw = entry.get(capability)
    else:
        raw = getattr(entry, capability, None)
    return raw if isinstance(raw, bool) else None


def resolve_capability_detail(
    provider: Any,
    capability: CapabilityName,
    *,
    observed_state: str | None = None,
    attachments_supported: bool = True,
) -> tuple[bool, CapabilitySource]:
    """Return ``(enabled, source)`` following the single canonical precedence."""
    if capability == "vision" and not attachments_supported:
        return False, "none"
    caps = getattr(provider, "capabilities", None) if provider is not None else None
    override_attr = "vision_override" if capability == "vision" else "tools_override"
    override = getattr(caps, override_attr, None) if caps is not None else None
    if override is False:
        return False, "override_false"
    normalized_state = str(observed_state or "").strip().lower()
    if normalized_state in {"unsupported", "disabled"}:
        return False, "observed_unsupported"
    if override is True:
        return True, "override_true"
    if normalized_state == "verified":
        return True, "verified_probe"
    if _lookup_catalog_flag(provider, capability) is True:
        return True, "catalog"
    model = str(getattr(provider, "model", "") or "").strip()
    verdict = official_capability(model)
    if verdict.confidence == "official" and bool(getattr(verdict, capability, False)):
        return True, "official_spec"
    return False, "none"


def resolve_capability(
    provider: Any,
    capability: CapabilityName,
    *,
    observed_state: str | None = None,
    attachments_supported: bool = True,
) -> bool:
    enabled, _ = resolve_capability_detail(
        provider,
        capability,
        observed_state=observed_state,
        attachments_supported=attachments_supported,
    )
    return enabled
