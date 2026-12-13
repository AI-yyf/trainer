"""Worker-side Markdown-to-PDF export with page and wall-clock caps."""
from __future__ import annotations

import io
import time
from collections.abc import Mapping
from typing import Any, cast

from .pdf_worker_base import PdfWorkerError, _import_pymupdf_in_worker
from .pdf_worker_canonical import _filled_rect_is_empty

DEFAULT_MAX_EXPORT_PAGES = 250

DEFAULT_MAX_EXPORT_SECONDS = 25.0

_MAX_CONSECUTIVE_EMPTY_EXPORT_PAGES = 3

def _worker_export_markdown_pdf(params: Mapping[str, Any]) -> tuple[dict[str, Any], bytes]:
    pymupdf = _import_pymupdf_in_worker()
    html_doc = str(params.get("html") or "")
    max_pages = max(1, int(params.get("max_pages") or DEFAULT_MAX_EXPORT_PAGES))
    max_seconds = max(0.05, float(params.get("max_seconds") or DEFAULT_MAX_EXPORT_SECONDS))
    deadline = time.monotonic() + max_seconds

    story = pymupdf.Story(html=html_doc)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (42, 42, -42, -42)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    page_count = 0
    consecutive_empty = 0
    more: Any = True
    try:
        while more:
            if time.monotonic() > deadline:
                raise PdfWorkerError(
                    504,
                    "pdf_export_timeout",
                    f"PDF export exceeded the {max_seconds:.1f}s render time budget.",
                )
            if page_count >= max_pages:
                raise PdfWorkerError(
                    422,
                    "pdf_export_page_limit_exceeded",
                    f"PDF export exceeded the {max_pages}-page safety limit.",
                )
            dev = writer.begin_page(mediabox)
            more, filled = story.place(where)
            story.draw(dev, None)
            writer.end_page()
            page_count += 1
            if more and _filled_rect_is_empty(filled):
                consecutive_empty += 1
                if consecutive_empty >= _MAX_CONSECUTIVE_EMPTY_EXPORT_PAGES:
                    raise PdfWorkerError(
                        422,
                        "pdf_export_layout_stalled",
                        "PDF export layout failed to make pagination progress.",
                    )
            else:
                consecutive_empty = 0
    finally:
        writer.close()

    if time.monotonic() > deadline:
        raise PdfWorkerError(
            504,
            "pdf_export_timeout",
            f"PDF export exceeded the {max_seconds:.1f}s render time budget.",
        )

    doc = pymupdf.open(stream=buf.getvalue(), filetype="pdf")
    try:
        doc.subset_fonts()
        pdf_bytes = cast(bytes, doc.tobytes(deflate=True, garbage=3))
        return {"page_count": int(doc.page_count)}, pdf_bytes
    finally:
        doc.close()
