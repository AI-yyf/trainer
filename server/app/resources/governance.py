"""Unified resource governance, asset approval policy, source validation, and reference curation."""

from __future__ import annotations

import base64
import os
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from enum import StrEnum
from hashlib import sha1
from pathlib import Path, PurePosixPath
from typing import Any, Literal
from urllib.parse import unquote, urlparse
from uuid import uuid4

from ..core.models import ResourceRecord as ApiResourceRecord
from ..core.models import (
    ResourceUploadRequest,
    SourceIntakeDeclaration,
    SourceIntakeGovernance,
)
from .ingest import MAX_FOLDER_INGEST_ITEMS
from .models import ResourceChunk, ResourceKind, ResourceRecord
from .versioning import provenance_payload
from .web_research import normalize_reference_key, reference_fingerprint

# --------------------------------------------------------------------------- #
# Asset governance approval policy
# --------------------------------------------------------------------------- #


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


# --------------------------------------------------------------------------- #
# Source intake & commercial reuse governance
# --------------------------------------------------------------------------- #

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


def evaluate_source_intake_governance(
    *,
    source_uri: str,
    source_text: str,
    source_provenance: Mapping[str, object] | None = None,
    declaration: SourceIntakeDeclaration | None = None,
    assessed_at: datetime | None = None,
) -> SourceIntakeGovernance:
    """Return an auditable, fail-closed commercial-reuse assessment."""
    normalized_declaration = declaration or SourceIntakeDeclaration()
    provenance = source_provenance or {}
    provenance_status = _provenance_status(provenance)
    assessment_time = _assessment_time(provenance, assessed_at=assessed_at)
    evidence_source = _evidence_source(source_uri, provenance)
    text = str(source_text or "")[:100_000]
    reason_codes: list[str] = []

    license_match = _SPDX_LICENSE_PATTERN.search(text)
    declared_license = _normalized_text(normalized_declaration.license_expression)
    if license_match is not None:
        license_expression = _canonical_spdx_identifier(license_match.group(1))
        license_status = "observed"
        license_evidence_kind = "source_spdx"
        license_evidence_source = evidence_source
        license_evidence_excerpt = license_match.group(0)
        if declared_license and declared_license.lower() != license_expression.lower():
            reason_codes.append("license_declaration_conflicts_with_observed_signal")
    elif declared_license:
        license_expression = declared_license
        license_status = "declared"
        license_evidence_kind = "user_declaration"
        license_evidence_source = _normalized_text(normalized_declaration.license_evidence_uri)
        license_evidence_excerpt = ""
    else:
        license_expression = ""
        license_status = "unknown"
        license_evidence_kind = "none"
        license_evidence_source = ""
        license_evidence_excerpt = ""

    maintenance_match = _LAST_UPDATED_PATTERN.search(text)
    declared_maintenance_at = _normalized_text(normalized_declaration.maintenance_updated_at)
    maintenance_updated_at: str | None = None
    if maintenance_match is not None:
        reported_date = _parse_date(maintenance_match.group(1))
        if reported_date is None or reported_date > assessment_time.date():
            maintenance_status = "unknown"
            maintenance_evidence_kind = "none"
            maintenance_evidence_source = ""
            maintenance_evidence_excerpt = ""
            reason_codes.append("maintenance_reported_date_invalid")
        else:
            maintenance_updated_at = reported_date.isoformat()
            maintenance_evidence_kind = "source_last_updated"
            maintenance_evidence_source = evidence_source
            maintenance_evidence_excerpt = maintenance_match.group(0)
            age_days = (assessment_time.date() - reported_date).days
            maintenance_status = (
                "reported_recent" if age_days <= MAINTENANCE_RECENCY_DAYS else "reported_stale"
            )
    elif declared_maintenance_at:
        maintenance_status = "declared"
        maintenance_updated_at = declared_maintenance_at
        maintenance_evidence_kind = "user_declaration"
        maintenance_evidence_source = _normalized_text(normalized_declaration.maintenance_evidence_uri)
        maintenance_evidence_excerpt = ""
    else:
        maintenance_status = "unknown"
        maintenance_evidence_kind = "none"
        maintenance_evidence_source = ""
        maintenance_evidence_excerpt = ""

    commercial_reuse_status = _commercial_reuse_status(
        license_status=license_status,
        license_expression=license_expression,
        maintenance_status=maintenance_status,
        controlled_provenance=provenance_status == "fetched",
        reason_codes=reason_codes,
    )

    return SourceIntakeGovernance(
        policy_version=POLICY_VERSION,
        assessed_at=assessment_time.isoformat(),
        source_provenance_status=provenance_status,
        license_status=license_status,
        license_expression=license_expression,
        license_evidence_kind=license_evidence_kind,
        license_evidence_source=license_evidence_source,
        license_evidence_excerpt=license_evidence_excerpt,
        maintenance_status=maintenance_status,
        maintenance_updated_at=maintenance_updated_at,
        maintenance_evidence_kind=maintenance_evidence_kind,
        maintenance_evidence_source=maintenance_evidence_source,
        maintenance_evidence_excerpt=maintenance_evidence_excerpt,
        commercial_reuse_policy=COMMERCIAL_REUSE_POLICY,
        commercial_reuse_status=commercial_reuse_status,
        commercial_reuse_reason_codes=reason_codes,
    )


def source_governance_payload(
    value: SourceIntakeGovernance | Mapping[str, object] | object | None,
) -> dict[str, object] | None:
    """Return the nested governance record without trusting sibling item fields."""
    if isinstance(value, SourceIntakeGovernance):
        return value.model_dump(mode="json")
    if isinstance(value, Mapping):
        return {str(key): raw_value for key, raw_value in value.items()}
    model_dump = getattr(value, "model_dump", None)
    if callable(model_dump):
        payload = model_dump(mode="json")
        if isinstance(payload, dict):
            return {str(key): raw_value for key, raw_value in payload.items()}
    return None


def commercial_reuse_governance_status(
    value: SourceIntakeGovernance | Mapping[str, object] | object | None,
) -> CommercialReuseStatus | None:
    """Return a declared nested governance status when it is one of the policy states."""
    payload = source_governance_payload(value)
    if payload is None:
        return None
    status = _normalized_text(str(payload.get("commercial_reuse_status") or "")).lower()
    if status == "eligible":
        return "eligible"
    if status == "review_required":
        return "review_required"
    if status == "blocked":
        return "blocked"
    return None


