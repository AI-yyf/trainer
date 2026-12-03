"""Three-tier preview pipeline for resources.

Tier RICH (Rich Preview): syntax-highlighted code/text and native media rendering.
Tier CONVERTED (Converted): Markdown/text extraction for documents, tables, mail, EPUB, and archives.
Tier METADATA (Metadata): file info only, with native-open fallback.
"""

from __future__ import annotations

import csv
import html as html_escape
import io
import json
import logging
import posixpath
import re
import stat
import sys
import tarfile
import tomllib
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email import policy
from email.parser import BytesParser
from enum import StrEnum
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

from .canonical import (
    MAX_ZIP_MEMBER_BYTES,
    extract_pdf_literal_text,
    extract_pdf_stream_texts,
    format_markdown_table,
    optional_import,
    read_epub_package,
    read_zip_member_bounded,
)
from .pdf_worker import PdfWorkerError, call_pdf_worker

logger = logging.getLogger(__name__)

MAX_PREVIEW_COLUMNS = 256
MAX_PREVIEW_ODF_ROWS = 512
MAX_PREVIEW_ARCHIVE_MEMBER_BYTES = MAX_ZIP_MEMBER_BYTES


class _BoundedBinaryStream:
    """Wrap a binary stream so XML iterparse cannot inflate a ZIP bomb into RAM."""

    def __init__(self, stream: Any, *, max_bytes: int = MAX_PREVIEW_ARCHIVE_MEMBER_BYTES) -> None:
        self._stream = stream
        self._max_bytes = max(1, int(max_bytes))
        self._total = 0

    def read(self, size: int = -1) -> bytes:
        remaining = self._max_bytes - self._total
        if remaining < 0:
            raise ValueError(f"Stream exceeded {self._max_bytes}-byte limit.")
        req = remaining + 1 if size is None or size < 0 else min(size, remaining + 1)
        data = self._stream.read(req)
        self._total += len(data)
        if self._total > self._max_bytes:
            raise ValueError(f"Stream exceeded {self._max_bytes}-byte limit.")
        return data


class PreviewTier(StrEnum):
    """Preview tier ordered by richness."""

    RICH = "rich"
    CONVERTED = "converted"
    METADATA = "metadata"


TIER_RICH = PreviewTier.RICH
TIER_CONVERTED = PreviewTier.CONVERTED
TIER_METADATA = PreviewTier.METADATA

ARCHIVE_CONVERTED_SUFFIXES = (
    ".zip",
    ".tar",
    ".tar.gz",
    ".tar.bz2",
    ".tar.xz",
    ".tgz",
    ".tbz2",
    ".txz",
)
ARCHIVE_METADATA_SUFFIXES = (".7z", ".rar", ".gz", ".bz2")
LEGACY_OFFICE_METADATA_SUFFIXES = {".doc", ".xls", ".ppt"}

_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg", ".ico"}
_AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac"}
_VIDEO_EXTS = {".mp4", ".webm", ".avi", ".mov", ".mkv", ".flv"}
_CONVERTED_SUFFIXES = (
    ".pdf", ".docx", ".docm", ".doc", ".xlsx", ".xlsm", ".xls",
    ".pptx", ".pptm", ".ppt", ".odt", ".ods", ".odp", ".rtf", ".epub", ".eml",
)
_METADATA_ONLY_MAP_SUFFIXES = (".zip", ".tar", ".gz", ".7z", ".rar", ".tgz", ".bz2")
_BINARY_NON_MEDIA_SUFFIXES = {
    ".pdf", ".docx", ".xlsx", ".pptx", ".odt", ".ods", ".odp",
    ".zip", ".tar", ".gz", ".7z", ".rar", ".epub",
}

STRUCTURED_PREVIEW_MAX_BYTES = 256_000
STRUCTURED_XLSX_PREVIEW_ROWS = 5
_TEXT_LANG_GROUPS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("python", (".py",)),
    ("typescript", (".ts",)),
    ("tsx", (".tsx",)),
    ("javascript", (".js",)),
    ("jsx", (".jsx",)),
    ("go", (".go",)),
    ("rust", (".rs",)),
    ("java", (".java",)),
    ("c", (".c", ".h")),
    ("cpp", (".cpp", ".hpp")),
    ("csharp", (".cs",)),
    ("ruby", (".rb",)),
    ("php", (".php",)),
    ("swift", (".swift",)),
    ("kotlin", (".kt",)),
    ("scala", (".scala",)),
    ("sql", (".sql",)),
    ("bash", (".sh", ".bash", ".zsh")),
    ("powershell", (".ps1", ".psm1", ".psd1")),
    ("r", (".r",)),
    ("lua", (".lua",)),
    ("perl", (".pl", ".pm")),
    ("ini", (".ini",)),
    ("text", (".txt", ".log", ".cfg", ".conf", ".properties", ".env")),
    ("markdown", (".md", ".markdown", ".mdown", ".mkd", ".mkdn")),
    ("json", (".json", ".jsonc", ".geojson", ".ipynb")),
    ("yaml", (".yaml", ".yml")),
    ("html", (".html", ".htm", ".xhtml")),
    ("xml", (".xml", ".xsd", ".xsl", ".xslt")),
    ("diff", (".diff", ".patch")),
    ("csv", (".csv",)),
    ("tsv", (".tsv",)),
)


def _build_extension_map() -> dict[str, tuple[PreviewTier, str | None, bool]]:
    mapping: dict[str, tuple[PreviewTier, str | None, bool]] = {}
    for lang, suffixes in _TEXT_LANG_GROUPS:
        for suffix in suffixes:
            mapping[suffix] = (TIER_RICH, lang, False)
    for suffix in _CONVERTED_SUFFIXES:
        mapping[suffix] = (TIER_CONVERTED, None, False)
    for suffix in _IMAGE_EXTS | _AUDIO_EXTS | _VIDEO_EXTS:
        mapping[suffix] = (TIER_RICH, "svg" if suffix == ".svg" else None, True)
    for suffix in _METADATA_ONLY_MAP_SUFFIXES:
        mapping[suffix] = (TIER_METADATA, None, False)
    return mapping


_EXTENSION_MAP: dict[str, tuple[PreviewTier, str | None, bool]] = _build_extension_map()


@dataclass(slots=True)
class PreviewResult:
    """Result from a preview operation."""

    tier: PreviewTier
    file_path: str
    content: str | None = None
    html: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)
    error: str | None = None
    language: str | None = None
    can_native_open: bool = False


