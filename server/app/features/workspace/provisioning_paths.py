"""Study-URI / path canonicalization and provisioning error types."""
from __future__ import annotations

import contextlib
import os
import re
from os.path import normcase, normpath
from pathlib import Path, PureWindowsPath
from typing import Any
from uuid import uuid4

from .remote_identity import canonical_remote_project_uri

STUDY_URI_SCHEME = "study://"
_STUDY_SLUG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._/-]*$")
_WINDOWS_DRIVE_PATH_PATTERN = re.compile(r"^[A-Za-z]:[\\/]")


def is_virtual_study_project_path(value: Any) -> bool:
    """Return True when ``value`` names a folderless study project URI (study://<slug>)."""
    return str(value or "").strip().lower().startswith(STUDY_URI_SCHEME)


def canonical_study_project_uri(value: str) -> str:
    """Validate and canonicalize a folderless ``study://<slug>`` project URI."""
    raw = str(value or "").strip()
    if not raw.lower().startswith(STUDY_URI_SCHEME):
        raise ProjectProvisioningConflictError("A study:// URI is required for a folderless study project.")
    slug = raw[len(STUDY_URI_SCHEME) :].strip().strip("/").lower()
    if not slug or ".." in slug or "\\" in slug or not _STUDY_SLUG_PATTERN.match(slug):
        raise ProjectProvisioningConflictError("The study:// project identifier is invalid.")
    return f"{STUDY_URI_SCHEME}{slug}"


class ProjectProvisioningConflictError(ValueError):
    """The requested project cannot be associated with the selected Root/context."""


class ProjectProvisioningIntegrityError(RuntimeError):
    """Stored provisioning evidence no longer describes a usable project lane."""


def _canonical_path(value: str, label: str) -> str:
    normalized = str(value or "").strip()
    if not normalized:
        raise ProjectProvisioningConflictError(f"A {label} path is required for provisioning.")
    try:
        return str(Path(normalized).expanduser().resolve(strict=False))
    except (OSError, RuntimeError) as exc:
        raise ProjectProvisioningConflictError(f"The {label} path cannot be normalized.") from exc


def canonical_workspace_path_key(value: str) -> str:
    """Cross-platform canonical key for workspace/root/project path comparison.

    Normalizes:
    - ``study://`` and ``vscode-remote://`` URIs via their canonicalizers
    - Windows drive paths (``C:/Foo/`` == ``c:\\foo``) identically on every OS
    - POSIX symlinked paths (e.g. macOS ``/var`` vs ``/private/var``) via ``resolve(strict=False)``
    """
    raw = str(value or "").strip()
    if not raw:
        return ""
    if is_virtual_study_project_path(raw):
        return canonical_study_project_uri(raw)
    if raw.startswith("vscode-remote://"):
        return canonical_remote_project_uri(raw)
    if _WINDOWS_DRIVE_PATH_PATTERN.match(raw):
        if os.name == "nt":
            with contextlib.suppress(OSError, RuntimeError):
                return str(PureWindowsPath(str(Path(raw).resolve(strict=False)))).casefold()
        return str(PureWindowsPath(raw.replace("/", "\\"))).casefold()
    if raw.startswith("/") or raw.startswith("~"):
        try:
            return normcase(str(Path(raw).expanduser().resolve(strict=False)))
        except (OSError, RuntimeError):
            return normcase(normpath(raw))
    return normcase(normpath(raw))


def workspace_paths_equal(left: str | None, right: str | None) -> bool:
    """Compare two workspace/root/project paths across symlink & drive-case variants."""
    if not left and not right:
        return True
    if not left or not right:
        return False
    return canonical_workspace_path_key(left) == canonical_workspace_path_key(right)


def workspace_path_is_within(child: str, root: str) -> bool:
    """Return True iff ``child`` sits inside (or equals) ``root`` across symlinks & Windows case."""
    raw_child = str(child or "").strip()
    raw_root = str(root or "").strip()
    if not raw_child or not raw_root:
        return False
    child_is_win = bool(_WINDOWS_DRIVE_PATH_PATTERN.match(raw_child))
    root_is_win = bool(_WINDOWS_DRIVE_PATH_PATTERN.match(raw_root))
    if child_is_win or root_is_win:
        if not (child_is_win and root_is_win):
            return False
        child_win = PureWindowsPath(canonical_workspace_path_key(raw_child))
        root_win = PureWindowsPath(canonical_workspace_path_key(raw_root))
        try:
            child_win.relative_to(root_win)
            return True
        except ValueError:
            return False
    try:
        resolved_child = Path(raw_child).expanduser().resolve(strict=False)
        resolved_root = Path(raw_root).expanduser().resolve(strict=False)
        resolved_child.relative_to(resolved_root)
        return True
    except (OSError, RuntimeError, ValueError):
        return False


def _path_key(value: str) -> str:
    return canonical_workspace_path_key(value)


def _paths_equal(left: str, right: str) -> bool:
    return workspace_paths_equal(left, right)


def _require_directory(path_value: str, label: str) -> None:
    try:
        is_directory = Path(path_value).is_dir()
    except OSError as exc:
        raise ProjectProvisioningConflictError(f"The {label} path cannot be inspected.") from exc
    if not is_directory:
        raise ProjectProvisioningConflictError(f"The {label} path must be an existing directory.")


def _assert_distinct_root_and_project(root_path: str, project_path: str) -> None:
    """Keep Trainer's state container separate from the selected code project."""
    if _paths_equal(root_path, project_path):
        raise ProjectProvisioningConflictError(
            "The Trainer workspace root and selected project must be different directories."
        )


def _new_id(prefix: str) -> str:
    return f"{prefix}-{uuid4().hex}"
