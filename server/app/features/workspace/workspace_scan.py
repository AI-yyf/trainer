"""Directory-scanning helpers feeding the heuristic classifier."""
from __future__ import annotations

import os
import stat
from pathlib import Path
from time import perf_counter
from typing import Any, Mapping

from ...core.models import FirstLookSummary
from .heuristic_localization import _localize_heuristic_summary
from .path_signals import (
    BUILD_DIRS,
    DEPENDENCY_FILES,
    IGNORED_SCAN_DIRS,
    LEARNING_DIRS,
    MODEL_ARTIFACT_FILES,
)
from .role_and_type import (
    _classify_folder_role,
    _derive_entry_points,
    _derive_recommended_next_step,
    _derive_risk_zones,
    _derive_training_opportunities,
    _derive_unknowns,
    _guess_project_type,
)
from .subject_scan import detect_workspace_subject_family

# ---------------------------------------------------------------------------
# Directory-scanning helpers
# ---------------------------------------------------------------------------


def _scan_directory(
    folder_path: Path,
    *,
    max_depth: int = 3,
    scan_budget_ms: int = 250,
) -> dict[str, Any]:
    """Lightweight directory scan — counts files by extension, detects anchors."""
    extensions: dict[str, int] = {}
    file_count = 0
    dir_count = 0
    top_level_dirs: list[str] = []
    top_level_files: list[str] = []
    anchors: list[str] = []
    found_dependency_files: list[str] = []
    found_model_artifacts: list[str] = []
    max_files = 2000  # safety cap
    workspace_root = folder_path.resolve(strict=False)
    scan_started = perf_counter()
    scan_limited = False

    def _scan_budget_exhausted() -> bool:
        if scan_budget_ms < 0:
            return False
        return (perf_counter() - scan_started) * 1000.0 >= float(scan_budget_ms)

    def _is_reparse_point(path: Path) -> bool:
        """Return whether a path is a symlink, junction, or Windows reparse point."""
        try:
            if path.is_symlink():
                return True
            is_junction = getattr(path, "is_junction", None)
            if is_junction is not None and is_junction():
                return True
            attributes = getattr(path.lstat(), "st_file_attributes", 0)
            return bool(attributes & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))
        except OSError:
            return False

    def _resolves_within_workspace(path: Path) -> bool:
        try:
            path.resolve(strict=False).relative_to(workspace_root)
            return True
        except (OSError, RuntimeError, ValueError):
            return False

    def _walk(current: Path, depth: int) -> None:
        nonlocal file_count, dir_count, scan_limited
        if depth > max_depth or file_count >= max_files or _scan_budget_exhausted():
            if _scan_budget_exhausted():
                scan_limited = True
            return
        try:
            entries = sorted(os.listdir(current))
        except (PermissionError, OSError):
            return
        for entry_name in entries:
            if file_count >= max_files or _scan_budget_exhausted():
                if _scan_budget_exhausted():
                    scan_limited = True
                break
            entry_path = current / entry_name
            if entry_path.is_dir():
                entry_name_lower = entry_name.lower()
                if entry_name.startswith(".") or entry_name_lower in IGNORED_SCAN_DIRS:
                    continue
                if _is_reparse_point(entry_path) and not _resolves_within_workspace(entry_path):
                    continue
                dir_count += 1
                if depth == 0:
                    top_level_dirs.append(entry_name)
                if entry_name_lower in BUILD_DIRS or entry_name_lower in LEARNING_DIRS:
                    anchors.append(entry_name)
                _walk(entry_path, depth + 1)
            elif entry_path.is_file():
                file_count += 1
                suffix = entry_path.suffix.lower()
                extensions[suffix] = extensions.get(suffix, 0) + 1
                if depth == 0:
                    top_level_files.append(entry_name)
                if entry_name in DEPENDENCY_FILES:
                    found_dependency_files.append(entry_name)
                if entry_name in MODEL_ARTIFACT_FILES:
                    found_model_artifacts.append(entry_name)

    _walk(folder_path, 0)

    return {
        "file_count": file_count,
        "dir_count": dir_count,
        "extensions": extensions,
        "top_level_dirs": top_level_dirs,
        "top_level_files": top_level_files,
        "anchors": anchors,
        "dependency_files": found_dependency_files,
        "model_artifacts": found_model_artifacts,
        "scan_limited": scan_limited,
    }


