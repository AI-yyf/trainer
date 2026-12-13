"""Workspace policy files, ignore patterns, and the authority summary.

Owns the read-only policy surface of :class:`~app.features.workspace.authority.WorkspaceAuthority`:
``workspace.json`` parsing, ``AGENT_POLICY.md`` loading, ``.trainerignore``
matching, the typed summary handed to API consumers, and the temporary
permission-elevation window. ``WorkspaceAuthority`` inherits this mixin.
"""
from __future__ import annotations

import threading
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any, Iterator

from ...core.models import WorkspaceAuthoritySummary
from .authority_config import WorkspaceConfigMixin
from .authority_models import (
    OPERATION_PERMISSION_MAP,
    PERMISSION_LABELS,
    Checkpoint,
    OperationRecord,
    PermissionLevel,
)


class WorkspaceConfigAndSummaryMixin(WorkspaceConfigMixin):
    """Policy-file parsing, ignore matching, summary, and elevation window."""
    if TYPE_CHECKING:
        _checkpoints: dict[str, Checkpoint]
        _elevation_lock: threading.RLock
        _ledger: list[OperationRecord]
        _permission: PermissionLevel
        _permission_defaults: dict[PermissionLevel, bool]
        _remote_name: str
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
        def set_permission_level(self, level: PermissionLevel) -> None: ...
        @property
        def trash_root(self) -> str | None: ...
        @property
        def workspace_root_status(self) -> str: ...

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
