from __future__ import annotations

import asyncio
import re
import unicodedata
from dataclasses import dataclass
from urllib.parse import quote

from .pdf_export_blocks import _split_oversized_cell_text as _split_oversized_cell_text
from .pdf_export_markdown import markdown_to_export_html
from .pdf_worker import (
    DEFAULT_MAX_EXPORT_PAGES,
    DEFAULT_MAX_EXPORT_SECONDS,
    PdfWorkerError,
    call_pdf_worker,
)


class ExportRenderError(ValueError):
    """Typed HTTP-mapped validation error for Markdown/PDF export rendering."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message

@dataclass(frozen=True, slots=True)
class ExportRenderRequest:
    """Validated Markdown/PDF render parameters shared across host and browser export routes."""

    fmt: str
    title: str
    markdown: str
    disposition: str

def safe_unicode_filename_stem(
    raw_name: str,
    *,
    fallback: str = "trainer-notes",
    max_len: int = 100,
    strip_doc_extensions: bool = True,
) -> str:
    """Sanitize a user-provided title/filename stem while preserving all Unicode scripts."""
    normalized = unicodedata.normalize("NFC", str(raw_name or "").strip())
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', "-", normalized)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .-_")
    if strip_doc_extensions and cleaned.lower().endswith((".pdf", ".md", ".markdown")):
        cleaned = cleaned.rsplit(".", 1)[0].strip(" .-_")
    cleaned = cleaned[:max_len].strip(" .-_")
    return cleaned or fallback

def build_export_content_disposition(raw_filename: str, fmt: str) -> str:
    """Build an RFC 5987 Content-Disposition header preserving Unicode filenames across locales."""
    ext = ".pdf" if fmt == "pdf" else ".md"
    safe_stem = safe_unicode_filename_stem(raw_filename, fallback="trainer-notes", max_len=100)
    ascii_stem = re.sub(r"[^A-Za-z0-9._-]+", "-", safe_stem).strip(".-_")[:80] or "trainer-notes"
    return (
        f'attachment; filename="{ascii_stem}{ext}"; '
        f"filename*=UTF-8''{quote(f'{safe_stem}{ext}', safe='')}"
    )

def parse_export_render_payload(body: object) -> ExportRenderRequest:
    """Validate a JSON export payload identically for VS Code host and Chrome Side Panel routes."""
    if not isinstance(body, dict):
        raise ExportRenderError(422, "invalid_json", "Request body must be a JSON object.")
    raw_markdown = body.get("markdown")
    if not isinstance(raw_markdown, str) or not raw_markdown.strip():
        raise ExportRenderError(422, "markdown_required", "Non-empty markdown content is required.")
    if len(raw_markdown) > 500_000:
        raise ExportRenderError(
            413,
            "markdown_too_large",
            "Markdown content exceeds the 500,000 character limit.",
        )
    raw_format = str(body.get("format") or "pdf").strip().lower()
    if raw_format in {"md", "markdown"}:
        fmt = "markdown"
    elif raw_format == "pdf":
        fmt = "pdf"
    else:
        raise ExportRenderError(422, "unsupported_format", f"Unsupported export format: {raw_format}")
    clean_title = " ".join(str(body.get("title") or "").split()).strip()[:200]
    raw_filename = str(body.get("filename") or clean_title or "trainer-notes").strip()
    disposition = build_export_content_disposition(raw_filename, fmt)
    return ExportRenderRequest(
        fmt=fmt,
        title=clean_title,
        markdown=raw_markdown,
        disposition=disposition,
    )

def render_export_bytes(req: ExportRenderRequest) -> tuple[bytes, str]:
    """Render a validated ExportRenderRequest synchronously to ``(content_bytes, media_type)``."""
    if req.fmt == "markdown":
        return req.markdown.encode("utf-8"), "text/markdown; charset=utf-8"
    return render_markdown_pdf_bytes(req.title, req.markdown), "application/pdf"

async def render_export_bytes_async(req: ExportRenderRequest) -> tuple[bytes, str]:
    """Render a validated ExportRenderRequest off the asyncio event loop for PDF output."""
    if req.fmt == "markdown":
        return req.markdown.encode("utf-8"), "text/markdown; charset=utf-8"
    pdf_bytes = await asyncio.to_thread(render_markdown_pdf_bytes, req.title, req.markdown)
    return pdf_bytes, "application/pdf"

def render_markdown_pdf_bytes(
    title: str,
    markdown_text: str,
    *,
    max_pages: int = DEFAULT_MAX_EXPORT_PAGES,
    max_seconds: float = DEFAULT_MAX_EXPORT_SECONDS,
) -> bytes:
    """Render a UTF-8 Markdown document into a compact paginated PDF binary in the isolated worker."""
    html_doc = markdown_to_export_html(title, markdown_text)
    safe_max_pages = max(1, int(max_pages))
    safe_max_seconds = max(0.05, float(max_seconds))
    try:
        _meta, pdf_bytes = call_pdf_worker(
            "export_markdown_pdf",
            {
                "html": html_doc,
                "max_pages": safe_max_pages,
                "max_seconds": safe_max_seconds,
            },
            timeout_seconds=safe_max_seconds + 5.0,
        )
        return pdf_bytes
    except PdfWorkerError as exc:
        raise ExportRenderError(exc.status_code, exc.code, exc.detail) from exc