def _get_file_info(file_path: str) -> tuple[PreviewTier, str | None, bool]:
    """Return ``(best_tier, language_id, is_native_media)`` for a path."""
    lowered_name = Path(file_path).name.lower()
    if any(lowered_name.endswith(suffix) for suffix in ARCHIVE_CONVERTED_SUFFIXES):
        return TIER_CONVERTED, None, False
    if any(lowered_name.endswith(suffix) for suffix in ARCHIVE_METADATA_SUFFIXES):
        return TIER_METADATA, None, False
    return _EXTENSION_MAP.get(Path(file_path).suffix.lower(), (TIER_RICH, None, False))


class PreviewService:
    """Service that provides three-tier previews for local files."""

    def select_tier(self, file_path: str) -> PreviewTier:
        """Select the best preview tier for *file_path*."""
        best_tier, _, _ = _get_file_info(file_path)
        return best_tier

    def get_preview(self, file_path: str, tier: PreviewTier | None = None) -> PreviewResult:
        """Return a ``PreviewResult`` for *file_path* at the requested *tier*."""
        if tier is None:
            tier = self.select_tier(file_path)
        best_tier, lang_id, is_native = _get_file_info(file_path)
        tier_order = {TIER_RICH: 3, TIER_CONVERTED: 2, TIER_METADATA: 1}
        if tier_order[tier] > tier_order[best_tier]:
            tier = best_tier

        if tier == TIER_RICH:
            if is_native:
                return self._render_native_media(file_path, best_tier, lang_id)
            return self._render_rich_text(file_path, best_tier, lang_id)
        if tier == TIER_CONVERTED:
            return self._render_converted(file_path, best_tier, lang_id)
        return self._render_metadata(file_path, best_tier, lang_id)

    def _render_rich_text(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        del best_tier
        content = _read_file_content(file_path)
        if content is None:
            return PreviewResult(
                tier=TIER_RICH,
                file_path=file_path,
                error="Could not read file content",
                can_native_open=True,
            )
        html = _render_with_shiki(content, lang_id) or _render_fallback(content)
        return PreviewResult(
            tier=TIER_RICH,
            file_path=file_path,
            content=content,
            html=html,
            language=lang_id,
            can_native_open=True,
            metadata=get_structured_preview_data(file_path, content),
        )

    def _render_native_media(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        del best_tier
        path = Path(file_path)
        suffix = path.suffix.lower()
        safe_path = html_escape.escape(str(path.resolve()))
        if suffix in _IMAGE_EXTS:
            html = f'<img src="{safe_path}" alt="{html_escape.escape(path.name)}" style="max-width:100%;" />'
        elif suffix in _AUDIO_EXTS:
            html = f'<audio controls src="{safe_path}" style="width:100%;"></audio>'
        elif suffix in _VIDEO_EXTS:
            html = f'<video controls src="{safe_path}" style="max-width:100%;"></video>'
        else:
            html = f"<p>Media: {html_escape.escape(path.name)}</p>"
        return PreviewResult(
            tier=TIER_RICH,
            file_path=file_path,
            content=None,
            html=html,
            language=lang_id,
            can_native_open=True,
            metadata=_get_file_metadata(file_path),
        )

    def _render_converted(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        suffix = Path(file_path).suffix.lower()
        is_archive = _is_archive_preview_candidate(file_path)
        structured_override: dict[str, Any] | None = None
        content = _convert_with_markitdown(file_path)
        if content is not None and content.startswith("Content from the zip file"):
            content = None
        if content is None:
            if suffix in {".xlsx", ".xlsm"}:
                content, structured_override = _xlsx_preview_summary(file_path)
            elif suffix == ".ods":
                content, structured_override = _odf_preview_summary(file_path)
            elif suffix in {".pptx", ".pptm"}:
                content, structured_override = _openxml_presentation_preview(file_path)
            else:
                content = get_structured_preview_markdown(file_path)
        if content is None and suffix in {".odt", ".odp"}:
            content = _convert_odf_to_markdown(file_path)
        if content is None and suffix == ".rtf":
            content = _convert_rtf_to_markdown(file_path)
        if content is None and suffix in LEGACY_OFFICE_METADATA_SUFFIXES:
            return self._render_metadata(file_path, best_tier, lang_id)
        if content is None and not is_archive:
            content = _read_file_content(file_path)

        if content is None:
            if is_archive:
                return self._render_metadata(file_path, best_tier, lang_id)
            return PreviewResult(
                tier=TIER_CONVERTED,
                file_path=file_path,
                error="Could not extract text from file",
                can_native_open=True,
            )

        metadata = structured_override or get_structured_preview_data(file_path, content)
        return PreviewResult(
            tier=TIER_CONVERTED,
            file_path=file_path,
            content=content,
            html=_markdown_to_html(content),
            language="markdown" if _looks_like_markdown(content) else "text",
            can_native_open=True,
            metadata=metadata,
        )

    def _render_metadata(
        self,
        file_path: str,
        best_tier: PreviewTier,
        lang_id: str | None,
    ) -> PreviewResult:
        del best_tier, lang_id
        metadata = _get_file_metadata(file_path)
        can_open = _can_native_open(file_path)
        return PreviewResult(
            tier=TIER_METADATA,
            file_path=file_path,
            content=_format_metadata_text(metadata),
            html=_build_metadata_html(metadata, file_path, can_open),
            metadata=metadata,
            can_native_open=can_open,
        )


def _read_file_content(file_path: str, max_bytes: int = 1024 * 1024) -> str | None:
    try:
        path = Path(file_path)
        if not path.exists():
            return None
        with path.open("r", encoding="utf-8", errors="ignore") as handle:
            return handle.read(max_bytes)
    except Exception as exc:
        logger.debug("Failed to read preview content from %s: %s", file_path, exc)
        return None


def _get_file_metadata(file_path: str) -> dict[str, Any]:
    try:
        path = Path(file_path)
        if not path.exists():
            return {"error": "File does not exist"}
        st = path.stat()
        return {
            "name": path.name,
            "size": st.st_size,
            "size_human": _format_size(st.st_size),
            "modified": st.st_mtime,
            "modified_iso": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            "extension": path.suffix.lower(),
            "is_binary": _is_binary_file(path),
        }
    except Exception as exc:
        logger.debug("Failed to stat %s: %s", file_path, exc)
        return {"error": str(exc)}


def _format_size(size: int | float) -> str:
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if size < 1024:
            return f"{size:.1f} {unit}"
        size /= 1024
    return f"{size:.1f} PB"


def _is_binary_file(path: Path) -> bool:
    if path.suffix.lower() in (_BINARY_NON_MEDIA_SUFFIXES | _IMAGE_EXTS | _AUDIO_EXTS | _VIDEO_EXTS):
        return True
    try:
        with open(path, "rb") as handle:
            return b"\x00" in handle.read(8192)
    except Exception as exc:
        logger.debug("Binary check failed for %s: %s", path, exc)
        return True


def _can_native_open(file_path: str) -> bool:
    path = Path(file_path)
    return path.exists() and (sys.platform != "win32" or path.suffix != "")


def _build_metadata_html(metadata: dict[str, Any], file_path: str, can_open: bool) -> str:
    safe_path = html_escape.escape(file_path)
    rows: list[str] = []
    for key, value in metadata.items():
        if key == "error":
            rows.append(f'<div class="metadata-error">{html_escape.escape(str(value))}</div>')
            continue
        rows.append(
            f'<div class="metadata-row">'
            f'<span class="metadata-key">{key.replace("_", " ").title()}:</span> '
            f'<span class="metadata-value">{html_escape.escape(str(value))}</span>'
            f"</div>"
        )
    open_button = (
        f'<button class="native-open-btn" data-path="{safe_path}" '
        f'onclick="window.previewNativeOpen(\'{safe_path}\')">'
        f"Open in Default App</button>"
        if can_open
        else ""
    )
    return (
        f'<div class="preview-tier-metadata">'
        f'<div class="file-metadata">{"".join(rows)}</div>'
        f"{open_button}"
        f"</div>"
    )


def _format_metadata_text(metadata: dict[str, Any]) -> str:
    if "error" in metadata:
        return f"Error: {metadata['error']}"
    lines: list[str] = []
    for key, value in metadata.items():
        rendered = ("Yes" if value else "No") if key == "is_binary" else value
        lines.append(f"{key.replace('_', ' ').title()}: {rendered}")
    return "\n".join(lines)


def _render_with_shiki(code: str, language: str | None) -> str | None:
    if language is None:
        return None
    shiki = optional_import("shiki")
    if shiki is None:
        return None
    try:
        highlighter = shiki.highlighter(theme="github-dark", langs=[language])
        return highlighter.code_to_html(code, lang=language)
    except Exception as exc:
        logger.debug("Shiki highlight failed for %s: %s", language, exc)
        return None


def _render_fallback(code: str) -> str:
    lines = html_escape.escape(code).split("\n")
    numbered = "\n".join(
        f'<span class="line-number">{i + 1}</span><span class="line-content">{line}</span>'
        for i, line in enumerate(lines)
    )
    return f"<pre><code>{numbered}</code></pre>"


def _convert_with_markitdown(file_path: str) -> str | None:
    markitdown_mod = optional_import("markitdown")
    if markitdown_mod is None:
        return None
    try:
        result = markitdown_mod.MarkItDown().convert(file_path)
        return result.text_content
    except Exception as exc:
        logger.debug("MarkItDown conversion failed for %s: %s", file_path, exc)
        return None


def _convert_pdf_to_markdown(file_path: str) -> str | None:
    if Path(file_path).suffix.lower() != ".pdf":
        return None
    try:
        result, _binary = call_pdf_worker("extract_plain_pages", {"path": str(file_path)})
        raw_pages = result.get("pages")
        if isinstance(raw_pages, list):
            page_texts = [
                f"# Page {page_index + 1}\n\n{str(raw_text).strip()}"
                for page_index, raw_text in enumerate(raw_pages)
                if isinstance(raw_text, str) and raw_text.strip()
            ]
            if page_texts:
                return "\n\n".join(page_texts)
    except PdfWorkerError as exc:
        logger.debug("PDF worker preview extraction failed for %s: %s", file_path, exc)
    except Exception as exc:
        logger.debug("PDF preview worker call failed for %s: %s", file_path, exc)
    return _convert_pdf_bytes_to_markdown(file_path)


def _convert_pdf_bytes_to_markdown(file_path: str) -> str | None:
    try:
        data = Path(file_path).read_bytes()
    except Exception as exc:
        logger.debug("Reading PDF bytes failed for %s: %s", file_path, exc)
        return None
    page_texts = [
        f"# Page {page_index}\n\n{stream_text.strip()}"
        for page_index, stream_text in enumerate(extract_pdf_stream_texts(data), start=1)
        if stream_text.strip()
    ]
    if page_texts:
        return "\n\n".join(page_texts)
    fallback_text = extract_pdf_literal_text(data).strip()
    return f"# Page 1\n\n{fallback_text}" if fallback_text else None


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


def _convert_openxml_to_markdown(file_path: str) -> str | None:
    suffix = Path(file_path).suffix.lower()
    if suffix not in {".docx", ".docm", ".pptx", ".pptm"}:
        return None
    markitdown_result = _convert_with_markitdown(file_path)
    if markitdown_result and not markitdown_result.startswith("Content from the zip file"):
        return markitdown_result
    if suffix in {".pptx", ".pptm"}:
        markdown, _ = _openxml_presentation_preview(file_path)
        return markdown
    try:
        with zipfile.ZipFile(file_path) as archive:
            paragraphs = _openxml_xml_paragraphs(
                read_zip_member_bounded(
                    archive, "word/document.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                )
            )
            return "\n\n".join(paragraphs) if paragraphs else None
    except Exception as exc:
        logger.debug("OpenXML fallback failed for %s: %s", file_path, exc)
        return None


def _convert_odf_to_markdown(file_path: str) -> str | None:
    suffix = Path(file_path).suffix.lower()
    if suffix not in {".odt", ".ods", ".odp"}:
        return None
    root = _odf_content_root(file_path)
    if root is None:
        return None
    title = Path(file_path).name
    if suffix == ".ods":
        markdown, _ = _odf_spreadsheet_preview(root, title)
        return markdown
    if suffix == ".odp":
        return _odf_presentation_preview(root, title)
    return _odf_text_preview(root, title)


def _convert_rtf_to_markdown(file_path: str) -> str | None:
    if Path(file_path).suffix.lower() != ".rtf":
        return None
    try:
        raw = Path(file_path).read_text(encoding="latin-1", errors="ignore")
    except Exception as exc:
        logger.debug("RTF read failed for %s: %s", file_path, exc)
        return None
    start = raw.lower().find("\\pard")
    if start != -1:
        raw = raw[start:]
    raw = raw.replace("\r\n", "\n").replace("\r", "\n")
    raw = re.sub(
        r"\\'[0-9a-fA-F]{2}",
        lambda match: bytes.fromhex(match.group(0)[2:]).decode("latin-1", errors="ignore"),
        raw,
    )
    raw = raw.replace("\\par", "\n").replace("\\line", "\n").replace("\\tab", "\t")
    raw = re.sub(r"\\[a-zA-Z]+\d* ?", "", raw).replace("{", "").replace("}", "").replace("\\", "")
    lines = [line.strip() for line in raw.splitlines()]
    filtered = [line for line in lines if line and line.lower() not in {"rtf", "ansi"}]
    return "\n".join(filtered) if filtered else None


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


def _odf_content_root(file_path: str) -> ET.Element | None:
    try:
        with zipfile.ZipFile(file_path) as archive:
            return ET.fromstring(
                read_zip_member_bounded(
                    archive, "content.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
                )
            )
    except Exception as exc:
        logger.debug("ODF read failed for %s: %s", file_path, exc)
        return None


def _odf_text_preview(root: ET.Element, title: str) -> str | None:
    lines = [f"# {title}"]
    for element in root.iter():
        local_name = _xml_local_name(element.tag)
        if local_name not in {"h", "p"}:
            continue
        text = _normalize_preview_text("".join(element.itertext()))
        if not text:
            continue
        if local_name == "h":
            lines.append(f"{'#' * _odf_outline_level(element)} {text}")
        else:
            lines.append(text)
    return "\n\n".join(lines) if len(lines) > 1 else None


def _odf_presentation_preview(root: ET.Element, title: str) -> str | None:
    slides = [f"# {title}"]
    for index, page in enumerate((el for el in root.iter() if _xml_local_name(el.tag) == "page"), start=1):
        page_name = _odf_attr_value(page, "name") or f"Slide {index}"
        paragraphs = [
            text
            for el in page.iter()
            if _xml_local_name(el.tag) in {"h", "p"}
            and (text := _normalize_preview_text("".join(el.itertext())))
        ]
        if paragraphs:
            slides.append(f"## {page_name}")
            slides.extend(paragraphs)
    return "\n\n".join(slides) if len(slides) > 1 else None


def _odf_spreadsheet_preview(root: ET.Element, title: str) -> tuple[str | None, dict[str, Any]]:
    for table in (el for el in root.iter() if _xml_local_name(el.tag) == "table"):
        sheet_name = _odf_attr_value(table, "name") or title
        rows: list[list[str]] = []
        rows_truncated = False
        columns_truncated = False
        for row in table:
            if _xml_local_name(row.tag) != "table-row":
                continue
            if len(rows) >= MAX_PREVIEW_ODF_ROWS:
                rows_truncated = True
                break
            cells: list[str] = []
            for cell in row:
                if _xml_local_name(cell.tag) not in {"table-cell", "covered-table-cell"}:
                    continue
                remaining_cols = MAX_PREVIEW_COLUMNS - len(cells)
                if remaining_cols <= 0:
                    if _normalize_preview_text("".join(cell.itertext())):
                        columns_truncated = True
                    break
                repeat_count = max(1, _odf_int_attr(cell, "number-columns-repeated"))
                cell_text = _normalize_preview_text("".join(cell.itertext()))
                if repeat_count > remaining_cols:
                    if cell_text:
                        columns_truncated = True
                        cells.extend([cell_text] * remaining_cols)
                    break
                if not cell_text and repeat_count > 64:
                    # Defer giant trailing blank runs without OOM; keep bounded padding only if followed by data.
                    cells.extend([""] * min(repeat_count, remaining_cols))
                else:
                    cells.extend([cell_text] * repeat_count)
            while cells and not cells[-1]:
                cells.pop()
            if cells:
                rows.append(cells)
        if not rows:
            continue
        headers = rows[0]
        data_rows = rows[1 : 1 + STRUCTURED_XLSX_PREVIEW_ROWS]
        return _rows_to_markdown(sheet_name, headers, data_rows), {
            "kind": "table",
            "format": "ods",
            "sheetName": sheet_name,
            "columns": headers,
            "rows": data_rows,
            "headers": headers,
            "rowCount": max(0, len(rows) - 1),
            "columnCount": min(
                MAX_PREVIEW_COLUMNS,
                max(len(headers), max((len(row) for row in rows), default=0)),
            ),
            "sampleRows": data_rows,
            "truncated": rows_truncated or columns_truncated or len(rows) - 1 > len(data_rows),
        }
    return None, {}


def _rows_to_markdown(sheet_name: str, headers: list[str], sample_rows: list[list[str]]) -> str | None:
    table = format_markdown_table(
        sample_rows,
        headers=headers,
        fill_empty_headers=True,
        fixed_width=True,
        max_rows=STRUCTURED_XLSX_PREVIEW_ROWS,
    )
    return f"### {sheet_name}\n\n{table}" if table else None


def _odf_attr_value(element: ET.Element, local_name: str) -> str:
    for key, value in element.attrib.items():
        if key.endswith(local_name):
            return str(value or "")
    return ""


def _odf_int_attr(element: ET.Element, local_name: str) -> int:
    try:
        return int(_odf_attr_value(element, local_name))
    except Exception:
        return 0


def _odf_outline_level(element: ET.Element) -> int:
    return max(1, min(_odf_int_attr(element, "outline-level") or 1, 6))


def _is_archive_preview_candidate(file_path: str) -> bool:
    lowered_name = Path(file_path).name.lower()
    return any(lowered_name.endswith(suffix) for suffix in ARCHIVE_CONVERTED_SUFFIXES)


def _decode_archive_snippet(data: bytes | None) -> str | None:
    if not data:
        return None
    text = data.decode("utf-8", errors="ignore").strip()
    lines = [line.strip() for line in text.splitlines() if line.strip()] if text else []
    return " ".join(lines[:3])[:240] if lines else None


def _format_archive_listing(path: Path, total_count: int, entry_lines: list[str]) -> str:
    if total_count == 0:
        return f"# {path.name}\n\nArchive is empty."
    lines = [f"# {path.name}", "", f"Archive entries: {total_count}", "", "## Contents", *entry_lines]
    if total_count > 30:
        lines.append(f"- ... {total_count - 30} more entries")
    return "\n".join(lines)


def _convert_archive_to_markdown(file_path: str) -> str | None:
    path = Path(file_path)
    if not path.exists():
        return None
    lowered = path.name.lower()
    try:
        if lowered.endswith(".zip"):
            with zipfile.ZipFile(path) as archive:
                infos = archive.infolist()
                entry_lines: list[str] = []
                for info in infos[:30]:
                    if info.is_dir():
                        entry_lines.append(f"- `{info.filename}` (directory)")
                        continue
                    entry_lines.append(f"- `{info.filename}` ({info.file_size} bytes)")
                    try:
                        with archive.open(info.filename) as handle:
                            snippet = _decode_archive_snippet(handle.read(2048))
                    except Exception:
                        snippet = None
                    if snippet:
                        entry_lines.append(f"  - Preview: {snippet}")
                return _format_archive_listing(path, len(infos), entry_lines)
        if any(lowered.endswith(s) for s in ARCHIVE_CONVERTED_SUFFIXES if s != ".zip"):
            with tarfile.open(path) as archive:
                members = archive.getmembers()
                entry_lines = []
                for member in members[:30]:
                    if member.isdir():
                        entry_lines.append(f"- `{member.name}` (directory)")
                        continue
                    kind = "symlink" if member.issym() else "file"
                    entry_lines.append(f"- `{member.name}` ({kind}, {member.size} bytes)")
                    if member.isfile() and member.size <= 2048:
                        extracted = archive.extractfile(member)
                        snippet = _decode_archive_snippet(extracted.read(2048) if extracted else None)
                        if snippet:
                            entry_lines.append(f"  - Preview: {snippet}")
                return _format_archive_listing(path, len(members), entry_lines)
    except Exception as exc:
        logger.debug("Archive markdown conversion failed for %s: %s", file_path, exc)
    return None


def _markdown_to_html(markdown: str) -> str:
    html_lines: list[str] = []
    in_code_block = False
    for line in html_escape.escape(markdown).split("\n"):
        stripped = line.strip()
        if stripped.startswith("```"):
            in_code_block = not in_code_block
            if in_code_block:
                html_lines.append(f'<pre><code class="language-{stripped[3:].strip() or "text"}">')
            else:
                html_lines.append("</code></pre>")
            continue
        if in_code_block:
            html_lines.append(line)
        elif stripped.startswith("### "):
            html_lines.append(f"<h3>{stripped[4:]}</h3>")
        elif stripped.startswith("## "):
            html_lines.append(f"<h2>{stripped[3:]}</h2>")
        elif stripped.startswith("# "):
            html_lines.append(f"<h1>{stripped[2:]}</h1>")
        elif stripped.startswith(("- ", "* ")):
            html_lines.append(f"<li>{stripped[2:]}</li>")
        elif "[" in stripped and "](" in stripped:
            html_lines.append(f'<p>{re.sub(r"\[([^\]]+)\]\(([^\)]+)\)", r"<a href=\"\2\">\1</a>", line)}</p>')
        elif "`" in stripped:
            html_lines.append(f'<p>{re.sub(r"`([^`]+)`", r"<code>\1</code>", line)}</p>')
        elif not stripped:
            html_lines.append("<br/>")
        else:
            html_lines.append(f"<p>{line}</p>")
    return "\n".join(html_lines)


def _looks_like_markdown(text: str) -> bool:
    return any(m in text for m in ("# ", "## ", "### ", "- ", "* ", "```", "[", "](", "**", "__"))


def _xml_local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def _bound_content(file_path: str, content: str | None, max_bytes: int) -> str | None:
    if content is None:
        return _read_file_content(file_path, max_bytes=max_bytes)
    return content[:max_bytes] if len(content) > max_bytes else content


def get_structured_preview_data(
    file_path: str,
    content: str | None = None,
    *,
    max_bytes: int = STRUCTURED_PREVIEW_MAX_BYTES,
) -> dict[str, Any]:
    """Return lightweight structured preview metadata for supported formats."""
    suffix = Path(file_path).suffix.lower()
    if suffix == ".eml":
        return _structured_eml_preview(file_path, max_bytes=max_bytes)
    if suffix == ".epub":
        return _structured_epub_preview(file_path, max_bytes=max_bytes)
    if suffix == ".pdf":
        return _structured_pdf_preview(file_path, content, max_bytes=max_bytes)
    if suffix in {".docx", ".docm"}:
        return _structured_openxml_document_preview(file_path)
    if suffix in {".pptx", ".pptm"}:
        return _openxml_presentation_preview(file_path)[1]
    bounded = _bound_content(file_path, content, max_bytes)
    if not bounded:
        return {}
    if suffix in {".json", ".geojson", ".jsonc"}:
        return _structured_json_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".yaml", ".yml", ".toml"}:
        return _structured_text_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".html", ".htm", ".xhtml"}:
        return _structured_markup_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".xml", ".xsd", ".xsl", ".xslt"}:
        return _structured_xml_preview(file_path, bounded, max_bytes=max_bytes)
    if suffix in {".csv", ".tsv"}:
        return _structured_table_preview(file_path, bounded, delimiter="\t" if suffix == ".tsv" else ",")
    if suffix in {".xlsx", ".xlsm"}:
        return _xlsx_preview_summary(file_path)[1]
    if suffix == ".ods":
        return _odf_preview_summary(file_path)[1]
    if suffix == ".ipynb":
        return _structured_notebook_preview(file_path, bounded)
    if _is_archive_preview_candidate(file_path):
        return _structured_archive_preview(file_path)
    return {}


def get_structured_preview_markdown(
    file_path: str,
    content: str | None = None,
    *,
    max_bytes: int = STRUCTURED_PREVIEW_MAX_BYTES,
) -> str | None:
    """Return lightweight Markdown for structured previews where available."""
    suffix = Path(file_path).suffix.lower()
    if suffix == ".eml":
        return _convert_eml_to_markdown(file_path)
    if suffix == ".epub":
        return _convert_epub_to_markdown(file_path)
    if suffix == ".pdf":
        return _convert_pdf_to_markdown(file_path)
    if suffix in {".docx", ".docm"}:
        return _convert_openxml_to_markdown(file_path)
    if suffix in {".json", ".geojson", ".jsonc", ".yaml", ".yml", ".toml", ".html", ".htm", ".xhtml", ".xml", ".xsd", ".xsl", ".xslt"}:
        bounded = _bound_content(file_path, content, max_bytes)
        if not bounded:
            return None
        structured = get_structured_preview_data(file_path, bounded, max_bytes=max_bytes)
        return str(structured.get("content") or "").strip() or bounded
    if suffix in {".xlsx", ".xlsm"}:
        return _xlsx_preview_summary(file_path)[0]
    if suffix == ".ods":
        return _odf_preview_summary(file_path)[0]
    if suffix in {".pptx", ".pptm"}:
        return _openxml_presentation_preview(file_path)[0]
    if _is_archive_preview_candidate(file_path):
        return _convert_archive_to_markdown(file_path)
    if suffix in {".csv", ".tsv"}:
        bounded = _bound_content(file_path, content, max_bytes)
        return _structured_table_markdown(bounded, delimiter="\t" if suffix == ".tsv" else ",") if bounded else None
    return None


def _structured_eml_preview(file_path: str, *, max_bytes: int) -> dict[str, Any]:
    parsed = _parse_eml_message(file_path)
    if parsed is None:
        return {}
    headers, markdown = parsed
    return {
        "kind": "document",
        "format": "eml",
        **headers,
        "content": markdown[:max_bytes].rstrip() if len(markdown) > max_bytes else markdown,
        "truncated": len(markdown) > max_bytes,
    }


def _structured_epub_preview(file_path: str, *, max_bytes: int) -> dict[str, Any]:
    preview = _epub_preview_data(file_path)
    if not preview:
        return {}
    content = str(preview.get("content") or "").strip()
    truncated = len(content) > max_bytes or bool(preview.get("truncated"))
    result: dict[str, Any] = {
        "kind": "document",
        "format": "epub",
        "fileName": Path(file_path).name,
        "title": preview.get("title"),
        "sectionCount": preview.get("sectionCount"),
        "manifestCount": preview.get("manifestCount"),
        "content": content[:max_bytes].rstrip() if len(content) > max_bytes else content,
        "truncated": truncated,
    }
    if preview.get("chapters"):
        result["chapters"] = preview["chapters"]
    return result


def _collection_stats(parsed: Any) -> dict[str, Any]:
    return {
        "topLevelType": "object" if isinstance(parsed, dict) else "array" if isinstance(parsed, list) else type(parsed).__name__,
        "keyCount": len(parsed) if isinstance(parsed, dict) else None,
        "itemCount": len(parsed) if isinstance(parsed, list) else None,
    }


def _structured_json_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    try:
        parsed = json.loads(content)
    except Exception:
        return _structured_text_preview(file_path, content, max_bytes=max_bytes)
    suffix = Path(file_path).suffix.lower()
    return _structured_serialized_preview(
        parsed,
        file_path=file_path,
        format_name="geojson" if suffix == ".geojson" else "json",
        kind="structured-text",
        max_bytes=max_bytes,
        extra=_collection_stats(parsed),
    )


def _structured_text_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    suffix = Path(file_path).suffix.lower()
    format_name = suffix.lstrip(".") or "text"
    parsed: Any = None
    if suffix == ".toml":
        try:
            parsed = tomllib.loads(content)
        except Exception:
            parsed = None
    elif suffix in {".yaml", ".yml"}:
        yaml_mod = optional_import("yaml")
        if yaml_mod is not None:
            try:
                parsed = yaml_mod.safe_load(content)
            except Exception:
                parsed = None
    if parsed is not None:
        return _structured_serialized_preview(
            parsed,
            file_path=file_path,
            format_name=format_name,
            kind="structured-text",
            max_bytes=max_bytes,
            extra=_collection_stats(parsed),
        )
    return _structured_serialized_preview(
        content,
        file_path=file_path,
        format_name=format_name,
        kind="structured-text",
        max_bytes=max_bytes,
        extra={},
        raw_text=True,
    )


def _structured_markup_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    parsed = _extract_html_outline(content)
    if parsed:
        return _structured_serialized_preview(
            parsed["content"],
            file_path=file_path,
            format_name=parsed["format"],
            kind="markup",
            max_bytes=max_bytes,
            extra=parsed["extra"],
            raw_text=True,
        )
    return _structured_serialized_preview(
        content,
        file_path=file_path,
        format_name=Path(file_path).suffix.lower().lstrip(".") or "markup",
        kind="markup",
        max_bytes=max_bytes,
        extra={},
        raw_text=True,
    )


def _structured_xml_preview(file_path: str, content: str, *, max_bytes: int) -> dict[str, Any]:
    try:
        root = ET.fromstring(content)
    except Exception:
        return _structured_markup_preview(file_path, content, max_bytes=max_bytes)
    lines: list[str] = []
    _append_xml_outline(lines, root, depth=0, max_items=24)
    outline = "\n".join(lines).strip() or content.strip()
    return _structured_serialized_preview(
        outline,
        file_path=file_path,
        format_name="xml",
        kind="markup",
        max_bytes=max_bytes,
        extra={"rootTag": _xml_local_name(root.tag), "tagCount": _count_xml_tags(root)},
        raw_text=True,
    )


def _structured_serialized_preview(
    value: Any,
    *,
    file_path: str,
    format_name: str,
    kind: str,
    max_bytes: int,
    extra: dict[str, Any],
    raw_text: bool = False,
) -> dict[str, Any]:
    if raw_text:
        content = str(value or "").strip()
    else:
        try:
            content = json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True)
        except Exception:
            content = str(value)
    truncated = len(content) > max_bytes
    if truncated:
        content = content[:max_bytes].rstrip()
    if not content:
        content = str(value)
    preview: dict[str, Any] = {
        "kind": kind,
        "format": format_name,
        "content": content,
        "truncated": truncated,
        "fileName": Path(file_path).name,
    }
    preview.update({k: v for k, v in extra.items() if v is not None})
    return preview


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


