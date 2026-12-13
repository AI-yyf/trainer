"""Study-URI / path canonicalization and provisioning error types."""
from __future__ import annotations

import re
from os.path import normcase, normpath
from pathlib import Path
from typing import Any
from uuid import uuid4

from .remote_identity import canonical_remote_project_uri

STUDY_URI_SCHEME = "study://"
_STUDY_SLUG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9._/-]*$")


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


def _path_key(value: str) -> str:
    if is_virtual_study_project_path(value):
        return canonical_study_project_uri(value)
    if value.startswith("vscode-remote://"):
        return canonical_remote_project_uri(value)
    return normcase(normpath(value))


def _paths_equal(left: str, right: str) -> bool:
    return _path_key(left) == _path_key(right)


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
