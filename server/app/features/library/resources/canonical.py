"""Canonical Markdown documents for imported sources.

Every document resource (DOCX / PPTX / PDF / HTML / Markdown / text / code /
image) is digested into one stable Markdown document with YAML front matter.
The original file is kept untouched; search, reading, citations, training
cards and agent context consume the Markdown body.

The parsers here are intentionally self-contained: OpenXML packages are read
with ``zipfile`` + ``ElementTree`` so DOCX/PPTX conversion does not depend on
an optional third-party converter being present at runtime, and PDF text uses
PyMuPDF when available.  Every parser reports what it could not do in
``warnings`` instead of fabricating content.
"""

from __future__ import annotations

import logging
import re
from datetime import (
    datetime,
    timezone,
)
from pathlib import Path

from .anchors import (
    _looks_like_markdown_heading,
    anchors_for_body,
)
from .canonical_models import (
    CANONICAL_PARSER_VERSION,
    LEGACY_OFFICE_SUFFIXES,
    MIME_BY_SUFFIX,
    PARSER_BY_SOURCE_TYPE,
    SOURCE_TYPE_BY_SUFFIX,
    CanonicalAsset,
    CanonicalDocument,
    CanonicalParseError,
    DocumentAnchor,
)
from .docx_parser import _parse_docx
from .epub_parser import (
    EpubPackage,
    _parse_epub,
    read_epub_package,
)
from .front_matter import (
    FRONT_MATTER_PATTERN,
    read_front_matter,
    render_front_matter,
    strip_front_matter,
)
from .html_parser import (
    _parse_html,
    html_to_markdown,
    html_to_text,
)
from .io_bounded import (
    MAX_LOCAL_RESOURCE_BYTES,
    MAX_PDF_STREAM_DECOMPRESSED_BYTES,
    MAX_PDF_TOTAL_DECOMPRESSED_BYTES,
    MAX_ZIP_MEMBER_BYTES,
    optional_import,
    read_bounded_local_bytes,
    read_zip_member_bounded,
)
from .pdf_parser import _parse_pdf
from .pdf_text import (
    extract_pdf_literal_text,
    extract_pdf_stream_texts,
)
from .pptx_parser import _parse_pptx
from .text_assets import (
    _parse_image,
    _parse_text_like,
    _qualify_asset_refs,
    format_markdown_table,
    plain_text_preview,
)
from .zip_package import (
    _safe_original_name,
    _sha256_hex,
)

logger = logging.getLogger(__name__)


# --------------------------------------------------------------------------- #
# Public entry point
# --------------------------------------------------------------------------- #


def source_type_for_path(path: str | Path) -> str | None:
    return SOURCE_TYPE_BY_SUFFIX.get(Path(path).suffix.lower())


def canonicalizable(path: str | Path) -> bool:
    return source_type_for_path(path) is not None


_H1_LINE = re.compile(r"^#\s+(.+?)\s*$", re.MULTILINE)
_HEADING_LINE = re.compile(r"^(#{1,6})\s+")


