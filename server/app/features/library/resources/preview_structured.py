"""Bounded structured-preview readers for EML, EPUB, PDF and archive sources."""
from __future__ import annotations

import logging
import re
import stat
import tarfile
import zipfile
from pathlib import Path
from typing import Any

from .pdf_worker import call_pdf_worker
from .preview_convert import _convert_pdf_to_markdown
from .preview_email_epub import _epub_preview_data, _parse_eml_message
from .preview_metadata import _read_file_content
from .preview_tiers import ARCHIVE_CONVERTED_SUFFIXES

logger = logging.getLogger(__name__)


def _bound_content(file_path: str, content: str | None, max_bytes: int) -> str | None:
    if content is None:
        return _read_file_content(file_path, max_bytes=max_bytes)
    return content[:max_bytes] if len(content) > max_bytes else content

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
