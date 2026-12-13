"""Governance vocabulary, policy constants and the shared text/date/SPDX primitives."""
from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from enum import StrEnum
from typing import Literal


class AssetGovernanceOperation(StrEnum):
    """Operations an agent may request against the resource asset library."""

    DERIVED_LINK = "derived_link"
    SUMMARY_CANDIDATE = "summary_candidate"
    FETCH_URL = "fetch_url"
    SHARE_CROSS_PROJECT = "share_cross_project"
    DELETE = "delete"
    PROMOTE_LONG_TERM_MEMORY = "promote_long_term_memory"
    DEFINE_HABIT = "define_habit"
    DEFINE_SKILL = "define_skill"

class AssetGovernanceDisposition(StrEnum):
    """Whether the caller may persist the requested operation immediately."""

    AUTO_COMMIT = "auto_commit"
    PROPOSAL = "proposal"

@dataclass(frozen=True, slots=True)
class AssetGovernanceDecision:
    """A side-effect-free decision returned before asset mutation."""

    operation: str
    disposition: AssetGovernanceDisposition
    requires_approval: bool
    reason: str

_AUTO_COMMIT_OPERATIONS = frozenset(
    {
        AssetGovernanceOperation.DERIVED_LINK,
        AssetGovernanceOperation.SUMMARY_CANDIDATE,
    }
)

_APPROVAL_REQUIRED_OPERATIONS = frozenset(
    {
        AssetGovernanceOperation.FETCH_URL,
        AssetGovernanceOperation.SHARE_CROSS_PROJECT,
        AssetGovernanceOperation.DELETE,
        AssetGovernanceOperation.PROMOTE_LONG_TERM_MEMORY,
        AssetGovernanceOperation.DEFINE_HABIT,
        AssetGovernanceOperation.DEFINE_SKILL,
    }
)

def evaluate_asset_governance(
    operation: AssetGovernanceOperation | str,
    *,
    recomputable: bool,
) -> AssetGovernanceDecision:
    """Classify an agent request without performing the request itself."""
    normalized_operation = (
        operation.value
        if isinstance(operation, AssetGovernanceOperation)
        else str(operation).strip().lower().replace("-", "_")
    )
    if normalized_operation in _AUTO_COMMIT_OPERATIONS and recomputable:
        return AssetGovernanceDecision(
            operation=normalized_operation,
            disposition=AssetGovernanceDisposition.AUTO_COMMIT,
            requires_approval=False,
            reason="recomputable_derived_artifact",
        )
    if normalized_operation in _APPROVAL_REQUIRED_OPERATIONS:
        reason = "protected_asset_operation"
    elif normalized_operation in _AUTO_COMMIT_OPERATIONS:
        reason = "derived_artifact_not_recomputable"
    else:
        reason = "unknown_asset_operation"
    return AssetGovernanceDecision(
        operation=normalized_operation,
        disposition=AssetGovernanceDisposition.PROPOSAL,
        requires_approval=True,
        reason=reason,
    )

POLICY_VERSION = "source-intake-v1"

COMMERCIAL_REUSE_POLICY = "permissive-spdx-v1"

MAINTENANCE_RECENCY_DAYS = 365

PERMISSIVE_SPDX_IDENTIFIERS = frozenset(
    {
        "Apache-2.0",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "CC0-1.0",
        "ISC",
        "MIT",
        "0BSD",
        "Unlicense",
        "Zlib",
    }
)

_PERMISSIVE_SPDX_BY_CASEFOLD = {
    identifier.casefold(): identifier for identifier in PERMISSIVE_SPDX_IDENTIFIERS
}

_SPDX_LICENSE_PATTERN = re.compile(
    r"\bSPDX-License-Identifier\s*:\s*([A-Za-z0-9][A-Za-z0-9.+-]*)\b",
    re.IGNORECASE,
)

_LAST_UPDATED_PATTERN = re.compile(
    r"\b(?:last\s+(?:updated|modified)|updated)\s*(?:on)?\s*[:\-]?\s*(\d{4}-\d{2}-\d{2})\b",
    re.IGNORECASE,
)

_URI_SCHEME_PATTERN = re.compile(r"^([A-Za-z][A-Za-z0-9+.-]*):")

_WINDOWS_ABSOLUTE_PATH_PATTERN = re.compile(r"^[A-Za-z]:[\\/]")

_GIT_SSH_REFERENCE_PATTERN = re.compile(r"^[^@\s/:]+@[^\s/:]+:.+")

_EXTERNAL_SOURCE_TYPE_PREFIXES = ("url:", "external:", "research:")

_LOCAL_SOURCE_TYPE_PREFIXES = (
    "local:",
    "memory:teaching-asset",
    "workspace:understanding",
)

_LOCAL_URI_PREFIXES = (
    "file:",
    "local:",
    "teaching-asset://",
    "workspace-understanding://",
)

_LOCAL_URI_SCHEMES = {"file", "local", "teaching-asset", "workspace-understanding"}

CommercialReuseStatus = Literal["eligible", "review_required", "blocked"]

BLOCKING_QUALITY_FLAGS = frozenset(
    {
        "duplicate",
        "source_conflict",
        "fetch_failed",
        "blocked_source",
        "network_disabled",
        "placeholder",
        "no_content",
    }
)

def _assessment_time(
    provenance: Mapping[str, object],
    *,
    assessed_at: datetime | None,
) -> datetime:
    if assessed_at is not None:
        return _as_utc(assessed_at)
    fetched_at = _parse_datetime(str(provenance.get("fetched_at") or ""))
    return fetched_at or datetime.now(UTC)

def _evidence_source(source_uri: str, provenance: Mapping[str, object]) -> str:
    if _provenance_status(provenance) == "fetched":
        final_url = _normalized_text(str(provenance.get("final_url") or ""))
        if final_url:
            return final_url
    return _normalized_text(source_uri)

def _provenance_status(provenance: Mapping[str, object]) -> str:
    return _normalized_text(str(provenance.get("status") or "")).lower() or "unknown"

def _parse_datetime(value: str) -> datetime | None:
    normalized = _normalized_text(value)
    if not normalized:
        return None
    try:
        parsed = datetime.fromisoformat(normalized.replace("Z", "+00:00"))
    except ValueError:
        return None
    return _as_utc(parsed)

def _parse_date(value: str) -> date | None:
    try:
        return datetime.strptime(value, "%Y-%m-%d").date()
    except ValueError:
        return None

def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)

def _normalized_text(value: str) -> str:
    return " ".join(value.strip().split())[:512]

def _canonical_spdx_identifier(value: str) -> str:
    normalized = _normalized_text(value)
    return _PERMISSIVE_SPDX_BY_CASEFOLD.get(normalized.casefold(), normalized)
