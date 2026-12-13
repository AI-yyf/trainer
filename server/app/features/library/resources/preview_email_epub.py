"""EML and EPUB previews plus the shared HTML outline parser."""
from __future__ import annotations

import logging
import re
import xml.etree.ElementTree as ET
import zipfile
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from .canonical import read_epub_package, read_zip_member_bounded
from .preview_tiers import (
    MAX_PREVIEW_ARCHIVE_MEMBER_BYTES,
    _normalize_preview_text,
    _xml_local_name,
)

logger = logging.getLogger(__name__)


def _parse_eml_message(file_path: str) -> tuple[dict[str, Any], str] | None:
    path = Path(file_path)
    if path.suffix.lower() != ".eml" or not path.exists():
        return None
    try:
        with path.open("rb") as handle:
            message = BytesParser(policy=policy.default).parse(handle)
    except Exception as exc:
        logger.debug("EML parse failed for %s: %s", file_path, exc)
        return None
    body_text = _extract_email_body_text(message)
    if body_text is None:
        return None
    subject = _normalize_preview_text(str(message.get("subject", "") or ""))
    sender = _normalize_preview_text(str(message.get("from", "") or ""))
    to = _normalize_preview_text(str(message.get("to", "") or ""))
    cc = _normalize_preview_text(str(message.get("cc", "") or ""))
    date = _normalize_preview_text(str(message.get("date", "") or ""))
    attachments = list(message.iter_attachments()) if hasattr(message, "iter_attachments") else []
    lines = [f"# {subject or path.name}"]
    for label, val in (("From", sender), ("To", to), ("Cc", cc), ("Date", date)):
        if val:
            lines.append(f"- {label}: {val}")
    if attachments:
        lines.append(f"- Attachments: {len(attachments)}")
    lines.extend(["", "## Body", *_paragraph_lines(body_text)])
    markdown = "\n".join(line for line in lines if line.strip())
    headers = {
        "fileName": path.name,
        "subject": subject or None,
        "from": sender or None,
        "to": to or None,
        "cc": cc or None,
        "date": date or None,
        "attachmentCount": len(attachments),
    }
    return headers, markdown

def _convert_eml_to_markdown(file_path: str) -> str | None:
    parsed = _parse_eml_message(file_path)
    return parsed[1] if parsed is not None else None

def _extract_email_body_text(message: Any) -> str | None:
    for part_kind in ("plain", "html"):
        try:
            part = message.get_body(preferencelist=(part_kind,))
            if part is not None:
                text = str(part.get_content() or "")
                if text:
                    if part_kind == "html":
                        outline = _extract_html_outline(text)
                        return str(outline.get("content") or "").strip() or text if outline else text
                    return text
        except Exception as exc:
            logger.debug("Email %s part read failed: %s", part_kind, exc)
    try:
        payload = message.get_content()
        if isinstance(payload, str) and payload.strip():
            return payload
    except Exception as exc:
        logger.debug("Email payload read failed: %s", exc)
    return None

def _paragraph_lines(content: str, *, max_paragraphs: int = 8) -> list[str]:
    paragraphs: list[str] = []
    for paragraph in re.split(r"\n{2,}", str(content or "").replace("\r\n", "\n").replace("\r", "\n")):
        text = _normalize_preview_text(paragraph)
        if text:
            paragraphs.append(text)
        if len(paragraphs) >= max_paragraphs:
            break
    return paragraphs

def _convert_epub_to_markdown(file_path: str) -> str | None:
    preview = _epub_preview_data(file_path)
    content = str(preview.get("content") or "").strip() if preview else ""
    return content or None