def commercial_reuse_eligibility_reason_codes(
    value: SourceIntakeGovernance | Mapping[str, object] | object | None,
) -> list[str]:
    """Validate the complete audit record required for automatic external reuse."""
    governance = _coerce_source_governance(value)
    if governance is None:
        return ["source_governance_missing"]

    reason_codes: list[str] = []
    if governance.policy_version != POLICY_VERSION:
        reason_codes.append("source_governance_policy_invalid")
    if governance.commercial_reuse_policy != COMMERCIAL_REUSE_POLICY:
        reason_codes.append("commercial_reuse_policy_invalid")
    if governance.commercial_reuse_status != "eligible":
        reason_codes.append("commercial_reuse_status_not_eligible")
    if governance.source_provenance_status.casefold() != "fetched":
        reason_codes.append("controlled_provenance_missing")

    if governance.license_status != "observed":
        reason_codes.append("license_not_observed")
    canonical_license = _canonical_spdx_identifier(governance.license_expression)
    if canonical_license not in PERMISSIVE_SPDX_IDENTIFIERS:
        reason_codes.append("license_not_in_permissive_allowlist")
    if governance.license_evidence_kind != "source_spdx":
        reason_codes.append("license_evidence_not_source_spdx")
    if not _normalized_text(governance.license_evidence_source):
        reason_codes.append("license_evidence_source_missing")
    license_match = _SPDX_LICENSE_PATTERN.search(governance.license_evidence_excerpt)
    if license_match is None:
        reason_codes.append("license_evidence_excerpt_missing")
    elif _canonical_spdx_identifier(license_match.group(1)) != canonical_license:
        reason_codes.append("license_evidence_expression_mismatch")

    if governance.maintenance_status != "reported_recent":
        reason_codes.append("maintenance_not_reported_recent")
    if governance.maintenance_evidence_kind != "source_last_updated":
        reason_codes.append("maintenance_evidence_not_source_report")
    if not _normalized_text(governance.maintenance_evidence_source):
        reason_codes.append("maintenance_evidence_source_missing")
    maintenance_match = _LAST_UPDATED_PATTERN.search(governance.maintenance_evidence_excerpt)
    if maintenance_match is None:
        reason_codes.append("maintenance_evidence_excerpt_missing")

    assessment_time = _parse_datetime(governance.assessed_at or "")
    if assessment_time is None:
        reason_codes.append("assessment_time_missing")
    maintenance_date = _parse_date(governance.maintenance_updated_at or "")
    if maintenance_date is None:
        reason_codes.append("maintenance_date_invalid")
    elif assessment_time is not None:
        if maintenance_date > assessment_time.date():
            reason_codes.append("maintenance_reported_date_invalid")
        elif (assessment_time.date() - maintenance_date).days > MAINTENANCE_RECENCY_DAYS:
            reason_codes.append("maintenance_reported_stale")
    if maintenance_match is not None and maintenance_date is not None:
        if _parse_date(maintenance_match.group(1)) != maintenance_date:
            reason_codes.append("maintenance_evidence_date_mismatch")

    expected_audit_signals = {
        "license_permissive_spdx_observed",
        "maintenance_reported_recent",
    }
    if not expected_audit_signals.issubset(set(governance.commercial_reuse_reason_codes)):
        reason_codes.append("commercial_reuse_audit_signals_missing")
    return list(dict.fromkeys(reason_codes))


def is_commercial_reuse_eligible(
    governance: SourceIntakeGovernance | Mapping[str, object] | object | None,
) -> bool:
    """Whether a nested governance record permits automatic commercial reuse."""
    return not commercial_reuse_eligibility_reason_codes(governance)


def is_external_reference_source(source_uri: str, source_type: str = "") -> bool:
    """Classify references conservatively without hiding explicit local work."""
    source = str(source_uri or "").strip()
    normalized_source = source.casefold()
    normalized_source_type = str(source_type or "").strip().casefold()
    if _is_remote_reference_uri(source):
        return True
    if normalized_source_type.startswith(_EXTERNAL_SOURCE_TYPE_PREFIXES):
        return True
    if _is_explicit_local_reference(source, normalized_source, normalized_source_type):
        return False
    return bool(source or normalized_source_type)


def _coerce_source_governance(
    value: SourceIntakeGovernance | Mapping[str, object] | object | None,
) -> SourceIntakeGovernance | None:
    if isinstance(value, SourceIntakeGovernance):
        return value
    payload = source_governance_payload(value)
    if payload is None:
        return None
    try:
        return SourceIntakeGovernance.model_validate(payload)
    except ValueError:
        return None


def _is_remote_reference_uri(source: str) -> bool:
    if not source or _WINDOWS_ABSOLUTE_PATH_PATTERN.match(source):
        return False
    if _GIT_SSH_REFERENCE_PATTERN.match(source):
        return True
    scheme_match = _URI_SCHEME_PATTERN.match(source)
    return scheme_match is not None and scheme_match.group(1).casefold() not in _LOCAL_URI_SCHEMES


def _is_explicit_local_reference(
    source: str,
    normalized_source: str,
    normalized_source_type: str,
) -> bool:
    if normalized_source.startswith(_LOCAL_URI_PREFIXES) or normalized_source_type.startswith(
        _LOCAL_SOURCE_TYPE_PREFIXES
    ):
        return True
    if _WINDOWS_ABSOLUTE_PATH_PATTERN.match(source) or source.startswith(("\\\\", "/")):
        return True
    return source.startswith(("./", "../", ".\\", "..\\", "~/", "~\\"))


def _commercial_reuse_status(
    *,
    license_status: str,
    license_expression: str,
    maintenance_status: str,
    controlled_provenance: bool,
    reason_codes: list[str],
) -> CommercialReuseStatus:
    if not controlled_provenance:
        reason_codes.append("controlled_provenance_missing")
    if license_status != "observed":
        reason_codes.append(
            "license_declared_unverified" if license_status == "declared" else "license_unknown"
        )
    elif license_expression not in PERMISSIVE_SPDX_IDENTIFIERS:
        reason_codes.append("license_not_in_permissive_allowlist")
        return "blocked"
    else:
        reason_codes.append("license_permissive_spdx_observed")

    if maintenance_status == "reported_stale":
        reason_codes.append("maintenance_reported_stale")
        return "blocked"
    if maintenance_status == "reported_recent":
        reason_codes.append("maintenance_reported_recent")
    elif maintenance_status == "declared":
        reason_codes.append("maintenance_declared_unverified")
    else:
        reason_codes.append("maintenance_unknown")

    if (
        license_status == "observed"
        and license_expression in PERMISSIVE_SPDX_IDENTIFIERS
        and maintenance_status == "reported_recent"
        and controlled_provenance
    ):
        return "eligible"
    return "review_required"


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


# --------------------------------------------------------------------------- #
# Provenance classification & source/collection validation
# --------------------------------------------------------------------------- #


def classify_resource_provenance(item: Any) -> str:
    """Separate immutable user sources from AI-generated briefs and learner notes."""
    asset_type = str(
        item.get("asset_type") or item.get("assetType")
        if isinstance(item, dict)
        else getattr(item, "asset_type", "")
    ).strip().lower()
    if asset_type in {"research_brief", "trainer_brief", "teaching_brief"}:
        return "trainer_brief"
    if asset_type in {"note", "learner_note", "reflection_note"}:
        return "learner_note"
    tags_raw = item.get("tags") if isinstance(item, dict) else getattr(item, "tags", None)
    tags = {str(t).strip().lower() for t in (tags_raw or []) if str(t).strip()}
    if "trainer_brief" in tags or "research_brief" in tags:
        return "trainer_brief"
    if "learner_note" in tags or "note" in tags:
        return "learner_note"
    kind = str(
        item.get("kind") if isinstance(item, dict) else getattr(item, "kind", "")
    ).strip().lower()
    if kind in {"note", "learner_note"}:
        return "learner_note"
    return "original_source"


