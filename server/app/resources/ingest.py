"""Unified resource ingestion, extraction, chunking, and URL intake."""

from __future__ import annotations

import io
import logging
import re
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from dataclasses import dataclass, replace
from hashlib import sha256
from pathlib import Path
from typing import Any, Iterable, Protocol

from ..network_fetch import ControlledFetchError, ControlledFetchResponse, fetch_url
from .canonical import (
    MAX_ZIP_MEMBER_BYTES,
    CanonicalParseError,
    build_canonical_document,
    html_to_markdown,
    html_to_text,
    optional_import,
    read_bounded_local_bytes,
    read_epub_package,
    read_zip_member_bounded,
)
from .models import (
    IndexStatus,
    IngestionRequest,
    IngestionResult,
    IngestionSummary,
    IngestStatus,
    ResourceChunk,
    ResourceKind,
    ResourceRecord,
    VisionPayload,
    utc_now,
)
from .ocr import ocr_image_bytes
from .pdf_worker import PdfWorkerError, call_pdf_worker
from .preview import get_structured_preview_markdown

logger = logging.getLogger(__name__)

# Loud, never-silent folder index cap: folders larger than this process the
# first N items and record truncation cleanly in metadata + warnings.
MAX_FOLDER_INGEST_ITEMS = 2000

_BLOCKED_FETCH_CODES = frozenset(
    {
        "unsupported_scheme",
        "userinfo_not_allowed",
        "missing_host",
        "invalid_host",
        "invalid_port",
        "invalid_url",
        "invalid_resolution",
        "dns_no_addresses",
        "dns_too_many_addresses",
        "blocked_address",
        "non_standard_port",
        "redirect_missing_location",
    }
)


_TRAFILATURA_UNSET = object()
_trafilatura_module: Any = _TRAFILATURA_UNSET


def _trafilatura() -> Any | None:
    if _trafilatura_module is not _TRAFILATURA_UNSET:
        return _trafilatura_module
    return optional_import("trafilatura")


@dataclass(slots=True)
class ExtractedContent:
    """Structured content extracted from a web page."""

    title: str
    text: str
    author: str | None
    date: str | None
    url: str


class PdfSourceDetected(ValueError):
    """A fetched URL is a PDF, including URLs without a .pdf suffix."""

    def __init__(self, response: ControlledFetchResponse) -> None:
        super().__init__("The source is a PDF document.")
        self.response = response


class SourceTooLarge(Exception):
    """The page exceeded the web bound and may still be a large PDF."""

    def __init__(self, url: str) -> None:
        super().__init__(f"The source exceeded the web capture size bound: {url}")
        self.url = url


def extract_from_url(url: str, *, network_enabled: bool = False) -> ExtractedContent:
    """Extract readable Markdown text and metadata from a controlled URL fetch."""
    try:
        response = fetch_url(url, network_enabled=network_enabled)
    except ControlledFetchError as exc:
        if exc.code == "response_too_large":
            raise SourceTooLarge(url) from exc
        raise ConnectionError(f"Controlled URL fetch failed ({exc.code}): {url}") from exc

    if response.body.startswith(b"%PDF-"):
        raise PdfSourceDetected(response)
    downloaded = response.body.decode("utf-8", errors="replace")

    markdown_text = ""
    trafilatura = _trafilatura()
    if trafilatura is not None:
        try:
            markdown_text = (
                trafilatura.extract(
                    downloaded,
                    url=response.final_url,
                    output_format="markdown",
                    include_links=True,
                    include_formatting=True,
                    include_tables=True,
                    include_images=False,
                    favor_recall=True,
                )
                or ""
            ).strip()
        except Exception as exc:
            logger.debug("Trafilatura markdown extraction failed: %s", exc)
            markdown_text = ""

    if trafilatura is None:
        result: Any = {
            "title": "",
            "text": _html_to_text(downloaded),
            "author": None,
            "date": None,
        }
    else:
        result = trafilatura.bare_extraction(downloaded, with_metadata=True)
    if result is None:
        raise ValueError(f"No extractable content found at URL: {url}")

    metadata = result if isinstance(result, dict) else result.as_dict()
    stripped_text = (markdown_text or metadata.get("text") or "").strip()
    if not stripped_text:
        raise ValueError(f"Extracted content is empty for URL: {url}")

    return ExtractedContent(
        title=metadata.get("title") or "",
        text=stripped_text,
        author=metadata.get("author"),
        date=metadata.get("date"),
        url=response.final_url,
    )


