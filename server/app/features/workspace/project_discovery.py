"""Project candidate discovery, decision resolution and adoption completion."""
from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Mapping, cast
from uuid import uuid4

from ...core.models import FirstLookSummary
from .classifier_models import (
    _ADOPTION_PROVISIONING_KEYS,
    _DISCOVERY_DECISIONS,
    ProjectDiscovery,
    ProjectDiscoveryDecision,
)
from .heuristic_classifier import classify_heuristic

if TYPE_CHECKING:
    from .authority import WorkspaceAuthority


def _resolve_discovery_path(folder_path: str) -> Path | None:
    """Resolve a candidate path without treating a failed resolution as a project."""
    raw_path = str(folder_path or "").strip()
    if not raw_path:
        return None
    try:
        return Path(raw_path).expanduser().resolve(strict=False)
    except (OSError, RuntimeError):
        return None


def discover_project(
    folder_path: str,
    *,
    summary: FirstLookSummary | None = None,
    authority: WorkspaceAuthority | None = None,
    remote_workspace: bool = False,
) -> ProjectDiscovery:
    """Create a non-owning project discovery record.

    This is intentionally separate from ``classify_heuristic`` so existing
    classification callers stay read-only. A route can return this record next
    to the first-look summary and require a follow-up decision endpoint before
    it asks runtime services to create any long-lived project state.
    """
    resolved_path = None if remote_workspace else _resolve_discovery_path(folder_path)
    first_look = summary or classify_heuristic(folder_path)
    discovered_at = datetime.now(UTC).isoformat()
    if remote_workspace:
        identity = str(folder_path or "").strip()
        name = Path(identity.replace("\\", "/").rstrip("/")).name or "remote-project"
        return ProjectDiscovery(
            discovery_id=f"project-discovery-{uuid4().hex[:12]}",
            project_path=identity,
            project_name=name,
            summary=first_look,
            status="awaiting_decision",
            available_decisions=("browse", "ignore"),
            discovered_at=discovered_at,
            is_browse_only=True,
            reason=(
                "Remote project is readable through the host snapshot. "
                "Trainer library stays local; browse or ignore before any project state is created."
            ),
        )
    if resolved_path is None or not resolved_path.exists() or not resolved_path.is_dir():
        unavailable_path = str(resolved_path) if resolved_path is not None else str(folder_path or "")
        return ProjectDiscovery(
            discovery_id=f"project-discovery-{uuid4().hex[:12]}",
            project_path=unavailable_path,
            project_name=resolved_path.name if resolved_path is not None else "",
            summary=first_look,
            status="unavailable",
            available_decisions=(),
            discovered_at=discovered_at,
            reason="The selected project path is unavailable; no project has been adopted or opened.",
        )

    trusted_boundary = False
    if authority is not None and authority.has_active_workspace_root:
        _, trusted_boundary = authority.normalize_and_validate(resolved_path, allow_outside=True)

    return ProjectDiscovery(
        discovery_id=f"project-discovery-{uuid4().hex[:12]}",
        project_path=str(resolved_path),
        project_name=resolved_path.name,
        summary=first_look,
        status="awaiting_decision",
        available_decisions=_DISCOVERY_DECISIONS,
        discovered_at=discovered_at,
        trusted_boundary=trusted_boundary,
        reason="Project discovered. Choose adopt, browse, or ignore before Trainer creates any project state.",
    )


