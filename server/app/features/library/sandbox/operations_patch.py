"""Sandbox patch application and workspace clearing."""
from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Iterable, Protocol
from uuid import uuid4

from ....core.models import SandboxPatchRequest
from .operations_layout import (
    copy_file,
    ensure_directory,
    ensure_workspace_scaffold,
    is_scaffold_relative_path,
    iterdir_paths,
    move_path,
    path_exists,
    path_is_dir,
    relative_path,
    remove_tree,
    resolve_within_root,
    unlink_path,
)

if TYPE_CHECKING:
    from contextlib import AbstractContextManager

    from ....core.event_ledger import EventLedgerService
    from ....features.workspace.authority import PermissionLevel, WorkspaceAuthority

logger = logging.getLogger(__name__)


class SandboxPatchHost(Protocol):
    """What the patch lane needs from the composed sandbox service.

    Declared structurally so the mixin lanes can pass `self` without importing
    the `SandboxService` facade that composes them.
    """

    _event_ledger: "EventLedgerService | None"

    def ensure_operation_root(self, workspace_id: str) -> Path: ...

    def ensure_workspace_root(self, workspace_id: str) -> Path: ...

    def _write_text(self, path: Path, content: str, *, encoding: str = "utf-8") -> None: ...

    @staticmethod
    def _patch_required_permission_level(operations: Iterable[object]) -> "PermissionLevel": ...

    def _operation_authority(
        self,
        workspace_id: str,
        minimum_level: "PermissionLevel",
        *,
        explicit_destructive_policy: bool = False,
    ) -> "AbstractContextManager[WorkspaceAuthority]": ...


