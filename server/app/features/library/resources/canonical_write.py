"""Writing canonical markdown, originals and assets to disk."""
from __future__ import annotations

from pathlib import Path

from .canonical import CanonicalDocument
from .canonical_layout import (
    CanonicalArtifact,
    _safe_asset_name,
    _safe_original_name,
    _safe_segment,
    _write_bytes_atomic,
    assets_dir_for,
    markdown_path_for,
    original_dir_for,
    workspace_relative,
)


def write_canonical_artifact(
    workspace_root: Path,
    document: CanonicalDocument,
    *,
    original_bytes: bytes | None = None,
    original_filename: str = "",
) -> CanonicalArtifact:
    """Persist the canonical Markdown document, its assets, and PDF originals.

    Non-PDF documents are stored Markdown-only and any legacy ``originals/``
    directory is removed after a successful write. PDF documents preserve their
    original ``.pdf`` bytes under ``originals/<resource_id>/<name>.pdf`` so the
    VS Code PDF Study Reader can render crisp pages directly.
    """

    resource_id = _safe_segment(document.resource_id)
    markdown_path = markdown_path_for(workspace_root, resource_id)
    markdown_path.parent.mkdir(parents=True, exist_ok=True)

    assets_dir = assets_dir_for(workspace_root, resource_id)
    if document.assets:
        assets_dir.mkdir(parents=True, exist_ok=True)
        for asset in document.assets:
            target = assets_dir / _safe_asset_name(asset.filename)
            _write_bytes_atomic(target, asset.data)

    _write_bytes_atomic(markdown_path, document.render().encode("utf-8"))

    if not document.assets and assets_dir.is_dir():
        # A previous parse may have produced assets that the new parse does not
        # reference; leaving them would make stale images reachable by URL.
        # The new Markdown is already on disk, so nothing can point at them.
        for child in assets_dir.iterdir():
            if child.is_file():
                child.unlink(missing_ok=True)

    original_dir = original_dir_for(workspace_root, resource_id)
    if (
        document.source_type == "pdf"
        and isinstance(original_bytes, (bytes, bytearray))
        and len(original_bytes) > 0
    ):
        safe_name = _safe_original_name(original_filename or f"{resource_id}.pdf")
        if not safe_name.lower().endswith(".pdf"):
            safe_name = f"{Path(safe_name).stem or 'document'}.pdf"
        original_dir.mkdir(parents=True, exist_ok=True)
        original_path = original_dir / safe_name
        _write_bytes_atomic(original_path, bytes(original_bytes))
        for child in original_dir.iterdir():
            if child.is_file() and child != original_path:
                child.unlink(missing_ok=True)
        return CanonicalArtifact(
            markdown_path=markdown_path,
            markdown_relative=workspace_relative(workspace_root, markdown_path),
            original_path=original_path,
            original_relative=workspace_relative(workspace_root, original_path),
            assets_dir=assets_dir,
            created=True,
        )

    # md-only for non-PDF resources: remove any legacy original directory.
    if original_dir.is_dir():
        for child in original_dir.rglob("*"):
            if child.is_file():
                child.unlink(missing_ok=True)
        for child in sorted(original_dir.rglob("*"), reverse=True):
            if child.is_dir():
                child.rmdir()
        original_dir.rmdir()

    return CanonicalArtifact(
        markdown_path=markdown_path,
        markdown_relative=workspace_relative(workspace_root, markdown_path),
        original_path=None,
        original_relative=None,
        assets_dir=assets_dir,
        created=True,
    )

def is_pdf_original_path(value: str | None) -> bool:
    return str(value or "").strip().lower().endswith(".pdf")

def persist_pdf_original_copy(
    workspace_root: Path,
    resource_id: str,
    *,
    original_bytes: bytes,
    original_filename: str,
) -> tuple[Path, str]:
    """Write a preserved ``.pdf`` reading copy into ``originals/<id>/``."""
    safe_id = _safe_segment(resource_id)
    safe_name = _safe_original_name(original_filename or f"{safe_id}.pdf")
    if not safe_name.lower().endswith(".pdf"):
        safe_name = f"{Path(safe_name).stem or 'document'}.pdf"
    original_dir = original_dir_for(workspace_root, safe_id)
    original_dir.mkdir(parents=True, exist_ok=True)
    original_path = original_dir / safe_name
    _write_bytes_atomic(original_path, original_bytes)
    for child in original_dir.iterdir():
        if child.is_file() and child != original_path:
            child.unlink(missing_ok=True)
    return original_path, workspace_relative(workspace_root, original_path)