class ResourceRegistryProtocol(Protocol):
    def register(self, resource: ResourceRecord) -> ResourceRecord:
        ...

    def attach_chunks(
        self,
        resource_id: str,
        chunks: list[ResourceChunk],
        *,
        summary: str | None = None,
        metadata_updates: dict[str, object] | None = None,
    ) -> ResourceRecord:
        ...

    def mark_indexed(self, resource_id: str, *, index_status: IndexStatus) -> ResourceRecord:
        ...

    def clone_resource(self, resource_id: str) -> ResourceRecord:
        ...


class ResourceRegistry:
    """Owned in-memory resource aggregate used by ingest and tests."""

    def __init__(self) -> None:
        self._resources: dict[str, ResourceRecord] = {}
        self._chunks: dict[str, list[ResourceChunk]] = defaultdict(list)

    def register(self, resource: ResourceRecord) -> ResourceRecord:
        resource.updated_at = utc_now()
        self._resources[resource.id] = resource
        return resource

    def get(self, resource_id: str) -> ResourceRecord | None:
        return self._resources.get(resource_id)

    def list_resources(self) -> list[ResourceRecord]:
        return sorted(self._resources.values(), key=lambda item: item.created_at)

    def list_chunks(self, resource_id: str) -> list[ResourceChunk]:
        return sorted(self._chunks.get(resource_id, []), key=lambda item: item.order)

    def attach_chunks(
        self,
        resource_id: str,
        chunks: Iterable[ResourceChunk],
        *,
        ingest_status: IngestStatus = IngestStatus.INGESTED,
        summary: str | None = None,
        metadata_updates: dict[str, object] | None = None,
    ) -> ResourceRecord:
        resource = self._require(resource_id)
        self._chunks[resource_id] = list(chunks)
        resource.ingest_status = ingest_status
        resource.summary = summary or resource.summary
        if metadata_updates:
            resource.metadata.update(metadata_updates)
        resource.updated_at = utc_now()
        return resource

    def mark_indexed(
        self,
        resource_id: str,
        *,
        index_status: IndexStatus,
        metadata_updates: dict[str, object] | None = None,
    ) -> ResourceRecord:
        resource = self._require(resource_id)
        resource.index_status = index_status
        if metadata_updates:
            resource.metadata.update(metadata_updates)
        resource.updated_at = utc_now()
        return resource

    def clone_resource(self, resource_id: str) -> ResourceRecord:
        return replace(self._require(resource_id))

    def _require(self, resource_id: str) -> ResourceRecord:
        resource = self.get(resource_id)
        if resource is None:
            raise KeyError(f"Unknown resource_id: {resource_id}")
        return resource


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


def _build_pdf_paragraph_anchors(pages: list[str]) -> list[dict[str, object]]:
    anchors: list[dict[str, object]] = []
    for page_no, page_text in enumerate(pages, start=1):
        cursor = 0
        for p_idx, block in enumerate(re.split(r"\n\s*\n", page_text), start=1):
            stripped = block.strip()
            if not stripped:
                continue
            pos = page_text.find(stripped, cursor)
            char_offset = pos if pos >= 0 else cursor
            cursor = max(cursor, char_offset + len(stripped))
            anchors.append(
                {
                    "anchor_id": f"¶p{page_no}.{p_idx}@{char_offset}",
                    "kind": "pdf",
                    "page": page_no,
                    "paragraph_index": p_idx,
                    "char_offset": char_offset,
                    "char_length": len(stripped),
                }
            )
    return anchors


