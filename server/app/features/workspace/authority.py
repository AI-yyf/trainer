"""§7.8-§7.9 Workspace Authority Service — folder sovereignty with permission levels.

This module implements the activeWorkspaceRoot permission contract:
- Permission level enum (six levels: inspect, annotate, reorganize, generate, apply, destructive)
- Path normalization + boundary enforcement
- Operation ledger (append-only audit)
- Trash-based deletion
- Checkpoint capability

The behaviour lives in the sibling mixin modules (root lifecycle, permission
decisions, trash/checkpoints, policy files and summary); this module stays the
public entry point, so every ``app.features.workspace.authority`` import keeps working.

Reference: docs/open-source-fit-and-provider-strategy.md 7.8-7.9
"""

from __future__ import annotations

import threading
from pathlib import Path

from .authority_config_summary import WorkspaceConfigAndSummaryMixin
from .authority_models import (
    CHECKPOINT_STORE_FILENAME,
    CHECKPOINT_STORE_TYPE,
    CHECKPOINT_STORE_VERSION,
    OPERATION_PERMISSION_MAP,
    PERMISSION_DEFAULT,
    PERMISSION_LABELS,
    ROOT_RECOVERY_MANIFEST_TYPE,
    ROOT_RECOVERY_MANIFEST_VERSION,
    Checkpoint,
    OperationRecord,
    OperationType,
    PermissionLevel,
    WorkspaceRootMigrationPlan,
    WorkspaceRootMigrationResult,
    WorkspaceRootRecoveryResult,
)
from .authority_permissions import WorkspacePermissionMixin
from .authority_root_lifecycle import WorkspaceRootLifecycleMixin
from .authority_trash_checkpoints import WorkspaceTrashAndCheckpointMixin, create_trash_bucket

__all__ = [
    "CHECKPOINT_STORE_FILENAME",
    "CHECKPOINT_STORE_TYPE",
    "CHECKPOINT_STORE_VERSION",
    "OPERATION_PERMISSION_MAP",
    "PERMISSION_DEFAULT",
    "PERMISSION_LABELS",
    "ROOT_RECOVERY_MANIFEST_TYPE",
    "ROOT_RECOVERY_MANIFEST_VERSION",
    "Checkpoint",
    "OperationRecord",
    "OperationType",
    "PermissionLevel",
    "WorkspaceAuthority",
    "WorkspaceRootMigrationPlan",
    "WorkspaceRootMigrationResult",
    "WorkspaceRootRecoveryResult",
    "create_trash_bucket",
    "make_local_carrier_authority",
]


# ---------------------------------------------------------------------------
# Workspace Authority Service
# ---------------------------------------------------------------------------


class WorkspaceAuthority(
    WorkspaceRootLifecycleMixin,
    WorkspacePermissionMixin,
    WorkspaceTrashAndCheckpointMixin,
    WorkspaceConfigAndSummaryMixin,
):
    """§7.8-§7.9 Folder sovereignty with permission levels.

    Attributes:
        active_workspace_root: Current workspace root path (local or remote URI)
        permission_level: Current effective permission level
    """

    def __init__(
        self,
        root_path: str | None = None,
        initial_permission: PermissionLevel = PermissionLevel.INSPECT,
        remote_name: str | None = None,
        *,
        read_only_enforced: bool = False,
        trash_base: str = "trash",
    ) -> None:
        """Initialize workspace authority.

        Args:
            root_path: Initial active workspace root (None = not configured)
            initial_permission: Starting permission level
            read_only_enforced: Hard-lock root to ``INSPECT`` (e.g. ``<ProjectRoot>``).
            trash_base: Relative trash directory name under root (``"trash"`` or ``".trash"``).
        """
        self._read_only_enforced: bool = bool(read_only_enforced)
        self._root: Path | None = self._resolve_workspace_root(root_path) if root_path else None
        self._permission: PermissionLevel = (
            PermissionLevel.INSPECT if self._read_only_enforced else initial_permission
        )
        # Workspace configuration must not change defaults for other workspace instances.
        self._permission_defaults: dict[PermissionLevel, bool] = dict(PERMISSION_DEFAULT)
        self._ledger: list[OperationRecord] = []
        self._checkpoint_counter: int = 0
        self._checkpoints: dict[str, Checkpoint] = {}
        self._pending_root_migrations: dict[str, WorkspaceRootMigrationPlan] = {}
        self._root_migration_history: list[WorkspaceRootMigrationResult] = []
        self._trash_base: str = str(trash_base or "trash").strip() or "trash"
        self._remote_name: str = str(remote_name or "").strip() or ""
        # Host-attested VS Code workspace trust. Missing host signal stays untrusted
        # (fail-closed); only an explicit host attestation may open destructive paths.
        self._workspace_trusted: bool = False
        # One-shot / host-granted escape hatch for remote or untrusted mutations.
        self._explicit_destructive_policy: bool = False
        # Serializes elevation windows on this instance. ``_permission`` is mutable
        # state that a caller raises only for the duration of its own checks, so
        # two overlapping windows would otherwise read and write each other's
        # level: the second either inherits an elevation it never asked for or
        # restores the level it captured and strips the first one's elevation
        # mid-flight, refusing a legitimate mutation. Re-entrant so a caller may
        # nest windows on the same thread.
        self._elevation_lock = threading.RLock()
        self._load_persisted_checkpoints()


def make_local_carrier_authority(
    root_path: Path,
    *,
    trash_base: str = "trash",
) -> WorkspaceAuthority:
    """Construct a trusted local carrier authority (sandbox or Trainer Library)."""
    authority = WorkspaceAuthority(
        root_path=str(root_path),
        initial_permission=PermissionLevel.INSPECT,
        trash_base=trash_base,
    )
    authority.set_workspace_context(workspace_trusted=True)
    return authority
