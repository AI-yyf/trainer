"""Workspace policy files, ignore patterns, and the authority summary.

Owns the read-only policy surface of :class:`~app.workspace.authority.WorkspaceAuthority`:
``workspace.json`` parsing, ``AGENT_POLICY.md`` loading, ``.trainerignore``
matching, the typed summary handed to API consumers, and the temporary
permission-elevation window. ``WorkspaceAuthority`` inherits this mixin.
"""

from __future__ import annotations

import json
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import TYPE_CHECKING, Any, Iterator

from ..core.models import WorkspaceAuthoritySummary
from .authority_models import (
    OPERATION_PERMISSION_MAP,
    PERMISSION_LABELS,
    Checkpoint,
    OperationRecord,
    PermissionLevel,
)


class WorkspaceConfigAndSummaryMixin:
    """Policy-file parsing, ignore matching, summary, and elevation window."""

    if TYPE_CHECKING:
        # State and sibling-lane members owned by ``WorkspaceAuthority``.
        _root: Path | None
        _permission: PermissionLevel
        _remote_name: str
        _permission_defaults: dict[PermissionLevel, bool]
        _ledger: list[OperationRecord]
        _checkpoints: dict[str, Checkpoint]
        _elevation_lock: threading.RLock

        @property
        def active_workspace_root(self) -> str | None: ...
        @property
        def authority_mode(self) -> str: ...
        @property
        def has_active_workspace_root(self) -> bool: ...
        @property
        def is_remote_workspace(self) -> bool: ...
        @property
        def remote_name(self) -> str: ...
        @property
        def root_uri(self) -> str | None: ...
        @property
        def trash_root(self) -> str | None: ...
        @property
        def workspace_root_status(self) -> str: ...
        def _is_within_root(self, path: Path) -> bool: ...
        def _normalize_path(self, path: str | Path) -> Path: ...
        def set_permission_level(self, level: PermissionLevel) -> None: ...

    # ---------------------------------------------------------------------------
    # Utility
    # ---------------------------------------------------------------------------

    def get_allowed_operations(self) -> list[str]:
        """Return list of operation names allowed at current permission level."""
        if not self.has_active_workspace_root:
            return []
        allowed = []
        for op, level in OPERATION_PERMISSION_MAP.items():
            if int(self._permission) >= int(level):
                # op is already a string key from the dict
                allowed.append(op if isinstance(op, str) else str(op))
        return allowed

    def get_permission_label(self) -> str:
        """Get human-readable description of current permission level."""
        return PERMISSION_LABELS.get(self._permission, "unknown")

    def is_default_enabled(self, level: PermissionLevel) -> bool:
        """Check if a permission level is enabled by default."""
        return self._permission_defaults.get(level, False)

    def _derive_next_safe_action(self, allowed_operations: list[str]) -> str:
        """Return the next safe action in plain English for the current boundary."""
        if not self.has_active_workspace_root:
            return "Open or connect a workspace root first so I can read the boundary and choose a next step."

        def has_any(*operations: str) -> bool:
            return any(operation in allowed_operations for operation in operations)

        has_inspect_only = not has_any(
            "annotate",
            "mkdir",
            "move",
            "rename",
            "generate",
            "write",
            "modify",
            "delete",
            "restore",
        )
        if has_inspect_only or self._permission == PermissionLevel.INSPECT:
            return "Start by reading, searching, and previewing the key material, then pick the first verifiable task."

        has_annotate_only = has_any("annotate") and not has_any(
            "mkdir",
            "move",
            "rename",
            "generate",
            "write",
            "modify",
            "delete",
            "restore",
        )
        if has_annotate_only or self._permission == PermissionLevel.ANNOTATE:
            return "Write the judgment down as notes, a plan, or evidence first, then decide whether source code should move."

        if has_any("delete", "restore") or self._permission == PermissionLevel.DESTRUCTIVE:
            return "Move risky content into trash or a checkpoint first, then make the smallest change in this round."

        if has_any("write", "modify") or self._permission == PermissionLevel.APPLY:
            return "Start with the thinnest edit, then verify immediately that it actually holds."

        if has_any("generate") or self._permission == PermissionLevel.GENERATE:
            return "Generate the smallest useful card, summary, or script first, then check whether it matches the current task."

        if has_any("mkdir", "move", "rename") or self._permission == PermissionLevel.REORGANIZE:
            return "First reorganize the workspace shape, then place the current task into a clearer folder."

        return "Confirm the boundary first, then make the smallest verifiable move."

    def _normalize_mounted_source_entry(self, entry: Any) -> str:
        """Return a compact human-readable label for one mounted source entry."""
        if isinstance(entry, str):
            return entry.strip()
        if not isinstance(entry, dict):
            return ""

        def first_text(*keys: str) -> str:
            for key in keys:
                value = entry.get(key)
                if isinstance(value, str):
                    cleaned = value.strip()
                    if cleaned:
                        return cleaned
            return ""

        label = first_text("label", "name", "title", "id", "mount_id")
        target = first_text(
            "remoteUri",
            "remote_uri",
            "uri",
            "mountPoint",
            "mount_point",
            "localMountPoint",
            "local_mount_point",
            "path",
            "source",
        )
        if label and target:
            return f"{label} -> {target}"
        return label or target

    def _extract_mounted_sources(self, config: dict[str, Any] | None) -> list[str]:
        """Extract mounted source labels from workspace.json configuration."""
        if not config:
            return []

        raw_sources_candidates = []
        if config.get("mountedSources") is not None:
            raw_sources_candidates.append(config.get("mountedSources"))
        if config.get("mountPoints") is not None:
            raw_sources_candidates.append(config.get("mountPoints"))

        entries: list[Any] = []
        for raw_sources in raw_sources_candidates:
            if isinstance(raw_sources, list):
                entries.extend(raw_sources)
                continue
            if isinstance(raw_sources, dict):
                if any(
                    key in raw_sources
                    for key in (
                        "label",
                        "name",
                        "title",
                        "id",
                        "mount_id",
                        "remoteUri",
                        "remote_uri",
                        "mountPoint",
                        "mount_point",
                        "localMountPoint",
                        "local_mount_point",
                        "path",
                        "source",
                    )
                ):
                    entries.append(raw_sources)
                    continue
                nested = raw_sources.get("items") or raw_sources.get("entries") or raw_sources.get("sources")
                if isinstance(nested, list):
                    entries.extend(nested)
                else:
                    entries.extend(raw_sources.values())
                continue
            entries.append(raw_sources)

        seen: set[str] = set()
        mounted_sources: list[str] = []
        for entry in entries:
            label = self._normalize_mounted_source_entry(entry)
            normalized = label.strip()
            if not normalized:
                continue
            dedupe_key = normalized.lower()
            if dedupe_key in seen:
                continue
            seen.add(dedupe_key)
            mounted_sources.append(normalized)
        return mounted_sources

    def summary_model(self) -> WorkspaceAuthoritySummary:
        """Return a typed authority summary for API consumers."""
        allowed_operations = self.get_allowed_operations()
        root = self.active_workspace_root or ""
        root_available = self.has_active_workspace_root
        source = "workspace_authority_service"
        permission_label = self.get_permission_label()
        permission_detail = self.authority_mode
        root_detail_parts = [
            f"root_uri: {self.root_uri}" if self.root_uri and self.root_uri != root else "",
            f"source: {source}" if source else "",
            f"remote: {self._remote_name}" if self._remote_name else "",
            f"root_status: {self.workspace_root_status}" if not root_available else "",
        ]
        source_detail_parts = [
            "authority_source: workspace_authority_service",
            f"remote: {self._remote_name}" if self._remote_name else "",
            f"mode: {self.authority_mode}" if self.authority_mode else "",
        ]
        trash_root = self.trash_root or ""
        mounted_sources = self._extract_mounted_sources(self.load_workspace_config())
        summary_parts = [root, permission_label, source]
        if self._remote_name:
            summary_parts.append(f"remote: {self._remote_name}")
        return WorkspaceAuthoritySummary(
            has_workspace_root=root_available,
            active_workspace_root=root,
            root_uri=self.root_uri or "",
            root_detail=" | ".join(part for part in root_detail_parts if part),
            source=source,
            source_detail=" | ".join(part for part in source_detail_parts if part),
            authority_source="workspace_authority_service",
            remote_name=self.remote_name,
            is_remote_workspace=self.is_remote_workspace,
            permission_level=self._permission.name,
            permission_label=permission_label,
            permission_detail=permission_detail,
            authority_mode=self.authority_mode,
            authority_scope="project",
            resource_write_allowed=False,
            resource_write_evidence={
                "operation": "write",
                "scope": "project",
                "allowed": False,
                "reason": "Project source writes require an explicit host-side operation grant.",
            },
            allowed_operations=allowed_operations,
            allowed_operations_text=" / ".join(allowed_operations[:6]),
            mounted_sources=mounted_sources,
            ledger_entry_count=len(self._ledger),
            checkpoint_count=len(self._checkpoints),
            counts_text=f"{len(self._ledger)} / {len(self._checkpoints)}",
            trash_root=trash_root,
            trash_detail=f"trash: {trash_root}" if trash_root else "",
            next_safe_action=self._derive_next_safe_action(allowed_operations),
            summary_text=" | ".join(part for part in summary_parts if part),
        )

    def summary(self) -> dict[str, Any]:
        """Return authority summary for debugging/API."""
        return self.summary_model().model_dump(mode="json")

    # ---------------------------------------------------------------------------
    # Workspace Policy File Parsing — §7.8, §7.11
    # ---------------------------------------------------------------------------

    def load_workspace_config(self, path: str | Path | None = None) -> dict[str, Any]:
        """Load and parse workspace.json from the workspace root.

        Reads workspace.json for Trainer-specific configuration including:
        - trainerVersion: minimum Trainer version
        - agentPolicy: path to AGENT_POLICY.md (default: AGENT_POLICY.md)
        - permissionDefaults: override default permission levels
        - ignorePatterns: paths to exclude from agent operations
        - mountedSources / mountPoints: remote mount configurations

        Args:
            path: Path to workspace.json (defaults to <root>/workspace.json)

        Returns:
            Parsed workspace config dict, or empty dict if not found
        """
        if self._root is None or not self.has_active_workspace_root:
            return {}

        config_path = self._normalize_path(path or self._root / "workspace.json")
        if not self._is_within_root(config_path):
            return {}

        if not config_path.exists():
            return {}

        try:
            with open(config_path, encoding="utf-8") as f:
                raw = f.read()
            return dict(json.loads(raw)) if raw.strip() else {}
        except (json.JSONDecodeError, OSError):
            return {}

    def load_agent_policy(self, policy_path: str | Path | None = None) -> str:
        """Load AGENT_POLICY.md from the workspace root.

        Returns the raw markdown content of the agent policy file, which
        defines the agent's operational boundaries, coaching principles,
        and workspace-specific rules.

        Args:
            policy_path: Explicit path to policy file (defaults to <root>/AGENT_POLICY.md)

        Returns:
            Raw markdown content, or empty string if not found
        """
        if self._root is None or not self.has_active_workspace_root:
            return ""

        resolved_path = self._normalize_path(policy_path or self._root / "AGENT_POLICY.md")
        if not self._is_within_root(resolved_path):
            return ""

        if not resolved_path.exists():
            return ""

        try:
            with open(resolved_path, encoding="utf-8") as f:
                return f.read()
        except OSError:
            return ""

    def apply_workspace_config(self, config: dict[str, Any] | None = None) -> None:
        """Apply workspace.json configuration to this authority instance.

        Supports the following config keys:
        - permissionDefaults: dict mapping PermissionLevel names to enabled booleans
        - trainerVersion: minimum version string (checked for compatibility)

        Args:
            config: Workspace config dict (loads from root if not provided)
        """
        if config is None:
            config = self.load_workspace_config()

        if not config:
            return

        # Apply permission defaults override if present
        perm_defaults = config.get("permissionDefaults")
        if perm_defaults and isinstance(perm_defaults, dict):
            for level_name, enabled in perm_defaults.items():
                if not isinstance(level_name, str):
                    continue
                try:
                    level = PermissionLevel[level_name.upper()]
                    self._permission_defaults[level] = bool(enabled)
                except KeyError:
                    pass  # Skip unknown permission levels

    def load_trainerignore(self) -> list[str]:
        """Load .trainerignore patterns from workspace root.

        Returns a list of glob patterns (one per line) that should be
        excluded from agent operations, similar to .gitignore semantics.

        Returns:
            List of ignore patterns, or empty list if not found
        """
        if self._root is None or not self.has_active_workspace_root:
            return []

        ignore_file = self._normalize_path(self._root / ".trainerignore")
        if not self._is_within_root(ignore_file) or not ignore_file.exists() or not ignore_file.is_file():
            return []

        try:
            with open(ignore_file, encoding="utf-8") as f:
                patterns = [line.strip() for line in f if line.strip() and not line.startswith("#")]
            return patterns
        except OSError:
            return []

    def matches_ignore(self, path: str | Path) -> bool:
        """Check if a path matches any .trainerignore pattern.

        Args:
            path: Path to check against ignore patterns

        Returns:
            True if path should be ignored
        """
        import fnmatch

        patterns = self.load_trainerignore()
        if not patterns:
            return False

        path_str = str(Path(path).as_posix())
        for pattern in patterns:
            # Normalize: remove trailing slash for directory patterns
            normalized_pattern = pattern.rstrip("/")
            if fnmatch.fnmatch(path_str, normalized_pattern):
                return True
            # Directory pattern: "node_modules/" should match "node_modules/react/..."
            if pattern.endswith("/"):
                if path_str.startswith(normalized_pattern + "/"):
                    return True
            # Also check if pattern matches any parent directory
            if "/" in path_str:
                for parent in Path(path_str).parents:
                    parent_str = parent.as_posix()
                    if fnmatch.fnmatch(parent_str, normalized_pattern):
                        return True
                    if pattern.endswith("/") and parent_str.startswith(normalized_pattern + "/"):
                        return True
        return False

    @contextmanager
    def elevated_permission(self, minimum_level: PermissionLevel) -> Iterator[None]:
        """Temporarily elevate a local carrier authority to ``minimum_level``.

        The window is serialized per instance: see ``_elevation_lock``.
        """
        with self._elevation_lock:
            previous_level = self._permission
            elevated = int(previous_level) < int(minimum_level)
            if elevated:
                self.set_permission_level(minimum_level)
            try:
                yield
            finally:
                if elevated:
                    self.set_permission_level(previous_level)