def local_source_path(source: str) -> Path | None:
    """Resolve a local path or ``file://`` URI, returning ``None`` for remote URLs."""
    normalized = str(source or "").strip()
    if not normalized or normalized.startswith(("http://", "https://")):
        return None
    parsed = urlparse(normalized)
    if parsed.scheme == "file":
        raw_path = unquote(parsed.path or "")
        netloc = unquote(parsed.netloc or "")
        if netloc and netloc.lower() != "localhost":
            if len(netloc) == 2 and netloc[0].isalpha() and netloc[1] == ":":
                raw_path = f"{netloc}{raw_path}"
            else:
                raw_path = f"//{netloc}{raw_path}"
        if len(raw_path) >= 3 and raw_path[0] == "/" and raw_path[1].isalpha() and raw_path[2] == ":":
            raw_path = raw_path[1:]
        if not raw_path:
            raise ValueError("Local file URL must include a filesystem path.")
        return Path(raw_path).expanduser()
    if len(parsed.scheme) == 1 and len(normalized) >= 2 and normalized[1] == ":":
        return Path(normalized).expanduser()
    if parsed.scheme:
        return None
    return Path(normalized).expanduser()


def resolved_workspace_root(workspace_path: str | None) -> Path | None:
    normalized = str(workspace_path or "").strip()
    if not normalized or "://" in normalized:
        return None
    root = Path(normalized).expanduser().resolve(strict=False)
    if not root.exists() or not root.is_dir():
        return None
    return root


def source_extension(source: str) -> str:
    normalized = str(source or "").strip().lower()
    for compound in (".tar.gz", ".tar.bz2", ".tar.xz"):
        if normalized.endswith(compound):
            return compound
    return Path(normalized).suffix.lower()


def safe_slug(value: str) -> str:
    return "".join(ch if ch.isalnum() else "-" for ch in value.lower()).strip("-")


def resource_suffix(kind: str, name: str, source: str) -> str:
    name_suffix = Path(name).suffix.lower()
    if name_suffix:
        return name_suffix
    src_suffix = Path(source).suffix.lower()
    if src_suffix:
        return src_suffix
    return {
        "markdown": ".md",
        "code": ".txt",
        "text": ".txt",
        "pdf": ".pdf",
        "epub": ".epub",
        "docx": ".docx",
        "pptx": ".pptx",
        "html": ".html",
        "image": ".txt",
    }.get(kind, ".txt")


def validate_source_within_allowed_roots(
    source: str,
    allowed_roots: list[Path],
    *,
    source_type: str = "file",
) -> None:
    local_path = local_source_path(source)
    if local_path is None:
        return
    if not local_path.exists():
        raise FileNotFoundError(f"Local resource source does not exist: {local_path}")
    normalized = local_path.resolve(strict=False)
    for root in allowed_roots:
        try:
            normalized.relative_to(root.resolve(strict=False))
            break
        except ValueError:
            continue
    else:
        raise PermissionError(
            f"Resource source must stay within the active workspace root: {normalized}"
        )
    if source_type == "folder" and not normalized.is_dir():
        raise NotADirectoryError(f"Local resource source must point to a folder: {normalized}")


def validate_source(source: str, *, source_type: str = "file") -> None:
    local_path = local_source_path(source)
    if local_path is None:
        return
    if not local_path.exists():
        raise FileNotFoundError(f"Local resource source does not exist: {local_path}")
    if local_path.is_dir() and source_type != "folder":
        raise IsADirectoryError(f"Local resource source must point to a file, not a directory: {local_path}")
    if source_type == "folder" and not local_path.is_dir():
        raise NotADirectoryError(f"Local resource source must point to a folder: {local_path}")


def normalize_source_items(source_items: list[str] | None) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()
    for item in source_items or []:
        cleaned = str(item or "").strip()
        if not cleaned or cleaned in seen:
            continue
        seen.add(cleaned)
        normalized.append(cleaned)
        if len(normalized) >= MAX_FOLDER_INGEST_ITEMS:
            break
    return normalized


def validate_folder_source_items(
    source: str,
    source_items: list[str] | None,
    *,
    allow_missing: bool = False,
) -> None:
    folder_path = local_source_path(source)
    if folder_path is None:
        raise ValueError("Folder resource source must be a local filesystem path.")
    if not folder_path.exists():
        raise FileNotFoundError(f"Local resource source does not exist: {folder_path}")
    folder_root = folder_path.resolve(strict=True)
    if not folder_root.is_dir():
        raise NotADirectoryError(f"Local resource source must point to a folder: {folder_root}")
    for source_item in normalize_source_items(source_items):
        item_path = local_source_path(source_item)
        if item_path is None:
            raise ValueError("Folder resource source items must be local filesystem paths.")
        if not item_path.exists():
            if allow_missing:
                continue
            raise FileNotFoundError(f"Folder resource source item does not exist: {item_path}")
        resolved_item = item_path.resolve(strict=True)
        try:
            resolved_item.relative_to(folder_root)
        except ValueError as exc:
            raise PermissionError(
                f"Folder resource source item must stay within its declared folder root: {resolved_item}"
            ) from exc


def normalize_collection_path(value: str | None) -> str | None:
    if value is None:
        return None
    candidate = value.strip()
    if not candidate:
        raise ValueError("collection_path must be a non-empty POSIX relative file path.")
    if "\\" in candidate or "\x00" in candidate:
        raise ValueError("collection_path must use safe POSIX path separators.")
    if candidate.startswith("/") or re.match(r"^[A-Za-z]:", candidate) or "://" in candidate:
        raise ValueError("collection_path must be relative to its resource collection.")
    parts = candidate.split("/")
    if any(not part or part in {".", ".."} for part in parts):
        raise ValueError("collection_path must not contain empty, current, or parent segments.")
    normalized = PurePosixPath(*parts).as_posix()
    if normalized in {"", "."} or PurePosixPath(normalized).is_absolute():
        raise ValueError("collection_path must be a non-empty POSIX relative file path.")
    return normalized


def normalize_collection_root(value: str | None) -> str | None:
    if value is None:
        return None
    candidate = str(value).strip()
    if not candidate:
        raise ValueError("collection_root must be a non-empty local directory path.")
    root = local_source_path(candidate)
    if root is None:
        raise ValueError("collection_root must be a local filesystem directory.")
    absolute_root = Path(os.path.abspath(str(root))).expanduser()
    if not absolute_root.exists() or not absolute_root.is_dir():
        raise ValueError("collection_root must point to an existing local directory.")
    return str(absolute_root)


def validate_collection_identity(
    source: str,
    *,
    collection_path: str | None,
    collection_root: str | None,
) -> None:
    if (collection_path is None) != (collection_root is None):
        raise ValueError(
            "collection_path and collection_root must be supplied together to prove a resource collection."
        )
    if collection_path is None or collection_root is None:
        return
    source_path = local_source_path(source)
    if source_path is None or not source_path.exists():
        raise ValueError("collection_root requires a local resource source.")
    resolved_source = source_path.resolve(strict=True)
    root_path = Path(collection_root)
    resolved_root = root_path.resolve(strict=True)
    try:
        relative_source = resolved_source.relative_to(resolved_root)
    except ValueError as exc:
        raise ValueError("Resource source must stay within collection_root.") from exc
    expected_path = PurePosixPath(root_path.name, *relative_source.parts).as_posix()
    if collection_path != expected_path:
        raise ValueError(
            "collection_path must match collection_root basename and the source-relative path."
        )


