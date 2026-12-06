"""Workspace-root lifecycle for :class:`~app.workspace.authority.WorkspaceAuthority`.

Owns the root itself: the read-only / trust / remote properties, permission
grants, and the explicit root-migration and recovery-manifest flows. Permission
decisions, trash/checkpoints, and workspace-config parsing live in the sibling
mixins; ``WorkspaceAuthority`` inherits this one, so every call site keeps
working.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Mapping
from uuid import uuid4

from .authority_models import (
    ROOT_RECOVERY_MANIFEST_TYPE,
    ROOT_RECOVERY_MANIFEST_VERSION,
    SENSITIVE_METADATA_TOKENS,
    Checkpoint,
    OperationRecord,
    OperationType,
    PermissionLevel,
    WorkspaceRootMigrationPlan,
    WorkspaceRootMigrationResult,
    WorkspaceRootRecoveryResult,
)


def redact_recovery_metadata(value: Any) -> Any:
    """Remove credential-like values before serializing recovery state."""
    if isinstance(value, Mapping):
        sanitized: dict[str, Any] = {}
        for key, nested_value in value.items():
            normalized_key = str(key).lower().replace("-", "_")
            if any(token in normalized_key for token in SENSITIVE_METADATA_TOKENS):
                sanitized[str(key)] = "[redacted]"
            else:
                sanitized[str(key)] = redact_recovery_metadata(nested_value)
        return sanitized
    if isinstance(value, list):
        return [redact_recovery_metadata(item) for item in value]
    if isinstance(value, tuple):
        return [redact_recovery_metadata(item) for item in value]
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


class WorkspaceRootLifecycleMixin:
    """Root, permission-grant, migration, and recovery methods."""

    if TYPE_CHECKING:
        # State and sibling-lane methods owned by ``WorkspaceAuthority``.
        _root: Path | None
        _permission: PermissionLevel
        _remote_name: str
        _workspace_trusted: bool
        _explicit_destructive_policy: bool
        _read_only_enforced: bool
        _checkpoints: dict[str, Checkpoint]
        _checkpoint_counter: int
        _pending_root_migrations: dict[str, WorkspaceRootMigrationPlan]
        _root_migration_history: list[WorkspaceRootMigrationResult]

        def _load_persisted_checkpoints(self) -> None: ...
        def _persist_checkpoints(self) -> None: ...
        def check_permission(self, operation: str | OperationType, path: str | Path) -> bool: ...
        def list_checkpoints(self) -> list[Checkpoint]: ...
        def log_operation(
            self,
            operation: str,
            path: str,
            result: str,
            actor: str = "agent",
            details: dict[str, Any] | None = None,
        ) -> OperationRecord: ...
        def normalize_and_validate(
            self, path: str | Path, allow_outside: bool = False
        ) -> tuple[Path, bool]: ...

    # ---------------------------------------------------------------------------
    # Properties
    # ---------------------------------------------------------------------------

    @property
    def active_workspace_root(self) -> str | None:
        """Return the active workspace root as string, or None if not set."""
        return str(self._root) if self._root else None

    @property
    def has_active_workspace_root(self) -> bool:
        """Whether the configured root still exists and is safe to operate on."""
        return bool(self._root and self._root.is_dir())

    @property
    def workspace_root_status(self) -> str:
        """Return ``unconfigured``, ``available``, or ``unavailable``."""
        if self._root is None:
            return "unconfigured"
        return "available" if self.has_active_workspace_root else "unavailable"

    @property
    def permission_level(self) -> PermissionLevel:
        """Return current permission level."""
        return self._permission

    @property
    def root_uri(self) -> str | None:
        """Alias for active_workspace_root (URI form)."""
        return self.active_workspace_root

    @property
    def remote_name(self) -> str:
        """Return the VS Code remote name for this workspace, if any."""
        return self._remote_name

    @property
    def is_remote_workspace(self) -> bool:
        """Whether the current workspace is running under a VS Code remote host."""
        return bool(self._remote_name)

    @property
    def is_workspace_trusted(self) -> bool:
        """Whether the host attested VS Code workspace trust for this root."""
        return bool(self._workspace_trusted)

    @property
    def explicit_destructive_policy(self) -> bool:
        """Whether the host granted an explicit destructive-edit policy."""
        return bool(self._explicit_destructive_policy)

    @property
    def authority_mode(self) -> str:
        """Return current authority mode string."""
        return f"level_{self._permission.name.lower()}"

    @property
    def root_migration_history(self) -> list[WorkspaceRootMigrationResult]:
        """Return completed root migrations without exposing pending plans."""
        return list(self._root_migration_history)

    # ---------------------------------------------------------------------------
    # Configuration
    # ---------------------------------------------------------------------------

    @staticmethod
    def _resolve_workspace_root(root_path: str | Path) -> Path:
        """Resolve and validate a local directory before treating it as a root."""
        raw_path = str(root_path).strip()
        if not raw_path:
            raise ValueError("Workspace path is required")
        try:
            resolved = Path(raw_path).expanduser().resolve(strict=False)
        except (OSError, RuntimeError) as exc:
            raise ValueError(f"Workspace path cannot be resolved: {root_path}") from exc
        if not resolved.exists():
            raise ValueError(f"Workspace path does not exist: {root_path}")
        if not resolved.is_dir():
            raise ValueError(f"Workspace path is not a directory: {root_path}")
        return resolved

    def set_active_workspace(self, root_path: str) -> None:
        """Set the active workspace root.

        Args:
            root_path: Absolute path to workspace root

        Raises:
            ValueError: If path does not exist or is not a directory
        """
        resolved = self._resolve_workspace_root(root_path)
        previous_root = self._root
        root_changed = previous_root is not None and previous_root != resolved
        self._root = resolved
        if root_changed:
            # A root change is a new trust boundary, never a silent privilege carry-over.
            self._permission = PermissionLevel.INSPECT
            self._remote_name = ""
            self._workspace_trusted = False
            self._explicit_destructive_policy = False
            self._checkpoints = {}
            self._checkpoint_counter = 0
            self._pending_root_migrations.clear()
        self._load_persisted_checkpoints()
        self.log_operation(
            "set_active_workspace",
            str(resolved),
            "allowed",
            details={
                "root_path": str(resolved),
                "previous_root": str(previous_root) if previous_root else "",
                "permission_reset_to": PermissionLevel.INSPECT.name if root_changed else "",
                "checkpoints_carried_over": not root_changed,
            },
        )

    def set_permission_level(self, level: PermissionLevel) -> None:
        """Set the current permission level.

        Args:
            level: New permission level
        """
        if self._read_only_enforced and int(level) > int(PermissionLevel.INSPECT):
            raise PermissionError("ProjectRoot is strictly read-only.")
        self._permission = level

    def set_workspace_context(
        self,
        remote_name: str | None = None,
        *,
        workspace_trusted: bool | None = None,
        replace_remote: bool = False,
    ) -> None:
        """Update workspace-host context such as remote identity and trust."""
        if replace_remote or (remote_name is not None and str(remote_name).strip()):
            self._remote_name = str(remote_name or "").strip()
        if workspace_trusted is not None:
            self._workspace_trusted = bool(workspace_trusted)

    def grant_explicit_destructive_policy(self, allowed: bool = True) -> None:
        """Record host/user confirmed destructive intent (organize confirm stamp).

        This flag is informational for trusted local flows. It must never override
        missing workspace trust or remote fail-closed denial.
        """
        if self._read_only_enforced and bool(allowed):
            raise PermissionError("ProjectRoot is strictly read-only.")
        self._explicit_destructive_policy = bool(allowed)

    def destructive_mutation_block_reason(self, *, explicit_policy: bool = False) -> str | None:
        """Fail-closed gate for remote/untrusted destructive filesystem edits.

        ``explicit_destructive_policy`` cannot override untrusted or remote
        context. Trusted local Trainer-managed sandboxes may mutate without
        that flag; the flag is only a confirmed-organize stamp, not a bypass.
        """
        _ = explicit_policy  # cannot override trust / remote
        if self._read_only_enforced:
            return "ProjectRoot is strictly read-only."
        if not self._workspace_trusted:
            return "Untrusted workspace denies destructive edits."
        if self.is_remote_workspace:
            return "Remote workspace denies destructive edits."
        return None

    def grant_permission(self, level: PermissionLevel) -> None:
        """Grant a permission level (convenience method).

        Elevating to REORGANIZE or higher records confirmed-organize intent on
        trusted local workspaces. It does not bypass untrusted/remote denial.
        """
        self.set_permission_level(level)
        if int(level) >= int(PermissionLevel.REORGANIZE):
            self._explicit_destructive_policy = True

    def revoke_permission(self, level: PermissionLevel) -> None:
        """Revoke permission by dropping to the level below.

        If current level is INSPECT, remains unchanged.
        """
        current = int(self._permission)
        new_level = max(1, current - 1)
        self._permission = PermissionLevel(new_level)

    # ---------------------------------------------------------------------------
    # Workspace-root migration and recovery
    # ---------------------------------------------------------------------------

    @staticmethod
    def _redact_recovery_metadata(value: Any) -> Any:
        """Remove credential-like values before serializing recovery state."""
        return redact_recovery_metadata(value)

    def prepare_root_migration(self, target_root: str | Path) -> WorkspaceRootMigrationPlan:
        """Create a pending root switch without moving data or changing authority.

        File movement is intentionally outside this method: copying or moving an
        entire workspace is a destructive, host-owned operation. The prepared
        plan gives a route or UI enough information to ask for explicit user
        confirmation after backup or restore has happened.
        """
        if not self.has_active_workspace_root or self._root is None:
            raise RuntimeError("An available active workspace root is required before migration.")

        target = self._resolve_workspace_root(target_root)
        if target == self._root:
            raise ValueError("Migration target must differ from the active workspace root.")

        try:
            target_is_empty = next(target.iterdir(), None) is None
        except OSError as exc:
            raise ValueError(f"Workspace migration target cannot be inspected: {target}") from exc

        plan = WorkspaceRootMigrationPlan(
            migration_id=f"workspace-migration-{uuid4().hex[:12]}",
            source_root=str(self._root),
            target_root=str(target),
            prepared_at=datetime.now(UTC).isoformat(),
            target_has_trainer_state=(target / ".trainer").is_dir(),
            target_is_empty=target_is_empty,
        )
        self._pending_root_migrations[plan.migration_id] = plan
        self.log_operation(
            "workspace_root_migration_prepared",
            str(target),
            "allowed",
            details={
                "migration_id": plan.migration_id,
                "source_root": plan.source_root,
                "requires_external_file_migration": True,
            },
        )
        return plan

    def confirm_root_migration(
        self,
        migration_id: str,
        *,
        confirmed: bool = False,
    ) -> WorkspaceRootMigrationResult:
        """Activate a prepared root only after an explicit confirmation.

        Switching roots deliberately drops authority to ``INSPECT`` and clears
        remote-host display context. The caller must rediscover host context and
        explicitly re-authorize any write capabilities for the new root.
        """
        plan = self._pending_root_migrations.get(migration_id)
        if plan is None:
            raise ValueError("Unknown or expired workspace root migration plan.")
        if not confirmed:
            raise PermissionError("Workspace root migration requires explicit confirmation.")
        if self.active_workspace_root != plan.source_root:
            raise RuntimeError("Active workspace root changed after migration was prepared.")

        target = self._resolve_workspace_root(plan.target_root)
        source_checkpoint_count = len(self._checkpoints)
        self._root = target
        self._permission = PermissionLevel.INSPECT
        self._remote_name = ""
        # Source-root checkpoints cannot prove recoverability for a new root.
        self._checkpoints = {}
        self._checkpoint_counter = 0
        self._load_persisted_checkpoints()
        completed_at = datetime.now(UTC).isoformat()
        result = WorkspaceRootMigrationResult(
            migration_id=plan.migration_id,
            source_root=plan.source_root,
            target_root=str(target),
            completed_at=completed_at,
            permission_reset_to=PermissionLevel.INSPECT,
        )
        self._pending_root_migrations.clear()
        self._root_migration_history.append(result)
        self.log_operation(
            "workspace_root_migrated",
            str(target),
            "allowed",
            details={
                "migration_id": result.migration_id,
                "source_root": result.source_root,
                "permission_reset_to": result.permission_reset_to.name,
                "remote_context_cleared": True,
                "source_checkpoint_count": source_checkpoint_count,
                "checkpoints_carried_over": False,
            },
        )
        return result

    def export_root_recovery_manifest(self) -> dict[str, Any]:
        """Return portable, credential-free authority metadata for recovery.

        The manifest is deliberately metadata-only. It describes which root and
        checkpoints to restore after a user-controlled backup or copy operation;
        it never claims that workspace files have been copied successfully.
        """
        if not self.has_active_workspace_root or self._root is None:
            raise RuntimeError("An available active workspace root is required for recovery export.")

        return {
            "manifest_type": ROOT_RECOVERY_MANIFEST_TYPE,
            "manifest_version": ROOT_RECOVERY_MANIFEST_VERSION,
            "created_at": datetime.now(UTC).isoformat(),
            "source_root": str(self._root),
            "permission_level": self._permission.name,
            "remote_name": self._remote_name,
            "checkpoint_counter": self._checkpoint_counter,
            "checkpoints": [
                {
                    "checkpoint_id": checkpoint.checkpoint_id,
                    "created_at": checkpoint.created_at,
                    "description": checkpoint.description,
                    "metadata": self._redact_recovery_metadata(checkpoint.metadata),
                }
                for checkpoint in self.list_checkpoints()
            ],
            "notes": {
                "workspace_files_included": False,
                "permission_restore_requires_reauthorization": True,
                "remote_context_must_be_revalidated": True,
            },
        }

    def save_root_recovery_manifest(self, destination: str | Path | None = None) -> str:
        """Persist a credential-free recovery manifest inside the active root."""
        if not self.has_active_workspace_root or self._root is None:
            raise RuntimeError("An available active workspace root is required for recovery backup.")

        default_destination = (
            self._root
            / ".trainer"
            / "checkpoints"
            / f"workspace-root-{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}.json"
        )
        resolved_destination, is_within_root = self.normalize_and_validate(
            destination or default_destination,
            allow_outside=True,
        )
        if not is_within_root:
            raise PermissionError("Recovery manifest destination must stay inside the active workspace root.")
        if not self.check_permission(OperationType.ANNOTATE, resolved_destination):
            raise PermissionError("Annotate permission is required to save a recovery manifest.")

        resolved_destination.parent.mkdir(parents=True, exist_ok=True)
        resolved_destination.write_text(
            json.dumps(self.export_root_recovery_manifest(), ensure_ascii=True, indent=2),
            encoding="utf-8",
        )
        self.log_operation(
            "workspace_root_backup",
            str(resolved_destination),
            "allowed",
            details={"manifest_type": ROOT_RECOVERY_MANIFEST_TYPE},
        )
        return str(resolved_destination)

    def restore_root_recovery_manifest(
        self,
        manifest: Mapping[str, Any],
        *,
        target_root: str | Path | None = None,
    ) -> WorkspaceRootRecoveryResult:
        """Restore authority metadata onto an existing root with no privilege carry-over.

        A manifest can be copied or edited outside the service, so recovery
        always resets permissions to ``INSPECT`` and drops remote context. The
        host must revalidate both before a write or remote action is permitted.
        """
        if not isinstance(manifest, Mapping):
            raise ValueError("Workspace recovery manifest must be an object.")
        if manifest.get("manifest_type") != ROOT_RECOVERY_MANIFEST_TYPE:
            raise ValueError("Unsupported workspace recovery manifest type.")
        if manifest.get("manifest_version") != ROOT_RECOVERY_MANIFEST_VERSION:
            raise ValueError("Unsupported workspace recovery manifest version.")

        source_root = str(manifest.get("source_root") or "").strip()
        raw_target = target_root if target_root is not None else source_root
        target = self._resolve_workspace_root(raw_target)
        raw_checkpoints = manifest.get("checkpoints", [])
        if not isinstance(raw_checkpoints, list):
            raise ValueError("Workspace recovery manifest checkpoints must be a list.")

        restored_checkpoints: dict[str, Checkpoint] = {}
        for item in raw_checkpoints:
            if not isinstance(item, Mapping):
                continue
            checkpoint_id = str(item.get("checkpoint_id") or "").strip()
            if not checkpoint_id or checkpoint_id in restored_checkpoints:
                continue
            description = str(item.get("description") or "Workspace recovery checkpoint").strip()
            created_at = str(item.get("created_at") or datetime.now(UTC).isoformat()).strip()
            metadata = item.get("metadata")
            restored_checkpoints[checkpoint_id] = Checkpoint(
                checkpoint_id=checkpoint_id,
                created_at=created_at,
                description=description or "Workspace recovery checkpoint",
                root_path=str(target),
                metadata=(
                    self._redact_recovery_metadata(metadata)
                    if isinstance(metadata, Mapping)
                    else {}
                ),
            )

        self._root = target
        self._permission = PermissionLevel.INSPECT
        self._remote_name = ""
        self._workspace_trusted = False
        self._explicit_destructive_policy = False
        self._checkpoints = restored_checkpoints
        self._pending_root_migrations.clear()
        configured_counter = manifest.get("checkpoint_counter", 0)
        try:
            normalized_counter = max(0, int(configured_counter))
        except (TypeError, ValueError):
            normalized_counter = 0
        recovered_sequence = 0
        for checkpoint_id in restored_checkpoints:
            if checkpoint_id.startswith("cp-") and checkpoint_id[3:].isdigit():
                recovered_sequence = max(recovered_sequence, int(checkpoint_id[3:]))
        self._checkpoint_counter = max(
            normalized_counter,
            recovered_sequence,
            len(restored_checkpoints),
        )
        self._persist_checkpoints()
        restored_at = datetime.now(UTC).isoformat()
        result = WorkspaceRootRecoveryResult(
            source_root=source_root,
            restored_root=str(target),
            restored_checkpoint_count=len(restored_checkpoints),
            restored_at=restored_at,
            permission_reset_to=PermissionLevel.INSPECT,
        )
        self.log_operation(
            "workspace_root_recovered",
            str(target),
            "allowed",
            details={
                "source_root": source_root,
                "restored_checkpoint_count": result.restored_checkpoint_count,
                "permission_reset_to": result.permission_reset_to.name,
                "remote_context_cleared": True,
            },
        )
        return result