def _normalize_preview_text(value: str) -> str:
    return " ".join(str(value or "").split())


def _structured_table_markdown(content: str, *, delimiter: str) -> str | None:
    try:
        reader = csv.reader(io.StringIO(content), delimiter=delimiter)
    except Exception:
        return None
    header: list[str] | None = None
    rows: list[list[str]] = []
    for index, row in enumerate(reader):
        normalized = [str(cell).strip() for cell in row]
        if index == 0:
            header = normalized
            continue
        rows.append(normalized)
        if len(rows) >= STRUCTURED_XLSX_PREVIEW_ROWS:
            break
    if not header:
        return None
    rendered = format_markdown_table(
        rows,
        headers=header,
        fixed_width=True,
        max_rows=STRUCTURED_XLSX_PREVIEW_ROWS,
    )
    return rendered or None


def _structured_table_preview(file_path: str, content: str | None, *, delimiter: str) -> dict[str, Any]:
    del file_path
    if not content:
        return {}
    try:
        reader = csv.reader(io.StringIO(content), delimiter=delimiter)
    except Exception:
        return {}
    header: list[str] | None = None
    sample_rows: list[list[str]] = []
    row_count = 0
    for row_index, row in enumerate(reader):
        if row_index == 0:
            header = [str(cell).strip() for cell in row]
            continue
        row_count += 1
        if header is None or len(sample_rows) >= STRUCTURED_XLSX_PREVIEW_ROWS:
            continue
        padded = [str(cell) for cell in row[: len(header)]]
        padded.extend([""] * max(0, len(header) - len(padded)))
        sample_rows.append(padded)
    if header is None:
        return {}
    return {
        "kind": "table",
        "format": "csv" if delimiter == "," else "tsv",
        "columns": header,
        "rows": sample_rows,
        "headers": header,
        "rowCount": row_count,
        "columnCount": len(header),
        "sampleRows": sample_rows,
        "truncated": row_count > len(sample_rows),
    }


