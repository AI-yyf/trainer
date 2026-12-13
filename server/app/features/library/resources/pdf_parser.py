"""PDF to canonical Markdown through the isolated worker.

Split out of ``canonical`` so that module keeps one lane per file: extraction runs
in the out-of-process pdf worker (never in-process PyMuPDF), and a scanned page
falls back to OCR instead of fabricating text.
"""

from __future__ import annotations

import logging
from pathlib import Path

from .canonical_models import (
    MIME_BY_SUFFIX,
    CanonicalAsset,
    CanonicalParseError,
)
from .ocr import ocr_image_bytes
from .pdf_text import (
    _normalize_pdf_text,
    _pdf_text_from_bytes,
)
from .pdf_worker import (
    PdfWorkerError,
    call_pdf_worker,
)
from .text_assets import _join_blocks
from .zip_package import _dedupe

logger = logging.getLogger(__name__)


# --------------------------------------------------------------------------- #
# PDF
# --------------------------------------------------------------------------- #


def _parse_pdf(
    source: Path,
    raw: bytes,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    warnings: list[str] = []
    pages: list[str] = []
    assets: list[CanonicalAsset] = []
    page_asset_refs: dict[int, list[str]] = {}
    ocr_used = False
    try:
        worker_result, worker_binary = call_pdf_worker(
            "extract_canonical_pdf",
            {"path": str(source), "max_ocr_pages": 20},
            timeout_seconds=45.0,
        )
        raw_pages = worker_result.get("pages")
        if isinstance(raw_pages, list):
            pages = [str(item or "") for item in raw_pages]
        raw_warnings = worker_result.get("warnings")
        if isinstance(raw_warnings, list):
            warnings.extend(str(item) for item in raw_warnings if str(item))
        raw_refs = worker_result.get("page_asset_refs")
        if isinstance(raw_refs, dict):
            for raw_page_num, refs_list in raw_refs.items():
                try:
                    page_num = int(raw_page_num)
                except (TypeError, ValueError):
                    continue
                if isinstance(refs_list, list):
                    page_asset_refs[page_num] = [str(ref) for ref in refs_list if str(ref)]
        raw_embedded = worker_result.get("embedded_assets")
        if isinstance(raw_embedded, list):
            for entry in raw_embedded:
                if not isinstance(entry, dict):
                    continue
                offset = int(entry.get("offset") or 0)
                length = int(entry.get("length") or 0)
                if offset < 0 or length <= 0 or offset + length > len(worker_binary):
                    continue
                filename = str(entry.get("filename") or "").strip()
                page_number = int(entry.get("page_number") or 1)
                extension = str(entry.get("extension") or "png").lower().lstrip(".")
                if not filename:
                    continue
                assets.append(
                    CanonicalAsset(
                        filename=filename,
                        data=worker_binary[offset : offset + length],
                        source_part=f"page {page_number}",
                        media_type=MIME_BY_SUFFIX.get(f".{extension}", "image/png"),
                    )
                )
        raw_scanned = worker_result.get("scanned_pages")
        if isinstance(raw_scanned, list) and raw_scanned:
            ocr_pages: list[str] = []
            ocr_limit = int(worker_result.get("ocr_limit") or len(raw_scanned))
            total_page_count = int(worker_result.get("page_count") or len(pages))
            for entry in raw_scanned:
                if not isinstance(entry, dict):
                    continue
                offset = int(entry.get("offset") or 0)
                length = int(entry.get("length") or 0)
                if offset < 0 or length <= 0 or offset + length > len(worker_binary):
                    continue
                page_number = int(entry.get("page_number") or 1)
                filename = str(entry.get("filename") or f"page-{page_number:03d}.png")
                image_bytes = worker_binary[offset : offset + length]
                assets.append(
                    CanonicalAsset(
                        filename=filename,
                        data=image_bytes,
                        source_part=f"page {page_number}",
                        media_type="image/png",
                    )
                )
                page_asset_refs.setdefault(page_number, []).insert(
                    0, f"![page {page_number}](assets/{filename})"
                )
                result = ocr_image_bytes(image_bytes)
                warnings.extend(result.warnings)
                ocr_pages.append(result.text)
                if result.text.strip():
                    ocr_used = True
            if ocr_used:
                pages = ocr_pages
                if total_page_count > ocr_limit:
                    warnings.append(
                        f"OCR covered the first {ocr_limit} pages of {total_page_count}; "
                        "later pages remain untranscribed."
                    )
    except PdfWorkerError as exc:
        logger.debug("PDF worker canonical extraction failed (%s): %s", exc.code, exc.detail)
        pages = []
    except Exception as exc:
        logger.debug("Suppressed exception in canonical PDF worker path: %s", exc)
        pages = []
    if not pages:
        pages = _pdf_text_from_bytes(raw)
        if pages:
            warnings.append("PDF text was recovered with the byte-scan fallback; layout may be approximate.")
    if not pages:
        raise CanonicalParseError(
            "Could not read a text layer from this PDF, and OCR did not produce text; "
            "the document may be a scan or Tesseract may be unavailable."
        )
    if not ocr_used and not any(page.strip() for page in pages):
        raise CanonicalParseError(
            "This PDF has no text layer (it looks like a scan), and OCR did not produce text."
        )

    blocks: list[str] = []
    for page_number, page_text in enumerate(pages, start=1):
        blocks.append(f"<!-- page: {page_number} -->")
        stripped = page_text.strip()
        if not stripped:
            warnings.append(
                f"Page {page_number}: no text layer or OCR text was found."
            )
            for ref in page_asset_refs.get(page_number, []):
                blocks.append(ref)
                blocks.append("")
            continue
        blocks.append(_normalize_pdf_text(stripped))
        for ref in page_asset_refs.get(page_number, []):
            blocks.append("")
            blocks.append(ref)
        blocks.append("")
    if ocr_used:
        warnings.insert(0, "Scanned PDF text was transcribed with Tesseract OCR; verify against the page image.")
    return _join_blocks(blocks), _dedupe(warnings), assets, len(pages), None
