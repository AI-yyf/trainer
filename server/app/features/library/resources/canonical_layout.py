"""Canonical directory layout: roots, per-resource paths and the safe-segment name guards."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

CANONICAL_DIRNAME = ".trainer-resources"

LIBRARY_DIRNAME = "Trainer Library"

ORIGINALS_DIRNAME = "originals"

MARKDOWN_DIRNAME = "markdown"

ASSETS_DIRNAME = "assets"

MANAGED_CANONICAL_DIRNAME = "canonical-resources"

@dataclass(slots=True)
class CanonicalArtifact:
    """Resolved locations of one canonical artifact set."""

    markdown_path: Path
    markdown_relative: str
    original_path: Path | None
    original_relative: str | None
    assets_dir: Path
    created: bool

def library_root(workspace_root: Path) -> Path:
    return workspace_root / LIBRARY_DIRNAME

def canonical_root(workspace_root: Path) -> Path:
    return library_root(workspace_root) / CANONICAL_DIRNAME

def managed_workspace_root(data_root: Path, workspace_id: str) -> Path:
    """Trainer-owned root for canonical Markdown when no library root is bound.

    On a cold start the workspace folder is the learner's code project, so the
    canonical copy cannot go there. It lives under the sidecar data root, next to
    the inline uploads and the search index of the same workspace, and moves with
    them when a learning folder is bound later. The layout below this root is the
    same as below a bound library root, so a recorded relative path resolves as-is.
    """
    slug = "".join(ch if ch.isalnum() else "-" for ch in str(workspace_id or "").lower()).strip("-")
    return Path(data_root) / MANAGED_CANONICAL_DIRNAME / (slug or "workspace")

def markdown_path_for(workspace_root: Path, resource_id: str) -> Path:
    return canonical_root(workspace_root) / MARKDOWN_DIRNAME / f"{_safe_segment(resource_id)}.md"

def original_dir_for(workspace_root: Path, resource_id: str) -> Path:
    return canonical_root(workspace_root) / ORIGINALS_DIRNAME / _safe_segment(resource_id)

def assets_dir_for(workspace_root: Path, resource_id: str) -> Path:
    return canonical_root(workspace_root) / MARKDOWN_DIRNAME / ASSETS_DIRNAME / _safe_segment(resource_id)

def workspace_relative(workspace_root: Path, path: Path) -> str:
    try:
        return path.resolve(strict=False).relative_to(workspace_root.resolve(strict=False)).as_posix()
    except (OSError, ValueError):
        return path.as_posix()

def _write_bytes_atomic(path: Path, data: bytes) -> None:
    tmp = path.with_name(f".{path.name}.tmp")
    tmp.write_bytes(data)
    tmp.replace(path)

def _safe_segment(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "-", str(value or "")).strip(".-")
    return cleaned or "resource"

def _safe_asset_name(value: str) -> str:
    name = Path(str(value or "")).name
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip().lstrip(".")
    return name or "asset.bin"

def _safe_original_name(value: str) -> str:
    name = Path(str(value or "")).name
    name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()
    if not name or name in {".", ".."}:
        name = "source"
    if len(name) > 120:
        suffix = Path(name).suffix
        name = f"{Path(name).stem[: 120 - len(suffix)]}{suffix}"
    return name
