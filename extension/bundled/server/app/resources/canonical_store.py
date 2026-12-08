"""On-disk store for canonical Markdown documents and preserved PDF reading copies.

Layout (relative to the Trainer Library root)::

    <Trainer Library>/.trainer-resources/markdown/<resource_id>.md
    <Trainer Library>/.trainer-resources/markdown/assets/<resource_id>/<asset filename>
    <Trainer Library>/.trainer-resources/originals/<resource_id>/<name>.pdf  (PDFs only)

Non-PDF sources remain Markdown-only; any legacy ``originals/`` directory for
non-PDF resources is removed after a successful Markdown write. PDF resources
preserve a managed `.pdf` reading copy alongside their indexed Markdown.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from typing import Any, Callable

from ..core.models import ResourceRecord as ApiResourceRecord
from .canonical import (
    CanonicalDocument,
    CanonicalParseError,
    build_canonical_document,
    build_canonical_from_text,
    canonicalizable,
    plain_text_preview,
    read_bounded_local_bytes,
)
from .capture import capture_url_from_tags
from .governance import local_source_path, safe_slug
from .ingest import IngestionResult, IngestionSummary, ResourceRegistry, chunk_resource_text
from .models import ResourceChunk, ResourceKind
from .version_check import effective_capture_tags

logger = logging.getLogger(__name__)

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


# --------------------------------------------------------------------------- #
# Canonical ingest, resolution, and Markdown-only migration pipeline
# --------------------------------------------------------------------------- #


def canonical_version_bytes(document: CanonicalDocument) -> bytes:
    """Stable content identity for a canonical Markdown body."""
    return document.body.replace(f"assets/{document.resource_id}/", "assets/").encode("utf-8")


def captured_pdf_source_url(resource: ApiResourceRecord) -> str:
    if resource.kind != "pdf":
        return ""
    return capture_url_from_tags(effective_capture_tags(resource))


def count_markdown_tables(body: str) -> int:
    """Count Markdown table blocks (header row + separator row)."""
    return len(re.findall(r"(?m)^\|[^\n]*\|\s*\n\|[\s:|-]+\|\s*$", body or ""))


def original_filename_for(resource: Any, source_path: Path) -> str:
    """Prefer the resource display name over its internal materialized filename."""
    suffix = source_path.suffix
    display = str(getattr(resource, "name", "") or "").strip()
    if not display:
        return source_path.name
    display_name = Path(display).name
    if Path(display_name).suffix.lower() == suffix.lower():
        return display_name
    return f"{Path(display_name).stem}{suffix}" if Path(display_name).suffix else f"{display_name}{suffix}"


def has_readable_markdown(markdown_path: Path | None) -> bool:
    """Return True only when a non-empty canonical Markdown file exists on disk."""
    if markdown_path is None:
        return False
    try:
        return markdown_path.is_file() and markdown_path.stat().st_size > 0
    except OSError:
        return False


def url_snapshot_filename(name: str) -> str:
    display_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", name.strip()).strip() or "capture"
    if not display_name.lower().endswith(".md"):
        display_name = f"{display_name}.md"
    return display_name[:120]


def last_anchor_before(anchors: list[Any], line: int) -> Any | None:
    match = None
    for anchor in anchors:
        if anchor.line <= line:
            match = anchor
        else:
            break
    return match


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


def resolve_canonical_markdown_file(
    data_root: Path,
    workspace_id: str,
    canonical_markdown_path: str | None,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> Path | None:
    """Resolve canonical Markdown path across bound library, managed data root, then legacy workspace."""
    markdown = str(canonical_markdown_path or "").strip()
    if not markdown:
        return None
    path = Path(markdown)
    if path.is_absolute():
        return path
    candidates: list[Path] = []
    if library_root_path is not None:
        candidates.append(library_root_path / path)
    managed_root = managed_workspace_root(data_root, workspace_id)
    if managed_root != library_root_path:
        candidates.append(managed_root / path)
    if workspace_root_path is not None and workspace_root_path not in {library_root_path, managed_root}:
        candidates.append(workspace_root_path / path)
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return candidates[0] if candidates else None


def resolve_canonical_original_file(
    data_root: Path,
    workspace_id: str,
    canonical_original_path: str | None,
    *,
    library_root_path: Path | None = None,
    workspace_root_path: Path | None = None,
) -> Path | None:
    """Resolve preserved canonical original path (e.g. `.pdf`) across managed roots."""
    original = str(canonical_original_path or "").strip()
    if not original:
        return None
    path = Path(original)
    if path.is_absolute():
        return path
    candidates: list[Path] = []
    if library_root_path is not None:
        candidates.append(library_root_path / path)
    managed_root = managed_workspace_root(data_root, workspace_id)
    if managed_root != library_root_path:
        candidates.append(managed_root / path)
    if workspace_root_path is not None and workspace_root_path not in {library_root_path, managed_root}:
        candidates.append(workspace_root_path / path)
    for candidate in candidates:
        try:
            if candidate.is_file():
                return candidate
        except OSError:
            continue
    return candidates[0] if candidates else None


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


def build_canonical_chunks(
    resource: ApiResourceRecord,
    document: CanonicalDocument,
    *,
    markdown_path: str,
) -> tuple[list[ResourceChunk], list[dict[str, Any]]]:
    chunk_size = 1200
    chunk_overlap = 120
    body = document.body
    chunks = chunk_resource_text(
        resource.id,
        body,
        chunk_size,
        chunk_overlap,
        kind=ResourceKind(resource.kind),
    )
    step = max(chunk_size - chunk_overlap, 1)
    page_anchors = [anchor for anchor in document.anchors if anchor.kind == "page"]
    slide_anchors = [anchor for anchor in document.anchors if anchor.kind == "slide"]
    heading_anchors = [anchor for anchor in document.anchors if anchor.kind == "heading"]
    paragraph_anchors: list[dict[str, Any]] = []
    normalized: list[ResourceChunk] = []
    for index, chunk in enumerate(chunks):
        start_offset = min(index * step, len(body))
        end_offset = min(start_offset + chunk_size, len(body))
        start_line = body.count("\n", 0, start_offset) + 1
        end_line = body.count("\n", 0, end_offset) + 1
        metadata: dict[str, Any] = {
            "kind": document.source_type,
            "line_start": start_line,
            "line_end": end_line,
        }
        if markdown_path:
            metadata["markdown_path"] = markdown_path
        page = last_anchor_before(page_anchors, start_line)
        slide = last_anchor_before(slide_anchors, start_line)
        heading = last_anchor_before(heading_anchors, start_line)
        if page is not None:
            metadata["page"] = page.index
            metadata["anchor_id"] = f"¶page{page.index}@{start_line}"
        elif slide is not None:
            metadata["slide"] = slide.index
            if slide.label:
                metadata["slide_title"] = slide.label
            metadata["anchor_id"] = f"¶slide{slide.index}@{start_line}"
        if heading is not None:
            metadata["heading"] = heading.label
            metadata.setdefault("anchor_id", f"¶h{heading.index}@{start_line}")
        paragraph_anchors.append(dict(metadata))
        normalized.append(
            replace(chunk, start_line=start_line, end_line=end_line, metadata=metadata)
        )
    return normalized, paragraph_anchors


def build_canonical_failure(
    registry: ResourceRegistry,
    resource: ApiResourceRecord,
    warnings: list[str],
) -> IngestionResult:
    return IngestionResult(
        record=registry.clone_resource(resource.id),
        chunks=[
            ResourceChunk.create(
                resource_id=resource.id,
                order=0,
                text="",
                metadata={"kind": resource.kind},
            )
        ],
        summary=IngestionSummary(
            text_preview=warnings[0] if warnings else "The source could not be parsed.",
            detected_kind=ResourceKind(resource.kind),
            extracted_characters=0,
            chunk_count=0,
        ),
        warnings=list(warnings),
        vision_payload=None,
        source_provenance={},
    )


def build_canonical_result(
    *,
    registry: ResourceRegistry,
    writable_root: Path | None,
    resource: ApiResourceRecord,
    document: CanonicalDocument,
    original_bytes: bytes,
    original_filename: str,
    extra_provenance: dict[str, Any] | None = None,
    prewritten: dict[str, Any] | None = None,
) -> tuple[IngestionResult, dict[str, Any]]:
    store_warnings: list[str] = []
    canonical_meta: dict[str, Any] = {
        "canonical_markdown_path": "",
        "canonical_original_path": "",
        "parser": document.parser,
        "parser_version": document.parser_version,
        "page_count": document.page_count,
        "slide_count": document.slide_count,
        "source_type": document.source_type,
    }
    if prewritten is not None:
        canonical_meta["canonical_markdown_path"] = str(prewritten.get("canonical_markdown_path") or "")
        canonical_meta["canonical_original_path"] = str(prewritten.get("canonical_original_path") or "")
    elif writable_root is None:
        store_warnings.append("Canonical Markdown was generated but no workspace root is available to store it.")
    else:
        try:
            artifact = write_canonical_artifact(
                writable_root,
                document,
                original_bytes=original_bytes,
                original_filename=original_filename,
            )
        except OSError as exc:
            store_warnings.append(f"Canonical Markdown could not be written to the library: {exc}")
        else:
            canonical_meta["canonical_markdown_path"] = artifact.markdown_relative
            canonical_meta["canonical_original_path"] = artifact.original_relative or ""
    chunks, paragraph_anchors = build_canonical_chunks(
        resource,
        document,
        markdown_path=str(canonical_meta["canonical_markdown_path"] or ""),
    )
    summary = IngestionSummary(
        text_preview=plain_text_preview(document.body, max_chars=240),
        detected_kind=ResourceKind(resource.kind),
        extracted_characters=len(document.body),
        chunk_count=len(chunks),
    )
    source_provenance: dict[str, Any] = dict(extra_provenance or {})
    source_provenance.update(
        {
            "paragraph_anchors": paragraph_anchors,
            "document_anchors": [{**anchor.as_payload(), "label": anchor.label} for anchor in document.anchors],
            "source_type": document.source_type,
            "parser": document.parser,
            "parser_version": document.parser_version,
            "page_count": document.page_count,
            "slide_count": document.slide_count,
            "canonical": canonical_meta,
        }
    )
    return (
        IngestionResult(
            record=registry.clone_resource(resource.id),
            chunks=chunks,
            summary=summary,
            warnings=[*document.warnings, *store_warnings],
            vision_payload=None,
            source_provenance=source_provenance,
            canonical_body=document.body,
        ),
        canonical_meta,
    )


def _normalized_resource_ids(resource_ids: list[str]) -> list[str]:
    normalized: list[str] = []
    seen: set[str] = set()
    for value in resource_ids or []:
        key = str(value or "").strip()
        if key and key not in seen:
            seen.add(key)
            normalized.append(key)
            if len(normalized) >= 100:
                break
    return normalized


def analyze_canonical_resources(
    *,
    repository: Any,
    prepared_cache: dict[str, dict[str, Any]],
    workspace_id: str,
    resource_ids: list[str],
) -> list[dict[str, Any]]:
    by_id = {item.id: item for item in repository.list_resources(workspace_id)}
    results: list[dict[str, Any]] = []
    for resource_id in _normalized_resource_ids(resource_ids):
        item: dict[str, Any] = {"resource_id": resource_id, "ok": False}
        resource = by_id.get(resource_id)
        if resource is None:
            item["error"] = "resource_not_found"
            results.append(item)
            continue
        source_path = local_source_path(resource.source)
        if source_path is None or not source_path.is_file():
            item["error"] = "source_not_local"
            results.append(item)
            continue
        suffix = source_path.suffix.lower()
        if suffix in {".doc", ".ppt", ".xls"}:
            replacement = {".doc": ".docx", ".ppt": ".pptx", ".xls": ".xlsx"}[suffix]
            item["error"] = (
                f"Legacy {suffix} files are not supported; "
                f"save the file as {replacement} and import it again."
            )
            results.append(item)
            continue
        if not canonicalizable(source_path):
            item["error"] = "unsupported_type"
            results.append(item)
            continue
        try:
            raw = read_bounded_local_bytes(source_path)
            content_hash = sha256(raw).hexdigest()
            document = build_canonical_document(
                source_path,
                resource_id=resource.id,
                content_hash=f"sha256:{content_hash}",
                source_url=captured_pdf_source_url(resource),
                original_name=original_filename_for(resource, source_path),
            )
        except (OSError, CanonicalParseError) as exc:
            item["error"] = str(exc)
            if isinstance(exc, CanonicalParseError):
                item["warnings"] = list(exc.warnings)
            results.append(item)
            continue
        table_count = count_markdown_tables(document.body)
        prepared_cache[resource.id] = {
            "hash": content_hash,
            "document": document,
            "table_count": table_count,
            "materialized": False,
        }
        item.update(
            {
                "ok": True,
                "source_type": document.source_type,
                "parser": document.parser,
                "page_count": document.page_count,
                "slide_count": document.slide_count,
                "image_count": len(document.assets),
                "table_count": table_count,
                "warning_count": len(document.warnings),
                "warnings": list(document.warnings[:3]),
            }
        )
        results.append(item)
    return results


def materialize_canonical_resources(
    *,
    repository: Any,
    prepared_cache: dict[str, dict[str, Any]],
    writable_root: Path | None,
    workspace_id: str,
    resource_ids: list[str],
    record_version_fn: Callable[[str, ApiResourceRecord, bytes], dict[str, Any] | None],
) -> list[dict[str, Any]]:
    by_id = {item.id: item for item in repository.list_resources(workspace_id)}
    results: list[dict[str, Any]] = []
    for resource_id in _normalized_resource_ids(resource_ids):
        item: dict[str, Any] = {"resource_id": resource_id, "ok": False}
        resource = by_id.get(resource_id)
        if resource is None:
            item["error"] = "resource_not_found"
            results.append(item)
            continue
        source_path = local_source_path(resource.source)
        if source_path is None or not source_path.is_file():
            item["error"] = "source_not_local"
            results.append(item)
            continue
        try:
            raw = read_bounded_local_bytes(source_path)
        except OSError as exc:
            item["error"] = f"Could not read the source file: {exc}"
            results.append(item)
            continue
        content_hash = sha256(raw).hexdigest()
        prepared = prepared_cache.get(resource.id)
        document = prepared.get("document") if isinstance(prepared, dict) else None
        if document is None or not isinstance(prepared, dict) or str(prepared.get("hash") or "") != content_hash:
            try:
                document = build_canonical_document(
                    source_path,
                    resource_id=resource.id,
                    content_hash=f"sha256:{content_hash}",
                    source_url=captured_pdf_source_url(resource),
                    original_name=original_filename_for(resource, source_path),
                )
            except (OSError, CanonicalParseError) as exc:
                item["error"] = str(exc)
                results.append(item)
                continue
        current_version = record_version_fn(workspace_id, resource, canonical_version_bytes(document))
        document.version_id = str((current_version or {}).get("version_id") or "")
        if current_version and current_version.get("content_hash"):
            document.content_hash = f"sha256:{current_version['content_hash']}"
        if writable_root is None:
            item["error"] = "workspace_root_unavailable"
            results.append(item)
            continue
        try:
            artifact = write_canonical_artifact(
                writable_root,
                document,
                original_bytes=raw,
                original_filename=original_filename_for(resource, source_path),
            )
        except OSError as exc:
            item["error"] = f"Canonical Markdown could not be written: {exc}"
            results.append(item)
            continue
        table_count = count_markdown_tables(document.body)
        prepared_cache[resource.id] = {
            "hash": content_hash,
            "document": document,
            "table_count": table_count,
            "materialized": True,
            "canonical_markdown_path": artifact.markdown_relative,
            "canonical_original_path": artifact.original_relative or "",
            "asset_count": len(document.assets),
        }
        item.update(
            {
                "ok": True,
                "markdown_path": artifact.markdown_relative,
                "original_path": artifact.original_relative or "",
                "asset_count": len(document.assets),
                "table_count": table_count,
                "warnings": list(document.warnings[:3]),
            }
        )
        results.append(item)
    return results


def canonical_local_ingest(
    *,
    registry: ResourceRegistry,
    prepared_cache: dict[str, dict[str, Any]],
    writable_root: Path | None,
    workspace_id: str,
    resource: ApiResourceRecord,
    record_version_fn: Callable[[str, ApiResourceRecord, bytes], dict[str, Any] | None],
    source_path_override: Path | None = None,
    reuse_existing_canonical: bool = False,
) -> tuple[IngestionResult, dict[str, Any]] | None:
    source_path = source_path_override or local_source_path(resource.source)
    if source_path is None or not source_path.is_file():
        return None
    suffix = source_path.suffix.lower()
    if suffix in {".doc", ".ppt", ".xls"}:
        replacement = {".doc": ".docx", ".ppt": ".pptx", ".xls": ".xlsx"}[suffix]
        return (
            build_canonical_failure(
                registry,
                resource,
                [f"Legacy {suffix} files are not supported; save the file as {replacement} and import it again."],
            ),
            {},
        )
    if not canonicalizable(source_path):
        return None
    try:
        raw_bytes = read_bounded_local_bytes(source_path)
    except OSError as exc:
        return build_canonical_failure(registry, resource, [f"Could not read the source file: {exc}"]), {}

    prepared = prepared_cache.get(resource.id)
    prepared_doc = prepared.get("document") if isinstance(prepared, dict) else None
    if isinstance(prepared, dict) and isinstance(prepared_doc, CanonicalDocument) and prepared.get("materialized") is True:
        document = prepared_doc
        md_bytes = canonical_version_bytes(document)
        current_version = record_version_fn(workspace_id, resource, md_bytes)
        document.version_id = str((current_version or {}).get("version_id") or "")
        if (current_version or {}).get("content_hash"):
            document.content_hash = f"sha256:{str((current_version or {})['content_hash'])}"
        return build_canonical_result(
            registry=registry,
            writable_root=writable_root,
            resource=resource,
            document=document,
            original_bytes=raw_bytes,
            original_filename=original_filename_for(resource, source_path),
            prewritten=prepared,
        )
    try:
        document = build_canonical_document(
            source_path,
            resource_id=resource.id,
            source_url=captured_pdf_source_url(resource),
            original_name=original_filename_for(resource, source_path),
        )
    except CanonicalParseError as exc:
        return build_canonical_failure(registry, resource, [str(exc), *exc.warnings]), {}
    md_bytes = canonical_version_bytes(document)
    current_version = record_version_fn(workspace_id, resource, md_bytes)
    document.version_id = str((current_version or {}).get("version_id") or "")
    content_hash = str((current_version or {}).get("content_hash") or "")
    if content_hash:
        document.content_hash = f"sha256:{content_hash}"
    prewritten: dict[str, Any] | None = None
    if reuse_existing_canonical and resource.canonical_markdown_path:
        prewritten = {
            "canonical_markdown_path": resource.canonical_markdown_path,
            "canonical_original_path": resource.canonical_original_path or "",
        }
    return build_canonical_result(
        registry=registry,
        writable_root=writable_root,
        resource=resource,
        document=document,
        original_bytes=raw_bytes,
        original_filename=original_filename_for(resource, source_path),
        prewritten=prewritten,
    )


def canonicalize_url_ingest(
    *,
    registry: ResourceRegistry,
    writable_root: Path | None,
    workspace_id: str,
    resource: ApiResourceRecord,
    ingest_result: IngestionResult,
    record_version_fn: Callable[[str, ApiResourceRecord, bytes], dict[str, Any] | None],
) -> tuple[IngestionResult, dict[str, Any]] | None:
    if resource.kind != "url":
        return None
    provenance = getattr(ingest_result, "source_provenance", {}) or {}
    if str(provenance.get("status") or "") != "fetched":
        return None
    text = "\n\n".join(chunk.text for chunk in ingest_result.chunks if chunk.text).strip()
    if not text:
        return None
    final_url = str(provenance.get("final_url") or resource.source)
    fetched_at = str(provenance.get("fetched_at") or "").strip() or None
    filename = url_snapshot_filename(resource.name)
    try:
        document = build_canonical_from_text(
            text,
            resource_id=resource.id,
            original_filename=filename,
            source_url=final_url,
            imported_at=fetched_at,
        )
    except CanonicalParseError:
        return None
    md_bytes = canonical_version_bytes(document)
    current_version = record_version_fn(workspace_id, resource, md_bytes)
    document.version_id = str((current_version or {}).get("version_id") or "")
    content_hash = str((current_version or {}).get("content_hash") or "")
    if content_hash:
        document.content_hash = f"sha256:{content_hash}"
    return build_canonical_result(
        registry=registry,
        writable_root=writable_root,
        resource=resource,
        document=document,
        original_bytes=md_bytes,
        original_filename=filename,
        extra_provenance=dict(ingest_result.source_provenance or {}),
    )


def run_markdown_only_migration(
    *,
    repository: Any,
    data_root: Path,
    writable_root: Path | None,
    workspace_id: str,
    dry_run: bool,
    confirm: bool,
    index_fn: Callable[[str], Any],
) -> dict[str, Any]:
    resources = repository.list_resources(workspace_id)
    manifest: list[dict[str, Any]] = []
    convertible: list[str] = []
    failures: list[dict[str, str]] = []
    unbacked_originals: list[str] = []

    for resource in resources:
        markdown = str(resource.canonical_markdown_path or "").strip()
        markdown_path = Path(markdown) if markdown else None
        if markdown_path is not None and not markdown_path.is_absolute() and writable_root is not None:
            markdown_path = writable_root / markdown_path
        has_markdown = has_readable_markdown(markdown_path)
        if not has_markdown and resource.source_type != "folder":
            source_path = local_source_path(resource.source)
            if source_path is not None and source_path.is_file() and canonicalizable(source_path):
                convertible.append(resource.id)
        if writable_root is None:
            continue
        original_dir = original_dir_for(writable_root, resource.id)
        original_files = [p for p in original_dir.rglob("*") if p.is_file()] if original_dir.is_dir() else []
        is_pdf_resource = (
            resource.kind == "pdf"
            or resource.source_type == "pdf"
            or is_pdf_original_path(resource.canonical_original_path)
        )
        if is_pdf_resource:
            # Preserved PDF reading copies are intentional library assets; never
            # strip `.pdf` originals or downgrade PDF metadata to md-only.
            continue
        if original_files:
            if has_markdown:
                manifest.append(
                    {
                        "resource_id": resource.id,
                        "action": "delete_originals",
                        "files": [
                            {"path": str(p.relative_to(writable_root)), "size": p.stat().st_size}
                            for p in original_files
                        ],
                    }
                )
            else:
                unbacked_originals.append(resource.id)
        if has_markdown and (
            resource.kind != "markdown" or resource.canonical_original_path or resource.source_type != "markdown"
        ):
            manifest.append(
                {
                    "resource_id": resource.id,
                    "action": "mark_markdown",
                    "previous_kind": resource.kind,
                    "previous_source_type": resource.source_type,
                }
            )

    summary: dict[str, Any] = {
        "workspace_id": workspace_id,
        "dry_run": dry_run,
        "resources": len(resources),
        "originals_to_delete": sum(1 for item in manifest if item["action"] == "delete_originals"),
        "records_to_mark": sum(1 for item in manifest if item["action"] == "mark_markdown"),
        "convertible": len(convertible),
        "originals_kept": len(unbacked_originals),
        "kept_originals": unbacked_originals[:200],
        "manifest": manifest[:200],
    }
    if dry_run:
        return {"status": "preview", **summary}
    if not confirm:
        return {"status": "confirmation_required", **summary}

    if writable_root is not None and manifest:
        manifest_dir = data_root / "library-migrations" / (safe_slug(workspace_id) or "workspace")
        manifest_dir.mkdir(parents=True, exist_ok=True)
        manifest_path = manifest_dir / f"{datetime.now(UTC).strftime('%Y%m%dT%H%M%SZ')}.json"
        manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
        summary["manifest_path"] = str(manifest_path)

    converted = 0
    for resource_id in convertible:
        try:
            index_fn(resource_id)
            converted += 1
        except Exception as exc:
            logger.warning("Batch resource conversion failed for %s: %s", resource_id, exc)
            failures.append({"resource_id": resource_id, "error": str(exc)})
    summary["converted"] = converted

    by_id = {candidate.id: candidate for candidate in resources}
    for item in manifest:
        resource = by_id.get(item["resource_id"])
        if resource is None:
            continue
        if item["action"] == "delete_originals" and writable_root is not None:
            removed, reason = remove_originals_behind_markdown(writable_root, resource)
            if not removed:
                failures.append({"resource_id": resource.id, "error": reason})
        if item["action"] == "mark_markdown":
            updated = resource.model_copy(
                update={"kind": "markdown", "source_type": "markdown", "canonical_original_path": ""}
            )
            repository.save_resource(workspace_id, updated)

    for resource_id in unbacked_originals:
        failures.append(
            {
                "resource_id": resource_id,
                "error": "No canonical Markdown and no readable source; the only copy of the original was kept.",
            }
        )
    summary["failures"] = failures
    summary["status"] = "complete" if not failures else "partial"
    return summary
