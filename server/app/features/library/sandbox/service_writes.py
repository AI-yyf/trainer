"""Sandbox mkdir, write and delete mutations."""
from __future__ import annotations

from typing import Iterable

from ....core.models import (
    ResourceRecord,
    SandboxDeleteRequest,
    SandboxMkdirRequest,
    SandboxPreview,
    SandboxPreviewRequest,
    SandboxState,
    SandboxWriteRequest,
    WorkspaceAuthoritySummary,
)
from . import operations as ops
from .service_state import SandboxStateMixin


class SandboxWritesMixin(SandboxStateMixin):
    """mkdir / write / delete mutations."""

    def mkdir(
        self,
        workspace_id: str,
        request: SandboxMkdirRequest,
        *,
        resources: Iterable[ResourceRecord] | None = None,
        workspace_root_path: str | None = None,
        authority_summary: WorkspaceAuthoritySummary | dict[str, object] | None = None,
    ) -> SandboxState:
        from ....features.workspace.authority import PermissionLevel

        requested_path = str(request.path or "").strip().replace("\\", "/")
        if not requested_path or requested_path in {".", "/"}:
            raise ValueError("Sandbox folder path is required.")

        root = self.ensure_operation_root(workspace_id)
        try:
            target = ops.resolve_within_root(root, requested_path, allow_missing=True)
        except ValueError:
            self._log_workspace_boundary_denial(
                workspace_id,
                operation="mkdir",
                raw_path=request.path,
                reason="Path is outside the active workspace root.",
            )
            raise ValueError("Sandbox path must stay inside the active workspace root.") from None
        if target == root:
            raise ValueError("Sandbox folder path cannot target the sandbox root directly.")
        with self._operation_authority(
            workspace_id,
            PermissionLevel.REORGANIZE,
            explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
        ) as authority:
            if not authority.check_permission("mkdir", target):
                raise PermissionError(f"Mkdir permission denied for sandbox path: {request.path}")
            target.mkdir(parents=True, exist_ok=True)
        return self.list_state(
            workspace_id,
            list(resources or []),
            selected_path=str(target),
            preview_path=str(target),
            workspace_root_path=workspace_root_path or authority.active_workspace_root or str(root),
            authority_summary=authority_summary or authority.summary_model(),
        )

    def write(self, workspace_id: str, request: SandboxWriteRequest) -> SandboxPreview:
        from ....features.workspace.authority import PermissionLevel

        root = self.ensure_operation_root(workspace_id)
        try:
            target = ops.resolve_relative_destination_within_root(
                root,
                request.path,
                allow_missing=bool(getattr(request, "create", False)),
            )
        except ValueError:
            self._log_workspace_boundary_denial(
                workspace_id,
                operation="write",
                raw_path=request.path,
                reason="Path is outside the active workspace root.",
            )
            raise ValueError("Sandbox path must stay inside the active workspace root.") from None
        with self._operation_authority(
            workspace_id,
            PermissionLevel.APPLY,
            explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
        ) as authority:
            if not authority.check_permission("write", target):
                raise PermissionError(f"Write permission denied for sandbox path: {request.path}")
            if ops.path_exists(target) and ops.path_is_dir(target):
                raise IsADirectoryError(f"Cannot write directory content: {target}")
            ops.ensure_directory(target.parent)
            ops.write_text(target, request.content, encoding="utf-8")
        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "sandbox_file_written",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={"path": request.path, "content_length": len(request.content)},
                after_state_ref={"path": request.path, "written": True},
                reversibility="reversible",
                audit_note=f"Sandbox file written: '{request.path}'",
            )
        return self.preview(
            workspace_id,
            SandboxPreviewRequest(workspace_id=workspace_id, path=str(target)),
        )

    def delete(
        self,
        workspace_id: str,
        request: SandboxDeleteRequest,
        *,
        resources: Iterable[ResourceRecord] | None = None,
        workspace_root_path: str | None = None,
        authority_summary: WorkspaceAuthoritySummary | dict[str, object] | None = None,
    ) -> SandboxState:
        from ....features.workspace.authority import PermissionLevel

        root = self.ensure_operation_root(workspace_id)
        try:
            target = ops.resolve_within_root(root, request.path)
        except ValueError:
            self._log_workspace_boundary_denial(
                workspace_id,
                operation="delete",
                raw_path=request.path,
                reason="Path is outside the active workspace root.",
            )
            raise ValueError("Sandbox path must stay inside the active workspace root.") from None
        if target == root:
            raise ValueError("Cannot delete sandbox root.")
        with self._operation_authority(
            workspace_id,
            PermissionLevel.DESTRUCTIVE,
            explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
        ) as authority:
            if not authority.check_permission("delete", target):
                raise PermissionError(f"Delete permission denied for sandbox path: {request.path}")
            checkpoint = authority.create_trash_checkpoint(
                target,
                description=f"Before deleting sandbox path {request.path}",
                metadata={"workspace_id": workspace_id, "sandbox_root": str(root)},
            )
            trashed_path = authority.trash_path(target)
        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "sandbox_file_deleted",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={"path": request.path, "trashed_path": trashed_path},
                before_state_ref={"path": request.path, "existed": True},
                after_state_ref={
                    "path": request.path,
                    "existed": False,
                    "trashed_path": trashed_path,
                    "checkpoint_id": checkpoint.checkpoint_id,
                },
                reversibility="compensatable",
                audit_note=f"Sandbox file deleted: '{request.path}'",
            )
        return self.list_state(
            workspace_id,
            list(resources or []),
            selected_path=None,
            workspace_root_path=workspace_root_path or authority.active_workspace_root or str(root),
            authority_summary=authority.summary_model(),
        )
