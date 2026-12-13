"""Registry analysis and bulk canonical materialization."""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path
from typing import Any, Callable

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical import (
    CanonicalParseError,
    build_canonical_document,
    canonicalizable,
    read_bounded_local_bytes,
)
from .canonical_metadata import (
    canonical_version_bytes,
    captured_pdf_source_url,
    count_markdown_tables,
    original_filename_for,
)
from .canonical_write import write_canonical_artifact
from .governance import local_source_path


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
