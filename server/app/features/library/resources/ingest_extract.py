"""Per-format text extraction: PDF, EPUB, canonical markdown, spreadsheets, images and code chunking."""
from __future__ import annotations

import io
import logging
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from .canonical import (
    MAX_ZIP_MEMBER_BYTES,
    CanonicalParseError,
    build_canonical_document,
    read_bounded_local_bytes,
    read_epub_package,
    read_zip_member_bounded,
)
from .models import IngestionRequest, ResourceChunk, ResourceKind
from .ocr import ocr_image_bytes
from .pdf_worker import PdfWorkerError, call_pdf_worker
from .preview import get_structured_preview_markdown

logger = logging.getLogger(__name__)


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
