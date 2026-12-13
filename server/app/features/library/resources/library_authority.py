"""Workspace/library root resolution, carrier authority and writable-target validation."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Callable
from uuid import uuid4

from ....features.workspace.authority import (
    OPERATION_PERMISSION_MAP,
    OperationRecord,
    OperationType,
    WorkspaceAuthority,
    make_local_carrier_authority,
)
from .library_contract import LibraryServiceState
from .library_paths import (
    LIBRARY_DIRECTORY_NAME,
    LIBRARY_TRASH_DIRECTORY_NAME,
    LibraryError,
    normalize_library_relative_path,
)

logger = logging.getLogger(__name__)



class LibraryAuthorityMixin(LibraryServiceState):
    """Root resolution and operation authority for the library service."""

    def __init__(
        self,
        repository: Any,
        *,
        workspace_authority_resolver: Callable[[str], WorkspaceAuthority | None],
        inline_resource_root_resolver: Callable[[str], Path] | None = None,
    ) -> None:
        self._repository = repository
        self._workspace_authority_resolver = workspace_authority_resolver
        self._inline_resource_root_resolver = inline_resource_root_resolver
        self._carrier_authorities: dict[tuple[str, str], WorkspaceAuthority] = {}

    def _inline_groups_root(self, workspace_id: str) -> Path | None:
        """Managed inline resource ``groups/`` root when ResourceService is wired."""

        if self._inline_resource_root_resolver is None:
            return None
        try:
            inline_root = Path(self._inline_resource_root_resolver(workspace_id)).expanduser()
        except Exception as exc:
            logger.debug("Failed to resolve inline resource root for %s: %s", workspace_id, exc)
            return None
        return (inline_root / "groups").resolve(strict=False)

    @staticmethod
    def _prune_empty_parents(directory: Path, stop_at: Path) -> None:
        current = directory
        resolved_stop = stop_at.resolve(strict=False)
        while current.resolve(strict=False) != resolved_stop:
            try:
                if current.exists() and current.is_dir() and not any(current.iterdir()):
                    current.rmdir()
                else:
                    break
            except OSError:
                break
            if current.parent == current:
                break
            current = current.parent

    @staticmethod
    def _merge_move_tree(src: Path, dst: Path) -> None:
        """Move files from ``src`` into ``dst`` without overwriting existing files."""

        if not src.exists():
            return
        if not dst.exists():
            dst.parent.mkdir(parents=True, exist_ok=True)
            src.rename(dst)
            return
        if src.is_dir() and dst.is_dir():
            for child in list(src.iterdir()):
                target_child = dst / child.name
                if target_child.exists():
                    if child.is_dir() and target_child.is_dir():
                        LibraryAuthorityMixin._merge_move_tree(child, target_child)
                        continue
                    stem = target_child.stem
                    suffix = target_child.suffix
                    target_child = dst / f"{stem}-{uuid4().hex[:6]}{suffix}"
                child.rename(target_child)
            try:
                if not any(src.iterdir()):
                    src.rmdir()
            except OSError:
                pass

    def _authority(self, workspace_id: str) -> WorkspaceAuthority:
        try:
            authority = self._workspace_authority_resolver(workspace_id)
        except Exception:  # pragma: no cover - resolver is runtime-owned
            logger.warning(
                "Library authority resolution failed for workspace %s.",
                workspace_id,
                exc_info=True,
            )
            authority = None
        if authority is None or not authority.has_active_workspace_root:
            raise LibraryError("library_root_unavailable", status_code=409)
        return authority

    @staticmethod
    def _require_writable_workspace(authority: WorkspaceAuthority) -> None:
        """Host-attested trust gate: untrusted and remote workspaces fail closed."""

        if authority.destructive_mutation_block_reason():
            raise LibraryError("library_not_writable", status_code=403)

    def workspace_root(self, workspace_id: str) -> Path:
        authority = self._authority(workspace_id)
        root = Path(str(authority.active_workspace_root)).expanduser().resolve(strict=False)
        return root

    def resolve_workspace_path(self, workspace_id: str, relative_path: str) -> Path | None:
        """Resolve a recorded workspace-relative library path back to disk."""

        text = str(relative_path or "").strip().replace("\\", "/").strip("/")
        if not text:
            return None
        workspace_root = self.workspace_root(workspace_id)
        candidate = workspace_root.joinpath(*text.split("/"))
        return candidate if self._is_within(candidate, workspace_root) else None

    def library_root(self, workspace_id: str, *, create: bool = False) -> Path:
        """The library management root: ``<workspace root>/Trainer Library``."""

        root = self.workspace_root(workspace_id) / LIBRARY_DIRECTORY_NAME
        if create and not root.is_dir():
            try:
                root.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise LibraryError(
                    "group_mutation_failed",
                    status_code=500,
                    params={"path": LIBRARY_DIRECTORY_NAME},
                ) from exc
        return root

    def _carrier_authority(self, workspace_id: str, library_root: Path) -> WorkspaceAuthority:
        """The Trainer-owned library carrier authority (same rule as the sandbox).

        The library folder is Trainer's own managed area inside a trusted local
        workspace; ``SandboxService._operation_authority`` already establishes
        that a Trainer-owned carrier may raise its own level to the operation
        minimum instead of blocking library writes on project permissions.
        """

        key = (workspace_id, str(library_root))
        carrier = self._carrier_authorities.get(key)
        if carrier is None or str(carrier.active_workspace_root or "") != str(library_root):
            carrier = make_local_carrier_authority(
                library_root,
                trash_base=LIBRARY_TRASH_DIRECTORY_NAME,
            )
            self._carrier_authorities[key] = carrier
        return carrier

    def _authorize(
        self,
        workspace_id: str,
        library_root: Path,
        operation: str,
        path: Path,
        *,
        details: dict[str, object] | None = None,
    ) -> OperationRecord:
        """Run one library mutation through the six-level permission ladder."""

        required = OPERATION_PERMISSION_MAP.get(operation)
        if required is None:  # pragma: no cover - callers use known operations
            raise LibraryError("library_write_denied", status_code=403)
        carrier = self._carrier_authority(workspace_id, library_root)
        with carrier.elevated_permission(required):
            allowed = carrier.can_perform(operation, path)
            record = (
                carrier.log_operation(
                    operation,
                    str(path),
                    "allowed",
                    details=dict(details or {}),
                )
                if allowed
                else None
            )
        if not allowed or record is None:
            raise LibraryError("library_write_denied", status_code=403)
        return record

    def resolve_target_dir(
        self,
        workspace_id: str,
        target_dir: str | None,
        *,
        create: bool,
    ) -> tuple[Path, str]:
        """Resolve a workspace-relative download folder (defaults to the library root).

        Returns ``(absolute directory, workspace-relative POSIX path)``. The
        directory is validated through the workspace authority boundary before
        anything is created; when ``create`` is set the folder is created for
        real (``MKDIR`` on the permission ladder).
        """

        authority = self._authority(workspace_id)
        self._require_writable_workspace(authority)
        workspace_root = Path(str(authority.active_workspace_root)).expanduser().resolve(strict=False)
        raw = str(target_dir or "").strip()
        relative = (
            normalize_library_relative_path(raw) if raw else LIBRARY_DIRECTORY_NAME
        )
        candidate = workspace_root.joinpath(*relative.split("/"))
        try:
            normalized, is_within = authority.normalize_and_validate(candidate, allow_outside=True)
        except (OSError, RuntimeError, ValueError) as exc:
            raise LibraryError(
                "invalid_target_dir",
                status_code=422,
                params={"target_dir": relative},
            ) from exc
        if not is_within:
            raise LibraryError(
                "target_outside_workspace",
                status_code=422,
                params={"target_dir": relative},
            )
        if create:
            library_root = workspace_root / LIBRARY_DIRECTORY_NAME
            self._ensure_library_root(library_root)
            if not normalized.is_dir():
                self._authorize(
                    workspace_id,
                    library_root,
                    OperationType.MKDIR,
                    normalized,
                    details={"target_dir": relative},
                )
            try:
                normalized.mkdir(parents=True, exist_ok=True)
            except OSError as exc:
                raise LibraryError(
                    "group_mutation_failed",
                    status_code=500,
                    params={"path": relative},
                ) from exc
        return normalized, relative

    def _ensure_library_root(self, library_root: Path) -> None:
        if library_root.is_dir():
            return
        try:
            library_root.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise LibraryError(
                "group_mutation_failed",
                status_code=500,
                params={"path": LIBRARY_DIRECTORY_NAME},
            ) from exc