def materialize_inline_content(
    request: ResourceUploadRequest,
    *,
    materialized_dir: Path,
) -> ResourceUploadRequest:
    """Persist inline uploaded bytes/text into Trainer-owned library storage."""
    inline_content = request.content
    if not inline_content or request.kind == "url":
        return request
    normalized_source = str(request.source or "").strip()
    suffix = resource_suffix(request.kind, request.name, normalized_source)
    safe_name = safe_slug(request.name) or "resource"
    collection_path = normalize_collection_path(request.collection_path)
    collection_root = request.collection_root
    if (collection_path is None) != (collection_root is None):
        raise ValueError("collection_path and collection_root must be supplied together.")
    if collection_path is not None:
        parts = PurePosixPath(collection_path).parts
        if len(parts) < 2:
            raise ValueError("An imported collection must include a relative file path.")
        root_path = materialized_dir / "collections" / uuid4().hex / parts[0]
        file_path = root_path.joinpath(*parts[1:])
        collection_root = str(root_path)
    else:
        file_path = materialized_dir / f"{safe_name}-{uuid4().hex[:8]}{suffix}"
    file_path.parent.mkdir(parents=True, exist_ok=True)
    encoding = request.content_encoding or "utf-8"
    if encoding == "base64":
        file_path.write_bytes(base64.b64decode(inline_content))
    else:
        file_path.write_bytes(inline_content.encode("utf-8"))
    return request.model_copy(
        update={
            "source": str(file_path),
            "content": None,
            "content_encoding": None,
            "collection_root": collection_root,
        }
    )


def ensure_registry_resource(registry: Any, resource: ApiResourceRecord) -> ResourceRecord:
    """Rehydrate the transient ingest registry from the durable resource record."""
    existing = registry.get(resource.id)
    if existing is not None:
        return existing
    return registry.register(
        ResourceRecord(
            id=resource.id,
            kind=ResourceKind(resource.kind),
            source_uri=resource.source,
            title=resource.name,
            summary=resource.summary,
            metadata={
                "tags": list(resource.tags),
                "source_items": list(resource.source_items),
                "collection_path": resource.collection_path,
                "collection_root": resource.collection_root,
                "source_declaration": resource.source_declaration.model_dump(mode="json"),
                "source_governance": resource.source_governance.model_dump(mode="json"),
            },
        )
    )


def is_folder_resource(resource: ApiResourceRecord) -> bool:
    if resource.source_items or resource.source_type == "folder":
        return True
    local_path = local_source_path(resource.source)
    return bool(local_path is not None and local_path.exists() and local_path.is_dir())


# --------------------------------------------------------------------------- #
# Quality, trust, deduplication, fragment & reference curation
# --------------------------------------------------------------------------- #


def truncate_text(value: str, *, max_chars: int) -> str:
    text = " ".join(value.split())
    if len(text) <= max_chars:
        return text
    return text[: max_chars - 1].rstrip() + "…"


def append_unique(existing: list[str], extra: list[str]) -> list[str]:
    merged: list[str] = []
    seen: set[str] = set()
    for value in [*existing, *extra]:
        cleaned = str(value or "").strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            merged.append(cleaned)
    return merged


def dedupe_text(values: list[str], *, limit: int) -> list[str]:
    return append_unique(values, [])[:limit]


def source_type_for(kind: str, source: str) -> str:
    if kind == "url":
        parsed = urlparse(source)
        return f"url:{parsed.netloc or source}"
    return f"local:{kind}"


def freshness_for(
    kind: str,
    source: str,
    *,
    fetched_at: str | None = None,
) -> Literal["fresh", "stale", "unknown"]:
    if kind == "url":
        return "fresh" if fetched_at else "unknown"
    local_path = local_source_path(source)
    if local_path is None or not local_path.exists():
        return "unknown"
    modified_at = datetime.fromtimestamp(local_path.stat().st_mtime, tz=UTC)
    return "stale" if datetime.now(UTC) - modified_at > timedelta(days=365) else "fresh"


def canonical_source(source: str) -> str:
    local_path = local_source_path(source)
    if local_path is not None:
        return str(local_path)
    parsed = urlparse(source)
    if parsed.scheme and parsed.scheme != "file":
        return f"{parsed.scheme}://{parsed.netloc}{parsed.path or '/'}"
    return str(Path(source).expanduser())


def duplicate_key(kind: str, source: str, chunks: list[ResourceChunk]) -> str:
    canonical = canonical_source(source)
    text_seed = "\n".join(chunk.text for chunk in chunks[:3] if chunk.text)
    digest = sha1(text_seed.encode("utf-8")).hexdigest()[:16] if text_seed else "no-content"
    return f"{kind}:{canonical}:{digest}"


def quality_flags(
    kind: str,
    warnings: list[str],
    *,
    network_allowed: bool,
    freshness: str,
    extracted_characters: int,
    chunks: list[ResourceChunk],
) -> list[str]:
    flags: list[str] = []
    warning_blob = " ".join(warnings).lower()
    if kind == "url" and not network_allowed:
        flags.append("network_disabled")
    if "fetch failed" in warning_blob:
        flags.append("fetch_failed")
    if "fetch blocked" in warning_blob or "not allowed" in warning_blob:
        flags.append("blocked_source")
    if "placeholder" in warning_blob:
        flags.append("placeholder")
    if "vision capability disabled" in warning_blob:
        flags.append("vision_disabled")
    if freshness == "stale":
        flags.append("stale")
    if not any(chunk.text.strip() for chunk in chunks):
        flags.append("no_content")
    elif extracted_characters < 24:
        flags.append("thin_content")
    return flags


def trust_score(kind: str, flags: list[str]) -> float:
    base = (
        0.84
        if kind in {"markdown", "code", "text", "pdf", "epub", "docx", "pptx", "html"}
        else 0.74
        if kind == "url"
        else 0.55
    )
    penalties = {
        "network_disabled": 0.4,
        "fetch_failed": 0.55,
        "blocked_source": 0.6,
        "placeholder": 0.22,
        "vision_disabled": 0.1,
        "stale": 0.12,
        "thin_content": 0.08,
        "no_content": 0.25,
        "source_conflict": 0.18,
        "duplicate": 0.05,
    }
    for flag, penalty in penalties.items():
        if flag in flags:
            base -= penalty
    return max(0.05, min(round(base, 2), 0.99))


def evidence_summary(content: str, *, title: str = "") -> str:
    raw = content.strip()
    text = " ".join(raw.split())
    if not text:
        return ""
    prefer_two_sentences = False
    normalized = re.sub(r"^[\ufeff\s#>*-]+", "", raw).strip()
    title_hint = " ".join(title.lower().split())
    normalized_hint = " ".join(normalized.lower().split())
    if title_hint and normalized_hint.startswith(title_hint):
        normalized = normalized[len(title.strip()) :].lstrip(" :-—–,.;")
        prefer_two_sentences = True
    elif ":" in normalized:
        head, tail = normalized.split(":", 1)
        if len(head.strip()) < 80 and tail.strip():
            normalized = tail.strip()
            prefer_two_sentences = True
    if "\n" in normalized:
        lines = [line.strip() for line in normalized.splitlines() if line.strip()]
        if len(lines) > 1:
            normalized = " ".join(lines[1:] or lines[:1])
            prefer_two_sentences = True
    if normalized:
        text = normalized
    parts = re.split(r"(?<=[.!?。！？])\s+", text, maxsplit=2)
    sentences = [part.strip() for part in parts if part.strip()]
    if sentences:
        text = " ".join(sentences[:2] if prefer_two_sentences and len(sentences) > 1 else sentences[:1])
    return text[:160]


