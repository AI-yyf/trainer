"""Ingest orchestration: kind detection, text chunking, folder ingest and the ingest service/ingestor."""
from __future__ import annotations

import logging
from dataclasses import replace
from pathlib import Path
from typing import Any

from .ingest_extract import (
    _chunk_code,
    _extract_canonical_text,
    _extract_code,
    _extract_epub_text,
    _extract_image_stub,
    _extract_pdf_text,
    _extract_spreadsheet_text,
    _extract_text,
)
from .ingest_network import _extract_url
from .ingest_registry import ResourceRegistry, ResourceRegistryProtocol
from .models import (
    IndexStatus,
    IngestionRequest,
    IngestionResult,
    IngestionSummary,
    ResourceChunk,
    ResourceKind,
    ResourceRecord,
    VisionPayload,
)

logger = logging.getLogger(__name__)


MAX_FOLDER_INGEST_ITEMS = 2000

class IngestService:
    """Extracts readable text and provenance metadata for local and remote resources."""

    def __init__(self, *, network_fetch_enabled: bool = False) -> None:
        self.network_fetch_enabled = network_fetch_enabled

    def describe_source(self, request: IngestionRequest, *, vision_enabled: bool = False) -> tuple[str, list[str]]:
        text, warnings, _provenance = self._extract_text_for_request(request, vision_enabled=vision_enabled)
        return text, warnings

    def describe_source_with_provenance(
        self,
        request: IngestionRequest,
        *,
        vision_enabled: bool = False,
    ) -> tuple[str, list[str], dict[str, object]]:
        return self._extract_text_for_request(request, vision_enabled=vision_enabled)

    def describe_url(self, request: IngestionRequest) -> tuple[str, list[str], dict[str, object]]:
        return _extract_url(request, network_fetch_enabled=self.network_fetch_enabled)

    def _extract_text_for_request(
        self,
        request: IngestionRequest,
        *,
        vision_enabled: bool,
    ) -> tuple[str, list[str], dict[str, object]]:
        kind = request.kind or ResourceKind.UNKNOWN
        suffix = Path(request.source_uri).suffix.lower()
        if kind is ResourceKind.PDF or suffix == ".pdf":
            return _extract_pdf_text(request)
        if kind is ResourceKind.EPUB or suffix == ".epub":
            return _extract_epub_text(request)
        if kind in {ResourceKind.DOCX, ResourceKind.PPTX, ResourceKind.HTML}:
            return _extract_canonical_text(request)
        if suffix in {".xlsx", ".xlsm", ".ods"}:
            return _extract_spreadsheet_text(request)
        if kind is ResourceKind.IMAGE:
            text, warnings = _extract_image_stub(request, vision_enabled=vision_enabled)
            return text, warnings, {}
        if kind is ResourceKind.CODE:
            text, warnings = _extract_code(request)
            return text, warnings, {}
        if kind is ResourceKind.URL:
            return self.describe_url(request)
        text, warnings = _extract_text(request)
        return text, warnings, {}

def detect_resource_kind(source_uri: str) -> ResourceKind:
    """Detect ``ResourceKind`` from a local file suffix or URL scheme."""
    suffix = Path(source_uri).suffix.lower()
    suffix_map = {
        ".pdf": ResourceKind.PDF,
        ".epub": ResourceKind.EPUB,
        ".docx": ResourceKind.DOCX,
        ".docm": ResourceKind.DOCX,
        ".pptx": ResourceKind.PPTX,
        ".pptm": ResourceKind.PPTX,
        ".html": ResourceKind.HTML,
        ".htm": ResourceKind.HTML,
        ".xhtml": ResourceKind.HTML,
        ".png": ResourceKind.IMAGE,
        ".jpg": ResourceKind.IMAGE,
        ".jpeg": ResourceKind.IMAGE,
        ".webp": ResourceKind.IMAGE,
        ".gif": ResourceKind.IMAGE,
        ".bmp": ResourceKind.IMAGE,
        ".md": ResourceKind.MARKDOWN,
        ".markdown": ResourceKind.MARKDOWN,
        ".py": ResourceKind.CODE,
        ".ts": ResourceKind.CODE,
        ".tsx": ResourceKind.CODE,
        ".js": ResourceKind.CODE,
        ".jsx": ResourceKind.CODE,
        ".json": ResourceKind.CODE,
        ".yaml": ResourceKind.CODE,
        ".yml": ResourceKind.CODE,
        ".toml": ResourceKind.CODE,
        ".txt": ResourceKind.TEXT,
        ".rst": ResourceKind.TEXT,
    }
    if suffix in suffix_map:
        return suffix_map[suffix]
    if source_uri.startswith(("http://", "https://")):
        return ResourceKind.URL
    return ResourceKind.UNKNOWN

