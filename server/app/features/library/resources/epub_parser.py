"""EPUB to canonical Markdown.

Split out of ``canonical`` so that module keeps one lane per file: the OPF package
model, spine ordering, chapter XHTML conversion and table rendering.
"""

from __future__ import annotations

import logging
import posixpath
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .canonical_models import (
    MIME_BY_SUFFIX,
    CanonicalAsset,
    CanonicalParseError,
)
from .text_assets import format_markdown_table
from .zip_package import (
    _dedupe,
    _read_zip_part,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class EpubPackage:
    """Parsed EPUB container metadata, OPF manifest, and reading spine."""

    opf_path: str
    opf_dir: str
    title: str
    manifest: dict[str, tuple[str, str]]
    spine: list[str]

    def chapter_entries(self) -> list[tuple[str, str, str]]:
        """Return ``(idref, chapter_path, media_type)`` tuples in spine order."""
        entries: list[tuple[str, str, str]] = []
        for idref in self.spine:
            manifest_item = self.manifest.get(idref)
            if manifest_item is None:
                continue
            href, media_type = manifest_item
            chapter_path = posixpath.normpath(posixpath.join(self.opf_dir, href))
            entries.append((idref, chapter_path, media_type))
        return entries


def read_epub_package(
    archive: zipfile.ZipFile,
    *,
    strict: bool = False,
) -> EpubPackage | None:
    """Parse ``META-INF/container.xml`` and the OPF manifest from an EPUB zip."""

    container_raw = _read_zip_part(archive, "META-INF/container.xml")
    if container_raw is None:
        if strict:
            raise CanonicalParseError("EPUB is missing META-INF/container.xml.")
        return None
    try:
        container = ET.fromstring(container_raw)
    except ET.ParseError as exc:
        if strict:
            raise CanonicalParseError(f"EPUB container.xml is invalid: {exc}") from exc
        logger.debug("Invalid EPUB container.xml: %s", exc)
        return None
    opf_path = ""
    for element in container.iter():
        if element.tag.split("}")[-1] == "rootfile":
            opf_path = str(element.attrib.get("full-path") or "").strip()
            if opf_path:
                break
    if not opf_path:
        if strict:
            raise CanonicalParseError("EPUB container.xml did not declare a rootfile.")
        return None
    opf_raw = _read_zip_part(archive, opf_path)
    if opf_raw is None:
        if strict:
            raise CanonicalParseError(f"EPUB package document {opf_path!r} is missing.")
        return None
    try:
        opf = ET.fromstring(opf_raw)
    except ET.ParseError as exc:
        if strict:
            raise CanonicalParseError(f"EPUB package document {opf_path!r} is invalid: {exc}") from exc
        logger.debug("Invalid EPUB OPF %s: %s", opf_path, exc)
        return None
    manifest: dict[str, tuple[str, str]] = {}
    spine: list[str] = []
    title = ""
    for element in opf.iter():
        local = element.tag.split("}")[-1]
        if local == "title" and not title:
            title = " ".join("".join(element.itertext()).split())
        elif local == "item":
            item_id = str(element.attrib.get("id") or "").strip()
            href = str(element.attrib.get("href") or "").strip()
            media_type = str(element.attrib.get("media-type") or "").strip()
            if item_id and href:
                manifest[item_id] = (href, media_type)
        elif local == "itemref":
            idref = str(element.attrib.get("idref") or "").strip()
            if idref:
                spine.append(idref)
    return EpubPackage(
        opf_path=opf_path,
        opf_dir=posixpath.dirname(opf_path),
        title=title,
        manifest=manifest,
        spine=spine,
    )


def _parse_epub(
    raw: bytes,
) -> tuple[str, list[str], list[CanonicalAsset], int | None, int | None]:
    """Project an EPUB spine into canonical Markdown with tables and images."""

    import io
    from urllib.parse import unquote

    from bs4 import BeautifulSoup

    warnings: list[str] = []
    blocks: list[str] = []
    assets: list[CanonicalAsset] = []
    seen_images: dict[str, str] = {}
    chapter_count = 0
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            package = read_epub_package(archive, strict=True)
            assert package is not None
            for idref in package.spine:
                manifest_entry = package.manifest.get(idref)
                if not manifest_entry:
                    continue
                href, _media_type = manifest_entry
                chapter_path = posixpath.normpath(posixpath.join(package.opf_dir, href))
                chapter_raw = _read_zip_part(archive, chapter_path)
                if chapter_raw is None:
                    warnings.append(f"EPUB spine item {idref!r} is missing.")
                    continue
                chapter_count += 1
                soup = BeautifulSoup(chapter_raw.decode("utf-8", errors="ignore"), "html.parser")
                body = soup.body or soup
                for math in body.find_all("math"):
                    math_text = " ".join(math.get_text(" ", strip=True).split())
                    if math_text:
                        math.replace_with(f"${math_text}$")
                title = " ".join(soup.title.get_text(" ", strip=True).split()) if soup.title else ""
                first_heading = body.find(["h1", "h2", "h3", "h4"])
                first_heading_text = (
                    " ".join(first_heading.get_text(" ", strip=True).split())
                    if first_heading
                    else ""
                )
                if title and title != first_heading_text:
                    blocks.append(f"## {title}")
                    blocks.append("")
                for element in body.find_all(["h1", "h2", "h3", "h4", "p", "li", "table", "img"]):
                    if element.name == "table":
                        if element.find_parent("table"):
                            continue
                        table = _epub_table_markdown(element)
                        if table:
                            blocks.extend([table, ""])
                        continue
                    if element.name == "img":
                        if element.find_parent("table"):
                            continue
                        src = str(element.get("src") or "").strip()
                        if not src or src.startswith(("http://", "https://", "data:")):
                            continue
                        asset_path = posixpath.normpath(
                            posixpath.join(posixpath.dirname(chapter_path), unquote(src.split("#")[0]))
                        )
                        if asset_path in seen_images:
                            blocks.extend([seen_images[asset_path], ""])
                            continue
                        image_bytes = _read_zip_part(archive, asset_path)
                        if image_bytes is None:
                            warnings.append(f"EPUB image {src!r} is missing.")
                            continue
                        suffix = Path(asset_path).suffix.lower()
                        extension = suffix.lstrip(".") if suffix in MIME_BY_SUFFIX else "png"
                        filename = f"chapter-{chapter_count:03d}-image-{len(seen_images) + 1:03d}.{extension}"
                        assets.append(
                            CanonicalAsset(
                                filename=filename,
                                data=image_bytes,
                                source_part=f"chapter {chapter_count}",
                                media_type=MIME_BY_SUFFIX.get(f".{extension}", "image/png"),
                            )
                        )
                        alt = " ".join(str(element.get("alt") or "image").split()).strip() or "image"
                        ref = f"![{alt}](assets/{filename})"
                        seen_images[asset_path] = ref
                        blocks.extend([ref, ""])
                        continue
                    if element.find_parent("table"):
                        continue
                    if element.name == "p" and element.find_parent("li"):
                        continue
                    if element.name == "li" and element.find_parent("li"):
                        continue
                    text = " ".join(element.get_text(" ", strip=True).split())
                    if not text:
                        continue
                    if element.name.startswith("h"):
                        level = int(element.name[1])
                        blocks.extend([f"{'#' * max(1, min(level, 6))} {text}", ""])
                    elif element.name == "li":
                        blocks.append(f"- {text}")
                    else:
                        blocks.extend([text, ""])
    except CanonicalParseError:
        raise
    except Exception as exc:  # pragma: no cover - defensive archive shapes
        raise CanonicalParseError(f"EPUB parsing failed: {exc}") from exc
    if not blocks:
        raise CanonicalParseError("EPUB produced no readable text.")
    if chapter_count == 0:
        warnings.append("EPUB spine was empty.")
    return "\n".join(blocks).strip(), _dedupe(warnings), assets, None, None


def _epub_table_markdown(table: Any) -> str:
    rows: list[list[str]] = []
    header_row = False
    for row in table.find_all("tr"):
        cells = row.find_all(["th", "td"], recursive=False)
        if not cells:
            continue
        values = [
            " ".join(cell.get_text(" ", strip=True).split()).replace("|", "\\|")
            for cell in cells
        ]
        if not rows and row.find("th") is not None:
            header_row = True
        rows.append(values)
    if not rows:
        return ""
    if not header_row:
        width = max(len(row) for row in rows)
        return format_markdown_table(rows, headers=[f"Column {index + 1}" for index in range(width)])
    return format_markdown_table(rows)