def _structured_notebook_preview(file_path: str, content: str | None) -> dict[str, Any]:
    del file_path
    if not content:
        return {}
    try:
        notebook = json.loads(content)
    except Exception:
        return {}
    cells = notebook.get("cells") if isinstance(notebook, dict) else None
    if not isinstance(cells, list):
        return {}
    cell_summaries: list[dict[str, Any]] = []
    rendered_cells: list[dict[str, Any]] = []
    for index, cell in enumerate(cells[:6]):
        if not isinstance(cell, dict):
            continue
        source = cell.get("source") or []
        if isinstance(source, list):
            source_lines = [str(item).rstrip("\n") for item in source]
            source_text = "".join(source_lines)
        else:
            source_text = str(source)
            source_lines = source_text.splitlines()
        cell_type = str(cell.get("cell_type") or "unknown")
        raw_outputs = cell.get("outputs")
        outputs = raw_outputs if isinstance(raw_outputs, list) else []
        output_texts = [json.dumps(o, ensure_ascii=False)[:180] for o in outputs if isinstance(o, (dict, list))]
        cell_summaries.append({"cellType": cell_type, "sourcePreview": source_text[:180], "outputCount": len(outputs)})
        rendered_cells.append(
            {"index": index, "cellType": cell_type, "source": source_lines[:12], "outputs": output_texts[:4]}
        )
    return {
        "kind": "notebook",
        "format": "ipynb",
        "cells": rendered_cells,
        "cellCount": len(cells),
        "cellSummaries": cell_summaries,
        "truncated": len(cells) > len(rendered_cells),
    }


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


