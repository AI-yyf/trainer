"""Group listing, disk scanning, membership and group creation."""
from __future__ import annotations

import os
import posixpath
from pathlib import Path

from ....core.models import ResourceRecord
from ....features.workspace.authority import OperationType
from .library_contract import LibraryServiceState
from .library_paths import (
    _RESERVED_LIBRARY_SEGMENTS,
    LIBRARY_DIRECTORY_NAME,
    LIBRARY_TRASH_DIRECTORY_NAME,
    MAX_LIBRARY_PATH_DEPTH,
    LibraryError,
    LibraryGroupsSnapshot,
    normalize_group_path,
)


class LibraryGroupsMixin(LibraryServiceState):
    """Group discovery, membership and creation for the library service."""

    def list_groups(self, workspace_id: str) -> LibraryGroupsSnapshot:
        """Real & managed-group folders with per-group resource counts."""

        self._authority(workspace_id)
        library_root = self.library_root(workspace_id, create=False)
        inline_groups_root = self._inline_groups_root(workspace_id)
        membership = self._resource_membership(workspace_id, inline_groups_root=inline_groups_root)
        managed_root = LIBRARY_DIRECTORY_NAME
        trash_root = f"{managed_root}/{LIBRARY_TRASH_DIRECTORY_NAME}"
        total = len(membership.get("", set()))

        discovered_paths: set[str] = set()
        if library_root.is_dir():
            discovered_paths.update(self._scan_disk_group_paths(library_root, "", depth=0))
        if inline_groups_root is not None and inline_groups_root.is_dir():
            discovered_paths.update(self._scan_disk_group_paths(inline_groups_root, "", depth=0))
        for group_path in membership:
            if group_path:
                segments = group_path.split("/")
                for depth in range(1, min(len(segments), MAX_LIBRARY_PATH_DEPTH) + 1):
                    discovered_paths.add("/".join(segments[:depth]))

        exists = library_root.is_dir() or bool(discovered_paths)
        if not exists:
            return LibraryGroupsSnapshot(
                managed_root=managed_root,
                exists=False,
                trash_root=trash_root,
                total_resource_count=total,
                groups=[],
            )
        groups = self._build_group_tree(discovered_paths, membership)
        return LibraryGroupsSnapshot(
            managed_root=managed_root,
            exists=True,
            trash_root=trash_root,
            total_resource_count=total,
            groups=groups,
        )

    def _scan_disk_group_paths(
        self,
        root_dir: Path,
        relative: str,
        *,
        depth: int,
    ) -> list[str]:
        if depth >= MAX_LIBRARY_PATH_DEPTH:
            return []
        base = root_dir if not relative else root_dir.joinpath(*relative.split("/"))
        try:
            entries = sorted(
                (entry for entry in os.scandir(base) if entry.is_dir(follow_symlinks=False)),
                key=lambda entry: entry.name.casefold(),
            )
        except OSError:
            return []
        paths: list[str] = []
        for entry in entries:
            name = entry.name
            if name.startswith(".") or name.casefold() in _RESERVED_LIBRARY_SEGMENTS:
                continue
            group_path = f"{relative}/{name}" if relative else name
            paths.append(group_path)
            paths.extend(self._scan_disk_group_paths(root_dir, group_path, depth=depth + 1))
        return paths

    @staticmethod
    def _build_group_tree(
        discovered_paths: set[str],
        membership: dict[str, set[str]],
    ) -> list[dict[str, object]]:
        children_by_parent: dict[str, list[str]] = {}
        for group_path in discovered_paths:
            parent = group_path.rsplit("/", 1)[0] if "/" in group_path else ""
            children_by_parent.setdefault(parent, []).append(group_path)

        def build_level(parent: str) -> list[dict[str, object]]:
            items = sorted(children_by_parent.get(parent, []), key=str.casefold)
            nodes: list[dict[str, object]] = []
            for group_path in items:
                name = group_path.rsplit("/", 1)[-1]
                nodes.append(
                    {
                        "path": group_path,
                        "name": name,
                        "workspace_path": f"{LIBRARY_DIRECTORY_NAME}/{group_path}",
                        "resource_count": len(membership.get(group_path, set())),
                        "children": build_level(group_path),
                    }
                )
            return nodes

        return build_level("")

    def _resource_managed_group_path(
        self,
        resource: ResourceRecord,
        *,
        inline_groups_root: Path | None,
    ) -> str | None:
        raw_root = str(getattr(resource, "collection_root", None) or "").strip()
        raw_cpath = str(getattr(resource, "collection_path", None) or "").strip().replace("\\", "/").strip("/")
        if raw_root and inline_groups_root is not None:
            resolved_root = Path(raw_root).expanduser().resolve(strict=False)
            try:
                rel = resolved_root.relative_to(inline_groups_root)
                rel_posix = rel.as_posix().strip("/")
                if rel_posix and not rel_posix.startswith("."):
                    return rel_posix
            except ValueError:
                pass
        if raw_cpath and raw_root:
            folder = posixpath.dirname(raw_cpath).strip("/")
            if folder and not folder.startswith(".") and not folder.startswith(f"{LIBRARY_TRASH_DIRECTORY_NAME}"):
                return folder
        return None

    def _resource_membership(
        self,
        workspace_id: str,
        *,
        inline_groups_root: Path | None = None,
    ) -> dict[str, set[str]]:
        """group path -> ids of library resources in it (incl. nested)."""

        if inline_groups_root is None:
            inline_groups_root = self._inline_groups_root(workspace_id)
        membership: dict[str, set[str]] = {}
        prefix = f"{LIBRARY_DIRECTORY_NAME}/"
        for resource in self._repository.list_resources(workspace_id):
            group_candidates: set[str] = set()
            for relative in getattr(resource, "library_paths", []) or []:
                text = str(relative or "").strip().replace("\\", "/").strip("/")
                if not text.startswith(prefix):
                    continue
                inner = text[len(prefix) :]
                if inner.startswith(f"{LIBRARY_TRASH_DIRECTORY_NAME}/"):
                    continue
                folder = posixpath.dirname(inner)
                if folder:
                    group_candidates.add(folder)
            managed = self._resource_managed_group_path(resource, inline_groups_root=inline_groups_root)
            if managed:
                group_candidates.add(managed)
            if not group_candidates:
                continue
            membership.setdefault("", set()).add(resource.id)
            for folder in group_candidates:
                segments = folder.split("/")
                for depth in range(1, min(len(segments), MAX_LIBRARY_PATH_DEPTH) + 1):
                    membership.setdefault("/".join(segments[:depth]), set()).add(resource.id)
        return membership

    def create_group(self, workspace_id: str, path: str) -> dict[str, object]:
        group_path = normalize_group_path(path)
        authority = self._authority(workspace_id)
        self._require_writable_workspace(authority)
        library_root = self.library_root(workspace_id, create=True)
        target = library_root.joinpath(*group_path.split("/"))
        self._validate_group_target(authority, target, group_path)
        if target.exists() and not target.is_dir():
            raise LibraryError(
                "group_already_exists",
                status_code=409,
                params={"path": group_path},
            )
        existed = target.is_dir()
        if not existed:
            self._authorize(
                workspace_id,
                library_root,
                OperationType.MKDIR,
                target,
                details={"group": group_path},
            )
            try:
                target.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise LibraryError(
                    "group_mutation_failed",
                    status_code=500,
                    params={"path": group_path},
                ) from exc
        return {
            "workspace_id": workspace_id,
            "created": not existed,
            "managed_root": LIBRARY_DIRECTORY_NAME,
            "group": {
                "path": group_path,
                "name": group_path.rsplit("/", 1)[-1],
                "workspace_path": f"{LIBRARY_DIRECTORY_NAME}/{group_path}",
                "resource_count": len(self._resource_membership(workspace_id).get(group_path, set())),
            },
        }
