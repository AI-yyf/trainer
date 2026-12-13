"""Text, Markdown, code and image sources.

Split out of ``canonical`` so that module keeps one lane per file: the plain
parsers, the shared Markdown table renderer, the block joiner, the plain-text
preview and asset-reference qualification.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import (
    Iterable,
    Sequence,
)

from .canonical_models import (
    MIME_BY_SUFFIX,
    CanonicalAsset,
)
from .front_matter import strip_front_matter
from .ocr import ocr_image_bytes
from .zip_package import (
    _decode_text,
    _dedupe,
    _safe_original_name,
)

# --------------------------------------------------------------------------- #
# Plain text, Markdown, code, images
# --------------------------------------------------------------------------- #


def _parse_text_like(
    raw: bytes,
    filename: str,
    *,
    markdown: bool,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    text = _decode_text(raw)
    warnings: list[str] = []
    if markdown:
        text = strip_front_matter(text)
    return text.strip(), warnings, [], None, None


def _parse_image(
    raw: bytes,
    filename: str,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    asset = CanonicalAsset(
        filename=f"original-{_safe_original_name(filename)}",
        data=raw,
        source_part="source",
        media_type=MIME_BY_SUFFIX.get(Path(filename).suffix.lower(), ""),
    )
    ocr = ocr_image_bytes(raw)
    title = Path(filename).stem
    body = f"# {title}\n\n![{title}](assets/{asset.filename})"
    warnings = list(ocr.warnings)
    if ocr.text.strip():
        body += f"\n\n## OCR text\n\n{ocr.text.strip()}"
        warnings.insert(0, "Image text was transcribed with Tesseract OCR; verify against the image.")
    else:
        body += (
            "\n\n> This image was stored as a resource. No OCR text was extracted, "
            "so it has no transcribed text."
        )
        if ocr.available:
            warnings.append("Image resources have no OCR text; only the image itself is available.")
    return body, _dedupe(warnings), [asset], None, None


# --------------------------------------------------------------------------- #
# Shared helpers
# --------------------------------------------------------------------------- #


def format_markdown_table(
    rows: Sequence[Sequence[str]],
    *,
    headers: Sequence[str] | None = None,
    fill_empty_headers: bool = False,
    fixed_width: bool = False,
    max_rows: int | None = None,
) -> str:
    """Render a GFM table from rows (first row as header when ``headers`` is None)."""
    if headers is None:
        if not rows:
            return ""
        header_cells = [str(cell) for cell in rows[0]]
        body_rows: Sequence[Sequence[str]] = rows[1:]
    else:
        header_cells = [str(cell) for cell in headers]
        body_rows = rows
    if max_rows is not None:
        body_rows = body_rows[:max_rows]
    if fixed_width:
        width = len(header_cells)
    else:
        width = max([len(header_cells), *(len(row) for row in body_rows)], default=0)
    if width == 0:
        return ""
    padded_header = header_cells[:width] + [""] * max(0, width - len(header_cells))
    if fill_empty_headers:
        padded_header = [
            cell if cell else f"Column {index + 1}"
            for index, cell in enumerate(padded_header)
        ]
    lines = [
        "| " + " | ".join(padded_header) + " |",
        "| " + " | ".join("---" for _ in range(width)) + " |",
    ]
    for row in body_rows:
        cells = [str(cell) for cell in row[:width]]
        cells.extend([""] * max(0, width - len(cells)))
        lines.append("| " + " | ".join(cells) + " |")
    return "\n".join(lines)


def _markdown_table(rows: list[list[str]]) -> str:
    return format_markdown_table(rows)


def _join_blocks(blocks: Iterable[str]) -> str:
    text = "\n\n".join(block for block in blocks if block is not None)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip() + "\n" if text.strip() else ""



def plain_text_preview(markdown: str, max_chars: int = 200) -> str:
    """A readable one-paragraph preview of a Markdown body.

    Resource summaries are rendered as prose in the library; raw Markdown
    control characters and anchor comments would look like source code there.
    """

    text = strip_front_matter(markdown)
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.DOTALL)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", " ", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"^\s{0,3}#{1,6}\s*", "", text, flags=re.MULTILINE)
    text = re.sub(r"^\s{0,3}[>*-]\s+", "", text, flags=re.MULTILINE)
    text = re.sub(r"`+", "", text)
    text = re.sub(r"\*\*|__", "", text)
    # Footnote definitions would otherwise leave a bare ":" in the preview.
    text = re.sub(r"^\s*\[\^[^\]]+\]:\s*", "", text, flags=re.MULTILINE)
    text = re.sub(r"\[\^[^\]]+\]", "", text)
    # Markdown table separators and pipes are syntax, not prose.
    text = re.sub(r"^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*$", "", text, flags=re.MULTILINE)
    text = text.replace("|", " ")
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) <= max_chars:
        return text
    return text[: max_chars - 1].rstrip() + "…"


def _safe_asset_segment(value: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "-", str(value or "")).strip(".-")
    return cleaned or "resource"


def _qualify_asset_refs(body: str, resource_id: str) -> str:
    """Point Markdown image refs at the per-resource asset directory.

    The store writes assets to ``markdown/assets/<resource_id>/`` so two
    resources with the same parser filenames never collide. The Markdown body
    must carry the same qualified path or the reader/preview shows broken
    images.
    """

    segment = _safe_asset_segment(resource_id)
    pattern = re.compile(
        rf"!\[([^\]]*)\]\(assets/(?!{re.escape(segment)}/)([^)/]+)\)"
    )
    return pattern.sub(lambda match: f"![{match.group(1)}](assets/{segment}/{match.group(2)})", body)