def apply_sandbox_patch(
    service: SandboxPatchHost,
    workspace_id: str,
    request: SandboxPatchRequest,
) -> dict[str, object]:
    root = service.ensure_operation_root(workspace_id).resolve(strict=False)
    items = [
        item
        for item in request.items
        if any(
            str(getattr(item, field, "") or "").strip()
            for field in ("op", "path", "source", "new_path", "target", "content")
        )
    ]
    if not items:
        raise ValueError("At least one patch item is required.")

    with service._operation_authority(
        workspace_id,
        service._patch_required_permission_level(items),
        explicit_destructive_policy=bool(getattr(request, "explicit_destructive_policy", False)),
    ) as authority:
        checkpoint = None
        backup_root = root / ".trainer" / "patch-backups" / f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}-{uuid4().hex[:8]}"
        planned_changes: list[dict[str, str]] = []
        applied_changes: list[dict[str, str]] = []
        patch_lines: list[str] = []
        before_paths: list[str] = []
        after_paths: list[str] = []
        touched_paths: set[str] = set()

        def remember_path(path_text: str) -> None:
            normalized = str(path_text or "").strip()
            if not normalized:
                raise ValueError("Patch item must reference a workspace path.")
            if normalized in touched_paths:
                raise ValueError(f"Patch item targets the same path more than once: {normalized}")
            touched_paths.add(normalized)

        def relpath(path: Path) -> str:
            return path.relative_to(root).as_posix()

        try:
            for item in items:
                op = str(item.op or "").strip().lower()
                if op == "write":
                    target = resolve_within_root(root, item.path, allow_missing=bool(item.create))
                    if path_exists(target) and path_is_dir(target):
                        raise IsADirectoryError(f"Cannot write directory content: {target}")
                    if not authority.check_permission("write", target):
                        raise PermissionError(f"Write permission denied for sandbox path: {item.path}")
                    rel = relpath(target)
                    remember_path(rel)
                    backup_path = ""
                    if path_exists(target):
                        backup_path = str(backup_root / rel)
                        ensure_directory(Path(backup_path).parent)
                        copy_file(target, Path(backup_path))
                    patch_lines.append(f"write {rel} {'[update]' if backup_path else '[create]'}")
                    planned_changes.append(
                        {
                            "op": "write",
                            "path": rel,
                            "backup_path": backup_path,
                            "mode": "update" if backup_path else "create",
                            "content_length": str(len(item.content)),
                            "encoding": item.encoding or "utf-8",
                        }
                    )
                    before_paths.append(rel)
                    after_paths.append(rel)
                    continue

                if op == "delete":
                    target = resolve_within_root(root, item.path)
                    if not authority.check_permission("delete", target):
                        raise PermissionError(f"Delete permission denied for sandbox path: {item.path}")
                    rel = relpath(target)
                    remember_path(rel)
                    planned_changes.append({"op": "delete", "path": rel, "trashed_path": ""})
                    patch_lines.append(f"trash {rel}")
                    before_paths.append(rel)
                    after_paths.append(rel)
                    continue

                if op == "rename":
                    source = resolve_within_root(root, item.path)
                    target = resolve_within_root(root, item.new_path, allow_missing=True)
                    if source == target:
                        raise ValueError("Patch rename requires distinct source and target paths.")
                    if path_exists(target):
                        raise FileExistsError(f"Patch rename target already exists: {item.new_path}")
                    if not authority.check_permission("rename", source):
                        raise PermissionError(f"Rename permission denied for sandbox path: {item.path}")
                    source_rel = relpath(source)
                    target_rel = relpath(target)
                    remember_path(source_rel)
                    remember_path(target_rel)
                    patch_lines.append(f"rename {source_rel} -> {target_rel}")
                    planned_changes.append({"op": "rename", "source": source_rel, "target": target_rel})
                    before_paths.append(source_rel)
                    after_paths.append(target_rel)
                    continue

                raise ValueError(f"Unsupported patch operation: {item.op}")

            checkpoint = authority.create_checkpoint(
                f"Before applying sandbox patch for {workspace_id}",
                metadata={
                    "workspace_id": workspace_id,
                    "sandbox_root": str(root),
                    "label": request.label,
                    "note": request.note,
                    "patch": list(patch_lines),
                },
            )

            for change in planned_changes:
                op = change["op"]
                if op == "write":
                    target = root / change["path"]
                    content_item = next(
                        item
                        for item in items
                        if relpath(resolve_within_root(root, item.path, allow_missing=bool(item.create))) == change["path"]
                        and str(item.op).strip().lower() == "write"
                    )
                    ensure_directory(target.parent)
                    service._write_text(target, content_item.content, encoding=content_item.encoding or "utf-8")
                    applied_changes.append(change)
                elif op == "delete":
                    target = resolve_within_root(root, change["path"])
                    trashed_path = authority.trash_path(target)
                    change["trashed_path"] = trashed_path
                    applied_changes.append(change)
                    idx = before_paths.index(change["path"])
                    trashed_rel = Path(trashed_path).relative_to(root).as_posix()
                    after_paths[idx] = trashed_rel
                    patch_lines[idx] = f"trash {change['path']} -> {trashed_rel}"
                elif op == "rename":
                    source = resolve_within_root(root, change["source"])
                    target = resolve_within_root(root, change["target"], allow_missing=True)
                    ensure_directory(target.parent)
                    source.rename(target)
                    applied_changes.append(change)
                else:
                    raise ValueError(f"Unsupported patch operation: {op}")
        except Exception as exc:
            for change in reversed(applied_changes):
                try:
                    if change["op"] == "write":
                        target = root / change["path"]
                        backup_path = change.get("backup_path", "")
                        if path_exists(target):
                            if path_is_dir(target):
                                remove_tree(target, ignore_errors=True)
                            else:
                                unlink_path(target)
                        if backup_path:
                            ensure_directory(target.parent)
                            copy_file(Path(backup_path), target)
                    elif change["op"] == "delete":
                        trashed_path = change.get("trashed_path", "")
                        original = resolve_within_root(root, change["path"], allow_missing=True)
                        if trashed_path and path_exists(Path(trashed_path)):
                            ensure_directory(original.parent)
                            move_path(Path(trashed_path), original)
                    elif change["op"] == "rename":
                        source = resolve_within_root(root, change["source"], allow_missing=True)
                        target = resolve_within_root(root, change["target"], allow_missing=True)
                        if path_exists(target):
                            ensure_directory(source.parent)
                            target.rename(source)
                except Exception as rollback_exc:
                    logger.warning("Rollback failed in sandbox patch: %s", rollback_exc)

            if service._event_ledger is not None:
                service._event_ledger.record_event(
                    "sandbox_patch_failed",
                    actor="trainer",
                    scope="sandbox",
                    project_id=workspace_id,
                    payload_ref={
                        "workspace_id": workspace_id,
                        "label": request.label,
                        "note": request.note,
                        "checkpoint_id": checkpoint.checkpoint_id if checkpoint else "",
                        "patch": list(patch_lines),
                        "planned_change_count": len(planned_changes),
                        "applied_change_count": len(applied_changes),
                        "error": str(exc),
                    },
                    before_state_ref={"workspace_id": workspace_id, "paths": list(before_paths)},
                    after_state_ref={"workspace_id": workspace_id, "paths": list(after_paths), "rolled_back": True},
                    reversibility="compensatable",
                    audit_note=f"Sandbox patch failed: {request.label or workspace_id}",
                )
            raise
        finally:
            if path_exists(backup_root):
                remove_tree(backup_root, ignore_errors=True)

    if checkpoint is None:
        raise RuntimeError("Sandbox patch checkpoint was not created.")

    diff_summary = "; ".join(patch_lines)
    if service._event_ledger is not None:
        service._event_ledger.record_event(
            "sandbox_patch_applied",
            actor="trainer",
            scope="sandbox",
            project_id=workspace_id,
            payload_ref={
                "workspace_id": workspace_id,
                "label": request.label,
                "note": request.note,
                "checkpoint_id": checkpoint.checkpoint_id,
                "item_count": len(applied_changes),
                "patch": list(patch_lines),
                "diff_summary": diff_summary,
            },
            before_state_ref={"workspace_id": workspace_id, "paths": list(before_paths)},
            after_state_ref={
                "workspace_id": workspace_id,
                "paths": list(after_paths),
                "patch": list(patch_lines),
                "diff_summary": diff_summary,
            },
            reversibility="compensatable",
            audit_note=f"Sandbox patch applied: {request.label or workspace_id}",
        )

    return {
        "ok": True,
        "workspace_id": workspace_id,
        "checkpoint_id": checkpoint.checkpoint_id,
        "item_count": len(applied_changes),
        "patch": list(patch_lines),
        "diff_summary": diff_summary,
        "changes": applied_changes,
        "authority_summary": authority.summary_model().model_dump(mode="json"),
    }