def _extract_pdf_text(request: IngestionRequest) -> tuple[str, list[str], dict[str, object]]:
    warnings: list[str] = []
    if request.source_uri and Path(request.source_uri).exists():
        try:
            result, _binary = call_pdf_worker("extract_plain_pages", {"path": str(request.source_uri)})
            raw_pages = result.get("pages")
            if isinstance(raw_pages, list):
                pages = [str(page) for page in raw_pages]
                return "\n\n".join(pages).strip(), warnings, {"paragraph_anchors": _build_pdf_paragraph_anchors(pages)}
        except PdfWorkerError as exc:
            if exc.code != "pymupdf_unavailable":
                raise
    if isinstance(request.content, bytes):
        warnings.append("PyMuPDF unavailable; falling back to byte decode for PDF content.")
        decoded = request.content.decode("utf-8", errors="ignore")
        return decoded, warnings, {"paragraph_anchors": _build_pdf_paragraph_anchors([decoded])}
    warnings.append("PDF ingest ran in stub mode because PyMuPDF was unavailable or the file was missing.")
    text = str(request.content or "")
    anchors = _build_pdf_paragraph_anchors([text]) if text.strip() else []
    return text, warnings, {"paragraph_anchors": anchors}


def _extract_epub_text(request: IngestionRequest) -> tuple[str, list[str], dict[str, object]]:
    """Extract EPUB text and build stable spine + element-path paragraph anchors."""
    warnings: list[str] = []
    archive_source: str | io.BytesIO | None = None
    if Path(request.source_uri).exists():
        archive_source = request.source_uri
    elif isinstance(request.content, bytes):
        archive_source = io.BytesIO(request.content)
    elif isinstance(request.content, str) and request.content.strip():
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n", request.content) if p.strip()]
        anchors: list[dict[str, object]] = [
            {
                "anchor_id": f"¶spine0/body/p[{idx}]@0",
                "kind": "epub",
                "spine_index": 0,
                "spine_id": "inline",
                "element_path": f"/body/p[{idx}]",
                "char_offset": 0,
                "char_length": len(p),
            }
            for idx, p in enumerate(paragraphs, start=1)
        ]
        return request.content.strip(), warnings, {"paragraph_anchors": anchors}

    if archive_source is None:
        warnings.append("EPUB resource had no readable archive path or inline content.")
        return "", warnings, {}

    try:
        with zipfile.ZipFile(archive_source) as archive:
            package = read_epub_package(archive, strict=False)
            if package is None:
                warnings.append("EPUB container.xml or OPF package document is missing or invalid.")
                return "", warnings, {}
            opf_raw = read_zip_member_bounded(
                archive, package.opf_path, max_bytes=MAX_ZIP_MEMBER_BYTES
            )
            content_language: str | None = None
            for elem in ET.fromstring(opf_raw).iter():
                if elem.tag.split("}")[-1] == "language":
                    lang_text = "".join(elem.itertext()).strip()
                    if lang_text:
                        content_language = lang_text
                        break

            extracted_paragraphs: list[str] = []
            anchors = []
            max_epub_total_bytes = MAX_ZIP_MEMBER_BYTES * 2
            epub_bytes_read = len(opf_raw)
            for spine_idx, (idref, chapter_path, _media_type) in enumerate(package.chapter_entries()):
                remaining_budget = max_epub_total_bytes - epub_bytes_read
                if remaining_budget <= 0:
                    warnings.append("EPUB extraction stopped at the total archive byte limit.")
                    break
                try:
                    raw_chapter_bytes = read_zip_member_bounded(
                        archive,
                        chapter_path,
                        max_bytes=min(MAX_ZIP_MEMBER_BYTES, remaining_budget),
                    )
                    epub_bytes_read += len(raw_chapter_bytes)
                    raw_html = raw_chapter_bytes.decode("utf-8", errors="ignore")
                except KeyError:
                    continue
                except ValueError as exc:
                    warnings.append(f"Skipped oversized EPUB chapter {chapter_path}: {exc}")
                    continue
                p_index = 0
                try:
                    chapter_root = ET.fromstring(raw_html)
                    for elem in chapter_root.iter():
                        tag = elem.tag.split("}")[-1].lower()
                        if tag in {"p", "h1", "h2", "h3", "h4", "blockquote", "li"}:
                            text_val = " ".join("".join(elem.itertext()).split()).strip()
                            if not text_val:
                                continue
                            p_index += 1
                            element_path = f"/body/{tag}[{p_index}]"
                            extracted_paragraphs.append(text_val)
                            anchors.append(
                                {
                                    "anchor_id": f"¶spine:{idref}:{element_path}",
                                    "kind": "epub",
                                    "spine_index": spine_idx,
                                    "spine_id": idref,
                                    "href": chapter_path,
                                    "element_path": element_path,
                                    "char_offset": 0,
                                    "char_length": len(text_val),
                                }
                            )
                except Exception as exc:
                    logger.debug("EPUB XHTML XML parse failed, falling back to regex extraction: %s", exc)
                    for block in re.findall(
                        r"<(?:p|h[1-6]|blockquote)[^>]*>(.*?)</(?:p|h[1-6]|blockquote)>",
                        raw_html,
                        flags=re.I | re.S,
                    ):
                        cleaned = " ".join(re.sub(r"<[^>]+>", " ", block).split()).strip()
                        if not cleaned:
                            continue
                        p_index += 1
                        element_path = f"/body/p[{p_index}]"
                        extracted_paragraphs.append(cleaned)
                        anchors.append(
                            {
                                "anchor_id": f"¶spine:{idref}:{element_path}",
                                "kind": "epub",
                                "spine_index": spine_idx,
                                "spine_id": idref,
                                "href": chapter_path,
                                "element_path": element_path,
                                "char_offset": 0,
                                "char_length": len(cleaned),
                            }
                        )
            provenance: dict[str, object] = {"paragraph_anchors": anchors}
            if content_language:
                provenance["content_language"] = content_language
            return "\n\n".join(extracted_paragraphs).strip(), warnings, provenance
    except Exception as exc:
        logger.warning("EPUB parsing failed: %s", exc)
        warnings.append(f"EPUB parsing failed: {exc}")
        return "", warnings, {}


