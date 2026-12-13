"""DOCX to canonical Markdown.

Split out of ``canonical`` so that module keeps one lane per file: paragraphs,
headings, tables, footnotes and images are read straight from the OpenXML package
with ``zipfile`` + ``ElementTree``, so conversion never depends on an optional
third-party converter being installed.
"""

from __future__ import annotations

import posixpath
import re
import zipfile
from pathlib import Path
from typing import Any

from .canonical_models import (
    MIME_BY_SUFFIX,
    CanonicalAsset,
    CanonicalParseError,
)
from .text_assets import (
    _join_blocks,
    _markdown_table,
)
from .zip_package import (
    _A,
    _R,
    _V,
    _W,
    _read_relationships,
    _read_zip_part,
)

# --------------------------------------------------------------------------- #
# DOCX
# --------------------------------------------------------------------------- #


def _parse_docx(
    raw: bytes,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    import io
    import xml.etree.ElementTree as ET

    warnings: list[str] = []
    assets: list[CanonicalAsset] = []
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile as exc:
        raise CanonicalParseError("The .docx package is corrupted and could not be opened.") from exc

    with archive:
        document_xml = _read_zip_part(archive, "word/document.xml")
        if document_xml is None:
            raise CanonicalParseError("The .docx package has no word/document.xml part.")
        rels = _read_relationships(archive, "word/_rels/document.xml.rels")
        footnotes = _docx_footnotes(archive)
        try:
            root = ET.fromstring(document_xml)
        except ET.ParseError as exc:
            raise CanonicalParseError("The .docx document body is not valid XML.") from exc

        body_node = root.find(f"{_W}body")
        if body_node is None:
            raise CanonicalParseError("The .docx document has no body.")

        blocks: list[str] = []
        image_counter = 0
        footnote_refs: list[str] = []
        for child in list(body_node):
            if child.tag == f"{_W}p":
                text, images, refs = _docx_paragraph(child, rels)
                footnote_refs.extend(refs)
                style = _docx_paragraph_style(child)
                level = _heading_level(style)
                stripped = text.strip()
                if level and stripped:
                    blocks.append(f"{'#' * level} {stripped}")
                elif stripped:
                    blocks.append(stripped)
                elif blocks and blocks[-1] != "":
                    blocks.append("")
                for image in images:
                    image_counter += 1
                    asset = _docx_image_asset(archive, image, image_counter)
                    if asset is None:
                        warnings.append(f"Could not extract an embedded image ({image or 'unknown relationship'}).")
                        continue
                    assets.append(asset)
                    blocks.append(f"![{Path(asset.filename).stem}](assets/{asset.filename})")
            elif child.tag == f"{_W}tbl":
                table = _docx_table(child, rels)
                if table:
                    blocks.append(table)
        if footnote_refs:
            blocks.append("## Footnotes")
            for ref in dict.fromkeys(footnote_refs):
                text = footnotes.get(ref, "").strip()
                if text:
                    blocks.append(f"[^{ref}]: {text}")

        body = _join_blocks(blocks)
        if not body.strip():
            warnings.append("The document contains no paragraph text.")
        if any(not footnote_refs and note for note in footnotes.values()):
            warnings.append("Footnotes were found but not referenced from the document body.")
        page_count = _docx_page_count(archive)
        return body, warnings, assets, page_count, None


def _docx_paragraph(
    paragraph: Any,
    rels: dict[str, str],
) -> tuple[str, list[str], list[str]]:
    parts: list[str] = []
    images: list[str] = []
    footnote_refs: list[str] = []

    def walk(node: Any) -> None:
        for child in node:
            tag = child.tag
            if tag == f"{_W}r":
                for sub in child:
                    if sub.tag == f"{_W}t":
                        parts.append(sub.text or "")
                    elif sub.tag == f"{_W}tab":
                        parts.append("\t")
                    elif sub.tag in {f"{_W}br", f"{_W}cr"}:
                        parts.append("  \n")
                for sub in child.iter(f"{_W}footnoteReference"):
                    ref = str(sub.get(f"{_W}id") or "").strip()
                    if ref:
                        footnote_refs.append(ref)
                        parts.append(f"[^{ref}]")
                for drawing in child:
                    if drawing.tag in {f"{_W}drawing", f"{_W}pict"}:
                        for blip in drawing.iter(f"{_A}blip"):
                            rel_id = str(blip.get(f"{_R}embed") or blip.get(f"{_R}link") or "").strip()
                            if rel_id:
                                images.append(rel_id)
                        for image_data in drawing.iter(f"{_V}imagedata"):
                            rel_id = str(image_data.get(f"{_R}id") or "").strip()
                            if rel_id:
                                images.append(rel_id)
            elif tag == f"{_W}hyperlink":
                label = "".join(str(item.text or "") for item in child.iter(f"{_W}t")).strip()
                rel_id = str(child.get(f"{_R}id") or "").strip()
                target = rels.get(rel_id, "")
                if label:
                    parts.append(f"[{label}]({target})" if target else label)
            elif tag in {f"{_W}drawing", f"{_W}pict"}:
                for blip in child.iter(f"{_A}blip"):
                    rel_id = str(blip.get(f"{_R}embed") or blip.get(f"{_R}link") or "").strip()
                    if rel_id:
                        images.append(rel_id)
                for image_data in child.iter(f"{_V}imagedata"):
                    rel_id = str(image_data.get(f"{_R}id") or "").strip()
                    if rel_id:
                        images.append(rel_id)
            elif tag in {f"{_W}ins", f"{_W}smartTag", f"{_W}sdt", f"{_W}sdtContent"}:
                walk(child)

    walk(paragraph)
    return "".join(parts), images, footnote_refs


def _docx_paragraph_style(paragraph: Any) -> str:
    style = paragraph.find(f"{_W}pPr/{_W}pStyle")
    if style is None:
        return ""
    return str(style.get(f"{_W}val") or "")


def _heading_level(style: str) -> int:
    normalized = style.strip().lower().replace(" ", "")
    if not normalized:
        return 0
    if normalized in {"title"}:
        return 1
    match = re.fullmatch(r"heading(\d+)", normalized)
    if match:
        # The Word "Title" style is the document title (H1), so section
        # headings shift down one level and the hierarchy stays intact.
        return max(1, min(6, int(match.group(1)) + 1))
    match = re.fullmatch(r"h(\d+)", normalized)
    if match:
        return max(1, min(6, int(match.group(1))))
    return 0


def _docx_table(table: Any, rels: dict[str, str]) -> str:
    rows: list[list[str]] = []
    for row in table.findall(f"{_W}tr"):
        cells: list[str] = []
        for cell in row.findall(f"{_W}tc"):
            texts: list[str] = []
            for paragraph in cell.findall(f"{_W}p"):
                text, _images, _refs = _docx_paragraph(paragraph, rels)
                if text.strip():
                    texts.append(text.strip())
            cells.append(" ".join(texts).replace("|", "\\|"))
        if cells:
            rows.append(cells)
    return _markdown_table(rows)


def _docx_footnotes(archive: zipfile.ZipFile) -> dict[str, str]:
    raw = _read_zip_part(archive, "word/footnotes.xml")
    if raw is None:
        return {}
    import xml.etree.ElementTree as ET

    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return {}
    notes: dict[str, str] = {}
    for note in root.findall(f"{_W}footnote"):
        note_id = str(note.get(f"{_W}id") or "").strip()
        if not note_id or note_id.startswith("-"):
            continue
        text = " ".join(
            "".join(str(item.text or "") for item in paragraph.iter(f"{_W}t")).strip()
            for paragraph in note.findall(f"{_W}p")
        ).strip()
        if text:
            notes[note_id] = text
    return notes


def _docx_image_asset(archive: zipfile.ZipFile, rel_id: str, counter: int) -> CanonicalAsset | None:
    # ``rel_id`` is resolved through the relationships map by the caller's
    # archive read; DOCX relationships target ``media/*`` inside the package.
    rels = _read_relationships(archive, "word/_rels/document.xml.rels")
    target = rels.get(rel_id, "")
    if not target:
        return None
    part = posixpath.normpath(posixpath.join("word", target))
    data = _read_zip_part(archive, part)
    if data is None:
        return None
    suffix = Path(part).suffix.lower() or ".bin"
    filename = f"docx-image-{counter:03d}{suffix}"
    return CanonicalAsset(filename=filename, data=data, source_part=part, media_type=MIME_BY_SUFFIX.get(suffix, ""))


def _docx_page_count(archive: zipfile.ZipFile) -> int | None:
    raw = _read_zip_part(archive, "docProps/app.xml")
    if raw is None:
        return None
    match = re.search(rb"<Pages>(\d+)</Pages>", raw)
    return int(match.group(1)) if match else None