def why_it_matters(resource: ApiResourceRecord, chunk: ResourceChunk) -> str:
    title = resource.name.strip() or resource.kind
    if resource.kind == "code" and chunk.start_line and chunk.end_line:
        return f"Shows a concrete implementation slice from {title} lines {chunk.start_line}-{chunk.end_line}."
    if resource.kind == "url":
        return f"Provides grounded external context from {title}."
    if resource.kind == "pdf":
        return f"Captures a reusable excerpt from {title}."
    return f"Grounds follow-up coaching with {title}."


def build_knowledge_fragments(
    *,
    resource: ApiResourceRecord,
    canonical_src: str,
    trust: float,
    freshness: str,
    chunks: list[ResourceChunk],
    flags: list[str],
    dup_key: str,
    version: dict[str, Any] | None = None,
    workspace_id: str = "",
    paragraph_anchors: list[dict[str, Any]] | None = None,
    content_language: str | None = None,
    version_store: Any | None = None,
) -> list[dict[str, Any]]:
    if any(flag in BLOCKING_QUALITY_FLAGS for flag in flags):
        return []
    fragments: list[dict[str, Any]] = []
    anchors = paragraph_anchors or []
    for idx, chunk in enumerate(chunks[:3]):
        snippet = truncate_text(chunk.text.strip(), max_chars=180)
        if not snippet:
            continue
        anchor_meta = anchors[idx] if idx < len(anchors) and isinstance(anchors[idx], dict) else {}
        paragraph_anchor = str(anchor_meta.get("anchor_id") or f"¶chunk:{chunk.order}@{chunk.start_line or 0}")
        loc_dict: dict[str, Any] = {
            "path": canonical_src,
            "chunk_id": chunk.chunk_id,
            "line_start": chunk.start_line,
            "line_end": chunk.end_line,
            "paragraph_anchor": paragraph_anchor,
        }
        for key in (
            "page", "slide", "slide_title", "heading", "markdown_path",
            "paragraph_index", "char_offset", "char_length",
            "spine_index", "spine_id", "element_path", "href",
        ):
            if key in anchor_meta and anchor_meta[key] is not None:
                loc_dict[key] = anchor_meta[key]
        fragment_payload = {
            "id": chunk.chunk_id,
            "resource_id": resource.id,
            "title": resource.name.strip() or resource.id,
            "snippet": snippet,
            "summary": truncate_text(snippet, max_chars=96),
            "evidence_summary": truncate_text(evidence_summary(chunk.text, title=resource.name), max_chars=160),
            "source": canonical_src,
            "source_type": resource.source_type or source_type_for(resource.kind, resource.source),
            "kind": resource.kind,
            "trust_score": trust,
            "freshness": freshness,
            "fetched_at": datetime.now(UTC).isoformat() if resource.kind == "url" else None,
            "duplicate_key": dup_key,
            "quality_flags": list(flags),
            "focus_area": resource.name.strip() or resource.kind,
            "line_start": chunk.start_line,
            "line_end": chunk.end_line,
            "paragraph_anchor": paragraph_anchor,
            "content_language": content_language or resource.content_language,
            "location": loc_dict,
            "why_it_matters": why_it_matters(resource, chunk),
            **provenance_payload(
                resource_id=resource.id,
                version_id=(version or {}).get("version_id"),
                content_hash=(version or {}).get("content_hash") or resource.content_hash,
                location=loc_dict,
            ),
        }
        if workspace_id and version_store is not None:
            citation = version_store.record_citation(
                workspace_id=workspace_id,
                resource_id=resource.id,
                version_id=fragment_payload.get("version_id"),
                content_hash=fragment_payload.get("content_hash"),
                location=fragment_payload.get("location"),
                payload={"fragment_id": chunk.chunk_id},
            )
            fragment_payload["citation_id"] = citation["citation_id"]
        fragments.append(fragment_payload)
    return fragments


def canonical_resource_for_duplicate_key(
    resources: list[ApiResourceRecord],
    dup_key: str,
    *,
    exclude_id: str,
) -> ApiResourceRecord | None:
    return next((item for item in resources if item.id != exclude_id and item.duplicate_key == dup_key), None)


def canonical_resource_for_content_hash(
    resources: list[ApiResourceRecord],
    content_hash: str,
    *,
    exclude_id: str,
) -> ApiResourceRecord | None:
    wanted = str(content_hash or "").strip()
    if not wanted or wanted == "no-content":
        return None
    for item in resources:
        if item.id == exclude_id or item.index_status != "indexed":
            continue
        if str(item.content_hash or "").strip() == wanted or str(item.indexed_source_hash or "").strip() == wanted:
            return item
    return None


def conflicting_resource_for_source(
    resources: list[ApiResourceRecord],
    *,
    kind: str,
    canonical_src: str,
    dup_key: str,
    exclude_id: str,
) -> ApiResourceRecord | None:
    return next(
        (
            item
            for item in resources
            if item.id != exclude_id
            and item.kind == kind
            and item.canonical_source == canonical_src
            and item.duplicate_key
            and item.duplicate_key != dup_key
        ),
        None,
    )


def dedupe_resources(resources: list[ApiResourceRecord]) -> list[ApiResourceRecord]:
    deduped: list[ApiResourceRecord] = []
    seen_ids: set[str] = set()
    seen_keys: set[str] = set()
    for resource in resources:
        if resource.id in seen_ids:
            continue
        seen_ids.add(resource.id)
        key = resource.duplicate_key.strip()
        if key and key in seen_keys:
            continue
        if key:
            seen_keys.add(key)
        deduped.append(resource)
    return deduped


def resource_rank_key(resource: ApiResourceRecord) -> tuple[object, ...]:
    return (
        "duplicate" in resource.quality_flags,
        "source_conflict" in resource.quality_flags,
        "blocked_source" in resource.quality_flags,
        "fetch_failed" in resource.quality_flags,
        "network_disabled" in resource.quality_flags,
        "placeholder" in resource.quality_flags,
        "no_content" in resource.quality_flags,
        -(resource.trust_score or 0.0),
        resource.freshness != "fresh",
        resource.fetched_at or "",
    )


def resource_is_curatable(resource: ApiResourceRecord) -> bool:
    if any(flag in BLOCKING_QUALITY_FLAGS for flag in resource.quality_flags):
        return False
    return bool(resource.knowledge_fragments and resource.trust_score >= 0.35)


def fragment_signature(fragment: dict[str, object]) -> str:
    snippet = str(fragment.get("snippet", "") or "").strip().lower()
    kind = str(fragment.get("kind", "") or "").strip().lower()
    digest = sha1(snippet.encode("utf-8")).hexdigest()[:16] if snippet else "empty"
    return f"{kind}::{digest}"


