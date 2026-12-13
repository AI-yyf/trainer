"""Active-root state, permission properties and root/permission mutators."""
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any

from .authority_models import (
    Checkpoint,
    OperationRecord,
    PermissionLevel,
    WorkspaceRootMigrationPlan,
    WorkspaceRootMigrationResult,
)


class WorkspaceRootStateMixin:
    """Active-root state, permission properties and root/permission mutators."""
    if TYPE_CHECKING:
        _checkpoint_counter: int
        _checkpoints: dict[str, Checkpoint]
        _explicit_destructive_policy: bool
        def _load_persisted_checkpoints(self) -> None: ...
        _pending_root_migrations: dict[str, WorkspaceRootMigrationPlan]
        _permission: PermissionLevel
        _read_only_enforced: bool
        _remote_name: str
        _root: Path | None
        _root_migration_history: list[WorkspaceRootMigrationResult]
        _workspace_trusted: bool
        def log_operation(
            self,
            operation: str,
            path: str,
            result: str,
            actor: str = "agent",
            details: dict[str, Any] | None = None,
        ) -> OperationRecord: ...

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
