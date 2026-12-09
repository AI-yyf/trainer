"""Trash-based deletion and checkpoint capability.

Soft-delete recovery buckets and the persisted checkpoint store belong together:
both are the "undo" lane of :class:`~app.workspace.authority.WorkspaceAuthority`
and both refuse to operate without an available root. ``WorkspaceAuthority``
inherits this mixin.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
from datetime import UTC, datetime
from hashlib import sha1
from pathlib import Path
from typing import TYPE_CHECKING, Any, Mapping
from uuid import uuid4

from .authority_models import (
    CHECKPOINT_STORE_FILENAME,
    CHECKPOINT_STORE_TYPE,
    CHECKPOINT_STORE_VERSION,
    Checkpoint,
    OperationRecord,
    OperationType,
    PermissionLevel,
)

logger = logging.getLogger(__name__)
_TRASH_ORIGINS_FILENAME = ".origins.json"
_MAX_TRASH_ORIGINS = 500


def create_trash_bucket(trash_root: Path) -> Path:
    """Create and return a timestamp-scoped recovery bucket inside ``trash_root``."""
    bucket = trash_root / f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}-{uuid4().hex[:8]}"
    bucket.mkdir(parents=True, exist_ok=True)
    return bucket


def _load_trash_origins(trash_root: Path) -> dict[str, str]:
    origins_path = trash_root / _TRASH_ORIGINS_FILENAME
    try:
        raw = origins_path.read_text(encoding="utf-8")
        parsed = json.loads(raw)
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(parsed, dict):
        return {}
    return {
        str(k): str(v)
        for k, v in parsed.items()
        if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip()
    }


def _write_trash_origins(trash_root: Path, origins: dict[str, str]) -> None:
    if len(origins) > _MAX_TRASH_ORIGINS:
        trimmed_keys = list(origins.keys())[-_MAX_TRASH_ORIGINS:]
        origins = {key: origins[key] for key in trimmed_keys}
    trash_root.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".origins.", suffix=".tmp", dir=str(trash_root))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(origins, handle, ensure_ascii=False, indent=2)
        os.replace(tmp_name, trash_root / _TRASH_ORIGINS_FILENAME)
    except OSError as exc:
        logger.debug("Failed to persist trash origin metadata in %s: %s", trash_root, exc)
        try:
            os.unlink(tmp_name)
        except OSError as cleanup_exc:
            logger.debug("Ignoring temp origin cleanup failure %s: %s", tmp_name, cleanup_exc)


def _record_trash_origin(trash_root: Path, relative_in_trash: str, original_relative: str) -> None:
    origins = _load_trash_origins(trash_root)
    origins.pop(relative_in_trash, None)
    origins[relative_in_trash] = original_relative
    _write_trash_origins(trash_root, origins)


def _pop_trash_origin(trash_root: Path, relative_in_trash: str) -> None:
    origins = _load_trash_origins(trash_root)
    if relative_in_trash in origins:
        origins.pop(relative_in_trash, None)
        _write_trash_origins(trash_root, origins)


class WorkspaceTrashAndCheckpointMixin:
    """Trash moves, checkpoint persistence, and checkpoint bookkeeping."""

    if TYPE_CHECKING:
        # State and sibling-lane methods owned by ``WorkspaceAuthority``.
        _root: Path | None
        _permission: PermissionLevel
        _trash_base: str
        _read_only_enforced: bool
        _checkpoints: dict[str, Checkpoint]
        _checkpoint_counter: int

        @property
        def has_active_workspace_root(self) -> bool: ...
        def check_permission(self, operation: str | OperationType, path: str | Path) -> bool: ...
        def log_operation(
            self,
            operation: str,
            path: str,
            result: str,
            actor: str = "agent",
            details: dict[str, Any] | None = None,
        ) -> OperationRecord: ...
        def normalize_and_validate(
            self, path: str | Path, allow_outside: bool = False
        ) -> tuple[Path, bool]: ...

    # ---------------------------------------------------------------------------
    # Checkpoint store persistence
    # ---------------------------------------------------------------------------

    def _checkpoint_store_path(self) -> Path | None:
        if self._root is None or not self.has_active_workspace_root:
            return None
        return self._root / ".trainer" / "checkpoints" / CHECKPOINT_STORE_FILENAME

    def _load_persisted_checkpoints(self) -> None:
        store_path = self._checkpoint_store_path()
        if store_path is None or not store_path.exists():
            self._checkpoints = {}
            self._checkpoint_counter = 0
            return

        try:
            payload = json.loads(store_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return

        if not isinstance(payload, dict):
            return
        if payload.get("store_type") != CHECKPOINT_STORE_TYPE:
            return
        if payload.get("store_version") != CHECKPOINT_STORE_VERSION:
            return

        stored_root = str(payload.get("root_path") or "").strip()
        if stored_root and self._root is not None and stored_root != str(self._root):
            return

        raw_checkpoints = payload.get("checkpoints", [])
        if not isinstance(raw_checkpoints, list):
            return

        restored_checkpoints: dict[str, Checkpoint] = {}
        for item in raw_checkpoints:
            if not isinstance(item, Mapping):
                continue
            checkpoint_id = str(item.get("checkpoint_id") or "").strip()
            if not checkpoint_id or checkpoint_id in restored_checkpoints:
                continue
            description = str(item.get("description") or "Workspace checkpoint").strip()
            created_at = str(item.get("created_at") or datetime.now(UTC).isoformat()).strip()
            metadata = item.get("metadata")
            restored_checkpoints[checkpoint_id] = Checkpoint(
                checkpoint_id=checkpoint_id,
                created_at=created_at,
                description=description or "Workspace checkpoint",
                root_path=str(self._root),
                metadata=dict(metadata) if isinstance(metadata, Mapping) else {},
            )

        configured_counter = payload.get("checkpoint_counter", 0)
        try:
            normalized_counter = max(0, int(configured_counter))
        except (TypeError, ValueError):
            normalized_counter = 0
        recovered_sequence = 0
        for checkpoint_id in restored_checkpoints:
            if checkpoint_id.startswith("cp-") and checkpoint_id[3:].isdigit():
                recovered_sequence = max(recovered_sequence, int(checkpoint_id[3:]))

        self._checkpoints = restored_checkpoints
        self._checkpoint_counter = max(
            normalized_counter,
            recovered_sequence,
            len(restored_checkpoints),
        )

    def _persist_checkpoints(self) -> None:
        if self._read_only_enforced:
            return
        store_path = self._checkpoint_store_path()
        if store_path is None:
            return

        payload = {
            "store_type": CHECKPOINT_STORE_TYPE,
            "store_version": CHECKPOINT_STORE_VERSION,
            "root_path": str(self._root),
            "checkpoint_counter": self._checkpoint_counter,
            "checkpoints": [
                {
                    "checkpoint_id": checkpoint.checkpoint_id,
                    "created_at": checkpoint.created_at,
                    "description": checkpoint.description,
                    "root_path": checkpoint.root_path,
                    "metadata": checkpoint.metadata,
                }
                for checkpoint in self.list_checkpoints()
            ],
        }

        store_path.parent.mkdir(parents=True, exist_ok=True)
        temp_path: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                dir=store_path.parent,
                delete=False,
            ) as handle:
                json.dump(payload, handle, ensure_ascii=True, indent=2)
                handle.flush()
                os.fsync(handle.fileno())
                temp_path = Path(handle.name)
            temp_path.replace(store_path)
        finally:
            if temp_path is not None and temp_path.exists():
                try:
                    temp_path.unlink()
                except OSError:
                    pass

    # ---------------------------------------------------------------------------
    # Trash Operations
    # ---------------------------------------------------------------------------

    def trash_path(self, path: str | Path) -> str:
        """Move a file or directory to trash instead of direct deletion.

        Args:
            path: Path to trash (must be within workspace root)

        Returns:
            New trash path

        Raises:
            PermissionError: If path not within root or permission denied
        """
        if self._root is None or not self.has_active_workspace_root:
            raise PermissionError("No active workspace root configured")

        normalized, is_within = self.normalize_and_validate(path)
        if not is_within:
            raise PermissionError(f"Cannot trash path outside workspace: {path}")

        if not self.check_permission(OperationType.DELETE, path):
            raise PermissionError(
                f"Delete permission denied for {path} (current level: {self._permission.name})"
            )

        # Create trash directory structure: root/<trash_base>/YYYYMMDDTHHMMSS-XXXXXXXX/
        trash_subdir = create_trash_bucket(self._root / self._trash_base)

        # Preserve the original relative path inside trash for better recovery/auditability.
        relative_target = normalized.relative_to(self._root)
        trashed_path = trash_subdir / relative_target
        if len(str(trashed_path)) >= 240:
            suffix = "".join(Path(relative_target.name).suffixes)
            stem = Path(relative_target.name).stem or normalized.stem or normalized.name or "trashed-entry"
            compact_stem = stem[:48].rstrip(" .-_") or "trashed-entry"
            compact_hash = sha1(relative_target.as_posix().encode("utf-8")).hexdigest()[:10]
            compact_name = f"{compact_stem}-{compact_hash}{suffix}"
            trashed_path = trash_subdir / compact_name
        trashed_path.parent.mkdir(parents=True, exist_ok=True)
        counter = 1
        while trashed_path.exists():
            stem = trashed_path.stem
            suffix = trashed_path.suffix
            trashed_path = trashed_path.with_name(f"{stem}_{counter}{suffix}")
            counter += 1

        # Move to trash
        normalized.rename(trashed_path)
        trash_root_dir = self._root / self._trash_base
        relative_in_trash = trashed_path.relative_to(trash_root_dir).as_posix()
        if relative_in_trash != f"{trash_subdir.name}/{relative_target.as_posix()}":
            _record_trash_origin(trash_root_dir, relative_in_trash, relative_target.as_posix())

        self.log_operation(
            OperationType.DELETE,
            str(path),
            "allowed",
            details={
                "trashed_path": str(trashed_path),
                "original_relative_path": relative_target.as_posix(),
            },
        )

        return str(trashed_path)

    def restore_from_trash(self, path: str | Path, restore_path: str | Path | None = None) -> str:
        """Restore a trashed file or directory back into the active workspace."""
        if self._root is None or not self.has_active_workspace_root:
            raise PermissionError("No active workspace root configured")

        normalized, is_within = self.normalize_and_validate(path)
        if not is_within:
            raise PermissionError(f"Cannot restore path outside workspace: {path}")

        trash_root = self._root / self._trash_base
        try:
            relative_to_trash = normalized.relative_to(trash_root)
        except ValueError:
            raise PermissionError(f"Cannot restore path outside workspace trash: {path}") from None

        if not self.check_permission(OperationType.RESTORE, path):
            raise PermissionError(
                f"Restore permission denied for {path} (current level: {self._permission.name})"
            )

        used_origin_key: str | None = None
        if restore_path is None or not str(restore_path).strip():
            trash_parts = relative_to_trash.parts
            if len(trash_parts) < 2:
                raise ValueError(f"Cannot infer restore destination from trashed path: {path}")
            rel_key = relative_to_trash.as_posix()
            recorded_origin = _load_trash_origins(trash_root).get(rel_key)
            if recorded_origin:
                restored_relative = Path(recorded_origin)
                used_origin_key = rel_key
            else:
                restored_relative = Path(*trash_parts[1:])
            resolved_root = self._root.resolve()
            destination = (resolved_root / restored_relative).resolve()
            if destination == resolved_root or not destination.is_relative_to(resolved_root):
                raise PermissionError(f"Cannot restore compacted path outside workspace: {restored_relative}")
            restored_relative = destination.relative_to(resolved_root)
        else:
            destination, _ = self.normalize_and_validate(restore_path)
            restored_relative = destination.relative_to(self._root)

        try:
            destination.relative_to(trash_root)
        except ValueError:
            pass
        else:
            raise ValueError("Restore destination cannot remain inside workspace trash")

        if destination.exists():
            raise FileExistsError(f"Restore destination already exists: {destination}")

        destination.parent.mkdir(parents=True, exist_ok=True)
        normalized.rename(destination)
        if used_origin_key is not None:
            _pop_trash_origin(trash_root, used_origin_key)

        self.log_operation(
            OperationType.RESTORE,
            str(path),
            "allowed",
            details={
                "restored_path": str(destination),
                "source_trashed_path": str(normalized),
                "original_relative_path": restored_relative.as_posix(),
            },
        )

        return str(destination)

    def create_trash_checkpoint(
        self,
        path: str | Path,
        description: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> Checkpoint:
        if self._root is None or not self.has_active_workspace_root:
            raise PermissionError("No active workspace root configured")
        normalized, is_within = self.normalize_and_validate(path)
        if not is_within:
            raise PermissionError(f"Cannot checkpoint path outside workspace: {path}")
        checkpoint = self.create_checkpoint(
            description or f"Checkpoint before trashing {normalized.name}",
            {
                **dict(metadata or {}),
                "path": str(normalized),
                "trash_root": self.trash_root,
            },
        )
        self.log_operation(
            "checkpoint",
            str(normalized),
            "allowed",
            details={"checkpoint_id": checkpoint.checkpoint_id},
        )
        return checkpoint

    @property
    def trash_root(self) -> str | None:
        """Return trash root directory path."""
        if self._root is None or not self.has_active_workspace_root:
            return None
        return str(self._root / self._trash_base)

    # ---------------------------------------------------------------------------
    # Checkpoint Management
    # ---------------------------------------------------------------------------

    def create_checkpoint(
        self,
        description: str,
        metadata: dict[str, Any] | None = None,
    ) -> Checkpoint:
        """Create a checkpoint for potential rollback.

        Args:
            description: Checkpoint description
            metadata: Additional metadata

        Returns:
            Created Checkpoint

        Raises:
            RuntimeError: If no workspace root is configured
        """
        if self._root is None or not self.has_active_workspace_root:
            raise RuntimeError("No active workspace root configured")

        self._checkpoint_counter += 1
        checkpoint = Checkpoint(
            checkpoint_id=f"cp-{self._checkpoint_counter:04d}",
            created_at=datetime.now(UTC).isoformat(),
            description=description,
            root_path=str(self._root),
            metadata=dict(metadata or {}),
        )
        self._checkpoints[checkpoint.checkpoint_id] = checkpoint
        self._persist_checkpoints()
        return checkpoint

    def get_checkpoint(self, checkpoint_id: str) -> Checkpoint | None:
        """Retrieve a checkpoint by ID."""
        return self._checkpoints.get(checkpoint_id)

    def delete_checkpoint(self, checkpoint_id: str) -> bool:
        """Delete a checkpoint.

        Returns:
            True if checkpoint was deleted, False if not found
        """
        if checkpoint_id in self._checkpoints:
            del self._checkpoints[checkpoint_id]
            self._persist_checkpoints()
            return True
        return False

    def list_checkpoints(self) -> list[Checkpoint]:
        """List all checkpoints, newest first."""
        return sorted(
            self._checkpoints.values(),
            key=lambda c: c.created_at,
            reverse=True,
        )