def normalize_canonical_body(body: str, title: str = "") -> str:
    """Make one canonical Markdown body worth reading and citing.

    The parsers already produce structure; this pass removes conversion noise
    and gives every document the same shape: one H1, no duplicate title line,
    no triple blank runs, no trailing whitespace, stable line endings.
    """

    normalized = (
        body.replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\ufeff", "")
        .replace("\u200b", "")
    )
    lines = [line.rstrip() for line in normalized.split("\n")]
    # Collapse runs of blank lines to one separator (two newlines).
    compact: list[str] = []
    blank = False
    for line in lines:
        if not line.strip():
            if not blank and compact:
                compact.append("")
            blank = True
            continue
        compact.append(line)
        blank = False
    normalized = "\n".join(compact).strip()

    h1_matches = list(_H1_LINE.finditer(normalized))
    if not h1_matches:
        heading = title.strip() or "Untitled"
        normalized = f"# {heading}\n\n{normalized}".strip()
        h1_matches = list(_H1_LINE.finditer(normalized))
    elif len(h1_matches) > 1:
        # Keep the first H1; demote later H1s so the document has one title.
        first_start = h1_matches[0].start()
        head = normalized[:first_start]
        tail_lines = normalized[first_start:].split("\n")
        for index in range(1, len(tail_lines)):
            if re.match(r"^#\s+", tail_lines[index]):
                tail_lines[index] = "#" + tail_lines[index]
        normalized = head + "\n".join(tail_lines)

    # A parser frequently emits the title twice: as H1 and as the first body
    # paragraph. Keep the heading only.
    lines = normalized.split("\n")
    first_h1 = _H1_LINE.match(lines[0]) if lines else None
    if first_h1 is not None:
        title_text = first_h1.group(1).strip()
        cursor = 1
        while cursor < len(lines) and not lines[cursor].strip():
            cursor += 1
        if cursor < len(lines) and lines[cursor].strip() == title_text:
            lines.pop(cursor)
            while cursor < len(lines) and not lines[cursor].strip():
                lines.pop(cursor)
    return "\n".join(lines).strip()


def build_canonical_document(
    path: str | Path,
    *,
    resource_id: str,
    imported_at: str | None = None,
    version_id: str = "",
    content_hash: str = "",
    source_url: str = "",
    original_name: str | None = None,
) -> CanonicalDocument:
    """Digest one local source file into its canonical Markdown document."""

    source = Path(path)
    suffix = source.suffix.lower()
    if suffix in LEGACY_OFFICE_SUFFIXES:
        replacement = LEGACY_OFFICE_SUFFIXES[suffix]
        raise CanonicalParseError(
            f"Legacy {suffix} files are not supported; save the file as {replacement} and import it again."
        )
    source_type = SOURCE_TYPE_BY_SUFFIX.get(suffix)
    if source_type is None:
        raise CanonicalParseError(f"Unsupported document type: {suffix or source.name}")
    try:
        raw = read_bounded_local_bytes(source)
    except OSError as exc:
        raise CanonicalParseError(f"Could not read the source file: {exc}") from exc

    imported = imported_at or datetime.now(timezone.utc).isoformat()
    filename = _safe_original_name(original_name or source.name)

    if source_type == "docx":
        body, warnings, assets, page_count, slide_count = _parse_docx(raw)
    elif source_type == "pptx":
        body, warnings, assets, page_count, slide_count = _parse_pptx(raw)
    elif source_type == "pdf":
        body, warnings, assets, page_count, slide_count = _parse_pdf(source, raw)
    elif source_type == "epub":
        body, warnings, assets, page_count, slide_count = _parse_epub(raw)
    elif source_type == "html":
        body, warnings, assets, page_count, slide_count = _parse_html(raw, source_url or source.as_uri())
    elif source_type == "image":
        body, warnings, assets, page_count, slide_count = _parse_image(raw, filename)
    elif source_type == "markdown":
        body, warnings, assets, page_count, slide_count = _parse_text_like(raw, filename, markdown=True)
        if not source_url:
            metadata = read_front_matter(raw.decode("utf-8-sig", errors="replace"))
            captured_source = metadata.get("source")
            if (
                metadata.get("captured_at")
                and metadata.get("capture_kind") in ("web", "pdf", "github_repo", "gitee_repo", "gitlab_repo")
                and isinstance(captured_source, str)
                and captured_source.lower().startswith(("http://", "https://"))
            ):
                source_url = captured_source
    else:
        body, warnings, assets, page_count, slide_count = _parse_text_like(raw, filename, markdown=False)

    body = _qualify_asset_refs(body, resource_id)
    body = normalize_canonical_body(body, filename.rsplit(".", 1)[0])
    anchors = anchors_for_body(body, source_type)
    markdown_hash = f"sha256:{_sha256_hex(body.encode('utf-8'))}"

    if not body.strip():
        detail = warnings[0] if warnings else "The parser produced no readable text."
        raise CanonicalParseError(f"Could not extract text from {filename}: {detail}", warnings=warnings)

    return CanonicalDocument(
        resource_id=resource_id,
        source_type=source_type,
        parser=PARSER_BY_SOURCE_TYPE[source_type],
        parser_version=CANONICAL_PARSER_VERSION,
        body=body,
        original_filename=filename,
        original_mime=MIME_BY_SUFFIX.get(suffix, "application/octet-stream"),
        original_size=len(raw),
        # md-only: identity is the canonical Markdown, not the binary source.
        content_hash=markdown_hash,
        imported_at=imported,
        version_id=version_id,
        source_url=source_url,
        page_count=page_count,
        slide_count=slide_count,
        warnings=warnings,
        assets=assets,
        anchors=anchors,
    )


