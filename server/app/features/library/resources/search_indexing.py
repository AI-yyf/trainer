"""Registry-side indexing: resource indexing, location/filing enrichment and indexed text reads."""
from __future__ import annotations

import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical import strip_front_matter
from .models import ResourceChunk
from .search_metadata import (
    _best_match_position,
    _resolve_document_location,
    compact_anchors,
    search_file_type,
    search_preview_metadata,
    search_trust_state,
)
from .search_models import SearchResponse

if TYPE_CHECKING:
    from .search import SearchIndex
    from .versioning import ResourceVersionStore

logger = logging.getLogger(__name__)


def index_search_resource(
    *,
    search_index: SearchIndex,
    version_store: ResourceVersionStore,
    workspace_id: str,
    resource: ApiResourceRecord,
    combined_text: str,
    chunks: list[ResourceChunk],
    document_anchors: list[dict[str, Any]] | None = None,
    canonical_body: str | None = None,
) -> None:
    """Write or update one resource inside the unified SQLite FTS5 search index."""
    preview_tier, preview_kind, suffix = search_preview_metadata(resource)
    if canonical_body is None and document_anchors is None:
        previous, metadata = search_index.indexed_document(resource.id)
        length = metadata.get("content_length")
        if (
            metadata.get("canonical_text") is True
            and metadata.get("version_id") == resource.version_id
            and metadata.get("content_hash") == resource.content_hash
            and isinstance(length, int)
            and 0 < length <= len(previous)
        ):
            canonical_body = previous[:length]
            previous_anchors = metadata.get("document_anchors")
            if isinstance(previous_anchors, list):
                document_anchors = previous_anchors
    content = (
        canonical_body
        or combined_text.strip()
        or "\n\n".join(chunk.text for chunk in chunks if chunk.text).strip()
        or resource.summary
        or resource.name
    )
    search_path = str(resource.canonical_markdown_path or resource.sandbox_path or resource.source or "")
    current_version = version_store.current_version(workspace_id, resource.id)
    version_id = current_version.get("version_id") if current_version else ""
    search_index.index_document(
        path=search_path,
        title=resource.name,
        content=content,
        resource_id=resource.id,
        metadata={
            "workspace_id": workspace_id,
            "project_id": "",
            "project_scope": workspace_id,
            "trust_score": resource.trust_score,
            "trust_state": search_trust_state(resource),
            "file_type": search_file_type(resource),
            "source_type": resource.source_type,
            "index_state": resource.index_status,
            "summary": resource.summary,
            "source": resource.canonical_source or resource.source,
            "sandbox_path": resource.sandbox_path or "",
            "kind": resource.kind,
            "symbols": [],
            "updated_at": resource.fetched_at or datetime.now(timezone.utc).isoformat(),
            "freshness": resource.freshness,
            "resource_freshness": resource.freshness,
            "resource_preview_tier": preview_tier,
            "resource_preview_kind": preview_kind,
            "resource_source_extension": suffix,
            "version_id": version_id,
            "content_hash": resource.content_hash or "",
            "content_length": len(content),
            "canonical_text": bool(canonical_body),
            "canonical_anchors": compact_anchors(chunks),
            "document_anchors": list(document_anchors or []),
            "location": {
                "path": search_path,
                "resource_id": resource.id,
                "markdown_path": resource.canonical_markdown_path or "",
                "version_id": version_id,
                "content_hash": resource.content_hash or "",
            },
        },
    )

def enrich_search_locations(search_index: SearchIndex, response: SearchResponse, query: str) -> None:
    """Resolve matched page/slide/heading anchors for search hits."""
    terms = [term.lower() for term in re.split(r"\W+", str(query or "")) if len(term) >= 2][:8]
    if not terms:
        return
    for hit in response.results:
        metadata = search_index.document_metadata(hit.resource_id)
        doc_anchors = metadata.get("document_anchors")
        anchors = (
            doc_anchors
            if isinstance(doc_anchors, list) and doc_anchors
            else metadata.get("canonical_anchors")
        )
        if not isinstance(anchors, list) or not anchors:
            continue
        content = search_index.document_content(hit.resource_id)
        content_length = metadata.get("content_length")
        if isinstance(content_length, int) and content_length > 0:
            content = content[:content_length]
        position = _best_match_position(content, terms)
        if position < 0:
            continue
        line = content.count("\n", 0, position) + 1
        resolved = _resolve_document_location([item for item in anchors if isinstance(item, dict)], line)
        if resolved:
            location = dict(hit.location or {})
            location.update(resolved)
            hit.location = location

