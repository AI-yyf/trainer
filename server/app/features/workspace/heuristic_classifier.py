"""Public heuristic workspace classification entry point."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Mapping

from ...core.models import FirstLookSummary
from .heuristic_localization import _localize_heuristic_summary
from .subject_scan import normalize_subject_family
from .workspace_scan import (
    _first_look_from_scan,
    _is_remote_workspace_identity,
    _scan_directory,
    _scan_workspace_snapshot,
)

# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------


def classify_heuristic(
    folder_path: str,
    *,
    response_language: str | None = None,
    workspace_file_snapshot: Mapping[str, Any] | None = None,
    remote_name: str | None = None,
    subject_family: str | None = None,
) -> FirstLookSummary:
    """Classify a folder using heuristic rules only (no LLM).

    This is the fallback when no LLM provider is configured.
    Remote SSH roots are classified from the host snapshot instead of treating
    a missing local path as an empty new project.
    """
    snapshot = workspace_file_snapshot if isinstance(workspace_file_snapshot, Mapping) else None
    raw = str(folder_path or "").strip()
    if raw.lower().startswith("study://"):
        resolved_family = normalize_subject_family(subject_family, default="general_study")
        return _localize_heuristic_summary(
            FirstLookSummary(
                folder_role="learning_materials",
                project_type_guess="documentation",
                subject_family=resolved_family,
                confidence=0.95,
                why_this_guess=f"Folderless study project ({raw}) classified by subject family without requiring a repository directory.",
                recommended_next_step="Import notes or start coaching directly in this study project.",
                unknowns=[],
                classification_method="heuristic",
            ),
            response_language,
        )
    remote = _is_remote_workspace_identity(
        folder_path, remote_name=remote_name, snapshot=snapshot
    )
    local_dir = False
    if raw and "://" not in raw and not remote:
        # Remote workspace roots are never sidecar-local — not even when a
        # drive-relative reinterpretation (Windows: "/mnt/x" -> "D:/mnt/x")
        # happens to exist. The host snapshot is the only classification truth.
        path = Path(raw).expanduser()
        try:
            local_dir = path.exists() and path.is_dir()
        except OSError:
            local_dir = False
        if local_dir:
            return _first_look_from_scan(
                _scan_directory(path),
                response_language=response_language,
            )
    if snapshot and (snapshot.get("files") or snapshot.get("contents")):
        return _first_look_from_scan(
            _scan_workspace_snapshot(snapshot),
            response_language=response_language,
        )
    if remote:
        return _localize_heuristic_summary(
            FirstLookSummary(
                folder_role="mixed_uncertain",
                project_type_guess="unknown",
                confidence=0.4,
                why_this_guess=(
                    "Remote workspace is not a local directory on the Trainer sidecar; "
                    "a host file snapshot is required before guessing the project type."
                ),
                recommended_next_step=(
                    "Open a file in the remote repository so Trainer can snapshot and analyze it locally."
                ),
                unknowns=["Remote project files are not on the sidecar disk."],
                classification_method="heuristic",
            ),
            response_language,
        )
    if raw:
        try:
            path = Path(raw).expanduser()
            if path.exists() and not path.is_dir():
                return _localize_heuristic_summary(
                    FirstLookSummary(
                        folder_role="mixed_uncertain",
                        project_type_guess="unknown",
                        confidence=0.5,
                        why_this_guess=f"Path is not a directory: {folder_path}",
                        recommended_next_step="Provide a directory path.",
                        unknowns=["Provided path is a file, not a directory."],
                        classification_method="heuristic",
                    ),
                    response_language,
                )
        except OSError:
            pass
    return _localize_heuristic_summary(
        FirstLookSummary(
            folder_role="empty_new_project",
            project_type_guess="unknown",
            confidence=0.95,
            why_this_guess=f"Path does not exist: {folder_path}",
            recommended_next_step="Create the folder and scaffold a new project.",
            unknowns=[f"Path {folder_path} does not exist."],
            classification_method="heuristic",
        ),
        response_language,
    )