def materialize_fragment(
    resource: ApiResourceRecord,
    fragment: dict[str, object],
) -> dict[str, Any] | None:
    snippet = truncate_text(str(fragment.get("snippet", "") or "").strip(), max_chars=180)
    if not snippet:
        return None
    raw_quality_flags = fragment.get("quality_flags", [])
    frag_flags = raw_quality_flags if isinstance(raw_quality_flags, list) else []
    flags = append_unique([str(i) for i in resource.quality_flags], [i for i in frag_flags if isinstance(i, str)])
    if any(flag in BLOCKING_QUALITY_FLAGS for flag in flags):
        return None
    source = str(fragment.get("source", resource.canonical_source or resource.source))
    location = fragment.get("location")
    if not isinstance(location, dict):
        location = {
            "path": source,
            "chunk_id": str(fragment.get("id", "") or "").strip() or None,
            "line_start": fragment.get("line_start"),
            "line_end": fragment.get("line_end"),
        }
    normalized_prov = provenance_payload(
        resource_id=str(fragment.get("resource_id", "") or resource.id),
        version_id=str(fragment.get("version_id", "") or "").strip() or None,
        content_hash=str(fragment.get("content_hash", "") or "").strip() or resource.content_hash,
        location=location,
        fallback_path=source,
    )
    return {
        "id": str(fragment.get("id", "") or resource.id),
        "resource_id": normalized_prov["resource_id"],
        "title": str(fragment.get("title", "") or resource.name.strip() or resource.id),
        "snippet": snippet,
        "summary": truncate_text(str(fragment.get("summary", "") or snippet), max_chars=96),
        "evidence_summary": truncate_text(
            str(fragment.get("evidence_summary", "") or evidence_summary(snippet, title=resource.name)),
            max_chars=160,
        ),
        "source": source,
        "source_type": str(fragment.get("source_type", resource.source_type or source_type_for(resource.kind, resource.source))),
        "kind": str(fragment.get("kind", resource.kind)),
        "trust_score": _float_or_default(fragment.get("trust_score") or resource.trust_score, default=resource.trust_score),
        "freshness": str(fragment.get("freshness", resource.freshness) or resource.freshness),
        "fetched_at": fragment.get("fetched_at", resource.fetched_at),
        "duplicate_key": str(fragment.get("duplicate_key", resource.duplicate_key)),
        "quality_flags": flags,
        "focus_area": str(fragment.get("focus_area", resource.name.strip() or resource.kind)),
        "line_start": fragment.get("line_start"),
        "line_end": fragment.get("line_end"),
        "location": normalized_prov["location"],
        "why_it_matters": str(fragment.get("why_it_matters") or f"Grounds follow-up coaching with {resource.name}.").strip(),
        "source_governance": resource.source_governance.model_dump(mode="json"),
        **normalized_prov,
    }


def _fragment_matches_focus(
    fragment: dict[str, object],
    resource: ApiResourceRecord,
    normalized_focus: str,
) -> bool:
    haystack = " ".join(
        [
            str(resource.name or ""),
            str(resource.summary or ""),
            str(fragment.get("snippet", "") or ""),
            str(fragment.get("why_it_matters", "") or ""),
        ]
    ).lower()
    return normalized_focus in haystack


def top_knowledge_fragments(
    resources: list[ApiResourceRecord],
    *,
    max_fragments: int = 8,
) -> list[dict[str, Any]]:
    ranked = sorted(dedupe_resources(resources), key=resource_rank_key)
    fragments: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    for resource in ranked:
        if not resource_is_curatable(resource):
            continue
        for fragment in resource.knowledge_fragments:
            if not isinstance(fragment, dict):
                continue
            normalized = materialize_fragment(resource, fragment)
            if normalized is None:
                continue
            sig = fragment_signature(normalized)
            if sig in seen_sigs:
                continue
            seen_sigs.add(sig)
            fragments.append(normalized)
            if len(fragments) >= max_fragments:
                return fragments
    return fragments


def curated_background_references(
    resources: list[ApiResourceRecord],
    *,
    max_fragments: int = 6,
    focus_area: str | None = None,
) -> list[dict[str, Any]]:
    ranked = sorted(dedupe_resources(resources), key=resource_rank_key)
    normalized_focus = (focus_area or "").strip().lower()
    fragments: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    for resource in ranked:
        if not resource_is_curatable(resource):
            continue
        for fragment in resource.knowledge_fragments:
            if not isinstance(fragment, dict):
                continue
            normalized = materialize_fragment(resource, fragment)
            if normalized is None:
                continue
            if normalized_focus and not _fragment_matches_focus(normalized, resource, normalized_focus):
                continue
            sig = fragment_signature(normalized)
            if sig in seen_sigs or not str(normalized.get("snippet", "") or "").strip():
                continue
            seen_sigs.add(sig)
            fragments.append(normalized)
            if len(fragments) >= max_fragments:
                return fragments
    return fragments


def merge_external_references(
    *,
    requested_fragments: list[dict[str, object]] | None = None,
    curated_fragments: list[dict[str, object]] | None = None,
    research_findings: list[dict[str, object]] | None = None,
    focus_area: str | None = None,
    limit: int = 6,
) -> list[dict[str, Any]]:
    normalized_focus = (focus_area or "").strip().lower()
    candidates: list[dict[str, Any]] = []
    for origin, items in (
        ("requested_resource", requested_fragments or []),
        ("curated_resource", curated_fragments or []),
        ("background_research", research_findings or []),
    ):
        for item in items:
            normalized = _normalize_external_reference(item, origin=origin)
            if normalized is not None:
                candidates.append(normalized)
    ranked = sorted(candidates, key=lambda item: _external_reference_rank_key(item, normalized_focus))
    deduped: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    seen_keys: set[str] = set()
    for item in ranked:
        dup_key = normalize_reference_key(str(item.get("duplicate_key", "") or ""))
        if dup_key and dup_key in seen_keys:
            continue
        sig = _external_reference_content_signature(item)
        if sig and sig in seen_sigs:
            continue
        if dup_key:
            seen_keys.add(dup_key)
        if sig:
            seen_sigs.add(sig)
        deduped.append(item)
        if len(deduped) >= limit:
            break
    return deduped


def _normalize_external_reference(item: object, *, origin: str) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    snippet = truncate_text(str(item.get("snippet", "") or "").strip(), max_chars=180)
    if not snippet:
        return None
    source = str(item.get("source", "") or "").strip()
    title = str(
        item.get("title") or item.get("focus_area") or item.get("summary") or item.get("resource_id") or "External reference"
    ).strip()
    source_type = str(item.get("source_type", "") or "").strip() or _external_reference_source_type(source, origin=origin)
    freshness = str(item.get("freshness", "") or "").strip() or (
        "fresh" if origin != "background_research" else "recent"
    )
    raw_flags = [str(flag).strip() for flag in item.get("quality_flags", []) if str(flag).strip()]
    src_gov, reuse_status, reuse_reasons, gov_flags = _external_reference_governance_audit(
        item, source=source, source_type=source_type
    )
    return {
        "id": str(item.get("id", "") or item.get("resource_id", "") or source or snippet[:32]).strip(),
        "resource_id": str(item.get("resource_id", "") or item.get("id", "")).strip(),
        "title": title,
        "snippet": snippet,
        "summary": truncate_text(str(item.get("summary", "") or snippet), max_chars=96),
        "evidence_summary": truncate_text(
            str(item.get("evidence_summary", "") or evidence_summary(snippet, title=title)),
            max_chars=160,
        ),
        "source": source,
        "source_type": source_type,
        "kind": str(item.get("kind", "research_finding" if origin == "background_research" else "reference")).strip(),
        "trust_score": float(item.get("trust_score", 0.0) or 0.0),
        "freshness": freshness,
        "fetched_at": item.get("fetched_at") or item.get("created_at"),
        "created_at": item.get("created_at") or item.get("fetched_at"),
        "duplicate_key": str(item.get("duplicate_key", "") or "").strip(),
        "quality_flags": append_unique(raw_flags, [origin, *gov_flags]),
        "focus_area": str(item.get("focus_area", "") or title or "external reference").strip(),
        "why_it_matters": str(
            item.get("why_it_matters")
            or item.get("fit_reason")
            or item.get("training_value")
            or f"Grounds follow-up coaching with {title}."
        ).strip(),
        "reference_origin": origin,
        "source_governance": src_gov,
        "commercial_reuse_status": reuse_status,
        "commercial_reuse_reason_codes": reuse_reasons,
    }


