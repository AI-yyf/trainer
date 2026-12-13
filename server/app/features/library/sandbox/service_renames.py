"""Sandbox restore, rename and batch-rename mutations."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Iterable

from ....core.models import (
    ResourceRecord,
    SandboxBatchRenameRequest,
    SandboxPreview,
    SandboxPreviewRequest,
    SandboxRenameRequest,
    SandboxRestoreRequest,
    SandboxState,
    WorkspaceAuthoritySummary,
)
from . import operations as ops
from .service_artifacts import SandboxArtifactsMixin

logger = logging.getLogger(__name__)



class SandboxRenamesMixin(SandboxArtifactsMixin):
    """restore / rename / batch-rename mutations."""

    def restore(
        self,
        workspace_id: str,
        request: SandboxRestoreRequest,
        *,
        resources: Iterable[ResourceRecord] | None = None,
        workspace_root_path: str | None = None,
        authority_summary: WorkspaceAuthoritySummary | dict[str, object] | None = None,
    ) -> SandboxState:
        from ....features.workspace.authority import PermissionLevel

        root = self.ensure_operation_root(workspace_id)
        try:
            target = ops.resolve_within_root(root, request.path)
            restore_path = request.restore_path
            restore_destination = (
                ops.resolve_relative_destination_within_root(root, restore_path, allow_missing=True)
                if restore_path is not None and restore_path.strip()
                else None
            )
        except ValueError:
            self._log_workspace_boundary_denial(
                workspace_id,
                operation="restore",
                raw_path=request.path,
                reason="Path is outside the active workspace root.",
                details={"restorePath": request.restore_path},
            )
            raise ValueError("Sandbox path must stay inside the active workspace root.") from None
        if target == root:
            raise ValueError("Cannot restore the sandbox root.")

        with self._operation_authority(
            workspace_id,
            PermissionLevel.DESTRUCTIVE,
            explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
        ) as authority:
            checkpoint = authority.create_checkpoint(
                f"Before restoring sandbox path {request.path}",
                metadata={
                    "workspace_id": workspace_id,
                    "sandbox_root": str(root),
                    "restore_path": request.restore_path or "",
                },
            )
            restored_path = authority.restore_from_trash(
                target,
                str(restore_destination) if restore_destination is not None else None,
            )
        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "sandbox_file_restored",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={
                    "path": request.path,
                    "restore_path": request.restore_path or None,
                    "restored_path": restored_path,
                },
                before_state_ref={"path": request.path, "existed": True},
                after_state_ref={
                    "path": restored_path,
                    "existed": True,
                    "restored_path": restored_path,
                    "checkpoint_id": checkpoint.checkpoint_id,
                },
                reversibility="reversible",
                audit_note=f"Sandbox file restored: '{request.path}' -> '{restored_path}'",
            )
        selected_path = Path(restored_path).relative_to(root).as_posix()
        return self.list_state(
            workspace_id,
            list(resources or []),
            selected_path=selected_path,
            workspace_root_path=workspace_root_path or authority.active_workspace_root or str(root),
            authority_summary=authority_summary or authority.summary_model(),
        )

    def rename(self, workspace_id: str, request: SandboxRenameRequest) -> SandboxPreview:
        from ....features.workspace.authority import PermissionLevel

        root = self.ensure_operation_root(workspace_id)
        try:
            source = ops.resolve_within_root(root, request.path)
            target = ops.resolve_relative_destination_within_root(root, request.new_path, allow_missing=True)
        except ValueError:
            self._log_workspace_boundary_denial(
                workspace_id,
                operation="rename",
                raw_path=request.path,
                reason="Path is outside the active workspace root.",
                details={"newPath": request.new_path},
            )
            raise ValueError("Sandbox path must stay inside the active workspace root.") from None
        with self._operation_authority(
            workspace_id,
            PermissionLevel.REORGANIZE,
            explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
        ) as authority:
            if not authority.check_permission("rename", source):
                raise PermissionError(f"Rename permission denied for sandbox path: {request.path}")
            ops.ensure_directory(target.parent)
            source.rename(target)
        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "sandbox_file_renamed",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={"old_path": request.path, "new_path": request.new_path},
                before_state_ref={"path": request.path},
                after_state_ref={"path": request.new_path},
                reversibility="reversible",
                audit_note=f"Sandbox file renamed: '{request.path}' -> '{request.new_path}'",
            )
        return self.preview(
            workspace_id,
            SandboxPreviewRequest(workspace_id=workspace_id, path=str(target)),
        )

    def batch_rename(self, workspace_id: str, request: SandboxBatchRenameRequest) -> dict[str, object]:
        from ....features.workspace.authority import PermissionLevel

        root = Path(self.ensure_operation_root(workspace_id)).expanduser().resolve(strict=False)
        items = [item for item in request.items if str(item.path or "").strip() and str(item.new_path or "").strip()]
        if not items:
            raise ValueError("At least one rename item is required.")

        with self._operation_authority(
            workspace_id,
            PermissionLevel.REORGANIZE,
            explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
        ) as authority:
            planned_moves: list[tuple[Path, Path, str, str]] = []
            seen_targets: set[str] = set()
            before_paths: list[str] = []
            after_paths: list[str] = []
            patch_lines: list[str] = []
            for item in items:
                try:
                    source = ops.resolve_within_root(root, item.path)
                    target = ops.resolve_within_root(root, item.new_path, allow_missing=True)
                except ValueError:
                    self._log_workspace_boundary_denial(
                        workspace_id,
                        operation="rename",
                        raw_path=item.path,
                        reason="Path is outside the active workspace root.",
                        details={"newPath": item.new_path},
                    )
                    raise ValueError("Sandbox path must stay inside the active workspace root.") from None
                if not authority.check_permission("rename", source):
                    raise PermissionError(f"Rename permission denied for sandbox path: {item.path}")
                if source == target:
                    raise ValueError("Sandbox batch rename requires distinct source and target paths.")
                before_path = source.resolve(strict=False).relative_to(root).as_posix()
                after_path = target.resolve(strict=False).relative_to(root).as_posix()
                if after_path in seen_targets:
                    raise ValueError("Sandbox batch rename target paths must be unique.")
                if ops.path_exists(target):
                    raise FileExistsError(f"Sandbox batch rename target already exists: {item.new_path}")
                seen_targets.add(after_path)
                before_paths.append(before_path)
                after_paths.append(after_path)
                planned_moves.append((source, target, before_path, after_path))

            batch_checkpoint = authority.create_checkpoint(
                f"Before batch reorganizing sandbox workspace {workspace_id}",
                metadata={
                    "workspace_id": workspace_id,
                    "sandbox_root": str(root),
                    "operation": "batch_rename",
                    "item_count": len(planned_moves),
                },
            )

            changes: list[dict[str, str]] = []
            completed_moves: list[tuple[Path, Path]] = []
            try:
                for source, target, before_path, after_path in planned_moves:
                    ops.ensure_directory(target.parent)
                    source.rename(target)
                    completed_moves.append((source, target))
                    changes.append({"from": before_path, "to": after_path})
                    patch_lines.append(f"rename {before_path} -> {after_path}")
            except Exception:
                for source, target in reversed(completed_moves):
                    try:
                        if ops.path_exists(target):
                            target.rename(source)
                    except Exception as exc:
                        logger.warning("Sandbox batch rename rollback failed (%s -> %s): %s", target, source, exc)
                raise

        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "sandbox_files_reorganized",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={
                    "checkpoint_id": batch_checkpoint.checkpoint_id,
                    "item_count": len(changes),
                    "changes": list(changes),
                    "patch": list(patch_lines),
                    "diff_summary": "; ".join(patch_lines),
                },
                before_state_ref={"workspace_id": workspace_id, "paths": list(before_paths)},
                after_state_ref={
                    "workspace_id": workspace_id,
                    "paths": list(after_paths),
                    "patch": list(patch_lines),
                    "diff_summary": "; ".join(patch_lines),
                },
                reversibility="compensatable",
                audit_note=f"Sandbox batch rename: {len(changes)} item(s) reorganized",
            )

        return {
            "ok": True,
            "workspace_id": workspace_id,
            "checkpoint_id": batch_checkpoint.checkpoint_id,
            "item_count": len(changes),
            "changes": changes,
            "patch": patch_lines,
            "diff_summary": "; ".join(patch_lines),
            "before_paths": before_paths,
            "after_paths": after_paths,
            "authority_summary": authority.summary_model().model_dump(mode="json"),
        }
