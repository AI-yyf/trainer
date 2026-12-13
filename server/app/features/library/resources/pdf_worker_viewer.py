"""Worker-side viewer operations: document info, bounded page render and page text extraction."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any, cast

from .pdf_worker_base import (
    _MAX_RENDER_PIXELS_SIDE,
    PdfWorkerError,
    _ensure_readable_pdf,
    _import_pymupdf_in_worker,
    compute_safe_render_scale,
)


def _worker_viewer_info(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            metadata = document.metadata or {}
            doc_title = str(metadata.get("title") or "").strip()
            outline: list[dict[str, Any]] = []
            for entry in document.get_toc(simple=True) or []:
                if not isinstance(entry, (list, tuple)) or len(entry) < 3:
                    continue
                level_raw, raw_title, raw_page = entry[0], entry[1], entry[2]
                entry_title = str(raw_title or "").strip()
                try:
                    page_num = int(raw_page)
                    level = int(level_raw)
                except (TypeError, ValueError):
                    continue
                if entry_title and 1 <= page_num <= page_count:
                    outline.append({"title": entry_title, "page": page_num, "level": max(1, level)})
            return {"page_count": page_count, "doc_title": doc_title, "outline": outline}, b""
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_open_failed", f"Could not read PDF: {exc}") from exc

def _worker_viewer_render_page(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    page = int(params.get("page") or 1)
    raw_scale = params.get("scale")
    scale = 1.5 if raw_scale is None else float(raw_scale)
    max_pixels_side = max(1, int(params.get("max_pixels_side") or _MAX_RENDER_PIXELS_SIDE))
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            if page < 1 or page > page_count:
                raise PdfWorkerError(
                    400,
                    "invalid_page",
                    f"Page must be between 1 and {page_count}.",
                )
            page_obj = document.load_page(page - 1)
            rect = page_obj.rect
            raw_width_pt = float(rect.width)
            raw_height_pt = float(rect.height)
            width_pt = round(raw_width_pt, 2)
            height_pt = round(raw_height_pt, 2)
            effective_scale = compute_safe_render_scale(
                raw_width_pt,
                raw_height_pt,
                scale,
                max_pixels_side=max_pixels_side,
            )
            pixmap = page_obj.get_pixmap(
                matrix=pymupdf.Matrix(effective_scale, effective_scale),
                alpha=False,
            )
            # Final defense against MuPDF integer ceiling rounding above max_pixels_side.
            max_rendered = max(int(pixmap.width), int(pixmap.height), 1)
            if max_rendered > max_pixels_side:
                shrunk_scale = effective_scale * (float(max_pixels_side) / float(max_rendered))
                shrunk_scale = max(1.0 / max(raw_width_pt, raw_height_pt, 1.0), shrunk_scale * 0.999)
                pixmap = page_obj.get_pixmap(
                    matrix=pymupdf.Matrix(shrunk_scale, shrunk_scale),
                    alpha=False,
                )
            png_bytes = cast(bytes, pixmap.tobytes("png"))
            return (
                {
                    "width_pt": width_pt,
                    "height_pt": height_pt,
                    "pixel_width": int(pixmap.width),
                    "pixel_height": int(pixmap.height),
                },
                png_bytes,
            )
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_render_failed", f"Could not render PDF page: {exc}") from exc

def _worker_viewer_extract_page_text(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    page = int(params.get("page") or 1)
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            page_count = int(document.page_count)
            if page < 1 or page > page_count:
                raise PdfWorkerError(
                    400,
                    "invalid_page",
                    f"Page must be between 1 and {page_count}.",
                )
            page_obj = document.load_page(page - 1)
            rect = page_obj.rect
            raw_blocks = page_obj.get_text("blocks") or []
            parsed_blocks: list[tuple[float, float, dict[str, Any]]] = []
            for block in raw_blocks:
                if not isinstance(block, (list, tuple)) or len(block) < 7:
                    continue
                x0, y0, x1, y1, raw_text, _block_no, block_type = block[:7]
                if int(block_type) != 0:
                    continue
                cleaned = str(raw_text or "").strip()
                if not cleaned:
                    continue
                parsed_blocks.append(
                    (
                        float(y0),
                        float(x0),
                        {
                            "text": cleaned,
                            "bbox": [
                                round(float(x0), 2),
                                round(float(y0), 2),
                                round(float(x1), 2),
                                round(float(y1), 2),
                            ],
                        },
                    )
                )
            parsed_blocks.sort(key=lambda item: (round(item[0], 1), round(item[1], 1)))
            blocks = [item[2] for item in parsed_blocks]
            full_text = "\n\n".join(str(item["text"]) for item in blocks).strip()
            if not full_text:
                full_text = str(page_obj.get_text("text") or "").strip()
            return (
                {
                    "page": page,
                    "width": round(float(rect.width), 2),
                    "height": round(float(rect.height), 2),
                    "text": full_text,
                    "blocks": blocks,
                },
                b"",
            )
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_text_failed", f"Could not extract PDF text: {exc}") from exc

def _worker_viewer_extract_all_pages_text(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    pdf_path = str(params.get("path") or "")
    try:
        with pymupdf.open(pdf_path) as document:
            _ensure_readable_pdf(document)
            pages: list[list[Any]] = []
            for idx in range(int(document.page_count)):
                page_obj = document.load_page(idx)
                rect = page_obj.rect
                page_text = " ".join(str(page_obj.get_text("text") or "").split())
                pages.append([round(float(rect.width), 2), round(float(rect.height), 2), page_text])
            return {"pages": pages}, b""
    except PdfWorkerError:
        raise
    except Exception as exc:
        raise PdfWorkerError(422, "pdf_search_failed", f"Could not search PDF: {exc}") from exc
