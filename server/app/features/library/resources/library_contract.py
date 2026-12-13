"""Instance-state and method contract for the LibraryService mixin lanes.

The class is split across several mixin modules that call each other in both
directions, so no linear mixin chain can express the dependency. Every lane
therefore inherits this base, which declares the attributes ``__init__`` sets
and a stub for each method carrying its real signature.
"""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from ....core.models import ResourceRecord
from ....features.workspace.authority import OperationRecord, WorkspaceAuthority
from .library_downloads import SavedArtifact

if TYPE_CHECKING:
    from .library import LibraryDownload, LibraryGroupsSnapshot


class LibraryServiceState:
    """Attributes and method signatures every LibraryService mixin lane may rely on."""

    _inline_resource_root_resolver: Callable[[str], Path] | None
    _repository: Any
    _workspace_authority_resolver: Callable[[str], WorkspaceAuthority | None]

    def __init__(self, repository: Any, *, workspace_authority_resolver: Callable[[str], WorkspaceAuthority | None], inline_resource_root_resolver: Callable[[str], Path] | None=None) -> None:
        ...

    def _inline_groups_root(self, workspace_id: str) -> Path | None:
        ...

    @staticmethod
    def _prune_empty_parents(directory: Path, stop_at: Path) -> None:
        ...

    @staticmethod
    def _merge_move_tree(src: Path, dst: Path) -> None:
        ...

    def _authority(self, workspace_id: str) -> WorkspaceAuthority:
        ...

    @staticmethod
    def _require_writable_workspace(authority: WorkspaceAuthority) -> None:
        ...

    def workspace_root(self, workspace_id: str) -> Path:
        ...

    def resolve_workspace_path(self, workspace_id: str, relative_path: str) -> Path | None:
        ...

    def library_root(self, workspace_id: str, *, create: bool=False) -> Path:
        ...

    def _carrier_authority(self, workspace_id: str, library_root: Path) -> WorkspaceAuthority:
        ...

    def _authorize(self, workspace_id: str, library_root: Path, operation: str, path: Path, *, details: dict[str, object] | None=None) -> OperationRecord:
        ...

    def resolve_target_dir(self, workspace_id: str, target_dir: str | None, *, create: bool) -> tuple[Path, str]:
        ...

    def _ensure_library_root(self, library_root: Path) -> None:
        ...

    @staticmethod
    def _safe_note_filename(filename: str) -> str:
        ...

    def save_markdown_note(self, workspace_id: str, *, filename: str, markdown_content: str, folder: str | None=None) -> tuple[LibraryDownload, Path]:
        ...

    def save_download(self, workspace_id: str, *, kind: str, url: str, title: str, target_dir: str | None, network_enabled: bool, content_base64: str | None=None, existing_resource: ResourceRecord | None=None) -> LibraryDownload:
        ...

    def _write_artifact(self, workspace_id: str, library_root: Path, directory: Path, *, kind: str, url: str, title: str, network_enabled: bool, content_base64: str | None, existing_resource: ResourceRecord | None) -> SavedArtifact:
        ...

    @staticmethod
    def _pdf_artifact_title(title: str, url: str) -> str:
        ...

    @staticmethod
    def _relative_to_workspace(path: Path, workspace_root: Path) -> str:
        ...

    def remember_download(self, workspace_id: str, resource: ResourceRecord | None, download: LibraryDownload | None) -> ResourceRecord | None:
        ...

    def list_groups(self, workspace_id: str) -> LibraryGroupsSnapshot:
        ...

    def _scan_disk_group_paths(self, root_dir: Path, relative: str, *, depth: int) -> list[str]:
        ...

    @staticmethod
    def _build_group_tree(discovered_paths: set[str], membership: dict[str, set[str]]) -> list[dict[str, object]]:
        ...

    def _resource_managed_group_path(self, resource: ResourceRecord, *, inline_groups_root: Path | None) -> str | None:
        ...

    def _resource_membership(self, workspace_id: str, *, inline_groups_root: Path | None=None) -> dict[str, set[str]]:
        ...

    def create_group(self, workspace_id: str, path: str) -> dict[str, object]:
        ...

    def rename_group(self, workspace_id: str, from_path: str, to_path: str) -> dict[str, object]:
        ...

    def trash_group(self, workspace_id: str, path: str) -> dict[str, object]:
        ...

    def _validate_group_target(self, authority: WorkspaceAuthority, target: Path, group_path: str) -> None:
        ...

    @staticmethod
    def _is_within(path: Path, root: Path) -> bool:
        ...

    def _resources_under(self, workspace_id: str, group_path: str, *, inline_groups_root: Path | None=None) -> list[ResourceRecord]:
        ...

    def _rewrite_moved_resource_paths(self, workspace_id: str, from_group: str, to_group: str, resources: list[ResourceRecord], *, library_root: Path, inline_groups_root: Path | None=None, trashed: bool=False) -> None:
        ...
