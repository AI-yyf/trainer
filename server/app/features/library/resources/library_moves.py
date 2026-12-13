"""Group rename and trash, including resource path rewriting after a move."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from ....core.models import ResourceRecord
from ....features.workspace.authority import OperationType, WorkspaceAuthority, create_trash_bucket
from .library_contract import LibraryServiceState
from .library_paths import (
    LIBRARY_DIRECTORY_NAME,
    LIBRARY_TRASH_DIRECTORY_NAME,
    LibraryError,
    normalize_group_path,
)


class LibraryMovesMixin(LibraryServiceState):
    """Group rename, trash and moved-resource path rewriting."""

    def rename_group(
        self,
        workspace_id: str,
        from_path: str,
        to_path: str,
    ) -> dict[str, object]:
        source_group = normalize_group_path(from_path)
        target_group = normalize_group_path(to_path)
        authority = self._authority(workspace_id)
        self._require_writable_workspace(authority)
        library_root = self.library_root(workspace_id, create=True)
        inline_groups_root = self._inline_groups_root(workspace_id)
        source = library_root.joinpath(*source_group.split("/"))
        target = library_root.joinpath(*target_group.split("/"))
        inline_source = (
            inline_groups_root.joinpath(*source_group.split("/"))
            if inline_groups_root is not None
            else None
        )
        inline_target = (
            inline_groups_root.joinpath(*target_group.split("/"))
            if inline_groups_root is not None
            else None
        )
        self._validate_group_target(authority, source, source_group)
        self._validate_group_target(authority, target, target_group)
        moved_resources = self._resources_under(
            workspace_id,
            source_group,
            inline_groups_root=inline_groups_root,
        )
        inline_exists = bool(inline_source is not None and inline_source.is_dir())
        if not source.is_dir() and not inline_exists and not moved_resources:
            raise LibraryError(
                "group_not_found",
                status_code=404,
                params={"path": source_group},
            )
        if target_group == source_group:
            return {
                "workspace_id": workspace_id,
                "renamed": False,
                "from": source_group,
                "to": target_group,
                "moved_resource_count": 0,
            }
        if target_group.startswith(f"{source_group}/"):
            raise LibraryError("group_rename_into_itself", status_code=422)
        target_resources = self._resources_under(
            workspace_id,
            target_group,
            inline_groups_root=inline_groups_root,
        )
        if target.exists() or (inline_target is not None and inline_target.exists()) or target_resources:
            raise LibraryError(
                "group_already_exists",
                status_code=409,
                params={"path": target_group},
            )
        authorize_path = source if source.is_dir() else library_root
        self._authorize(
            workspace_id,
            library_root,
            OperationType.RENAME,
            authorize_path,
            details={"from": source_group, "to": target_group},
        )
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            if source.is_dir():
                source.rename(target)
            else:
                target.mkdir(parents=True, exist_ok=True)
            if inline_source is not None and inline_target is not None and inline_source.is_dir():
                inline_target.parent.mkdir(parents=True, exist_ok=True)
                inline_source.rename(inline_target)
                if inline_groups_root is not None:
                    self._prune_empty_parents(inline_source.parent, inline_groups_root)
        except OSError as exc:
            raise LibraryError(
                "group_mutation_failed",
                status_code=500,
                params={"path": source_group},
            ) from exc
        self._rewrite_moved_resource_paths(
            workspace_id,
            source_group,
            target_group,
            moved_resources,
            library_root=library_root,
            inline_groups_root=inline_groups_root,
        )
        return {
            "workspace_id": workspace_id,
            "renamed": True,
            "from": source_group,
            "to": target_group,
            "moved_resource_count": len(moved_resources),
        }

    def trash_group(self, workspace_id: str, path: str) -> dict[str, object]:
        """Move a group folder into the library recycle bin (never a hard delete)."""

        group_path = normalize_group_path(path)
        authority = self._authority(workspace_id)
        self._require_writable_workspace(authority)
        library_root = self.library_root(workspace_id, create=True)
        inline_groups_root = self._inline_groups_root(workspace_id)
        target = library_root.joinpath(*group_path.split("/"))
        inline_target = (
            inline_groups_root.joinpath(*group_path.split("/"))
            if inline_groups_root is not None
            else None
        )
        self._validate_group_target(authority, target, group_path)
        moved_resources = self._resources_under(
            workspace_id,
            group_path,
            inline_groups_root=inline_groups_root,
        )
        inline_exists = bool(inline_target is not None and inline_target.is_dir())
        if not target.is_dir() and not inline_exists and not moved_resources:
            raise LibraryError(
                "group_not_found",
                status_code=404,
                params={"path": group_path},
            )
        authorize_path = target if target.is_dir() else library_root
        self._authorize(
            workspace_id,
            library_root,
            OperationType.DELETE,
            authorize_path,
            details={"group": group_path},
        )
        trash_dir = create_trash_bucket(library_root / LIBRARY_TRASH_DIRECTORY_NAME)
        trashed = trash_dir.joinpath(*group_path.split("/"))
        try:
            trashed.parent.mkdir(parents=True, exist_ok=True)
            if target.is_dir():
                target.rename(trashed)
            else:
                trashed.mkdir(parents=True, exist_ok=True)
            if inline_target is not None and inline_target.is_dir():
                self._merge_move_tree(inline_target, trashed)
                if inline_groups_root is not None:
                    self._prune_empty_parents(inline_target.parent, inline_groups_root)
        except OSError as exc:
            raise LibraryError(
                "group_mutation_failed",
                status_code=500,
                params={"path": group_path},
            ) from exc
        trashed_group = f"{LIBRARY_TRASH_DIRECTORY_NAME}/{trash_dir.name}/{group_path}"
        self._rewrite_moved_resource_paths(
            workspace_id,
            group_path,
            trashed_group,
            moved_resources,
            library_root=library_root,
            inline_groups_root=inline_groups_root,
            trashed=True,
        )
        return {
            "workspace_id": workspace_id,
            "trashed": True,
            "group": group_path,
            "trash_path": f"{LIBRARY_DIRECTORY_NAME}/{trashed_group}",
            "moved_resource_count": len(moved_resources),
            "recoverable": True,
        }

    def _validate_group_target(
        self,
        authority: WorkspaceAuthority,
        target: Path,
        group_path: str,
    ) -> None:
        library_root = Path(str(authority.active_workspace_root)) / LIBRARY_DIRECTORY_NAME
        try:
            normalized, is_within = authority.normalize_and_validate(target, allow_outside=True)
        except (OSError, RuntimeError, ValueError) as exc:
            raise LibraryError("group_invalid_path", status_code=422) from exc
        if not is_within or not self._is_within(normalized, library_root):
            raise LibraryError(
                "group_invalid_path",
                status_code=422,
                params={"path": group_path},
            )

    @staticmethod
    def _is_within(path: Path, root: Path) -> bool:
        try:
            path.resolve(strict=False).relative_to(root.resolve(strict=False))
        except (ValueError, OSError):
            return False
        return True

    def _resources_under(
        self,
        workspace_id: str,
        group_path: str,
        *,
        inline_groups_root: Path | None = None,
    ) -> list[ResourceRecord]:
        if inline_groups_root is None:
            inline_groups_root = self._inline_groups_root(workspace_id)
        prefix = f"{LIBRARY_DIRECTORY_NAME}/{group_path}/"
        affected: list[ResourceRecord] = []
        seen_ids: set[str] = set()
        for resource in self._repository.list_resources(workspace_id):
            matched = False
            for relative in getattr(resource, "library_paths", []) or []:
                text = str(relative or "").strip().replace("\\", "/").strip("/")
                if text.startswith(prefix):
                    matched = True
                    break
            if not matched:
                managed = self._resource_managed_group_path(
                    resource,
                    inline_groups_root=inline_groups_root,
                )
                if managed == group_path or (
                    managed is not None and managed.startswith(f"{group_path}/")
                ):
                    matched = True
            if matched and resource.id not in seen_ids:
                seen_ids.add(resource.id)
                affected.append(resource)
        return affected

    def _rewrite_moved_resource_paths(
        self,
        workspace_id: str,
        from_group: str,
        to_group: str,
        resources: list[ResourceRecord],
        *,
        library_root: Path,
        inline_groups_root: Path | None = None,
        trashed: bool = False,
    ) -> None:
        """Keep recorded download & managed-group locations truthful after a folder move."""

        if not resources:
            return
        from_prefix = f"{LIBRARY_DIRECTORY_NAME}/{from_group}/"
        to_prefix = f"{LIBRARY_DIRECTORY_NAME}/{to_group}/"
        from_library_dir = library_root.joinpath(*from_group.split("/")).resolve(strict=False)
        to_library_dir = library_root.joinpath(*to_group.split("/")).resolve(strict=False)
        from_inline_dir = (
            inline_groups_root.joinpath(*from_group.split("/")).resolve(strict=False)
            if inline_groups_root is not None
            else None
        )
        to_inline_dir = (
            to_library_dir
            if trashed
            else (
                inline_groups_root.joinpath(*to_group.split("/")).resolve(strict=False)
                if inline_groups_root is not None
                else None
            )
        )
        for resource in resources:
            rewritten: list[str] = []
            changed = False
            for relative in getattr(resource, "library_paths", []) or []:
                text = str(relative or "").strip().replace("\\", "/").strip("/")
                if text.startswith(from_prefix):
                    rewritten.append(f"{to_prefix}{text[len(from_prefix):]}")
                    changed = True
                else:
                    rewritten.append(text)
            update: dict[str, Any] = {}
            if changed:
                update["library_paths"] = rewritten
            # Resources whose own file sits in the moved folder keep pointing at
            # the real bytes.
            for field_name in ("source", "canonical_source", "sandbox_path"):
                value = getattr(resource, field_name, None)
                raw = str(value or "").strip()
                if not raw or "://" in raw:
                    continue
                candidate = Path(raw).expanduser().resolve(strict=False)
                if self._is_within(candidate, from_library_dir):
                    relative = candidate.relative_to(from_library_dir)
                    update[field_name] = str(to_library_dir.joinpath(*relative.parts))
                elif (
                    from_inline_dir is not None
                    and to_inline_dir is not None
                    and self._is_within(candidate, from_inline_dir)
                ):
                    relative = candidate.relative_to(from_inline_dir)
                    update[field_name] = str(to_inline_dir.joinpath(*relative.parts))

            raw_collection_root = str(getattr(resource, "collection_root", None) or "").strip()
            raw_collection_path = str(getattr(resource, "collection_path", None) or "").strip().replace("\\", "/").strip("/")
            if trashed:
                if raw_collection_root or raw_collection_path:
                    update["collection_root"] = None
                    update["collection_path"] = None
                    if not update.get("library_paths") and not getattr(resource, "library_paths", None):
                        # Record the recycle bin location when an inline-grouped resource had no library_paths yet.
                        moved_source = str(update.get("source") or getattr(resource, "source", "") or "")
                        rel_name = Path(moved_source).name if moved_source else Path(raw_collection_path).name
                        if rel_name:
                            update["library_paths"] = [f"{to_prefix}{rel_name}"]
            else:
                inline_root_rewritten = False
                if raw_collection_root and from_inline_dir is not None and to_inline_dir is not None:
                    resolved_croot = Path(raw_collection_root).expanduser().resolve(strict=False)
                    if self._is_within(resolved_croot, from_inline_dir):
                        rel_root = resolved_croot.relative_to(from_inline_dir)
                        new_croot = to_inline_dir.joinpath(*rel_root.parts)
                        update["collection_root"] = str(new_croot)
                        inline_root_rewritten = True
                        # When the renamed folder itself is the leaf dir (rel_root == .),
                        # collection_path begins with the leaf name (`OldLeaf/file.md`),
                        # so rewrite that leaf prefix cleanly to `NewLeaf/file.md`.
                        old_leaf = from_group.rsplit("/", 1)[-1]
                        new_leaf = to_group.rsplit("/", 1)[-1]
                        if (
                            rel_root == Path(".")
                            and raw_collection_path.startswith(f"{old_leaf}/")
                            and old_leaf != new_leaf
                        ):
                            update["collection_path"] = f"{new_leaf}/{raw_collection_path[len(old_leaf) + 1:]}"
                if not inline_root_rewritten and raw_collection_path:
                    if raw_collection_path == from_group:
                        update["collection_path"] = to_group
                    elif raw_collection_path.startswith(f"{from_group}/"):
                        update["collection_path"] = f"{to_group}/{raw_collection_path[len(from_group) + 1:]}"
            if update:
                self._repository.save_resource(
                    workspace_id,
                    resource.model_copy(update=update),
                )