def _extract_canonical_text(request: IngestionRequest) -> tuple[str, list[str], dict[str, object]]:
    path = Path(request.source_uri)
    if not path.is_file():
        return "", [f"Source file is missing: {request.source_uri}"], {}
    try:
        document = build_canonical_document(path, resource_id="ingest-preview")
    except CanonicalParseError as exc:
        return "", [str(exc), *exc.warnings], {}
    provenance: dict[str, object] = {
        "source_type": document.source_type,
        "parser": document.parser,
        "parser_version": document.parser_version,
        "canonical_anchors": [anchor.as_payload() for anchor in document.anchors],
    }
    if document.page_count is not None:
        provenance["page_count"] = document.page_count
    if document.slide_count is not None:
        provenance["slide_count"] = document.slide_count
    return document.body, list(document.warnings), provenance


def _extract_spreadsheet_text(request: IngestionRequest) -> tuple[str, list[str], dict[str, object]]:
    path = Path(request.source_uri)
    if not path.is_file():
        return "", [f"Source file is missing: {request.source_uri}"], {}
    markdown = get_structured_preview_markdown(str(path))
    if not markdown or not markdown.strip():
        return "", [f"Spreadsheet extraction produced no text: {path.name}"], {}
    anchors: list[dict[str, object]] = [
        {
            "anchor_id": f"¶sheet{index}@{match.start()}",
            "kind": "table",
            "page": index,
            "paragraph_index": index,
            "char_offset": match.start(),
            "char_length": len(match.group(1).strip()),
            "heading": match.group(1).strip(),
        }
        for index, match in enumerate(re.finditer(r"^#{1,6}[ \t]+(.+)$", markdown, flags=re.MULTILINE), start=1)
    ]
    return markdown, [], {
        "source_type": path.suffix.lower().lstrip("."),
        "parser": "preview-spreadsheet-v1",
        "paragraph_anchors": anchors,
    }


def _extract_image_stub(request: IngestionRequest, *, vision_enabled: bool) -> tuple[str, list[str]]:
    raw: bytes | None = None
    if isinstance(request.content, bytes):
        raw = request.content
    elif request.content is None:
        try:
            raw = read_bounded_local_bytes(Path(request.source_uri))
        except OSError:
            raw = None
    if raw:
        ocr = ocr_image_bytes(raw)
        if ocr.text.strip():
            warnings = [
                "Image text was transcribed with local Tesseract OCR; verify against the image.",
                *ocr.warnings,
            ]
            if vision_enabled:
                warnings.append("Provider vision can inspect the original image in a later multimodal step.")
            return f"Image resource for {request.source_uri}.\n\nOCR text:\n{ocr.text.strip()}", warnings
    if vision_enabled:
        return (
            f"Image resource placeholder for {request.source_uri}. The provider can inspect this asset in a later multimodal step.",
            [],
        )
    return (
        f"Image resource metadata only for {request.source_uri}. Local OCR produced no text and provider vision is disabled.",
        ["No image text was extracted; only image metadata and a placeholder summary are available."],
    )