def _epub_preview_data(file_path: str) -> dict[str, Any]:
    path = Path(file_path)
    if path.suffix.lower() != ".epub" or not path.exists():
        return {}
    try:
        with zipfile.ZipFile(path) as archive:
            package = read_epub_package(archive, strict=False)
            if package is None:
                return {}
            chapters: list[dict[str, Any]] = []
            for index, (idref, chapter_path, media_type) in enumerate(package.chapter_entries()[:8], start=1):
                href = package.manifest[idref][0]
                try:
                    chapter_content = read_zip_member_bounded(
                        archive, chapter_path, max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                    ).decode("utf-8", errors="ignore")
                except Exception as exc:
                    logger.debug("EPUB chapter %s missing: %s", chapter_path, exc)
                    continue
                outline = _extract_html_outline(chapter_content)
                chapter_title = ""
                if outline:
                    chapter_title = str(outline.get("extra", {}).get("title") or "").strip()
                    chapter_preview = str(outline.get("content") or "").strip() or chapter_content
                else:
                    chapter_preview = _normalize_preview_text(chapter_content)
                if not chapter_preview:
                    continue
                chapters.append(
                    {
                        "path": chapter_path,
                        "title": chapter_title or Path(href).stem or f"Section {index}",
                        "mediaType": media_type,
                        "preview": chapter_preview[:2_000].rstrip(),
                    }
                )
            title = package.title or path.name
            base = {
                "kind": "document",
                "format": "epub",
                "fileName": path.name,
                "title": title,
                "sectionCount": len(package.spine),
                "manifestCount": len(package.manifest),
            }
            if not chapters:
                return {**base, "truncated": False, "content": f"# {title}\n\nEPUB contains no readable spine sections."}
            lines = [f"# {title}", "", f"Sections: {len(package.spine)}", f"Readable sections: {len(chapters)}", ""]
            for chapter in chapters:
                lines.append(f"## {chapter['title']}")
                if chapter.get("mediaType"):
                    lines.append(f"- Media type: {chapter['mediaType']}")
                lines.extend([str(chapter["preview"]), ""])
            return {
                **base,
                "chapters": chapters,
                "truncated": len(package.spine) > len(chapters),
                "content": "\n".join(lines).strip(),
            }
    except Exception as exc:
        logger.debug("EPUB preview failed for %s: %s", file_path, exc)
        return {}

class _HtmlOutlineParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title: str | None = None
        self.items: list[tuple[str, str]] = []
        self._current_tag: str | None = None
        self._buffer: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        del attrs
        if tag in {"title", "h1", "h2", "h3", "h4", "h5", "h6", "p", "li", "pre", "code"}:
            self._flush_current()
            self._current_tag = tag
            self._buffer = []

    def handle_endtag(self, tag: str) -> None:
        if self._current_tag == tag:
            self._flush_current()

    def handle_data(self, data: str) -> None:
        if self._current_tag is not None:
            self._buffer.append(data)

    def _flush_current(self) -> None:
        if self._current_tag is None:
            return
        text = _normalize_preview_text("".join(self._buffer))
        if text:
            if self._current_tag == "title":
                self.title = text
            else:
                self.items.append((self._current_tag, text))
        self._current_tag = None
        self._buffer = []

def _extract_html_outline(content: str) -> dict[str, Any] | None:
    parser = _HtmlOutlineParser()
    try:
        parser.feed(content)
        parser.close()
    except Exception:
        return None
    if not parser.title and not parser.items:
        return None
    lines = [f"# {parser.title}"] if parser.title else []
    heading_levels = {f"h{n}": "#" * n for n in range(1, 7)}
    for tag, text in parser.items[:20]:
        if tag in heading_levels:
            lines.append(f"{heading_levels[tag]} {text}")
        elif tag == "pre":
            lines.extend(["```", text, "```"])
        elif tag == "code":
            lines.append(f"- code: {text}")
        else:
            lines.append(f"- {text}")
    if not lines:
        return None
    return {
        "format": "html",
        "content": "\n".join(lines),
        "extra": {"title": parser.title, "tagCount": len(parser.items) + (1 if parser.title else 0)},
    }

def _append_xml_outline(lines: list[str], element: ET.Element, *, depth: int, max_items: int) -> None:
    if len(lines) >= max_items:
        return
    tag = _xml_local_name(element.tag)
    text = _normalize_preview_text("".join(element.itertext()))
    indent = "  " * depth
    lines.append(f"{indent}<{tag}> {text[:120]}" if text else f"{indent}<{tag}>")
    for child in list(element)[:6]:
        if len(lines) >= max_items:
            break
        _append_xml_outline(lines, child, depth=depth + 1, max_items=max_items)

def _count_xml_tags(element: ET.Element) -> int:
    return 1 + sum(_count_xml_tags(child) for child in element)