def _external_reference_governance_audit(
    item: Mapping[str, object],
    *,
    source: str,
    source_type: str,
) -> tuple[dict[str, Any] | None, str, list[str], list[str]]:
    source_governance = source_governance_payload(item.get("source_governance"))
    is_external = is_external_reference_source(source, source_type)
    if source_governance is None:
        if not is_external:
            return None, "", [], []
        return (
            None,
            "review_required",
            ["source_governance_missing"],
            ["commercial_reuse_review_required", "commercial_reuse_not_auto_promoted", "source_governance_missing"],
        )
    status = commercial_reuse_governance_status(source_governance)
    raw_reasons = source_governance.get("commercial_reuse_reason_codes", [])
    reason_codes = [str(code).strip() for code in (raw_reasons if isinstance(raw_reasons, list) else []) if str(code).strip()]
    if status is None:
        status = "review_required"
        reason_codes.append("source_governance_status_invalid")
    elif is_external and status == "eligible":
        eligibility_reasons = commercial_reuse_eligibility_reason_codes(source_governance)
        if eligibility_reasons:
            status = "review_required"
            reason_codes.extend(eligibility_reasons)
    reason_codes = append_unique([], reason_codes)
    if not is_external:
        return source_governance, status, reason_codes, []
    status_flag = f"commercial_reuse_{status}"
    reason_flags = [f"source_governance_reason:{code}" for code in reason_codes[:4]]
    extra = (
        [status_flag, "commercial_reuse_eligible", "controlled_source", *reason_flags]
        if status == "eligible"
        else [status_flag, "commercial_reuse_not_auto_promoted", *reason_flags]
    )
    return source_governance, status, reason_codes, extra


def _external_reference_source_type(source: str, *, origin: str) -> str:
    if source.startswith(("http://", "https://")):
        return "external:web"
    if source.startswith("teaching-asset://"):
        return "memory:teaching-asset"
    if source.startswith("workspace-understanding://"):
        return "workspace:understanding"
    return "research:background" if origin == "background_research" else "local:reference"


def _external_reference_content_signature(item: dict[str, object]) -> str:
    source = str(item.get("source", "") or "").strip().lower()
    fp = reference_fingerprint(str(item.get("snippet", "") or ""))
    if not fp:
        fp = reference_fingerprint(str(item.get("summary", "") or ""), str(item.get("why_it_matters", "") or ""))
    seed = f"{source}::{fp}" if source else fp
    return sha1(seed.encode("utf-8")).hexdigest()[:20] if seed else "empty"


def _external_reference_rank_key(item: dict[str, object], normalized_focus: str) -> tuple[object, ...]:
    origin_rank = {"requested_resource": 0, "curated_resource": 1, "background_research": 2}.get(
        str(item.get("reference_origin", "") or "").strip(), 3
    )
    freshness_rank = {"fresh": 0, "recent": 0, "stable": 1, "stale": 2, "old": 2}.get(
        str(item.get("freshness", "") or "").strip().lower(), 1
    )
    raw_flags = item.get("quality_flags", [])
    qflags = {str(flag).strip() for flag in (raw_flags if isinstance(raw_flags, list) else []) if str(flag).strip()}
    blocking_penalty = 1 if qflags.intersection(BLOCKING_QUALITY_FLAGS) else 0
    return (
        origin_rank,
        0 if _external_reference_matches_focus(item, normalized_focus) else 1,
        blocking_penalty,
        -_float_or_default(item.get("trust_score") or 0.0),
        freshness_rank,
        -_timestamp_sort_value(item.get("fetched_at") or item.get("created_at")),
        str(item.get("title", "") or "").lower(),
    )


def _external_reference_matches_focus(item: dict[str, object], normalized_focus: str) -> bool:
    if not normalized_focus:
        return True
    haystack = " ".join(
        str(item.get(k, "") or "") for k in ("title", "summary", "snippet", "focus_area", "why_it_matters")
    ).lower()
    return normalized_focus in haystack


def _timestamp_sort_value(value: object) -> float:
    raw = str(value or "").strip()
    if not raw:
        return 0.0
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def _float_or_default(value: object, default: float = 0.0) -> float:
    if not isinstance(value, (str, int, float)):
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


# --------------------------------------------------------------------------- #
# Requested-resource & workspace-understanding context assembly
# --------------------------------------------------------------------------- #


def source_hint(source: str) -> str:
    local_path = local_source_path(source)
    if local_path is not None:
        return local_path.name or str(local_path)
    parsed = urlparse(source)
    if parsed.scheme and parsed.scheme != "file":
        return parsed.netloc or source
    return Path(source).name or source


def resource_summary_text(resource: ApiResourceRecord, *, max_chars: int) -> str:
    primary = (resource.summary or "").strip()
    if primary:
        return truncate_text(primary, max_chars=max_chars)
    hint = source_hint(resource.source)
    if resource.index_status == "indexed":
        fallback = f"Indexed {resource.kind} resource"
    elif resource.parse_status == "failed" or resource.index_status == "failed":
        fallback = f"{resource.kind} resource failed to process"
    elif hint:
        fallback = f"{resource.kind} resource from {hint}"
    else:
        fallback = f"{resource.kind} resource attached"
    return truncate_text(fallback, max_chars=max_chars)


def _format_context_resource(resource: Mapping[str, object]) -> str:
    title = resource.get("title", "Untitled resource")
    kind = resource.get("kind", "resource")
    summary = resource.get("summary", "")
    trust = resource.get("trust_score", "")
    freshness = resource.get("freshness", "")
    trailer = f" [trust {trust}, {freshness}]" if trust or freshness else ""
    return f"{title} ({kind}): {summary}{trailer}" if summary else f"{title} ({kind}){trailer}"


def _path_tail(value: str, *, depth: int) -> str:
    parts = [part for part in value.replace("\\", "/").split("/") if part]
    return "/".join(parts[-depth:]) if len(parts) > depth else ("/".join(parts) if parts else value)


def _relative_source_item_label(source: str, source_item: str) -> str:
    item_path = local_source_path(source_item)
    if item_path is None:
        return truncate_text(str(source_item or "").strip(), max_chars=96)
    try:
        base_path = local_source_path(source)
    except ValueError:
        base_path = None
    if base_path is not None and base_path.exists() and base_path.is_dir():
        try:
            return f"{base_path.name}/{item_path.relative_to(base_path).as_posix()}"
        except ValueError:
            pass
    return _path_tail(item_path.as_posix(), depth=3)


