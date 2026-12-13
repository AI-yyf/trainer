"""Path boundary, permission decisions, and the operation ledger.

These methods are the fail-closed core of :class:`~app.features.workspace.authority.WorkspaceAuthority`:
every path is normalized and checked against the active root, every operation is
mapped to a required permission level, and every decision is appended to the
audit ledger. ``WorkspaceAuthority`` inherits this mixin.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from .authority_models import (
    OPERATION_PERMISSION_MAP,
    OperationRecord,
    OperationType,
    PermissionLevel,
)


class WorkspacePermissionMixin:
    """Boundary enforcement, permission checks, and ledger methods."""

    if TYPE_CHECKING:
        # State and sibling-lane members owned by ``WorkspaceAuthority``.
        _root: Path | None
        _permission: PermissionLevel
        _remote_name: str
        _workspace_trusted: bool
        _explicit_destructive_policy: bool
        _ledger: list[OperationRecord]

        @property
        def has_active_workspace_root(self) -> bool: ...
        @property
        def workspace_root_status(self) -> str: ...
        def destructive_mutation_block_reason(
            self, *, explicit_policy: bool = False
        ) -> str | None: ...

    # ---------------------------------------------------------------------------
    # Path Normalization & Boundary Enforcement
    # ---------------------------------------------------------------------------

    def _normalize_path(self, path: str | Path) -> Path:
        """Normalize a path (resolve symlinks, handle relative paths).

        Args:
            path: Input path (absolute or relative)

        Returns:
            Resolved absolute Path
        """
        p = Path(path)
        if not p.is_absolute() and self._root:
            p = self._root / p
        return p.resolve(strict=False)

    def _is_within_root(self, path: Path) -> bool:
        """Check if normalized path is within the active workspace root.

        Args:
            path: Normalized absolute path

        Returns:
            True if path is at or under root
        """
        if not self._root:
            return False
        try:
            path.relative_to(self._root)
            return True
        except ValueError:
            return False

    def normalize_and_validate(
        self, path: str | Path, allow_outside: bool = False
    ) -> tuple[Path, bool]:
        """Normalize path and validate it's within workspace root.

        Args:
            path: Input path
            allow_outside: If True, returns (normalized, False) instead of raising

        Returns:
            (normalized_path, is_within_root)

        Raises:
            PermissionError: If path escapes root and allow_outside=False
        """
        normalized = self._normalize_path(path)
        is_inside = self._is_within_root(normalized)

        if not is_inside and not allow_outside:
            raise PermissionError(
                f"Path escape attempt: {path} resolves to {normalized} "
                f"which is outside workspace root {self._root}"
            )
        return normalized, is_inside

    # ---------------------------------------------------------------------------
    # Permission Checking
    # ---------------------------------------------------------------------------

    def check_permission(
        self, operation: str | OperationType, path: str | Path
    ) -> bool:
        """Check if operation is allowed on path with current permission level.

        Args:
            operation: Operation type (string or OperationType)
            path: Target path

        Returns:
            True if operation is permitted, False otherwise
        """
        op_str = str(operation).strip().lower()
        if op_str not in OPERATION_PERMISSION_MAP:
            self.log_operation(
                op_str or "unknown",
                str(path),
                "denied",
                details={"reason": "Unknown workspace operation is denied by default."},
            )
            return False

        if not self.has_active_workspace_root:
            self.log_operation(
                op_str,
                str(path),
                "denied",
                details={
                    "reason": "Active workspace root is not available.",
                    "workspaceRootStatus": self.workspace_root_status,
                },
            )
            return False

        required_level = OPERATION_PERMISSION_MAP[op_str]

        # Check path boundary
        _, is_within = self.normalize_and_validate(path, allow_outside=True)
        if not is_within:
            self.log_operation(
                op_str,
                str(path),
                "denied",
                details={
                    "reason": "Path is outside the active workspace root.",
                    "activeWorkspaceRoot": str(self._root),
                },
            )
            return False

        # Remote / untrusted workspaces: no REORGANIZE+ edits (policy cannot override).
        if int(required_level) >= int(PermissionLevel.REORGANIZE):
            block_reason = self.destructive_mutation_block_reason()
            if block_reason:
                self.log_operation(
                    op_str,
                    str(path),
                    "denied",
                    details={
                        "reason": block_reason,
                        "remoteName": self._remote_name,
                        "workspaceTrusted": self._workspace_trusted,
                        "explicitDestructivePolicy": self._explicit_destructive_policy,
                    },
                )
                return False

        # Check permission level
        allowed = int(self._permission) >= int(required_level)
        self.log_operation(
            op_str,
            str(path),
            "allowed" if allowed else "denied",
            details=(
                None
                if allowed
                else {
                    "reason": (
                        f"{op_str} requires {required_level.name} permission but current level is "
                        f"{self._permission.name}."
                    ),
                    "requiredPermissionLevel": required_level.name,
                    "currentPermissionLevel": self._permission.name,
                }
            ),
        )
        return allowed

    def can_perform(self, operation: str | OperationType, path: str | Path) -> bool:
        """Convenience method: check if current authority can perform operation."""
        return self.check_permission(operation, path)

    def requires_approval(self, operation: str | OperationType) -> bool:
        """Check if operation requires explicit user approval.

        Destructive operations always require approval.
        """
        op_str = str(operation).strip().lower()
        # Unknown operations must never be treated as pre-approved.
        return op_str not in OPERATION_PERMISSION_MAP or op_str in {"delete", "restore"}

    # ---------------------------------------------------------------------------
    # Operation Ledger
    # ---------------------------------------------------------------------------

    def log_operation(
        self,
        operation: str,
        path: str,
        result: str,
        actor: str = "agent",
        details: dict[str, Any] | None = None,
    ) -> OperationRecord:
        """Record an operation to the ledger.

        Args:
            operation: Operation type string
            path: Target path
            result: "allowed" | "denied" | "error"
            actor: Actor performing the operation
            details: Additional metadata

        Returns:
            Created OperationRecord
        """
        record = OperationRecord(
            record_id=f"op-{uuid4().hex[:12]}",
            operation=operation,
            path=path,
            result=result,
            permission_level=self._permission,
            timestamp=datetime.now(UTC).isoformat(),
            actor=actor,
            details=dict(details or {}),
        )
        self._ledger.append(record)
        return record

    def get_ledger(
        self,
        operation: str | None = None,
        path_prefix: str | None = None,
        limit: int = 100,
    ) -> list[OperationRecord]:
        """Query operation ledger.

        Args:
            operation: Filter by operation type
            path_prefix: Filter by path prefix
            limit: Maximum records to return

        Returns:
            Matching OperationRecord entries
        """
        results = self._ledger

        if operation:
            results = [r for r in results if r.operation == operation]
        if path_prefix:
            results = [r for r in results if r.path.startswith(path_prefix)]

        return results[-limit:]
