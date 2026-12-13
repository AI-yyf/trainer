"""Markdown-only migration of preserved-source resources."""
from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Callable

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical import canonicalizable
from .canonical_layout import original_dir_for
from .canonical_metadata import has_readable_markdown
from .canonical_resolve import remove_originals_behind_markdown
from .canonical_write import is_pdf_original_path
from .governance import local_source_path, safe_slug

logger = logging.getLogger(__name__)


_PRESERVED_SOURCE_SUFFIXES = frozenset(
    {
        ".py", ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
        ".go", ".rs", ".c", ".h", ".cpp", ".cc", ".cxx", ".hpp", ".hh", ".hxx",
        ".java", ".kt", ".rb", ".sh", ".bash", ".zsh", ".sql", ".json", ".yaml",
        ".yml", ".toml", ".csv", ".tsv", ".txt", ".rst", ".html", ".css", ".tex", ".xml",
    }
)

def _is_preserved_source_resource(resource: ApiResourceRecord, original_files: list[Path]) -> bool:
    for orig in original_files:
        if orig.suffix.lower() in _PRESERVED_SOURCE_SUFFIXES:
            return True
    for candidate in (
        resource.canonical_original_path,
        resource.sandbox_path,
        resource.source,
        resource.name,
    ):
        raw = str(candidate or "").strip()
        if raw and Path(raw).suffix.lower() in _PRESERVED_SOURCE_SUFFIXES:
            return True
    return resource.kind in {"code", "data"}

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
        if is_pdf_resource or _is_preserved_source_resource(resource, original_files):
            # Preserved PDFs and original source/code/data files are intentional library
            # assets; never strip their originals or downgrade metadata to md-only.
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