def enrich_search_filing(all_resources: list[ApiResourceRecord], response: SearchResponse) -> None:
    """Carry collection_path and collection_root filing over onto each hit."""
    by_id = {str(record.id): record for record in all_resources}
    for hit in response.results:
        record = by_id.get(str(hit.resource_id))
        if record is None:
            continue
        hit.collection_path = str(getattr(record, "collection_path", "") or "") or None
        hit.collection_root = str(getattr(record, "collection_root", "") or "") or None

def mark_stale_search_versions(
    workspace_id: str,
    version_store: ResourceVersionStore,
    response: SearchResponse,
) -> None:
    """Flag indexed hits whose indexed version no longer matches current head."""
    for hit in response.results:
        indexed_version = str(hit.version_id or "").strip()
        if not indexed_version:
            continue
        hit_workspace = str(hit.workspace_id or hit.project_scope or workspace_id).strip() or workspace_id
        try:
            current = version_store.current_version(hit_workspace, hit.resource_id) or {}
        except Exception as exc:
            logger.debug("Failed to fetch current version for %s: %s", hit.resource_id, exc)
            current = {}
        current_version = str(current.get("version_id") or "").strip()
        if current_version and current_version != indexed_version:
            hit.stale = True
            hit.current_version_id = current_version
            hit.current_content_hash = str(current.get("content_hash") or "") or None

def read_indexed_fragment_text(
    search_index: SearchIndex,
    resource: ApiResourceRecord,
    fragment: dict[str, Any],
) -> str:
    """Return the version-verified indexed span for a fragment citation."""
    location = fragment.get("location")
    if not isinstance(location, dict) or not resource.version_id or not resource.content_hash:
        return ""
    start, end = location.get("line_start"), location.get("line_end")
    if not isinstance(start, int) or start < 1:
        return ""
    if end is not None and (not isinstance(end, int) or end < start):
        return ""
    metadata = search_index.document_metadata(resource.id)
    if metadata.get("version_id") != resource.version_id or metadata.get("content_hash") != resource.content_hash:
        return ""
    if fragment.get("version_id") != resource.version_id or fragment.get("content_hash") != resource.content_hash:
        return ""
    content = search_index.document_content(resource.id)
    content_length = metadata.get("content_length")
    if isinstance(content_length, int) and content_length > 0:
        content = content[:content_length]
    lines = content.splitlines()
    if end is None:
        raw_anchors = metadata.get("canonical_anchors")
        enclosing_ends = [
            anchor["line_end"]
            for anchor in raw_anchors
            if isinstance(anchor, dict)
            and isinstance(anchor.get("line_start"), int)
            and isinstance(anchor.get("line_end"), int)
            and anchor["line_start"] <= start <= anchor["line_end"]
        ] if isinstance(raw_anchors, list) else []
        end = min(min(enclosing_ends, default=start), start + 11, len(lines))
    return "\n".join(lines[start - 1 : end]).strip()[:1600]

def indexed_source_text(
    search_index: SearchIndex,
    version_store: ResourceVersionStore,
    workspace_id: str,
    resource: ApiResourceRecord,
    *,
    read_canonical_fn: Callable[[], str | None] | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """Read version-verified indexed Markdown body and document anchors."""
    if resource.index_status != "indexed" or not resource.version_id or not resource.content_hash:
        return "", []
    version = version_store.current_version(workspace_id, resource.id) or {}
    if version.get("version_id") != resource.version_id or version.get("content_hash") != resource.content_hash:
        return "", []
    content, metadata = search_index.indexed_document(resource.id)
    if metadata.get("version_id") != resource.version_id or metadata.get("content_hash") != resource.content_hash:
        return "", []
    length = metadata.get("content_length")
    if not isinstance(length, int) or length <= 0 or length > len(content):
        return "", []
    raw_anchors = metadata.get("document_anchors")
    anchors = [anchor for anchor in raw_anchors if isinstance(anchor, dict)] if isinstance(raw_anchors, list) else []
    if metadata.get("canonical_text") is not True:
        canonical = read_canonical_fn() if read_canonical_fn and resource.canonical_markdown_path else None
        if not canonical or not content[:length].startswith(canonical.strip()):
            return "", []
        return canonical.strip(), anchors
    return content[:length], anchors

def read_canonical_text_from_disk_or_index(
    search_index: SearchIndex,
    markdown_path: Path | None,
    resource_id: str,
) -> str | None:
    if markdown_path is not None:
        try:
            return strip_front_matter(markdown_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError) as exc:
            logger.debug("Canonical Markdown read fallback to search index for %s: %s", resource_id, exc)
    content, metadata = search_index.indexed_document(resource_id)
    content_length = metadata.get("content_length") if isinstance(metadata, dict) else None
    if content and isinstance(content_length, int) and 0 < content_length <= len(content):
        content = content[:content_length]
    return content or None