def resource_context_paths(resource: ApiResourceRecord, *, limit: int) -> list[str]:
    items = normalize_source_items(resource.source_items)
    if not items:
        return []
    labels: list[str] = []
    seen: set[str] = set()
    for source_item in items:
        label = _relative_source_item_label(resource.source, source_item)
        if label and label not in seen:
            seen.add(label)
            labels.append(label)
            if len(labels) >= limit:
                break
    return labels


def _resource_path_kind(path: str) -> str:
    lowered = path.lower()
    suffix = Path(lowered).suffix
    if "test" in lowered:
        return "test"
    if suffix in {".py", ".ts", ".tsx", ".js", ".jsx", ".json", ".yaml", ".yml", ".toml", ".go", ".rs"}:
        return "code"
    if suffix in {".md", ".markdown", ".txt", ".rst"}:
        return "note"
    return "other"


def build_requested_resource_context(
    resources: list[ApiResourceRecord],
    resource_ids: list[str],
    *,
    max_items: int = 4,
    summary_chars: int = 220,
    fragments_per_source: int = 2,
) -> dict[str, object]:
    normalized_ids = append_unique([str(r) for r in resource_ids], [])
    if not normalized_ids:
        return {}
    by_id = {item.id: item for item in resources}
    requested_resources: list[dict[str, object]] = []
    requested_fragments: list[dict[str, object]] = []
    missing_ids: list[str] = []
    requested_paths: list[str] = []
    seen_dup_keys: set[str] = set()
    seen_frag_sigs: set[str] = set()
    for resource_id in normalized_ids:
        resource = by_id.get(resource_id)
        if resource is None:
            missing_ids.append(resource_id)
            continue
        if is_folder_resource(resource):
            validate_folder_source_items(resource.source, resource.source_items, allow_missing=True)
        dup_key = resource.duplicate_key.strip()
        if dup_key and dup_key in seen_dup_keys:
            continue
        if dup_key:
            seen_dup_keys.add(dup_key)
        paths = resource_context_paths(resource, limit=8)
        requested_paths.extend(paths)
        requested_resources.append(
            {
                "id": resource.id,
                "title": resource.name.strip() or resource.id,
                "kind": resource.kind,
                "summary": resource_summary_text(resource, max_chars=summary_chars),
                "source": resource.canonical_source or resource.source,
                "trust_score": f"{resource.trust_score:.2f}",
                "freshness": resource.freshness,
                "source_type": resource.source_type,
                "source_items": paths,
                "item_count": len(resource.source_items),
            }
        )
        for fragment in resource.knowledge_fragments[:fragments_per_source]:
            if not isinstance(fragment, dict):
                continue
            sig = fragment_signature(fragment)
            if sig in seen_frag_sigs:
                continue
            seen_frag_sigs.add(sig)
            normalized = materialize_fragment(resource, fragment)
            if normalized is not None:
                requested_fragments.append(normalized)

    visible = requested_resources[:max_items]
    context: dict[str, object] = {
        "requested_resource_ids": normalized_ids,
        "requested_resources": visible,
        "requested_resource_count": len(requested_resources),
    }
    if visible:
        context["requested_resource_summary"] = "; ".join(_format_context_resource(item) for item in visible)
    if requested_paths:
        context["requested_resource_paths"] = dedupe_text(requested_paths, limit=12)
    if requested_fragments:
        context["resource_fragments"] = requested_fragments[:4]
    if missing_ids:
        context["missing_resource_ids"] = missing_ids
    return context


def build_workspace_understanding_context(
    resources: list[ApiResourceRecord],
    resource_ids: list[str],
    *,
    max_items: int = 100,
) -> dict[str, object]:
    requested = build_requested_resource_context(
        resources, resource_ids, max_items=max_items, summary_chars=260
    )
    if not requested:
        return {}
    req_res = requested.get("requested_resources")
    frags = requested.get("resource_fragments")
    req_paths = requested.get("requested_resource_paths")
    entry_points: list[str] = []
    feature_lanes: list[str] = []
    risk_zones: list[str] = []
    training_opportunities: list[str] = []
    resource_names: list[str] = []
    code_paths: list[str] = []
    note_paths: list[str] = []
    test_paths: list[str] = []
    if isinstance(req_paths, list):
        for path in req_paths[:max_items]:
            norm = str(path or "").strip()
            if not norm:
                continue
            entry_points.append(norm)
            pk = _resource_path_kind(norm)
            if pk == "code":
                code_paths.append(norm)
            elif pk == "note":
                note_paths.append(norm)
            elif pk == "test":
                test_paths.append(norm)
    if isinstance(req_res, list):
        for item in req_res[:max_items]:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title", "") or "").strip()
            summary = str(item.get("summary", "") or "").strip()
            source = str(item.get("source", "") or "").strip()
            source_items = item.get("source_items", [])
            if title:
                resource_names.append(title)
                if title not in entry_points and not source_items:
                    entry_points.append(title)
            if source and source not in entry_points:
                entry_points.append(source)
            if summary:
                feature_lanes.append(summary)
                if len(training_opportunities) < 4:
                    training_opportunities.append(summary)
            if isinstance(source_items, list):
                for s_item in source_items[:4]:
                    if text := str(s_item or "").strip():
                        entry_points.append(text)
    if code_paths:
        feature_lanes.append(f"Start from {code_paths[0]} as the first attached implementation boundary.")
        training_opportunities.append(f"Use {code_paths[0]} as the first attached implementation lane.")
        if len(code_paths) >= 2:
            feature_lanes.append(f"Keep the first cut inside {code_paths[0]} before widening to {code_paths[1]}.")
    if note_paths:
        feature_lanes.append(f"Use {note_paths[0]} as the first explanation or spec anchor.")
        if code_paths:
            training_opportunities.append(
                f"Cross-check {note_paths[0]} against {code_paths[0]} before widening the patch."
            )
    if test_paths:
        training_opportunities.append(f"Use {test_paths[0]} as the first verification anchor.")
    if len(entry_points) >= 5:
        risk_zones.append("Attached resources span multiple files, so the first coaching step should stay inside one boundary.")
    if code_paths and note_paths:
        risk_zones.append(
            "The attached material mixes implementation and notes, so confirm whether the first move is code-facing or explanation-facing."
        )
    if isinstance(frags, list):
        for fragment in frags[:max_items]:
            if not isinstance(fragment, dict):
                continue
            if snippet := str(fragment.get("snippet", "") or "").strip():
                training_opportunities.append(snippet)
            if why := str(fragment.get("why_it_matters", "") or "").strip():
                risk_zones.append(why)
    repo_summary = f"Attached resources: {', '.join(resource_names[:4])}." if resource_names else ""
    if isinstance(req_paths, list) and req_paths:
        repo_summary = f"{repo_summary} Attached file anchors: {', '.join(dedupe_text([str(i) for i in req_paths], limit=3))}.".strip()
    if requested.get("requested_resource_summary"):
        repo_summary = f"{repo_summary} {requested['requested_resource_summary']}".strip()
    return {
        "repo_summary": repo_summary.strip(),
        "entry_points": dedupe_text(entry_points, limit=4),
        "feature_lanes": dedupe_text(feature_lanes, limit=4),
        "risk_zones": dedupe_text(risk_zones, limit=4),
        "training_opportunities": dedupe_text(training_opportunities, limit=6),
        "resource_brief": str(requested.get("requested_resource_summary") or "").strip(),
    }
