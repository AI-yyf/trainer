"""Local-file and URL canonical ingest entry points."""
from __future__ import annotations

from pathlib import Path
from typing import Any, Callable

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical import (
    CanonicalDocument,
    CanonicalParseError,
    build_canonical_document,
    build_canonical_from_text,
    canonicalizable,
    read_bounded_local_bytes,
)
from .canonical_metadata import (
    canonical_version_bytes,
    captured_pdf_source_url,
    original_filename_for,
    url_snapshot_filename,
)
from .canonical_result import build_canonical_failure, build_canonical_result
from .governance import local_source_path
from .ingest import IngestionResult, ResourceRegistry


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
