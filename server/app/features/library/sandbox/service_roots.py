"""Workspace/library root resolvers and the root validation guards."""
from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from . import operations as ops
from .service_contract import SandboxServiceState

if TYPE_CHECKING:
    from ....features.workspace.authority import WorkspaceAuthority



class SandboxRootsMixin(SandboxServiceState):
    """Root resolvers, validation and workspace-root suggestions."""

    def set_workspace_path_resolver(self, resolver: Any | None) -> None:
        self._workspace_path_resolver = resolver

    def set_workspace_sandbox_root_resolver(
        self,
        resolver: Callable[..., str | None] | None,
    ) -> None:
        self._workspace_sandbox_root_resolver = resolver

    def set_workspace_authority_resolver(
        self,
        resolver: Callable[[str], "WorkspaceAuthority | None"] | None,
    ) -> None:
        self._workspace_authority_resolver = resolver

    def set_library_root_resolver(
        self,
        resolver: Callable[[str], Path | None] | None,
    ) -> None:
        self._library_root_resolver = resolver

    @staticmethod
    def _safe_workspace_slug(workspace_id: str) -> str:
        return ops.safe_workspace_slug(workspace_id)

    @staticmethod
    def _trash_root_path(root: Path) -> Path:
        return ops.trash_root_path(root)

    def _resolved_library_root(self, workspace_id: str) -> Path | None:
        if self._library_root_resolver is None:
            return None
        resolved = self._library_root_resolver(workspace_id)
        if resolved is None:
            return None
        return Path(resolved).expanduser().resolve(strict=False)

    def _resolved_workspace_path(self, workspace_id: str) -> Path | None:
        if self._workspace_path_resolver is None:
            return None
        try:
            resolved = self._workspace_path_resolver(workspace_id)
        except TypeError:
            resolved = self._workspace_path_resolver(workspace_id=workspace_id)
        normalized = str(resolved or "").strip()
        if not normalized:
            return None
        candidate = Path(normalized).expanduser()
        if candidate.exists() and candidate.is_dir():
            return candidate.resolve()
        return None

    def _resolved_workspace_sandbox_root(self, workspace_id: str) -> Path | None:
        if self._workspace_sandbox_root_resolver is None:
            return None
        try:
            resolved = self._workspace_sandbox_root_resolver(workspace_id)
        except TypeError:
            resolved = self._workspace_sandbox_root_resolver(workspace_id=workspace_id)
        normalized = str(resolved or "").strip()
        if not normalized:
            return None
        try:
            return self.validate_workspace_sandbox_root(workspace_id, normalized)
        except ValueError:
            return None

    @staticmethod
    def _contains_path(root: Path, candidate: Path) -> bool:
        try:
            candidate.relative_to(root)
        except ValueError:
            return False
        return True

    def validate_workspace_sandbox_root(self, workspace_id: str, root_path: str | Path) -> Path:
        candidate = Path(root_path).expanduser().resolve(strict=False)
        if candidate.exists() and not candidate.is_dir():
            raise ValueError("Sandbox root must be a directory path.")
        if candidate == candidate.parent:
            raise ValueError("Sandbox root cannot be the filesystem root.")
        home_dir = Path.home().expanduser().resolve(strict=False)
        if self._contains_path(candidate, home_dir):
            raise ValueError("Sandbox root cannot be the home directory or contain it.")
        data_root = self.data_root.expanduser().resolve(strict=False)
        if self._contains_path(candidate, data_root):
            raise ValueError("Sandbox root cannot be the Trainer data directory or contain it.")
        if self._contains_path(data_root, candidate) and not (
            self._contains_path(self.sandboxes_root.expanduser().resolve(strict=False), candidate)
            or self._contains_path((data_root / "projects").resolve(strict=False), candidate)
        ):
            raise ValueError("Sandbox root cannot point into internal Trainer data storage.")
        active_workspace_root = self._resolved_workspace_path(workspace_id)
        if active_workspace_root is None:
            return candidate
        workspace = Path(active_workspace_root).expanduser().resolve(strict=False)
        if self._contains_path(candidate, workspace) or self._contains_path(workspace, candidate):
            raise ValueError(
                "Sandbox root cannot be the active VS Code workspace root, contain it, or live inside it."
            )
        return candidate

    def ensure_workspace_root(self, workspace_id: str) -> Path:
        root = self._resolved_workspace_sandbox_root(workspace_id) or (
            self.sandboxes_root / ops.safe_workspace_slug(workspace_id)
        )
        root = Path(root).expanduser().resolve(strict=False)
        ops.ensure_directory(root)
        ops.ensure_workspace_scaffold(root)
        return root

    def suggest_workspace_project_root(
        self,
        workspace_id: str,
        *,
        workspace_name: str | None = None,
        workspace_path: str | None = None,
    ) -> Path:
        base_root = self.data_root / "projects"
        ops.ensure_directory(base_root)
        label = (
            (Path(str(workspace_path or "").strip()).name if str(workspace_path or "").strip() else "")
            or str(workspace_name or "").strip()
            or workspace_id
        )
        safe_label = ops.safe_name(label)
        candidate = base_root / safe_label
        if not candidate.exists():
            return candidate
        suffix = 2
        while True:
            numbered = base_root / f"{safe_label}-{suffix}"
            if not numbered.exists():
                return numbered
            suffix += 1

    def ensure_operation_root(self, workspace_id: str) -> Path:
        return self.ensure_workspace_root(workspace_id)

    def _active_workspace_root_path(
        self,
        workspace_id: str,
        workspace_root_path: str | None = None,
    ) -> str:
        explicit = str(workspace_root_path or "").strip()
        if explicit:
            return explicit
        resolved = self._resolved_workspace_path(workspace_id)
        return str(resolved) if resolved is not None else ""
