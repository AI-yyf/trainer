"""Workspace config, agent policy, .trainerignore and mounted-source loading."""
from __future__ import annotations

import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .authority_models import PermissionLevel


class WorkspaceConfigMixin:
    """Workspace config, agent policy, .trainerignore and mounted-source loading."""
    if TYPE_CHECKING:
        def _is_within_root(self, path: Path) -> bool: ...
        def _normalize_path(self, path: str | Path) -> Path: ...
        _permission_defaults: dict[PermissionLevel, bool]
        _root: Path | None
        @property
        def has_active_workspace_root(self) -> bool: ...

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