def _extract_text(request: IngestionRequest) -> tuple[str, list[str]]:
    if isinstance(request.content, bytes):
        return request.content.decode("utf-8", errors="ignore"), []
    if request.content is not None:
        return request.content, []
    if Path(request.source_uri).exists():
        return Path(request.source_uri).read_text(encoding="utf-8"), []
    return "", ["Text resource had no inline content and no readable file path."]


def _extract_code(request: IngestionRequest) -> tuple[str, list[str]]:
    return _extract_text(request)


def _extract_url(request: IngestionRequest, *, network_fetch_enabled: bool) -> tuple[str, list[str], dict[str, object]]:
    if isinstance(request.content, str):
        return request.content, [], {"status": "provided"}
    network_enabled = bool(request.enable_network) and network_fetch_enabled
    if not network_enabled:
        return (
            f"URL resource placeholder for {request.source_uri}. Network fetch is disabled until a caller opts in.",
            ["URL fetch skipped because network fetch is not enabled by both request and configuration."],
            {"status": "network_disabled", "reason_code": "network_disabled"},
        )
    try:
        response = fetch_url(request.source_uri, network_enabled=network_enabled)
    except ControlledFetchError as exc:
        if exc.code in _BLOCKED_FETCH_CODES:
            return (
                f"URL fetch blocked for {request.source_uri}",
                [f"URL fetch blocked: {exc.code}."],
                {"status": "blocked", "reason_code": exc.code},
            )
        return (
            f"URL fetch failed for {request.source_uri}",
            [f"URL fetch failed: {exc.code}."],
            {"status": "failed", "reason_code": exc.code},
        )
    raw_text = response.body.decode("utf-8", errors="ignore")
    markdown_text, _ = html_to_markdown(raw_text, response.final_url)
    extracted = markdown_text.strip() or _html_to_text(raw_text) or raw_text
    return (
        extracted,
        [],
        {
            "status": "fetched",
            "final_url": response.final_url,
            "fetched_at": response.fetched_at,
            "content_type": response.content_type,
            "source_content_hash": sha256(extracted.strip().encode("utf-8")).hexdigest(),
        },
    )


def _html_to_text(raw: str) -> str:
    return html_to_text(raw, max_chars=8000)


def _chunk_code(resource_id: str, text: str, chunk_size: int) -> list[ResourceChunk]:
    lines = text.splitlines()
    if not lines:
        return [ResourceChunk.create(resource_id=resource_id, order=0, text="", metadata={"kind": ResourceKind.CODE.value})]
    chunks: list[ResourceChunk] = []
    bucket: list[str] = []
    start_line = 1
    current_len = 0
    order = 0
    for line_no, line in enumerate(lines, start=1):
        bucket.append(line)
        current_len += len(line) + 1
        if current_len >= chunk_size:
            chunks.append(
                ResourceChunk.create(
                    resource_id=resource_id,
                    order=order,
                    text="\n".join(bucket),
                    start_line=start_line,
                    end_line=line_no,
                    metadata={"kind": ResourceKind.CODE.value},
                )
            )
            order += 1
            bucket = []
            start_line = line_no + 1
            current_len = 0
    if bucket:
        chunks.append(
            ResourceChunk.create(
                resource_id=resource_id,
                order=order,
                text="\n".join(bucket),
                start_line=start_line,
                end_line=len(lines),
                metadata={"kind": ResourceKind.CODE.value},
            )
        )
    return chunks


__all__ = [
    "ExtractedContent",
    "IngestService",
    "IngestionRequest",
    "IngestionResult",
    "IngestionSummary",
    "MAX_FOLDER_INGEST_ITEMS",
    "PdfSourceDetected",
    "ResourceIngestor",
    "ResourceRegistry",
    "ResourceRegistryProtocol",
    "SourceTooLarge",
    "VisionPayload",
    "chunk_resource_text",
    "detect_resource_kind",
    "extract_from_url",
    "fetch_url",
    "ingest_folder_resource",
]
