"""Workspace authority resolution, operation locks and boundary-denial logging."""
from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Iterable, Iterator

from ....core.models import WorkspaceAuthoritySummary
from . import operations as ops
from .service_markdown import SandboxMarkdownMixin

if TYPE_CHECKING:
    from ....features.workspace.authority import PermissionLevel, WorkspaceAuthority



class SandboxAuthorityMixin(SandboxMarkdownMixin):
    """Authority resolution, operation locks and denial logging."""

    def _sandbox_authority(self, workspace_id: str) -> "WorkspaceAuthority":
        from ....features.workspace.authority import make_local_carrier_authority

        root = self.ensure_operation_root(workspace_id)
        authority = self._workspace_authorities.get(workspace_id)
        if authority is None:
            authority = make_local_carrier_authority(root, trash_base="trash")
            self._workspace_authorities[workspace_id] = authority
            return authority
        if authority.active_workspace_root != str(root):
            authority.set_active_workspace(str(root))
            authority.set_workspace_context(workspace_trusted=True)
        return authority

    def _resolved_project_identity(self, workspace_id: str) -> "WorkspaceAuthority | None":
        if self._workspace_authority_resolver is None:
            return None
        return self._workspace_authority_resolver(workspace_id)

    def _resolved_workspace_authority(self, workspace_id: str) -> "WorkspaceAuthority | None":
        authority = self._resolved_project_identity(workspace_id)
        if authority is None or not authority.active_workspace_root:
            return None
        return authority

    def _workspace_authority(self, workspace_id: str) -> "WorkspaceAuthority":
        return self._resolved_workspace_authority(workspace_id) or self._sandbox_authority(workspace_id)

    def _workspace_operation_lock(self, workspace_id: str) -> threading.RLock:
        """One re-entrant lock per workspace, guarding sandbox mutations.

        The authority below is cached per workspace and its permission level is
        mutable state that an operation raises for the duration of its own
        checks. Without a lock, two overlapping mutations in one workspace read
        and write that level: the second either inherits the first one's
        elevation and never restores it, or restores the level it captured and
        strips the first one's elevation mid-flight, so a legitimate delete is
        refused. The same instance owns the checkpoint counter, so the lock
        keeps checkpoint ids unique too.
        """
        with self._workspace_operation_locks_guard:
            lock = self._workspace_operation_locks.get(workspace_id)
            if lock is None:
                lock = threading.RLock()
                self._workspace_operation_locks[workspace_id] = lock
            return lock

    @contextmanager
    def _operation_authority(
        self,
        workspace_id: str,
        minimum_level: "PermissionLevel",
        *,
        explicit_destructive_policy: bool = False,
    ) -> Iterator["WorkspaceAuthority"]:
        _ = explicit_destructive_policy
        with self._workspace_operation_lock(workspace_id):
            authority = self._sandbox_authority(workspace_id)
            previous_level = authority.permission_level
            elevated = int(previous_level) < int(minimum_level)
            if elevated:
                authority.set_permission_level(minimum_level)
            try:
                yield authority
            finally:
                if elevated:
                    authority.set_permission_level(previous_level)

    @staticmethod
    def _patch_required_permission_level(operations: Iterable[object]) -> "PermissionLevel":
        from ....features.workspace.authority import PermissionLevel

        highest = PermissionLevel.APPLY
        for op in operations:
            operation = str(getattr(op, "op", "") or "").strip().lower()
            if operation == "delete":
                return PermissionLevel.DESTRUCTIVE
            if operation == "rename":
                highest = max(highest, PermissionLevel.REORGANIZE)
            elif operation == "write":
                highest = max(highest, PermissionLevel.APPLY)
        return highest

    def _log_workspace_boundary_denial(
        self,
        workspace_id: str,
        *,
        operation: str,
        raw_path: str,
        reason: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        authority = self._workspace_authority(workspace_id)
        authority.log_operation(
            operation,
            str(raw_path or ""),
            "denied",
            details={
                "reason": reason,
                "activeWorkspaceRoot": authority.active_workspace_root,
                **dict(details or {}),
            },
        )

    def _normalized_authority_summary(
        self,
        workspace_id: str,
        authority_summary: WorkspaceAuthoritySummary | dict[str, object] | None = None,
        *,
        active_workspace_root: str | None = None,
    ) -> dict[str, object]:
        authority = self._workspace_authority(workspace_id)
        if isinstance(authority_summary, WorkspaceAuthoritySummary):
            summary = authority_summary.model_dump(mode="json")
        elif authority_summary is None:
            summary = authority.summary_model().model_dump(mode="json")
        else:
            summary = dict(authority_summary)
        sandbox_root = str(self.ensure_workspace_root(workspace_id))
        resolved_active_workspace_root = (
            str(active_workspace_root or "").strip() or self._active_workspace_root_path(workspace_id)
        )
        summary["authority_scope"] = "trainer_sandbox"
        project = self._resolved_project_identity(workspace_id)
        if project is not None:
            summary["remote_name"] = project.remote_name
            summary["is_remote_workspace"] = project.is_remote_workspace
        summary["resource_write_allowed"] = True
        summary["resource_write_evidence"] = {
            "operation": "write",
            "scope": "trainer_sandbox",
            "target_root": sandbox_root,
            "allowed": True,
            "reason": "Trainer artifact writes are confined to the managed sandbox root.",
        }
        summary["has_workspace_root"] = bool(resolved_active_workspace_root or sandbox_root)
        summary["active_workspace_root"] = resolved_active_workspace_root
        summary["root_uri"] = sandbox_root
        summary["trash_root"] = str(summary.get("trash_root") or "").strip() or str(
            ops.trash_root_path(self.ensure_operation_root(workspace_id))
        )
        if summary["root_uri"] != resolved_active_workspace_root:
            root_detail = str(summary.get("root_detail") or "").strip()
            root_uri_detail = f"root_uri: {summary['root_uri']}"
            if root_uri_detail not in root_detail:
                summary["root_detail"] = (
                    f"{root_detail} | {root_uri_detail}" if root_detail else root_uri_detail
                )
        return summary

    def authority_summary(self, workspace_id: str) -> dict[str, object]:
        return self._normalized_authority_summary(workspace_id)
