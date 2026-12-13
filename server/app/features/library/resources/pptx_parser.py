"""PPTX to canonical Markdown.

Split out of ``canonical`` so that module keeps one lane per file: slide parts,
text bodies, bullets, tables, speaker notes and images are read straight from the
OpenXML package and reported honestly in ``warnings`` when a part is missing.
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
    _dedupe,
    _read_relationships,
    _read_zip_part,
)

# --------------------------------------------------------------------------- #
# PPTX
# --------------------------------------------------------------------------- #


_P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"


def _parse_pptx(
    raw: bytes,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    import io
    import xml.etree.ElementTree as ET

    warnings: list[str] = []
    assets: list[CanonicalAsset] = []
    try:
        archive = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile as exc:
        raise CanonicalParseError("The .pptx package is corrupted and could not be opened.") from exc

    with archive:
        slide_parts = _pptx_slide_parts(archive)
        if not slide_parts:
            raise CanonicalParseError("The .pptx package contains no slides.")
        blocks: list[str] = []
        image_counter = 0
        for slide_number, part in enumerate(slide_parts, start=1):
            data = _read_zip_part(archive, part)
            if data is None:
                warnings.append(f"Slide {slide_number}: package part is missing.")
                continue
            try:
                root = ET.fromstring(data)
            except ET.ParseError:
                warnings.append(f"Slide {slide_number}: not valid XML; skipped.")
                continue
            rels = _read_relationships(
                archive,
                posixpath.join(posixpath.dirname(part), "_rels", posixpath.basename(part) + ".rels"),
            )
            title, body_blocks, image_rels, has_table = _pptx_slide_content(root)
            hidden = str(root.get("show") or "").strip() == "0"
            heading = f"## Slide {slide_number}" + (f" — {title}" if title else "")
            blocks.append(heading)
            if hidden:
                blocks.append("<!-- slide-hidden: true -->")
                warnings.append(f"Slide {slide_number} is hidden in the presentation.")
            blocks.extend(body_blocks)
            if not body_blocks and not has_table:
                warnings.append(f"Slide {slide_number}: no body text (it may be image-only).")
            for rel_id in image_rels:
                target = rels.get(rel_id, "")
                asset = _pptx_image_asset(archive, part, target, image_counter + 1)
                image_counter += 1
                if asset is None:
                    warnings.append(f"Slide {slide_number}: an embedded image could not be extracted.")
                    continue
                assets.append(asset)
                blocks.append(f"![{Path(asset.filename).stem}](assets/{asset.filename})")
            notes = _pptx_speaker_notes(archive, part, rels)
            if notes:
                blocks.append("#### Speaker notes")
                blocks.extend(notes)
            blocks.append("")

        body = _join_blocks(blocks)
        return body, _dedupe(warnings), assets, None, len(slide_parts)


def _pptx_slide_parts(archive: zipfile.ZipFile) -> list[str]:
    parts: list[tuple[int, str]] = []
    for name in archive.namelist():
        match = re.fullmatch(r"ppt/slides/slide(\d+)\.xml", name)
        if match:
            parts.append((int(match.group(1)), name))
    parts.sort(key=lambda item: item[0])
    return [name for _number, name in parts]


def _pptx_slide_content(root: Any) -> tuple[str, list[str], list[str], bool]:
    title = ""
    blocks: list[str] = []
    image_rels: list[str] = []
    has_table = False
    sp_tree = root.find(f"{_P}cSld/{_P}spTree")
    if sp_tree is None:
        return title, blocks, image_rels, has_table
    for shape in list(sp_tree):
        if shape.tag == f"{_P}sp":
            placeholder = shape.find(f"{_P}nvSpPr/{_P}nvPr/{_P}ph")
            placeholder_type = str(placeholder.get("type") or "") if placeholder is not None else ""
            text_body = shape.find(f"{_P}txBody")
            paragraphs = _pptx_paragraphs(text_body)
            if placeholder_type in {"title", "ctrTitle"} and not title:
                title = " ".join(paragraphs).strip()
                continue
            if placeholder_type in {"sldNum", "dt", "ftr"}:
                continue
            blocks.extend(paragraphs)
        elif shape.tag == f"{_P}graphicFrame":
            table = shape.find(f".//{_A}tbl")
            if table is not None:
                has_table = True
                blocks.append(_pptx_table(table))
        elif shape.tag == f"{_P}pic":
            rel_id = _pptx_blip_rel_id(shape)
            if rel_id:
                image_rels.append(rel_id)
        elif shape.tag == f"{_P}grpSp":
            for inner in shape.iter():
                if inner.tag == f"{_P}pic":
                    rel_id = _pptx_blip_rel_id(inner)
                    if rel_id:
                        image_rels.append(rel_id)
    return title, blocks, image_rels, has_table


def _pptx_blip_rel_id(node: Any) -> str:
    blip = node.find(f"{_P}blipFill/{_A}blip")
    if blip is None:
        blip = node.find(f".//{_A}blip")
    if blip is None:
        return ""
    return str(blip.get(f"{_R}embed") or blip.get(f"{_R}link") or "").strip()


def _pptx_paragraphs(text_body: Any) -> list[str]:
    if text_body is None:
        return []
    paragraphs: list[str] = []
    for paragraph in text_body.findall(f"{_A}p"):
        text = _collection_text(paragraph)
        if not text.strip():
            paragraphs.append("")
            continue
        level = 0
        properties = paragraph.find(f"{_A}pPr")
        if properties is not None:
            raw_level = properties.get("lvl")
            if raw_level is None:
                level_node = properties.find(f"{_A}lvl")
                raw_level = (
                    (level_node.get("val") or level_node.text)
                    if level_node is not None
                    else None
                )
            try:
                level = int(raw_level or 0)
            except (TypeError, ValueError):
                level = 0
        bullet = _pptx_has_bullet(paragraph)
        if bullet:
            paragraphs.append(f"{'  ' * max(0, level)}- {text.strip()}")
        else:
            paragraphs.append(text.strip())
    while paragraphs and paragraphs[-1] == "":
        paragraphs.pop()
    return paragraphs


def _pptx_has_bullet(paragraph: Any) -> bool:
    properties = paragraph.find(f"{_A}pPr")
    if properties is None:
        return False
    if properties.find(f"{_A}buNone") is not None:
        return False
    return any(
        properties.find(tag) is not None
        for tag in (f"{_A}buChar", f"{_A}buAutoNum", f"{_A}buBlip")
    )


def _collection_text(node: Any) -> str:
    parts: list[str] = []
    for child in node.iter():
        if child.tag == f"{_A}t":
            parts.append(child.text or "")
        elif child.tag == f"{_A}br":
            parts.append("  \n")
        elif child.tag == f"{_A}tab":
            parts.append("\t")
    return "".join(parts)


def _pptx_table(table: Any) -> str:
    rows: list[list[str]] = []
    for row in table.findall(f"{_A}tr"):
        cells: list[str] = []
        for cell in row.findall(f"{_A}tc"):
            text = _collection_text(cell).strip()
            cells.append(" ".join(text.split()).replace("|", "\\|"))
        if cells:
            rows.append(cells)
    return _markdown_table(rows)


def _pptx_speaker_notes(archive: zipfile.ZipFile, slide_part: str, rels: dict[str, str]) -> list[str]:
    notes_part = ""
    for _rel_id, target in rels.items():
        if target and "notesSlide" in target:
            notes_part = posixpath.normpath(posixpath.join(posixpath.dirname(slide_part), target))
            break
    if not notes_part:
        return []
    data = _read_zip_part(archive, notes_part)
    if data is None:
        return []
    import xml.etree.ElementTree as ET

    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return []
    notes: list[str] = []
    for shape in root.iter(f"{_P}sp"):
        placeholder = shape.find(f"{_P}nvSpPr/{_P}nvPr/{_P}ph")
        placeholder_type = str(placeholder.get("type") or "") if placeholder is not None else ""
        if placeholder_type in {"sldNum", "sldImg", "hdr", "ftr", "dt"}:
            continue
        paragraphs = _pptx_paragraphs(shape.find(f"{_P}txBody"))
        for paragraph in paragraphs:
            if paragraph.strip():
                notes.append(paragraph.strip())
    return notes


def _pptx_image_asset(
    archive: zipfile.ZipFile,
    slide_part: str,
    target: str,
    counter: int,
) -> CanonicalAsset | None:
    if not target:
        return None
    part = posixpath.normpath(posixpath.join(posixpath.dirname(slide_part), target))
    data = _read_zip_part(archive, part)
    if data is None:
        return None
    suffix = Path(part).suffix.lower() or ".bin"
    filename = f"slide-image-{counter:03d}{suffix}"
    return CanonicalAsset(filename=filename, data=data, source_part=part, media_type=MIME_BY_SUFFIX.get(suffix, ""))