class ResourceIngestor:
    """Extracts text, splits chunks, and records provenance onto ``ResourceRegistry``."""

    def __init__(self, registry: ResourceRegistryProtocol, ingest_service: IngestService | None = None) -> None:
        self._registry = registry
        self._ingest_service = ingest_service or IngestService()

    def ingest(self, request: IngestionRequest, *, vision_enabled: bool = False) -> IngestionResult:
        kind = request.kind or self._detect_kind(request.source_uri)
        resource = self._registry.register(
            ResourceRecord.create(
                kind=kind,
                source_uri=request.source_uri,
                title=request.display_name or Path(request.source_uri).name or request.source_uri,
                metadata=dict(request.metadata),
            )
        )
        materialized_request = IngestionRequest(
            source_uri=request.source_uri,
            kind=kind,
            display_name=request.display_name,
            content=request.content,
            metadata=dict(request.metadata),
            chunk_size=request.chunk_size,
            chunk_overlap=request.chunk_overlap,
            enable_network=request.enable_network,
        )
        text, warnings, source_provenance = self._ingest_service.describe_source_with_provenance(
            materialized_request,
            vision_enabled=vision_enabled,
        )
        chunks = self._chunk_text(resource.id, text, request.chunk_size, request.chunk_overlap, kind=kind)
        summary = IngestionSummary(
            text_preview=text[:240],
            detected_kind=kind,
            extracted_characters=len(text),
            chunk_count=len(chunks),
        )
        metadata_updates: dict[str, object] = {
            "character_count": len(text),
            "chunk_count": len(chunks),
        }
        if source_provenance.get("paragraph_anchors"):
            metadata_updates["paragraph_anchors"] = source_provenance["paragraph_anchors"]
        if source_provenance.get("content_language"):
            metadata_updates["content_language"] = source_provenance["content_language"]
        if kind is ResourceKind.IMAGE and vision_enabled:
            metadata_updates["vision_ready"] = True
        self._registry.attach_chunks(
            resource.id,
            chunks,
            summary=summary.text_preview,
            metadata_updates=metadata_updates,
        )
        self._registry.mark_indexed(resource.id, index_status=IndexStatus.NOT_INDEXED)

        vision_payload = (
            VisionPayload(
                resource_id=resource.id,
                source_uri=request.source_uri,
                prompt="Describe the instructional content of this image for the learner.",
                metadata={"role": "resource_ingest"},
            )
            if kind is ResourceKind.IMAGE and vision_enabled
            else None
        )
        return IngestionResult(
            record=self._registry.clone_resource(resource.id),
            chunks=chunks,
            summary=summary,
            warnings=warnings,
            vision_payload=vision_payload,
            source_provenance=source_provenance,
        )

    def _detect_kind(self, source_uri: str) -> ResourceKind:
        return detect_resource_kind(source_uri)

    def _chunk_text(
        self,
        resource_id: str,
        text: str,
        chunk_size: int,
        chunk_overlap: int,
        *,
        kind: ResourceKind,
    ) -> list[ResourceChunk]:
        return chunk_resource_text(resource_id, text, chunk_size, chunk_overlap, kind=kind)

def chunk_resource_text(
    resource_id: str,
    text: str,
    chunk_size: int,
    chunk_overlap: int,
    *,
    kind: ResourceKind,
) -> list[ResourceChunk]:
    """Split extracted text into overlapping or line-bounded ``ResourceChunk`` entries."""
    normalized = text.strip()
    if not normalized:
        return [ResourceChunk.create(resource_id=resource_id, order=0, text="", metadata={"kind": kind.value})]
    if kind is ResourceKind.CODE:
        return _chunk_code(resource_id, normalized, chunk_size)

    chunks: list[ResourceChunk] = []
    start = 0
    order = 0
    step = max(chunk_size - chunk_overlap, 1)
    while start < len(normalized):
        end = min(len(normalized), start + chunk_size)
        chunks.append(
            ResourceChunk.create(
                resource_id=resource_id,
                order=order,
                text=normalized[start:end],
                metadata={"kind": kind.value},
            )
        )
        order += 1
        start += step
    return chunks