def resolve_project_discovery(
    discovery: ProjectDiscovery,
    decision: ProjectDiscoveryDecision | str,
    *,
    authority: WorkspaceAuthority | None = None,
) -> ProjectDiscovery:
    """Apply one explicit discovery choice without bypassing root authority.

    ``adopt`` only requests provisioning; it does not report an adopted project
    until ``complete_project_adoption`` receives the independent runtime
    artifacts. ``browse`` remains read-only and intentionally creates no
    persistent project memory.
    """
    normalized_decision = str(decision).strip().lower()
    if normalized_decision not in _DISCOVERY_DECISIONS:
        raise ValueError("Project decision must be one of: adopt, browse, ignore.")
    if discovery.status != "awaiting_decision":
        raise ValueError("Project discovery is no longer awaiting a decision.")
    remote_browse_only = discovery.is_browse_only or "adopt" not in discovery.available_decisions
    if remote_browse_only and normalized_decision == "adopt":
        raise ValueError("Remote projects cannot be adopted as a local managed root.")
    if normalized_decision not in discovery.available_decisions:
        raise ValueError("Project decision is not available for this discovery record.")

    selected_decision = cast(ProjectDiscoveryDecision, normalized_decision)
    if selected_decision == "ignore":
        return replace(
            discovery,
            status="ignored",
            selected_decision="ignore",
            trusted_boundary=False,
            is_managed=False,
            is_browse_only=False,
            persistent_memory_created=False,
            provisioning_required=False,
            reason="Project ignored. Trainer created no project identity, memory, plan, or training state.",
        )

    if remote_browse_only:
        if selected_decision != "browse":
            raise ValueError("Remote projects cannot be adopted as a local managed root.")
        return replace(
            discovery,
            status="browse_only",
            selected_decision="browse",
            trusted_boundary=False,
            is_managed=False,
            is_browse_only=True,
            persistent_memory_created=False,
            provisioning_required=False,
            reason=(
                "Remote project opened in browse-only mode. "
                "Trainer library stays local and the remote tree is not a managed root."
            ),
        )

    candidate_path = _resolve_discovery_path(discovery.project_path)
    if candidate_path is None or not candidate_path.exists() or not candidate_path.is_dir():
        raise ValueError("Discovered project is no longer an available directory.")
    if authority is None or not authority.has_active_workspace_root:
        raise PermissionError("A configured active workspace root is required before opening a project.")

    from .authority import OperationType

    candidate, is_within_root = authority.normalize_and_validate(
        candidate_path,
        allow_outside=True,
    )
    if not is_within_root:
        raise PermissionError("Discovered project must be inside the active workspace root.")
    if not authority.check_permission(OperationType.READ, candidate):
        raise PermissionError("Read permission is required before opening a discovered project.")

    if selected_decision == "browse":
        return replace(
            discovery,
            status="browse_only",
            selected_decision="browse",
            trusted_boundary=True,
            is_managed=False,
            is_browse_only=True,
            persistent_memory_created=False,
            provisioning_required=False,
            reason="Project opened in browse-only mode. No persistent project state was created.",
        )

    return replace(
        discovery,
        status="adoption_requested",
        selected_decision="adopt",
        trusted_boundary=True,
        is_managed=False,
        is_browse_only=False,
        persistent_memory_created=False,
        provisioning_required=True,
        reason="Adoption requested. Project state remains unmanaged until provisioning evidence is recorded.",
    )


def complete_project_adoption(
    discovery: ProjectDiscovery,
    provisioning: Mapping[str, str],
) -> ProjectDiscovery:
    """Mark adoption complete only after required project artifacts exist."""
    if discovery.status != "adoption_requested" or discovery.selected_decision != "adopt":
        raise ValueError("Only an adoption request can be marked as adopted.")
    if not isinstance(provisioning, Mapping):
        raise ValueError("Project adoption provisioning evidence must be an object.")

    artifacts: dict[str, str] = {}
    for key in _ADOPTION_PROVISIONING_KEYS:
        value = provisioning.get(key)
        normalized_value = str(value).strip() if value is not None else ""
        if not normalized_value:
            raise ValueError(f"Project adoption requires provisioning evidence for {key}.")
        artifacts[key] = normalized_value

    return replace(
        discovery,
        status="adopted",
        trusted_boundary=True,
        is_managed=True,
        is_browse_only=False,
        persistent_memory_created=True,
        provisioning_required=False,
        adoption_artifacts=artifacts,
        reason="Project adoption is provisioned. Future writes still require workspace authority checks.",
    )