def build_canonical_from_text(
    text: str,
    *,
    resource_id: str,
    original_filename: str,
    source_url: str = "",
    source_type: str = "html",
    imported_at: str | None = None,
    version_id: str = "",
    content_hash: str = "",
    warnings: list[str] | None = None,
) -> CanonicalDocument:
    """Build a canonical document from already extracted text (URL captures)."""

    body = text.strip()
    if body and not _looks_like_markdown_heading(body):
        body = f"# {original_filename.rsplit('.', 1)[0]}\n\n{body}"
    if not body:
        raise CanonicalParseError(
            "The source produced no readable text.",
            warnings=list(warnings or []),
        )
    filename = _safe_original_name(original_filename)
    body = normalize_canonical_body(body, filename.rsplit(".", 1)[0])
    markdown_hash = f"sha256:{_sha256_hex(body.encode('utf-8'))}"
    return CanonicalDocument(
        resource_id=resource_id,
        source_type=source_type,
        parser=PARSER_BY_SOURCE_TYPE.get(source_type, "html-v1"),
        parser_version=CANONICAL_PARSER_VERSION,
        body=body,
        original_filename=filename,
        original_mime=MIME_BY_SUFFIX.get(Path(filename).suffix.lower(), "text/markdown"),
        original_size=len(body.encode("utf-8")),
        content_hash=markdown_hash,
        imported_at=imported_at or datetime.now(timezone.utc).isoformat(),
        version_id=version_id,
        source_url=source_url,
        warnings=list(warnings or []),
        anchors=anchors_for_body(body, source_type),
    )


__all__ = [
    "CANONICAL_PARSER_VERSION",
    "CanonicalAsset",
    "CanonicalDocument",
    "CanonicalParseError",
    "DocumentAnchor",
    "EpubPackage",
    "FRONT_MATTER_PATTERN",
    "LEGACY_OFFICE_SUFFIXES",
    "MAX_LOCAL_RESOURCE_BYTES",
    "MAX_PDF_STREAM_DECOMPRESSED_BYTES",
    "MAX_PDF_TOTAL_DECOMPRESSED_BYTES",
    "MAX_ZIP_MEMBER_BYTES",
    "MIME_BY_SUFFIX",
    "PARSER_BY_SOURCE_TYPE",
    "SOURCE_TYPE_BY_SUFFIX",
    "anchors_for_body",
    "build_canonical_document",
    "build_canonical_from_text",
    "canonicalizable",
    "extract_pdf_literal_text",
    "extract_pdf_stream_texts",
    "format_markdown_table",
    "html_to_markdown",
    "html_to_text",
    "normalize_canonical_body",
    "optional_import",
    "plain_text_preview",
    "read_bounded_local_bytes",
    "read_epub_package",
    "read_front_matter",
    "read_zip_member_bounded",
    "render_front_matter",
    "source_type_for_path",
    "strip_front_matter",
]