def _scan_workspace_snapshot(snapshot: Mapping[str, Any] | None) -> dict[str, Any]:
    """Build the heuristic scan dict from a host workspace file snapshot.

    Remote SSH project roots are not local directories on the sidecar. The host
    snapshot is the only tree Trainer can classify without inventing emptiness.
    """
    files: list[dict[str, Any]] = []
    payload = dict(snapshot) if isinstance(snapshot, Mapping) else {}
    raw_files = payload.get("files")
    if isinstance(raw_files, list):
        for item in raw_files:
            if isinstance(item, dict) and str(item.get("path") or "").strip():
                files.append(item)
    contents = payload.get("contents")
    if isinstance(contents, Mapping):
        existing = {
            str(item.get("path") or "").replace("\\", "/").lstrip("./") for item in files
        }
        for key in contents:
            relative = str(key or "").replace("\\", "/").lstrip("./")
            if relative and relative not in existing:
                files.append({"path": relative})
    extensions: dict[str, int] = {}
    top_level_files: list[str] = []
    anchors: list[str] = []
    found_dependency_files: list[str] = []
    found_model_artifacts: list[str] = []
    dir_names: list[str] = []
    seen_dirs: set[str] = set()
    for item in files:
        relative = str(item.get("path") or "").replace("\\", "/").lstrip("./")
        if not relative:
            continue
        parts = [part for part in relative.split("/") if part]
        if not parts:
            continue
        name = parts[-1]
        if len(parts) == 1:
            top_level_files.append(name)
        else:
            top = parts[0]
            if top not in seen_dirs:
                seen_dirs.add(top)
                dir_names.append(top)
            if top.lower() in BUILD_DIRS or top.lower() in LEARNING_DIRS:
                anchors.append(top)
        suffix = Path(name).suffix.lower()
        if suffix:
            extensions[suffix] = extensions.get(suffix, 0) + 1
        if name in DEPENDENCY_FILES:
            found_dependency_files.append(name)
        if name in MODEL_ARTIFACT_FILES:
            found_model_artifacts.append(name)
    return {
        "file_count": len(files),
        "dir_count": len(dir_names),
        "extensions": extensions,
        "top_level_dirs": dir_names,
        "top_level_files": top_level_files,
        "anchors": list(dict.fromkeys(anchors)),
        "dependency_files": found_dependency_files,
        "model_artifacts": found_model_artifacts,
        "scan_limited": False,
    }


def _first_look_from_scan(
    scan: dict[str, Any],
    *,
    response_language: str | None = None,
) -> FirstLookSummary:
    folder_role, confidence, role_reason = _classify_folder_role(scan)
    project_type, type_reason = _guess_project_type(scan, folder_role)
    entry_points = _derive_entry_points(scan)
    risk_zones = _derive_risk_zones(scan, folder_role)
    training_opportunities = _derive_training_opportunities(scan, folder_role, project_type)
    unknowns = _derive_unknowns(scan, folder_role)
    recommended_next_step = _derive_recommended_next_step(folder_role, project_type, confidence)
    why_this_guess = f"{role_reason} {type_reason}".strip()
    return _localize_heuristic_summary(
        FirstLookSummary(
            folder_role=folder_role,
            project_type_guess=project_type,
            subject_family=detect_workspace_subject_family(scan),
            confidence=round(confidence, 2),
            why_this_guess=why_this_guess,
            entry_points=entry_points,
            directory_anchors=scan["anchors"][:6],
            core_modules_or_materials=[
                directory
                for directory in scan["top_level_dirs"][:8]
                if directory.lower() not in {".git", "node_modules", "__pycache__", ".venv", "venv"}
            ],
            risk_zones=risk_zones,
            training_opportunities=training_opportunities,
            unknowns=unknowns,
            recommended_next_step=recommended_next_step,
            classification_method="heuristic",
        ),
        response_language,
    )


def _is_remote_workspace_identity(
    folder_path: str,
    *,
    remote_name: str | None = None,
    snapshot: Mapping[str, Any] | None = None,
) -> bool:
    if str(remote_name or "").strip():
        return True
    if isinstance(snapshot, Mapping) and snapshot.get("is_remote") is True:
        return True
    return "://" in str(folder_path or "")
