"""Shared ``<TRAINER_HOME_DIR>/library-root.json`` binding for VS Code and standalone browser."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

LIBRARY_ROOT_REGISTRY_FILENAME = "library-root.json"
BindingStatus = Literal["bound_ok", "bound_unavailable", "unbound"]


@dataclass(frozen=True)
class LibraryRootBinding:
    status: BindingStatus
    library_root: Path | None
    registry_path: Path
    configured_root_raw: str = ""
    reason: str = ""


def resolve_trainer_home_dir() -> Path:
    """Resolve ``~/.trainer`` honoring ``TRAINER_HOME_DIR`` for isolated runs."""
    configured = os.getenv("TRAINER_HOME_DIR", "").strip() or os.getenv("TRAINER_FILE_STORE_ROOT", "").strip()
    if configured:
        return Path(configured).expanduser().resolve(strict=False)
    return (Path.home() / ".trainer").resolve(strict=False)


def resolve_browser_home_dir() -> Path:
    return resolve_trainer_home_dir() / "browser"


def resolve_browser_study_root() -> Path:
    return resolve_browser_home_dir() / "study"


def resolve_library_root_registry_path(home_dir: Path | None = None) -> Path:
    base = home_dir.expanduser().resolve(strict=False) if home_dir is not None else resolve_trainer_home_dir()
    return base / LIBRARY_ROOT_REGISTRY_FILENAME


def _is_writable_directory(candidate: Path) -> bool:
    if not candidate.is_dir():
        return False
    probe_name = f".trainer-write-probe-{os.getpid()}"
    probe = candidate / probe_name
    try:
        probe.write_text("", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return True
    except OSError:
        try:
            probe.unlink(missing_ok=True)
        except OSError:
            pass
        return False


def resolve_library_root_binding(home_dir: Path | None = None) -> LibraryRootBinding:
    """Inspect ``library-root.json`` without creating directories or fallback DBs."""
    registry_path = resolve_library_root_registry_path(home_dir)
    if not registry_path.exists():
        return LibraryRootBinding(status="unbound", library_root=None, registry_path=registry_path)
    try:
        raw = json.loads(registry_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return LibraryRootBinding(
            status="bound_unavailable",
            library_root=None,
            registry_path=registry_path,
            reason=f"library_root_registry_unreadable:{type(exc).__name__}",
        )
    if not isinstance(raw, dict):
        return LibraryRootBinding(
            status="bound_unavailable",
            library_root=None,
            registry_path=registry_path,
            reason="library_root_registry_invalid_json_type",
        )
    raw_root = str(raw.get("libraryRootPath") or "").strip()
    if not raw_root:
        return LibraryRootBinding(
            status="bound_unavailable",
            library_root=None,
            registry_path=registry_path,
            reason="library_root_path_empty",
        )
    candidate = Path(raw_root).expanduser()
    if not candidate.is_absolute():
        return LibraryRootBinding(
            status="bound_unavailable",
            library_root=None,
            registry_path=registry_path,
            configured_root_raw=raw_root,
            reason="library_root_path_not_absolute",
        )
    try:
        resolved = candidate.resolve(strict=False)
    except OSError:
        return LibraryRootBinding(
            status="bound_unavailable",
            library_root=None,
            registry_path=registry_path,
            configured_root_raw=raw_root,
            reason="library_root_unresolvable",
        )
    if not resolved.exists() or not _is_writable_directory(resolved):
        return LibraryRootBinding(
            status="bound_unavailable",
            library_root=None,
            registry_path=registry_path,
            configured_root_raw=str(resolved),
            reason="library_root_missing_or_unwritable",
        )
    return LibraryRootBinding(
        status="bound_ok",
        library_root=resolved,
        registry_path=registry_path,
        configured_root_raw=str(resolved),
    )


def write_library_root_binding(
    root_path: Path,
    *,
    updated_by: str = "standalone",
    home_dir: Path | None = None,
) -> Path:
    """Atomically write ``library-root.json`` with ``0o600`` permissions."""
    resolved_root = root_path.expanduser().resolve(strict=False)
    registry_path = resolve_library_root_registry_path(home_dir)
    registry_path.parent.mkdir(parents=True, exist_ok=True)
    if os.name != "nt":
        try:
            os.chmod(registry_path.parent, 0o700)
        except OSError:
            pass
    payload = {
        "schemaVersion": 1,
        "libraryRootPath": str(resolved_root),
        "updatedAt": datetime.now(UTC).isoformat(),
        "updatedBy": updated_by,
    }
    fd, temp_name = tempfile.mkstemp(dir=registry_path.parent, prefix=".library-root-", suffix=".tmp")
    temp_path = Path(temp_name)
    try:
        if os.name != "nt":
            try:
                os.chmod(temp_path, 0o600)
            except OSError:
                pass
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
        os.replace(temp_path, registry_path)
    finally:
        temp_path.unlink(missing_ok=True)
    return registry_path
