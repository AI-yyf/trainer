"""Worker-side canonical PDF extraction: plain page text plus bounded image/table canonicalization."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .pdf_worker_base import (
    _MAX_RENDER_PIXELS_SIDE,
    PdfWorkerError,
    _ensure_readable_pdf,
    _import_pymupdf_in_worker,
    compute_safe_render_scale,
)

_MAX_CANONICAL_SINGLE_IMAGE_BYTES = 16 * 1024 * 1024

_MAX_CANONICAL_TOTAL_BINARY_BYTES = 48 * 1024 * 1024

_MAX_CANONICAL_IMAGES_PER_DOCUMENT = 200

def _worker_extract_plain_pages(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    """Extract raw page text strings (optional 1-based range) and TOC preview without in-process fitz."""
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    raw_start = params.get("start_page")
    raw_end = params.get("end_page")
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            toc_preview: list[dict[str, Any]] = []
            for entry in (document.get_toc(simple=True) or [])[:30]:
                if isinstance(entry, (list, tuple)) and len(entry) >= 3:
                    try:
                        toc_preview.append(
                            {
                                "level": max(1, int(entry[0])),
                                "title": str(entry[1] or "").strip()[:120],
                                "page": int(entry[2]),
                            }
                        )
                    except (TypeError, ValueError):
                        continue
            if page_count <= 0:
                return {"page_count": 0, "start_page": 0, "end_page": 0, "pages": [], "toc_preview": toc_preview}, b""
            actual_start = 1
            actual_end = page_count
            if raw_start is not None:
                actual_start = max(1, min(int(raw_start), page_count))
            if raw_end is not None:
                actual_end = max(actual_start, min(int(raw_end), page_count))
            elif raw_start is not None:
                actual_end = actual_start
            pages: list[str] = []
            for idx in range(actual_start - 1, actual_end):
                pages.append(str(document.load_page(idx).get_text("text") or ""))
            return {
                "page_count": page_count,
                "start_page": actual_start,
                "end_page": actual_end,
                "pages": pages,
                "toc_preview": toc_preview,
            }, b""
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_extract_failed", f"Could not extract PDF pages: {exc}") from exc

def _worker_extract_canonical_pdf(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    """Extract page text, deduplicated embedded images, and bounded scanned-page renders in-worker."""
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    max_ocr_pages = max(1, min(int(params.get("max_ocr_pages") or 20), 50))
    max_binary = min(
        int(params.get("max_total_image_bytes") or _MAX_CANONICAL_TOTAL_BINARY_BYTES),
        _MAX_CANONICAL_TOTAL_BINARY_BYTES,
    )
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            pages: list[str] = []
            warnings: list[str] = []
            page_asset_refs: dict[str, list[str]] = {}
            embedded_assets: list[dict[str, Any]] = []
            scanned_pages: list[dict[str, Any]] = []
            binary_chunks: list[bytes] = []
            binary_total = 0
            seen_xrefs: dict[int, str] = {}
            image_cap_warned = False

            for page_index in range(page_count):
                page = document.load_page(page_index)
                page_number = page_index + 1
                pages.append(str(page.get_text("text") or ""))
                refs: list[str] = []
                for image_index, image in enumerate(page.get_images(full=True), start=1):
                    xref = int(image[0])
                    existing = seen_xrefs.get(xref)
                    if existing:
                        refs.append(existing)
                        continue
                    if len(embedded_assets) >= _MAX_CANONICAL_IMAGES_PER_DOCUMENT:
                        if not image_cap_warned:
                            image_cap_warned = True
                            warnings.append(
                                f"PDF embedded image extraction reached the {_MAX_CANONICAL_IMAGES_PER_DOCUMENT}-image cap."
                            )
                        continue
                    try:
                        extracted = document.extract_image(xref)
                    except Exception:
                        warnings.append(
                            f"Page {page_number}: an embedded image could not be extracted."
                        )
                        continue
                    data = extracted.get("image")
                    extension = str(extracted.get("ext") or "png").lower().lstrip(".")
                    if not isinstance(data, bytes) or not data:
                        warnings.append(f"Page {page_number}: an embedded image was empty.")
                        continue
                    if (
                        len(data) > _MAX_CANONICAL_SINGLE_IMAGE_BYTES
                        or binary_total + len(data) > max_binary
                    ):
                        warnings.append(
                            f"Page {page_number}: an embedded image exceeded the extraction byte limit and was skipped."
                        )
                        continue
                    if extension not in {"png", "jpg", "jpeg", "gif", "webp", "bmp"}:
                        extension = "png"
                    filename = f"page-{page_number:03d}-image-{image_index:03d}.{extension}"
                    offset = binary_total
                    binary_chunks.append(data)
                    binary_total += len(data)
                    embedded_assets.append(
                        {
                            "filename": filename,
                            "page_number": page_number,
                            "extension": extension,
                            "offset": offset,
                            "length": len(data),
                        }
                    )
                    ref = f"![{filename}](assets/{filename})"
                    seen_xrefs[xref] = ref
                    refs.append(ref)
                if refs:
                    page_asset_refs[str(page_number)] = refs

            ocr_limit = 0
            if not any(p.strip() for p in pages):
                ocr_limit = min(page_count, max_ocr_pages)
                for page_index in range(ocr_limit):
                    page = document.load_page(page_index)
                    page_number = page_index + 1
                    rect = page.rect
                    safe_scale = compute_safe_render_scale(
                        rect.width,
                        rect.height,
                        200.0 / 72.0,
                        max_pixels_side=_MAX_RENDER_PIXELS_SIDE,
                    )
                    pixmap = page.get_pixmap(
                        matrix=pymupdf.Matrix(safe_scale, safe_scale),
                        alpha=False,
                    )
                    image_bytes = bytes(pixmap.tobytes("png"))
                    if (
                        len(image_bytes) > _MAX_CANONICAL_SINGLE_IMAGE_BYTES
                        or binary_total + len(image_bytes) > max_binary
                    ):
                        warnings.append(
                            f"Page {page_number}: rendered scan image exceeded the extraction byte limit."
                        )
                        break
                    offset = binary_total
                    binary_chunks.append(image_bytes)
                    binary_total += len(image_bytes)
                    scanned_pages.append(
                        {
                            "page_number": page_number,
                            "filename": f"page-{page_number:03d}.png",
                            "offset": offset,
                            "length": len(image_bytes),
                        }
                    )

            return (
                {
                    "page_count": page_count,
                    "pages": pages,
                    "warnings": warnings,
                    "page_asset_refs": page_asset_refs,
                    "embedded_assets": embedded_assets,
                    "scanned_pages": scanned_pages,
                    "ocr_limit": ocr_limit,
                },
                b"".join(binary_chunks),
            )
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(
            422, "pdf_canonical_failed", f"Could not extract canonical PDF content: {exc}"
        ) from exc

def _filled_rect_is_empty(filled: Any) -> bool:
    if filled is None:
        return True
    is_empty_attr = getattr(filled, "is_empty", None)
    if isinstance(is_empty_attr, bool):
        return is_empty_attr
    width_attr = getattr(filled, "width", None)
    height_attr = getattr(filled, "height", None)
    if width_attr is not None and height_attr is not None:
        try:
            return float(width_attr) <= 0.0 or float(height_attr) <= 0.0
        except (TypeError, ValueError):
            pass
    try:
        if len(filled) >= 4:
            x0, y0, x1, y1 = float(filled[0]), float(filled[1]), float(filled[2]), float(filled[3])
            return (x1 - x0) <= 0.0 or (y1 - y0) <= 0.0
    except (TypeError, ValueError, IndexError):
        return False
    return False
