"""Writable-root resolution, canonical file lookup and managed-source cleanup."""
from __future__ import annotations

import logging
from pathlib import Path

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical_layout import managed_workspace_root, original_dir_for
from .canonical_metadata import has_readable_markdown
from .governance import local_source_path, safe_slug

logger = logging.getLogger(__name__)


def canonical_writable_root(
    data_root: Path,
    workspace_id: str,
    resolved_library_root: Path | None,
) -> Path:
    """Return bound ``<LibraryRoot>`` when present, otherwise Trainer's managed store root."""
    if resolved_library_root is not None:
        try:
            if resolved_library_root.exists() and resolved_library_root.is_dir():
                return resolved_library_root
        except OSError as exc:
            logger.debug("Library root probe failed for %s: %s", workspace_id, exc)
    return managed_workspace_root(data_root, workspace_id)

def _allowed_canonical_roots(
    data_root: Path,
    workspace_id: str,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> list[Path]:
    roots: list[Path] = []
    if library_root_path is not None:
        roots.append(library_root_path)
    managed_root = managed_workspace_root(data_root, workspace_id)
    if managed_root != library_root_path:
        roots.append(managed_root)
    if workspace_root_path is not None and workspace_root_path not in {library_root_path, managed_root}:
        roots.append(workspace_root_path)
    return roots


def _within_root(candidate: Path, base_root: Path) -> bool:
    try:
        candidate.resolve(strict=False).relative_to(base_root.resolve(strict=False))
        return True
    except (OSError, ValueError):
        return False


def _resolve_canonical_path(
    data_root: Path,
    workspace_id: str,
    raw_path: str | None,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> Path | None:
    cleaned = str(raw_path or "").strip()
    if not cleaned:
        return None
    roots = _allowed_canonical_roots(
        data_root,
        workspace_id,
        library_root_path=library_root_path,
        workspace_root_path=workspace_root_path,
    )
    path = Path(cleaned)
    if path.is_absolute():
        return path if any(_within_root(path, root) for root in roots) else None
    candidates = [root / path for root in roots if _within_root(root / path, root)]
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return candidates[0] if candidates else None


def is_path_within_roots(candidate: Path, roots: list[Path]) -> bool:
    """Return True when ``candidate`` resolves inside at least one root."""
    return any(_within_root(candidate, root) for root in roots)


def resolve_canonical_markdown_file(
    data_root: Path,
    workspace_id: str,
    canonical_markdown_path: str | None,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> Path | None:
    """Resolve canonical Markdown path confined to bound library, managed data root, or legacy workspace."""
    return _resolve_canonical_path(
        data_root,
        workspace_id,
        canonical_markdown_path,
        library_root_path=library_root_path,
        workspace_root_path=workspace_root_path,
    )


def resolve_canonical_original_file(
    data_root: Path,
    workspace_id: str,
    canonical_original_path: str | None,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> Path | None:
    """Resolve preserved canonical original path (e.g. `.pdf`) confined to managed roots."""
    return _resolve_canonical_path(
        data_root,
        workspace_id,
        canonical_original_path,
        library_root_path=library_root_path,
        workspace_root_path=workspace_root_path,
    )

def inline_resource_root(data_root: Path, workspace_id: str) -> Path:
    return data_root / "inline-resources" / (safe_slug(workspace_id) or "workspace")

def is_managed_inline_source(data_root: Path, workspace_id: str, source: str) -> bool:
    local_path = local_source_path(source)
    if local_path is None:
        return False
    root = inline_resource_root(data_root, workspace_id).resolve(strict=False)
    try:
        local_path.resolve(strict=False).relative_to(root)
        return True
    except ValueError:
        return False

def is_managed_sandbox_source(data_root: Path, workspace_id: str, source: str) -> bool:
    local_path = local_source_path(source)
    if local_path is None:
        return False
    sandbox_root = (data_root / "sandboxes" / (safe_slug(workspace_id) or "workspace")).resolve(strict=False)
    try:
        local_path.resolve(strict=False).relative_to(sandbox_root)
        return True
    except ValueError:
        return False

def remove_originals_behind_markdown(
    workspace_root: Path,
    resource: ApiResourceRecord,
) -> tuple[bool, str]:
    """Delete legacy originals only when a readable canonical Markdown exists."""
    markdown = str(resource.canonical_markdown_path or "").strip()
    markdown_path = Path(markdown) if markdown else None
    if markdown_path is not None and not markdown_path.is_absolute():
        markdown_path = workspace_root / markdown_path
    if not has_readable_markdown(markdown_path):
        return False, "The canonical Markdown is missing; the originals were kept."
    original_dir = original_dir_for(workspace_root, resource.id)
    if not original_dir.is_dir():
        return True, ""
    for path in original_dir.rglob("*"):
        if path.is_file():
            path.unlink(missing_ok=True)
    for path in sorted(original_dir.rglob("*"), reverse=True):
        if path.is_dir():
            path.rmdir()
    original_dir.rmdir()
    return True, ""

def discard_managed_inline_source(
    data_root: Path,
    workspace_id: str,
    resource: ApiResourceRecord,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> None:
    """Delete Trainer-owned inline upload only behind a readable canonical document."""
    local_path = local_source_path(resource.source)
    if local_path is None or not local_path.is_file():
        return
    if not is_managed_inline_source(data_root, workspace_id, resource.source):
        return
    markdown_file = resolve_canonical_markdown_file(
        data_root,
        workspace_id,
        resource.canonical_markdown_path,
        library_root_path=library_root_path,
        workspace_root_path=workspace_root_path,
    )
    if not has_readable_markdown(markdown_file):
        return
    if resource.kind == "pdf" or local_path.suffix.lower() == ".pdf":
        original_file = resolve_canonical_original_file(
            data_root,
            workspace_id,
            resource.canonical_original_path,
            library_root_path=library_root_path,
            workspace_root_path=workspace_root_path,
        )
        if not has_readable_markdown(original_file):
            return
    try:
        local_path.unlink(missing_ok=True)
    except OSError:
        logger.warning("Could not remove inline source %s", local_path, exc_info=True)
