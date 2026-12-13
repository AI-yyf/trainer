"""OOXML paragraph, presentation and document structured previews."""
from __future__ import annotations

import logging
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from .canonical import read_zip_member_bounded
from .preview_tiers import MAX_PREVIEW_ARCHIVE_MEMBER_BYTES, _xml_local_name

logger = logging.getLogger(__name__)


def _openxml_xml_paragraphs(xml_data: bytes) -> list[str]:
    try:
        root = ET.fromstring(xml_data)
    except Exception as exc:
        logger.debug("Failed to parse OpenXML part: %s", exc)
        return []
    paragraphs: list[str] = []
    for element in root.iter():
        if _xml_local_name(element.tag) != "p":
            continue
        text = "".join(
            str(child.text or "")
            for child in element.iter()
            if _xml_local_name(child.tag) == "t" and str(child.text or "").strip()
        ).strip()
        if text:
            paragraphs.append(text)
    return paragraphs

def _structured_openxml_document_preview(file_path: str) -> dict[str, Any]:
    path = Path(file_path)
    suffix = path.suffix.lower()
    if suffix not in {".docx", ".docm"} or not path.exists():
        return {}
    try:
        with zipfile.ZipFile(path) as archive:
            paragraphs = _openxml_xml_paragraphs(
                read_zip_member_bounded(
                    archive, "word/document.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                )
            )
    except Exception as exc:
        logger.debug("OpenXML doc preview failed for %s: %s", file_path, exc)
        return {}
    if not paragraphs:
        return {}
    return {
        "kind": "document",
        "format": suffix.lstrip("."),
        "fileName": path.name,
        "title": path.name,
        "paragraphCount": len(paragraphs),
        "content": "\n\n".join(paragraphs),
        "truncated": False,
    }

def _openxml_presentation_preview(file_path: str) -> tuple[str | None, dict[str, Any]]:
    path = Path(file_path)
    suffix = path.suffix.lower()
    if suffix not in {".pptx", ".pptm"} or not path.exists():
        return None, {}
    try:
        with zipfile.ZipFile(path) as archive:
            slide_paths = sorted(n for n in archive.namelist() if n.startswith("ppt/slides/") and n.endswith(".xml"))
            if not slide_paths:
                return None, {}
            outline_lines = [f"# {path.name}"]
            slide_summaries: list[dict[str, Any]] = []
            for index, slide_path in enumerate(slide_paths[:8], start=1):
                paragraphs = _openxml_xml_paragraphs(
                    read_zip_member_bounded(
                        archive, slide_path, max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                    )
                )
                if not paragraphs:
                    continue
                outline_lines.append(f"## Slide {index}")
                outline_lines.extend(paragraphs)
                slide_summaries.append(
                    {
                        "index": index - 1,
                        "title": f"Slide {index}",
                        "paragraphCount": len(paragraphs),
                        "preview": "\n\n".join(paragraphs[:6])[:240],
                    }
                )
            if len(outline_lines) <= 1:
                return None, {}
            markdown = "\n\n".join(line for line in outline_lines if line.strip())
            return markdown, {
                "kind": "document",
                "format": suffix.lstrip("."),
                "fileName": path.name,
                "title": path.name,
                "sectionCount": len(slide_summaries),
                "content": markdown,
                "slides": slide_summaries,
                "truncated": len(slide_paths) > len(slide_summaries),
            }
    except Exception as exc:
        logger.debug("PPTX preview failed for %s: %s", file_path, exc)
        return None, {}
