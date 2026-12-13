"""Permission vocabulary, operation types, and authority records.

``WorkspaceAuthority`` is assembled from the mixins in the sibling modules; this
module owns the shared vocabulary (permission levels, canonical operation types,
ledger and checkpoint records, root-migration and recovery results) so those
mixins can share it without importing each other.

Reference: docs/open-source-fit-and-provider-strategy.md 7.8-7.9
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import IntEnum
from typing import Any

# ---------------------------------------------------------------------------
# Permission Level Enum — six-level hierarchy
# ---------------------------------------------------------------------------


class PermissionLevel(IntEnum):
    """Six-level permission hierarchy (higher = more privilege)."""

    INSPECT = 1  # read/list/search/index/preview/summarize
    ANNOTATE = 2  # write notes, plans, evidence (no source code changes)
    REORGANIZE = 3  # mkdir/move/rename within root
    GENERATE = 4  # generate new files, cards, summaries, scripts
    APPLY = 5  # modify existing files
    DESTRUCTIVE = 6  # delete, overwrite, batch move (via trash only)


# Permission-level metadata
PERMISSION_DEFAULT: dict[PermissionLevel, bool] = {
    PermissionLevel.INSPECT: True,
    PermissionLevel.ANNOTATE: True,
    PermissionLevel.REORGANIZE: False,
    PermissionLevel.GENERATE: False,
    PermissionLevel.APPLY: False,
    PermissionLevel.DESTRUCTIVE: False,
}

PERMISSION_LABELS: dict[PermissionLevel, str] = {
    PermissionLevel.INSPECT: "read/list/search/index/preview/summarize",
    PermissionLevel.ANNOTATE: "write notes/plans/evidence (no source changes)",
    PermissionLevel.REORGANIZE: "mkdir/move/rename within root",
    PermissionLevel.GENERATE: "generate new files/cards/summaries/scripts",
    PermissionLevel.APPLY: "modify existing files",
    PermissionLevel.DESTRUCTIVE: "delete/overwrite/batch move (via trash)",
}


ROOT_RECOVERY_MANIFEST_VERSION = 1
ROOT_RECOVERY_MANIFEST_TYPE = "trainer.workspace_root_recovery"
CHECKPOINT_STORE_VERSION = 1
CHECKPOINT_STORE_TYPE = "trainer.workspace_checkpoints"
CHECKPOINT_STORE_FILENAME = "checkpoints.json"
SENSITIVE_METADATA_TOKENS = (
    "api_key",
    "apikey",
    "authorization",
    "credential",
    "password",
    "secret",
    "token",
)


# ---------------------------------------------------------------------------
# Operation Types
# ---------------------------------------------------------------------------


class OperationType:
    """Canonical operation types for ledger tracking."""

    READ = "read"
    LIST = "list"
    SEARCH = "search"
    INDEX = "index"
    PREVIEW = "preview"
    SUMMARIZE = "summarize"
    ANNOTATE = "annotate"
    MKDIR = "mkdir"
    MOVE = "move"
    RENAME = "rename"
    GENERATE = "generate"
    WRITE = "write"
    MODIFY = "modify"
    DELETE = "delete"
    RESTORE = "restore"


# Map operation types to required permission levels
OPERATION_PERMISSION_MAP: dict[str, PermissionLevel] = {
    OperationType.READ: PermissionLevel.INSPECT,
    OperationType.LIST: PermissionLevel.INSPECT,
    OperationType.SEARCH: PermissionLevel.INSPECT,
    OperationType.INDEX: PermissionLevel.INSPECT,
    OperationType.PREVIEW: PermissionLevel.INSPECT,
    OperationType.SUMMARIZE: PermissionLevel.INSPECT,
    OperationType.ANNOTATE: PermissionLevel.ANNOTATE,
    OperationType.MKDIR: PermissionLevel.REORGANIZE,
    OperationType.MOVE: PermissionLevel.REORGANIZE,
    OperationType.RENAME: PermissionLevel.REORGANIZE,
    OperationType.GENERATE: PermissionLevel.GENERATE,
    OperationType.WRITE: PermissionLevel.APPLY,
    OperationType.MODIFY: PermissionLevel.APPLY,
    OperationType.DELETE: PermissionLevel.DESTRUCTIVE,
    OperationType.RESTORE: PermissionLevel.DESTRUCTIVE,
}


# ---------------------------------------------------------------------------
# Data Models
# ---------------------------------------------------------------------------


@dataclass
class OperationRecord:
    """Single operation entry in the ledger."""

    record_id: str
    operation: str
    path: str
    result: str  # "allowed" | "denied" | "error"
    permission_level: PermissionLevel
    timestamp: str
    actor: str = "agent"
    details: dict[str, Any] = field(default_factory=dict)


@dataclass
class Checkpoint:
    """Workspace checkpoint for rollback capability."""

    checkpoint_id: str
    created_at: str
    description: str
    root_path: str
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class WorkspaceRootMigrationPlan:
    """A pending, explicit workspace-root switch.

    Preparing a plan never changes the active root or copies workspace files.
    The caller must confirm it after the user has moved or restored the data.
    """

    migration_id: str
    source_root: str
    target_root: str
    prepared_at: str
    target_has_trainer_state: bool
    target_is_empty: bool
    requires_external_file_migration: bool = True


@dataclass(frozen=True)
class WorkspaceRootMigrationResult:
    """Evidence that a root switch completed with write authority reset."""

    migration_id: str
    source_root: str
    target_root: str
    completed_at: str
    permission_reset_to: PermissionLevel


@dataclass(frozen=True)
class WorkspaceRootRecoveryResult:
    """Result of restoring authority metadata onto a verified local root."""

    source_root: str
    restored_root: str
    restored_checkpoint_count: int
    restored_at: str
    permission_reset_to: PermissionLevel