def ingest_folder_resource(
    registry: ResourceRegistry,
    ingest_service: IngestService,
    *,
    resource_id: str,
    source: str,
    source_items: list[str],
    kind: ResourceKind,
    network_allowed: bool,
) -> IngestionResult:
    """Incrementally ingest declared folder items with mtime-based chunk reuse."""
    items = list(source_items)
    folder_truncated = len(items) > MAX_FOLDER_INGEST_ITEMS
    if folder_truncated:
        items = items[:MAX_FOLDER_INGEST_ITEMS]

    previous_chunks = registry.list_chunks(resource_id)
    reused_by_item: dict[str, list[ResourceChunk]] = {}
    for chunk in previous_chunks:
        item_path = str(chunk.metadata.get("folder_item") or "")
        if item_path:
            reused_by_item.setdefault(item_path, []).append(chunk)
    registry_record = registry.get(resource_id)
    stored_mtimes: dict[str, Any] = dict((getattr(registry_record, "metadata", {}) or {}).get("folder_item_mtimes") or {})

    folder_chunks: list[ResourceChunk] = []
    folder_warnings: list[str] = []
    if folder_truncated:
        folder_warnings.append(
            f"Folder index processed the first {MAX_FOLDER_INGEST_ITEMS} of "
            f"{len(source_items)} items; re-index to continue with the rest."
        )
    folder_summary_texts: list[str] = []
    folder_failures: list[dict[str, str]] = []
    indexed_count = 0
    current_mtimes: dict[str, Any] = {}
    for index, source_item in enumerate(items):
        try:
            item_stat = Path(source_item).stat()
        except OSError as exc:
            folder_failures.append({"item": source_item, "error": str(exc)})
            folder_warnings.append(f"Folder item unavailable: {source_item} ({exc})")
            continue
        item_key = str(source_item)
        current_mtime = item_stat.st_mtime_ns
        current_mtimes[item_key] = current_mtime
        if stored_mtimes.get(item_key) == current_mtime and reused_by_item.get(item_key):
            folder_chunks.extend(reused_by_item[item_key])
            indexed_count += 1
            continue
        try:
            child_request = IngestionRequest(
                source_uri=source_item,
                display_name=Path(source_item).name or source_item,
                kind=detect_resource_kind(source_item),
                metadata={"folder": source, "folder_item_index": index},
                enable_network=network_allowed,
            )
            text, item_warnings = ingest_service.describe_source(child_request, vision_enabled=False)
        except Exception as exc:
            logger.warning("Folder import item failed (%s): %s", source_item, exc)
            folder_failures.append({"item": source_item, "error": f"{exc.__class__.__name__}: {exc}"})
            folder_warnings.append(f"Folder item failed: {source_item} ({exc.__class__.__name__})")
            continue
        folder_warnings.extend(item_warnings)
        folder_summary_texts.append(text[:240])
        child_chunks = chunk_resource_text(
            resource_id,
            text,
            child_request.chunk_size,
            child_request.chunk_overlap,
            kind=child_request.kind or ResourceKind.UNKNOWN,
        )
        folder_chunks.extend(
            [
                replace(
                    chunk,
                    resource_id=resource_id,
                    metadata={**chunk.metadata, "folder_item": source_item, "folder_item_index": index},
                )
                for chunk in child_chunks
            ]
        )
        indexed_count += 1

    summary = IngestionSummary(
        text_preview=" | ".join(folder_summary_texts[:3])[:240],
        detected_kind=kind,
        extracted_characters=sum(len(item) for item in folder_summary_texts),
        chunk_count=len(folder_chunks),
    )
    metadata_updates: dict[str, object] = {
        "character_count": sum(len(chunk.text) for chunk in folder_chunks),
        "chunk_count": len(folder_chunks),
        "folder_item_count": len(source_items),
        "folder_item_indexed": indexed_count,
        "folder_item_preview": list(source_items[:4]),
        "folder_item_mtimes": current_mtimes,
        "folder_item_failed": folder_failures[:20],
        "folder_item_failed_count": len(folder_failures),
    }
    if folder_truncated:
        metadata_updates["folder_item_truncated"] = True
    registry.attach_chunks(
        resource_id,
        folder_chunks,
        summary=summary.text_preview,
        metadata_updates=metadata_updates,
    )
    registry.mark_indexed(resource_id, index_status=IndexStatus.NOT_INDEXED)
    return IngestionResult(
        record=registry.clone_resource(resource_id),
        chunks=folder_chunks,
        summary=summary,
        warnings=folder_warnings,
    )