def _structured_pdf_preview(file_path: str, content: str | None, *, max_bytes: int) -> dict[str, Any]:
    path = Path(file_path)
    if path.suffix.lower() != ".pdf" or not path.exists():
        return {}
    if content is None:
        content = _convert_pdf_to_markdown(file_path)
    if not content:
        return {}
    truncated = len(content) > max_bytes
    if truncated:
        content = content[:max_bytes].rstrip()
    page_count: int | None = None
    try:
        info_result, _binary = call_pdf_worker("viewer_info", {"path": str(file_path)})
        raw_count = info_result.get("page_count")
        if isinstance(raw_count, int) and raw_count >= 0:
            page_count = raw_count
    except Exception as exc:
        logger.debug("PDF worker page count failed for %s: %s", file_path, exc)
    if page_count is None:
        try:
            matches = re.findall(rb"/Type\s*/Page\b", path.read_bytes())
            page_count = len(matches) or None
        except Exception:
            page_count = None
    result: dict[str, Any] = {
        "kind": "document",
        "format": "pdf",
        "fileName": path.name,
        "title": path.name,
        "content": content,
        "truncated": truncated,
    }
    if page_count is not None:
        result["pageCount"] = page_count
    return result


def _structured_archive_preview(file_path: str) -> dict[str, Any]:
    path = Path(file_path)
    lowered_name = path.name.lower()
    entries: list[dict[str, Any]] = []
    archive_format = ""
    if lowered_name.endswith(".zip") and zipfile.is_zipfile(path):
        archive_format = "zip"
        with zipfile.ZipFile(path) as archive:
            for info in archive.infolist():
                mode = (info.external_attr >> 16) & 0o777777
                kind = "symlink" if (mode and stat.S_IFMT(mode) == stat.S_IFLNK) else ("directory" if info.is_dir() else "file")
                entries.append({"path": info.filename, "kind": kind, "sizeBytes": int(info.file_size or 0), "linkTarget": ""})
    elif any(lowered_name.endswith(s) for s in ARCHIVE_CONVERTED_SUFFIXES if s != ".zip") and tarfile.is_tarfile(path):
        archive_format = "tar"
        with tarfile.open(path) as archive:
            for m in archive.getmembers():
                kind = "directory" if m.isdir() else "symlink" if m.issym() else "hardlink" if m.islnk() else "file" if m.isfile() else "other"
                entries.append({"path": m.name, "kind": kind, "sizeBytes": int(m.size or 0), "linkTarget": getattr(m, "linkname", "") or ""})
    else:
        return {}
    preview_entries = entries[:24]
    return {
        "kind": "archive",
        "format": archive_format,
        "entryCount": len(entries),
        "previewEntries": preview_entries,
        "truncated": len(entries) > len(preview_entries),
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


def _xlsx_preview_summary(file_path: str) -> tuple[str | None, dict[str, Any]]:
    zip_markdown, zip_structured = _xlsx_zip_summary(file_path)
    if zip_structured.get("truncated"):
        return zip_markdown, zip_structured
    markitdown_result = _convert_with_markitdown(file_path)
    if markitdown_result:
        if zip_structured:
            return markitdown_result, zip_structured
        return markitdown_result, {"kind": "table", "format": "xlsx", "fileName": Path(file_path).name, "source": "markitdown"}
    return zip_markdown, zip_structured


def _xlsx_zip_summary(file_path: str) -> tuple[str | None, dict[str, Any]]:
    path = Path(file_path)
    if not path.exists():
        return None, {}
    try:
        with zipfile.ZipFile(path) as archive:
            sheet_entries = _xlsx_all_sheets(archive)
            if not sheet_entries:
                return None, {}
            sections: list[str] = []
            structured_sheets: list[dict[str, Any]] = []
            for sheet_name, sheet_path in sheet_entries:
                cols_truncated_flag: list[bool] = []
                row_count, max_column, sample_row_maps, needed = _xlsx_collect_sheet_preview(
                    archive,
                    sheet_path,
                    max_preview_rows=STRUCTURED_XLSX_PREVIEW_ROWS,
                    truncated_out=cols_truncated_flag,
                )
                cols_truncated = bool(cols_truncated_flag)
                if row_count == 0 or not sample_row_maps:
                    continue
                shared = _xlsx_load_shared_strings(archive, needed)
                resolved_rows = _xlsx_resolve_preview_rows(sample_row_maps, shared, column_count=max_column)
                if not resolved_rows or not (headers := [str(cell).strip() for cell in resolved_rows[0]]):
                    continue
                data_rows = [list(row) for row in resolved_rows[1:]]
                section_markdown = _rows_to_markdown(sheet_name, headers, data_rows)
                if section_markdown:
                    sections.append(section_markdown)
                structured_sheets.append(
                    {
                        "sheetName": sheet_name,
                        "columns": headers,
                        "rows": data_rows,
                        "headers": headers,
                        "rowCount": max(0, row_count - 1),
                        "columnCount": min(MAX_PREVIEW_COLUMNS, max(max_column, len(headers))),
                        "sampleRows": data_rows,
                        "truncated": cols_truncated or row_count - 1 > len(data_rows),
                    }
                )
    except Exception as exc:
        logger.debug("XLSX zip summary failed for %s: %s", file_path, exc)
        return None, {}
    if not sections or not structured_sheets:
        return None, {}
    first = structured_sheets[0]
    return "\n\n".join(sections), {
        "kind": "table",
        "format": "xlsx",
        "fileName": path.name,
        "sheetName": first["sheetName"],
        "sheetNames": [sheet["sheetName"] for sheet in structured_sheets],
        "sheetCount": len(sheet_entries),
        "columns": first["columns"],
        "rows": first["rows"],
        "headers": first["headers"],
        "rowCount": first["rowCount"],
        "columnCount": first["columnCount"],
        "sampleRows": first["sampleRows"],
        "truncated": any(sheet["truncated"] for sheet in structured_sheets),
    }


def _odf_preview_summary(file_path: str) -> tuple[str | None, dict[str, Any]]:
    path = Path(file_path)
    root = _odf_content_root(file_path) if path.exists() else None
    return _odf_spreadsheet_preview(root, path.name) if root is not None else (None, {})


def _xlsx_all_sheets(archive: zipfile.ZipFile) -> list[tuple[str, str]]:
    try:
        workbook_root = ET.fromstring(
            read_zip_member_bounded(
                archive, "xl/workbook.xml", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
        )
        rels_root = ET.fromstring(
            read_zip_member_bounded(
                archive, "xl/_rels/workbook.xml.rels", max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
        )
    except Exception:
        return []
    rel_ns = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    rels = {
        str(rel.attrib.get("Id") or ""): str(rel.attrib.get("Target") or "")
        for rel in rels_root.findall("{http://schemas.openxmlformats.org/package/2006/relationships}Relationship")
        if str(rel.attrib.get("Id") or "") and str(rel.attrib.get("Target") or "")
        and str(rel.attrib.get("TargetMode") or "").lower() != "external"
    }
    sheets = workbook_root.findall(
        "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheets/{http://schemas.openxmlformats.org/spreadsheetml/2006/main}sheet"
    )
    entries: list[tuple[str, str]] = []
    for sheet in sheets:
        rel_id = str(sheet.attrib.get(f"{rel_ns}id") or "")
        target = rels.get(rel_id, "")
        if rel_id and target:
            sheet_name = str(sheet.attrib.get("name") or f"Sheet{len(entries) + 1}")
            cleaned = target.lstrip("/")
            norm = posixpath.normpath(cleaned if cleaned.startswith("xl/") else posixpath.join("xl", cleaned))
            entries.append((sheet_name, norm))
    return entries


def _xlsx_collect_sheet_preview(
    archive: zipfile.ZipFile,
    sheet_path: str,
    *,
    max_preview_rows: int,
    truncated_out: list[bool] | None = None,
) -> tuple[int, int, list[dict[int, tuple[str, str | int]]], set[int]]:
    sample_row_maps: list[dict[int, tuple[str, str | int]]] = []
    needed_shared: set[int] = set()
    row_count = 0
    max_column = 0
    sample_limit = max_preview_rows + 1
    scan_limit = sample_limit + 1
    try:
        with archive.open(sheet_path) as raw_handle:
            bounded_handle = _BoundedBinaryStream(
                raw_handle, max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
            for _event, elem in ET.iterparse(bounded_handle, events=("end",)):
                if _xml_local_name(elem.tag) != "row":
                    continue
                row_count += 1
                row_map: dict[int, tuple[str, str | int]] = {}
                for cell in elem:
                    if _xml_local_name(cell.tag) != "c":
                        continue
                    column_index = _xlsx_column_index(str(cell.attrib.get("r") or ""))
                    if column_index <= 0:
                        continue
                    if column_index > MAX_PREVIEW_COLUMNS:
                        if truncated_out is not None and not truncated_out:
                            truncated_out.append(True)
                        continue
                    max_column = max(max_column, column_index)
                    kind, value = _xlsx_cell_value(cell)
                    if kind == "shared_index":
                        row_map[column_index] = ("shared", value)
                        needed_shared.add(int(value))
                    else:
                        row_map[column_index] = ("text", str(value))
                if row_count <= sample_limit:
                    sample_row_maps.append(row_map)
                if row_count >= scan_limit:
                    break
                elem.clear()
    except Exception as exc:
        logger.debug("Sheet preview parse failed for %s: %s", sheet_path, exc)
        return 0, 0, [], set()
    return row_count, max_column, sample_row_maps, needed_shared


def _xlsx_load_shared_strings(archive: zipfile.ZipFile, needed_indices: set[int]) -> dict[int, str]:
    if not needed_indices:
        return {}
    try:
        with archive.open("xl/sharedStrings.xml") as raw_handle:
            bounded_handle = _BoundedBinaryStream(
                raw_handle, max_bytes=MAX_PREVIEW_ARCHIVE_MEMBER_BYTES
            )
            result: dict[int, str] = {}
            current_index = -1
            for _event, elem in ET.iterparse(bounded_handle, events=("end",)):
                if _xml_local_name(elem.tag) != "si":
                    continue
                current_index += 1
                if current_index in needed_indices:
                    result[current_index] = "".join(elem.itertext())
                    if len(result) >= len(needed_indices):
                        break
                elem.clear()
            return result
    except Exception:
        return {}


def _xlsx_resolve_preview_rows(
    sample_row_maps: list[dict[int, tuple[str, str | int]]],
    shared_strings: dict[int, str],
    *,
    column_count: int,
) -> list[list[str]]:
    width = min(max(0, column_count), MAX_PREVIEW_COLUMNS)
    resolved: list[list[str]] = []
    for row_map in sample_row_maps:
        row = [""] * width
        for column_index, (kind, value) in row_map.items():
            pos = column_index - 1
            if 0 <= pos < width:
                row[pos] = shared_strings.get(int(value), "") if kind == "shared" else str(value)
        resolved.append(row)
    return resolved


def _xlsx_cell_value(cell: ET.Element) -> tuple[str, str | int]:
    cell_type = str(cell.attrib.get("t") or "")
    ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
    if cell_type == "s":
        shared_text = cell.findtext(f"{ns}v") or "0"
        try:
            return "shared_index", int(shared_text)
        except ValueError:
            return "text", shared_text
    if cell_type == "inlineStr":
        inline = cell.find(f"{ns}is")
        return "text", "".join(inline.itertext()) if inline is not None else ""
    if cell_type == "b":
        return "text", "TRUE" if (cell.findtext(f"{ns}v") or "0").strip() == "1" else "FALSE"
    value = cell.findtext(f"{ns}v")
    return ("text", value) if value is not None else ("text", "".join(cell.itertext()))


def _xlsx_column_index(cell_ref: str) -> int:
    index = 0
    for character in cell_ref:
        if not character.isalpha():
            break
        code = ord(character.upper()) - ord("A") + 1
        if code < 1 or code > 26:
            return 0
        index = index * 26 + code
        if index > MAX_PREVIEW_COLUMNS:
            return MAX_PREVIEW_COLUMNS + 1
    return index


__all__ = [
    "ARCHIVE_CONVERTED_SUFFIXES",
    "ARCHIVE_METADATA_SUFFIXES",
    "LEGACY_OFFICE_METADATA_SUFFIXES",
    "PreviewResult",
    "PreviewService",
    "PreviewTier",
    "TIER_CONVERTED",
    "TIER_METADATA",
    "TIER_RICH",
    "get_structured_preview_data",
    "get_structured_preview_markdown",
]