def clear_sandbox_workspace(service: SandboxPatchHost, workspace_id: str) -> None:
    from ....features.workspace.authority import PermissionLevel

    root = service.ensure_workspace_root(workspace_id)
    with service._operation_authority(workspace_id, PermissionLevel.DESTRUCTIVE) as authority:
        before_children = [
            str(child.relative_to(root))
            for child in sorted(iterdir_paths(root), key=lambda item: str(item).lower())
            if child.name != "trash"
        ]
        trashed_paths: list[str] = []
        patch_lines: list[str] = []

        def trash_non_scaffold(candidate: Path) -> None:
            rel = relative_path(root, candidate)
            if rel == ".trainer" and path_is_dir(candidate):
                return
            if is_scaffold_relative_path(rel) and path_is_dir(candidate):
                for nested in sorted(iterdir_paths(candidate), key=lambda item: str(item).lower()):
                    trash_non_scaffold(nested)
                return
            trashed_path = authority.trash_path(candidate)
            trashed_paths.append(trashed_path)
            patch_lines.append(f"trash {Path(candidate).relative_to(root)} -> {Path(trashed_path).name}")

        checkpoint = authority.create_trash_checkpoint(
            root,
            description=f"Before clearing sandbox workspace {workspace_id}",
            metadata={"workspace_id": workspace_id, "sandbox_root": str(root)},
        )
        for child in sorted(iterdir_paths(root), key=lambda item: str(item).lower()):
            if child.name == "trash":
                continue
            trash_non_scaffold(child)

    ensure_directory(root)
    ensure_workspace_scaffold(root)
    if service._event_ledger is not None:
        service._event_ledger.record_event(
            "sandbox_workspace_cleared",
            actor="trainer",
            scope="sandbox",
            project_id=workspace_id,
            payload_ref={
                "workspace_id": workspace_id,
                "checkpoint_id": checkpoint.checkpoint_id,
                "trashed_count": len(trashed_paths),
                "trashed_paths": list(trashed_paths),
                "patch": list(patch_lines),
                "diff_summary": "; ".join(patch_lines),
            },
            before_state_ref={
                "workspace_id": workspace_id,
                "root_children": before_children,
                "root_child_count": len(before_children),
            },
            after_state_ref={
                "workspace_id": workspace_id,
                "cleared": True,
                "trashed_count": len(trashed_paths),
                "trashed_paths": list(trashed_paths),
                "patch": list(patch_lines),
                "diff_summary": "; ".join(patch_lines),
                "remaining_children": [
                    str(child.relative_to(root))
                    for child in sorted(iterdir_paths(root), key=lambda item: str(item).lower())
                    if child.name != "trash"
                ],
            },
            reversibility="irreversible",
            audit_note=f"Sandbox workspace cleared: '{workspace_id}'",
        )
