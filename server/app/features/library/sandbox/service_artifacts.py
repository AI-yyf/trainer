"""Resource-artifact restore, return-to-trash and compensation planning."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Iterable, Mapping

from . import operations as ops
from .service_removal import SandboxRemovalMixin

logger = logging.getLogger(__name__)



class SandboxArtifactsMixin(SandboxRemovalMixin):
    """Artifact restore, return-to-trash and compensation."""

    def can_restore_resource_artifacts(
        self,
        workspace_id: str,
        trashed_paths: Mapping[str, str] | Iterable[str],
    ) -> bool:
        try:
            self._plan_resource_artifact_restores(
                self.ensure_operation_root(workspace_id),
                trashed_paths,
            )
        except (OSError, PermissionError, RuntimeError, ValueError):
            return False
        return True

    def restore_resource_artifacts(
        self,
        workspace_id: str,
        trashed_paths: Mapping[str, str] | Iterable[str],
    ) -> dict[str, object]:
        from ....features.workspace.authority import PermissionLevel

        root = self.ensure_operation_root(workspace_id)
        planned_moves = self._plan_resource_artifact_restores(root, trashed_paths)
        if not planned_moves:
            return {
                "checkpoint_id": "",
                "restored_paths": [],
                "restore_handle": [],
                "authority_summary": self.authority_summary(workspace_id),
            }

        with self._operation_authority(workspace_id, PermissionLevel.DESTRUCTIVE) as authority:
            checkpoint = None
            for source, _ in planned_moves:
                if not authority.check_permission("restore", source):
                    raise PermissionError(f"Restore permission denied for sandbox path: {source}")

            checkpoint = authority.create_checkpoint(
                f"Before restoring resource artifacts for {workspace_id}",
                metadata={
                    "workspace_id": workspace_id,
                    "sandbox_root": str(root),
                    "artifact_count": len(planned_moves),
                },
            )
            try:
                for source, destination in planned_moves:
                    ops.ensure_directory(destination.parent)
                    ops.move_path(source, destination)
                    authority.log_operation(
                        "restore",
                        str(source),
                        "allowed",
                        details={
                            "restored_path": str(destination),
                            "source_trashed_path": str(source),
                        },
                    )
            except Exception as exc:
                rollback_errors = self._compensate_resource_artifact_restores(planned_moves)
                if self._event_ledger is not None:
                    self._event_ledger.record_event(
                        "sandbox_resource_artifact_restore_failed",
                        actor="trainer",
                        scope="sandbox",
                        project_id=workspace_id,
                        payload_ref={
                            "checkpoint_id": checkpoint.checkpoint_id,
                            "artifact_count": len(planned_moves),
                            "rollback_complete": not rollback_errors,
                            "rollback_errors": rollback_errors,
                        },
                        after_state_ref={"rolled_back": not rollback_errors},
                        reversibility="compensatable",
                        audit_note="Sandbox resource artifact restore failed",
                    )
                if rollback_errors:
                    raise RuntimeError(
                        "Resource artifact restore failed and automatic compensation was incomplete."
                    ) from exc
                raise

        restored_paths = [str(destination) for _, destination in planned_moves]
        restore_handle = [
            {"trash_path": str(source), "restored_path": str(destination)}
            for source, destination in planned_moves
        ]
        if self._event_ledger is not None and checkpoint is not None:
            self._event_ledger.record_event(
                "sandbox_resource_artifacts_restored",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={
                    "checkpoint_id": checkpoint.checkpoint_id,
                    "artifact_count": len(restored_paths),
                    "restored_paths": restored_paths,
                },
                after_state_ref={"restored_paths": restored_paths},
                reversibility="reversible",
                audit_note=f"Restored {len(restored_paths)} sandbox resource artifact(s)",
            )
        return {
            "checkpoint_id": checkpoint.checkpoint_id if checkpoint is not None else "",
            "restored_paths": restored_paths,
            "restore_handle": restore_handle,
            "authority_summary": self.authority_summary(workspace_id),
        }

    def compensate_resource_artifact_restore(
        self,
        workspace_id: str,
        restore_handle: Iterable[Mapping[str, object]],
    ) -> dict[str, object]:
        from ....features.workspace.authority import PermissionLevel

        root = self.ensure_operation_root(workspace_id)
        planned_moves = self._plan_resource_artifact_return_to_trash(root, restore_handle)
        if not planned_moves:
            return {
                "checkpoint_id": "",
                "trashed_paths": [],
                "authority_summary": self.authority_summary(workspace_id),
            }

        with self._operation_authority(workspace_id, PermissionLevel.DESTRUCTIVE) as authority:
            checkpoint = None
            for source, _ in planned_moves:
                if not authority.check_permission("delete", source):
                    raise PermissionError(f"Delete permission denied for sandbox path: {source}")

            checkpoint = authority.create_checkpoint(
                f"Compensate resource artifact restore for {workspace_id}",
                metadata={
                    "workspace_id": workspace_id,
                    "sandbox_root": str(root),
                    "artifact_count": len(planned_moves),
                },
            )
            try:
                for source, destination in planned_moves:
                    ops.ensure_directory(destination.parent)
                    ops.move_path(source, destination)
                    authority.log_operation(
                        "delete",
                        str(source),
                        "allowed",
                        details={
                            "trashed_path": str(destination),
                            "compensation": "resource_restore_activation_failed",
                        },
                    )
            except Exception as exc:
                rollback_errors = self._compensate_resource_artifact_restores(planned_moves)
                if rollback_errors:
                    raise RuntimeError(
                        "Resource artifact activation compensation was incomplete."
                    ) from exc
                raise

        trashed_paths = [str(destination) for _, destination in planned_moves]
        if self._event_ledger is not None and checkpoint is not None:
            self._event_ledger.record_event(
                "sandbox_resource_artifact_restore_compensated",
                actor="trainer",
                scope="sandbox",
                project_id=workspace_id,
                payload_ref={
                    "checkpoint_id": checkpoint.checkpoint_id,
                    "artifact_count": len(trashed_paths),
                    "trashed_paths": trashed_paths,
                },
                after_state_ref={"trashed_paths": trashed_paths},
                reversibility="compensatable",
                audit_note="Returned resource artifacts to Trash after activation failure",
            )
        return {
            "checkpoint_id": checkpoint.checkpoint_id if checkpoint is not None else "",
            "trashed_paths": trashed_paths,
            "authority_summary": self.authority_summary(workspace_id),
        }

    def _plan_resource_artifact_restores(
        self,
        root: Path,
        trashed_paths: Mapping[str, str] | Iterable[str],
    ) -> list[tuple[Path, Path]]:
        if isinstance(trashed_paths, Mapping):
            raw_pairs = list(trashed_paths.items())
        elif isinstance(trashed_paths, (str, bytes)):
            raise ValueError("Resource artifact restore paths must be a mapping or iterable of paths.")
        else:
            raw_pairs = [("", path) for path in trashed_paths]

        trash_root = ops.trash_root_path(root).resolve(strict=False)
        planned_moves: list[tuple[Path, Path]] = []
        for raw_destination, raw_source in raw_pairs:
            source_value = str(raw_source or "").strip()
            if not source_value:
                raise ValueError("Resource artifact Trash path is required.")
            source = ops.resolve_within_root(root, source_value)
            try:
                relative_to_trash = source.relative_to(trash_root)
            except ValueError:
                raise ValueError("Resource artifact must be restored from the managed Trash.") from None
            if len(relative_to_trash.parts) < 2:
                raise ValueError("Resource artifact Trash path has no recoverable destination.")

            destination_value = str(raw_destination or "").strip()
            if destination_value:
                destination = ops.resolve_within_root(root, destination_value, allow_missing=True)
            else:
                destination = ops.resolve_within_root(
                    root,
                    str(Path(*relative_to_trash.parts[1:])),
                    allow_missing=True,
                )
            if destination == root:
                raise ValueError("Resource artifact restore destination cannot be the sandbox root.")
            if self._contains_path(trash_root, destination):
                raise ValueError("Resource artifact restore destination cannot remain in Trash.")
            if ops.path_exists(destination):
                raise FileExistsError(f"Restore destination already exists: {destination}")
            planned_moves.append((source, destination))

        self._validate_resource_artifact_moves(planned_moves)
        return planned_moves

    def _plan_resource_artifact_return_to_trash(
        self,
        root: Path,
        restore_handle: Iterable[Mapping[str, object]],
    ) -> list[tuple[Path, Path]]:
        if isinstance(restore_handle, (str, bytes, Mapping)):
            raise ValueError("Resource artifact restore handle must be an iterable of path mappings.")

        trash_root = ops.trash_root_path(root).resolve(strict=False)
        planned_moves: list[tuple[Path, Path]] = []
        for item in restore_handle:
            if not isinstance(item, Mapping):
                raise ValueError("Resource artifact restore handle contains an invalid entry.")
            restored_value = str(item.get("restored_path") or "").strip()
            trash_value = str(item.get("trash_path") or "").strip()
            if not restored_value or not trash_value:
                raise ValueError("Resource artifact restore handle contains an incomplete path.")

            source = ops.resolve_within_root(root, restored_value)
            destination = ops.resolve_within_root(root, trash_value, allow_missing=True)
            if source == root:
                raise ValueError("Resource artifact compensation source cannot be the sandbox root.")
            if self._contains_path(trash_root, source):
                raise ValueError("Resource artifact compensation source cannot remain in Trash.")
            if not self._contains_path(trash_root, destination):
                raise ValueError("Resource artifact compensation must return to managed Trash.")
            if ops.path_exists(destination):
                raise FileExistsError(f"Trash destination already exists: {destination}")
            planned_moves.append((source, destination))

        self._validate_resource_artifact_moves(planned_moves)
        return planned_moves

    @staticmethod
    def _validate_resource_artifact_moves(planned_moves: list[tuple[Path, Path]]) -> None:
        for index, (source, destination) in enumerate(planned_moves):
            for other_source, other_destination in planned_moves[index + 1 :]:
                if source == other_source or destination == other_destination:
                    raise ValueError("Resource artifact restore paths must be unique.")
                if (
                    source.is_relative_to(other_source)
                    or other_source.is_relative_to(source)
                    or destination.is_relative_to(other_destination)
                    or other_destination.is_relative_to(destination)
                ):
                    raise ValueError("Resource artifact restore paths cannot overlap.")

    def _compensate_resource_artifact_restores(
        self,
        planned_moves: Iterable[tuple[Path, Path]],
    ) -> list[str]:
        rollback_errors: list[str] = []
        for source, destination in reversed(list(planned_moves)):
            source_exists = ops.path_exists(source)
            destination_exists = ops.path_exists(destination)
            if source_exists and not destination_exists:
                continue
            if destination_exists and not source_exists:
                try:
                    ops.ensure_directory(source.parent)
                    ops.move_path(destination, source)
                except Exception as exc:
                    logger.warning("Sandbox trash restore rollback failed (%s -> %s): %s", destination, source, exc)
                    rollback_errors.append(str(exc) or "Unable to restore artifact to Trash.")
                continue
            rollback_errors.append("Resource artifact restore rollback reached an ambiguous path state.")
        return rollback_errors
