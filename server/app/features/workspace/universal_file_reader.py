"""Strictly read-only universal file reader shared by `<ProjectRoot>` and `<LibraryRoot>`.

Extracts readable content from code/text (UTF-8, UTF-8-BOM, UTF-16, UTF-32, GB18030,
Big5, Shift-JIS, EUC-KR, Latin-1), PDFs (page-range extraction via isolated PyMuPDF
worker + bounded OCR fallback for scanned pages), Office/ODF/EPUB/EML/RTF/archives
(via existing ``preview.py`` converters), images (dimensions + optional OCR), and
SQLite databases (strictly ``?mode=ro&immutable=1`` so zero ``-wal``/``-shm`` files are
ever written). Never mutates disk.
"""

from __future__ import annotations

import logging
import sqlite3
from pathlib import Path
from typing import Any

from ...platform.binary_io import detect_binary_kind, safe_binary_metadata
from ..library.resources.ocr import ocr_image_bytes
from ..library.resources.pdf_worker import PdfWorkerError, call_pdf_worker
from ..library.resources.preview import (
    _convert_archive_to_markdown,
    _convert_odf_to_markdown,
    _convert_rtf_to_markdown,
    _is_archive_preview_candidate,
    get_structured_preview_markdown,
)
from .pdf_visual import apply_pdf_visual_mode, encode_image_for_vision

logger = logging.getLogger("trainer.workspace.universal_reader")

EXTRACTABLE_DOCUMENT_SUFFIXES: frozenset[str] = frozenset(
    {
        ".pdf", ".docx", ".docm", ".pptx", ".pptm", ".xlsx", ".xlsm",
        ".odt", ".ods", ".odp", ".epub", ".eml", ".rtf",
        ".zip", ".tar", ".tgz", ".gz", ".bz2", ".xz",
    }
)
_PREVIEW_CONVERT_SUFFIXES: frozenset[str] = frozenset({".docx", ".docm", ".pptx", ".pptm", ".xlsx", ".xlsm", ".epub", ".eml"})
_IMAGE_SUFFIXES: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".ico", ".tiff", ".tif", ".avif", ".heic"})
_MAX_TEXT_READ_BYTES = 16 * 1024 * 1024
_MAX_GREP_TEXT_BYTES = 2 * 1024 * 1024
_MAX_GREP_DOC_BYTES = 10 * 1024 * 1024
_MAX_DEFAULT_PDF_PAGES = 12
_MAX_PDF_RANGE_SPAN = 40
_MAX_OCR_FALLBACK_PAGES = 3
_FALLBACK_ENCODINGS: tuple[str, ...] = ("gb18030", "big5", "shift_jis", "euc_kr", "cp1252", "latin-1")


def _parse_pos_int(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = int(raw)
        return value if value >= 1 else None
    except (TypeError, ValueError):
        return None


def decode_text_bytes(raw: bytes) -> tuple[str, str]:
    """Decode text bytes cleanly without replacing valid CJK or UTF-16 characters."""
    if not raw:
        return "", "utf-8"
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig", errors="replace"), "utf-8-sig"
    if raw.startswith(b"\xff\xfe\x00\x00"):
        return raw[4:].decode("utf-32-le", errors="replace"), "utf-32-le"
    if raw.startswith(b"\x00\x00\xfe\xff"):
        return raw[4:].decode("utf-32-be", errors="replace"), "utf-32-be"
    if raw.startswith(b"\xff\xfe"):
        return raw[2:].decode("utf-16-le", errors="replace"), "utf-16-le"
    if raw.startswith(b"\xfe\xff"):
        return raw[2:].decode("utf-16-be", errors="replace"), "utf-16-be"
    try:
        return raw.decode("utf-8", errors="strict"), "utf-8"
    except UnicodeDecodeError:
        pass
    for enc in _FALLBACK_ENCODINGS:
        try:
            decoded = raw.decode(enc, errors="strict")
            if enc != "latin-1":
                bad = sum(1 for ch in decoded[:4096] if ord(ch) < 32 and ch not in "\t\r\n")
                if bad > 0:
                    continue
            return decoded, enc
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace"), "utf-8"


def _slice_lines(
    text: str,
    *,
    start_line: int | None,
    end_line: int | None,
    max_chars: int,
) -> dict[str, Any]:
    lines = text.splitlines()
    total = len(lines)
    if start_line is None and end_line is None:
        sliced = text[:max_chars]
        return {
            "content": sliced,
            "total_lines": total,
            "line_count": len(sliced.splitlines()),
            "truncated": len(text) > max_chars,
        }
    if total == 0:
        return {"content": "", "total_lines": 0, "line_count": 0, "start_line": 1, "end_line": 0, "truncated": False}
    s_idx = max(1, start_line) if start_line is not None else 1
    e_idx = max(s_idx, end_line) if end_line is not None else total
    joined = "\n".join(lines[s_idx - 1 : e_idx])
    truncated = len(joined) > max_chars or s_idx > 1 or e_idx < total
    sliced = joined[:max_chars]
    return {
        "content": sliced,
        "total_lines": total,
        "line_count": len(sliced.splitlines()),
        "start_line": s_idx,
        "end_line": min(e_idx, total),
        "truncated": truncated,
    }


def _ocr_pdf_pages(path: Path, page_numbers: list[int]) -> tuple[list[str], list[str]]:
    ocr_texts: list[str] = []
    warnings: list[str] = []
    for pno in page_numbers[:_MAX_OCR_FALLBACK_PAGES]:
        try:
            _meta, png_bytes = call_pdf_worker("viewer_render_page", {"path": str(path), "page": pno, "scale": 2.0})
        except PdfWorkerError:
            continue
        if not png_bytes:
            continue
        res = ocr_image_bytes(png_bytes)
        if res.text.strip():
            ocr_texts.append(f"## Page {pno} (OCR)\n\n{res.text.strip()}")
        for w in res.warnings:
            if w not in warnings:
                warnings.append(w)
    return ocr_texts, warnings


def read_pdf_pages_readonly(
    path: Path,
    *,
    page: int | None = None,
    start_page: int | None = None,
    end_page: int | None = None,
    max_chars: int = 12000,
    render_images: bool = False,
    vision_available: bool = False,
) -> dict[str, Any]:
    """Extract PDF page text (with optional page range and scanned-page OCR fallback)."""
    stat = path.stat()
    base_meta = safe_binary_metadata(path, "pdf")
    sp = _parse_pos_int(page) or _parse_pos_int(start_page) or 1
    if _parse_pos_int(page) is not None:
        ep = sp
    elif _parse_pos_int(end_page) is not None:
        ep = max(sp, min(int(end_page or sp), sp + _MAX_PDF_RANGE_SPAN - 1))
    else:
        ep = sp + _MAX_DEFAULT_PDF_PAGES - 1
    try:
        result, _ = call_pdf_worker("extract_plain_pages", {"path": str(path), "start_page": sp, "end_page": ep})
    except PdfWorkerError as exc:
        logger.debug("PDF worker failed for %s: %s", path, exc)
        return {
            **base_meta,
            "byte_size": stat.st_size,
            "pdf_metadata_error": True,
            "content": "",
            "line_count": 0,
            "truncated": False,
            "detail": f"Binary pdf file ({stat.st_size} bytes). Could not parse PDF text ({exc.code}).",
        }
    page_count = int(result.get("page_count") or 0)
    actual_start = int(result.get("start_page") or 1)
    actual_end = int(result.get("end_page") or 0)
    raw_pages_obj = result.get("pages")
    raw_pages = raw_pages_obj if isinstance(raw_pages_obj, list) else []
    sections: list[str] = []
    for offset, page_text in enumerate(raw_pages):
        cleaned = str(page_text or "").strip()
        if cleaned:
            sections.append(f"## Page {actual_start + offset}\n\n{cleaned}")
    toc = result.get("toc_preview") if isinstance(result.get("toc_preview"), list) else []
    warnings: list[str] = []
    scanned = False
    ocr_used = False
    if not sections and page_count > 0:
        if vision_available:
            scanned = True
        else:
            ocr_pages = list(range(actual_start, min(actual_end, actual_start + _MAX_OCR_FALLBACK_PAGES - 1) + 1))
            ocr_sections, ocr_warnings = _ocr_pdf_pages(path, ocr_pages)
            warnings.extend(ocr_warnings)
            if ocr_sections:
                sections, ocr_used = ocr_sections, True
            else:
                scanned = True
    body = "\n\n".join(sections)
    truncated = len(body) > max_chars or (actual_end < page_count)
    clipped = body[:max_chars]
    info: dict[str, Any] = {
        **base_meta,
        "byte_size": stat.st_size,
        "extracted_from": "pdf_ocr" if ocr_used else "pdf_text_layer",
        "page_count": page_count,
        "start_page": actual_start,
        "end_page": actual_end,
        "has_text_layer": bool(sections) and not ocr_used,
        "content": clipped,
        "line_count": len(clipped.splitlines()),
        "truncated": truncated,
    }
    if toc:
        info["toc_preview"] = toc[:24]
    if scanned:
        info["scanned_pdf"] = True
        info["detail"] = (
            f"Scanned PDF ({page_count} pages, no selectable text layer"
            + ("; OCR unavailable)." if warnings else ").")
        )
    elif actual_end < page_count:
        info["detail"] = f"Showing PDF pages {actual_start}-{actual_end} of {page_count}. Pass start_page/end_page or page to inspect other pages."
    if warnings:
        info["warnings"] = warnings
    return apply_pdf_visual_mode(
        info, path, actual_start=actual_start, actual_end=actual_end, page_count=page_count,
        scanned=scanned, render_images=render_images, vision_available=vision_available,
    )


def _read_image_readonly(path: Path, kind: str, *, vision_available: bool = False) -> dict[str, Any]:
    meta = safe_binary_metadata(path, kind)
    lines = [f"Image: {path.name} ({meta['byte_size']} bytes)"]
    try:
        from PIL import Image

        with Image.open(path) as img:
            w, h = img.size
            meta["width"] = w
            meta["height"] = h
            meta["image_format"] = img.format
            meta["image_mode"] = img.mode
            lines[0] = f"Image: {path.name} ({w}x{h}, {img.format or kind}, mode={img.mode}, {meta['byte_size']} bytes)"
    except Exception as exc:
        logger.debug("Image metadata parse skipped for %s: %s", path, exc)
    try:
        raw = path.read_bytes() if meta["byte_size"] <= 16 * 1024 * 1024 else b""
        if raw:
            ocr = ocr_image_bytes(raw)
            if ocr.text.strip():
                lines.extend(["", "## OCR Text", ocr.text.strip()])
                meta["extracted_from"] = "image_ocr"
            if vision_available and (img_item := encode_image_for_vision(raw, name=path.name)) is not None:
                meta["_llm_images"] = [img_item]
    except OSError:
        pass
    content = "\n".join(lines)
    return {**meta, "content": content, "line_count": len(content.splitlines()), "truncated": False}


def _read_sqlite_readonly(path: Path, max_chars: int) -> dict[str, Any]:
    meta = safe_binary_metadata(path, "sqlite")
    uri = f"{path.resolve().as_uri()}?mode=ro&immutable=1"
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=3.0)
        cur = conn.cursor()
        rows = cur.execute(
            "SELECT name, sql FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name LIMIT 40"
        ).fetchall()
        lines = [f"# SQLite Schema: {path.name}", ""]
        for name, sql_text in rows:
            safe_name = '"' + str(name).replace('"', '""') + '"'
            try:
                count_row = cur.execute(f"SELECT COUNT(*) FROM {safe_name}").fetchone()
                cnt = f" ({count_row[0]} rows)" if count_row else ""
            except sqlite3.Error:
                cnt = ""
            lines.append(f"## {name}{cnt}")
            if sql_text:
                lines.append(str(sql_text).strip())
            lines.append("")
        body = "\n".join(lines).strip() if rows else f"# SQLite Database: {path.name}\n\n(No tables)"
        return {
            **meta,
            "extracted_from": "sqlite_schema_ro",
            "content": body[:max_chars],
            "line_count": len(body.splitlines()),
            "truncated": len(body) > max_chars,
        }
    except sqlite3.Error as exc:
        logger.debug("Read-only SQLite inspection skipped for %s: %s", path, exc)
        return {
            **meta,
            "content": "",
            "line_count": 0,
            "truncated": False,
            "detail": f"Binary sqlite file ({meta['byte_size']} bytes). Could not read schema ({exc}).",
        }
    finally:
        if conn is not None:
            conn.close()


def _extract_doc_markdown(path: Path) -> str | None:
    suffix = path.suffix.lower()
    if suffix in _PREVIEW_CONVERT_SUFFIXES:
        return get_structured_preview_markdown(str(path))
    if suffix in {".odt", ".ods", ".odp"}:
        return _convert_odf_to_markdown(str(path))
    if suffix == ".rtf":
        return _convert_rtf_to_markdown(str(path))
    if _is_archive_preview_candidate(str(path)):
        return _convert_archive_to_markdown(str(path))
    return None


def read_universal_file(
    path: Path, *, max_chars: int = 8000, start_line: int | None = None, end_line: int | None = None,
    page: int | None = None, start_page: int | None = None, end_page: int | None = None,
    render_images: bool = False, vision_available: bool = False,
) -> dict[str, Any]:
    """Read any project or library file safely and strictly read-only."""
    suffix = path.suffix.lower()
    kind = detect_binary_kind(path)
    if kind == "pdf" or suffix == ".pdf":
        info = read_pdf_pages_readonly(
            path, page=page, start_page=start_page, end_page=end_page,
            max_chars=max_chars, render_images=render_images, vision_available=vision_available,
        )
        if (start_line is not None or end_line is not None) and info.get("content"):
            info.update(_slice_lines(str(info["content"]), start_line=start_line, end_line=end_line, max_chars=max_chars))
        return info
    if suffix in _PREVIEW_CONVERT_SUFFIXES or suffix in {".odt", ".ods", ".odp", ".rtf"} or _is_archive_preview_candidate(str(path)):
        meta = safe_binary_metadata(path, kind or suffix.lstrip(".") or "document")
        extracted = _extract_doc_markdown(path)
        if extracted is not None and extracted.strip():
            sliced = _slice_lines(extracted, start_line=start_line, end_line=end_line, max_chars=max_chars)
            return {**meta, "extracted_from": suffix.lstrip(".") or "document", **sliced}
    if kind is not None:
        if suffix in _IMAGE_SUFFIXES:
            return _read_image_readonly(path, kind, vision_available=vision_available)
        if kind == "sqlite":
            return _read_sqlite_readonly(path, max_chars)
        meta = safe_binary_metadata(path, kind)
        return {
            **meta,
            "line_count": 0,
            "truncated": False,
            "detail": f"Binary {kind} file ({meta['byte_size']} bytes). Refused UTF-8 text decoding to prevent corruption.",
        }
    size = path.stat().st_size
    if size > _MAX_TEXT_READ_BYTES:
        with path.open("rb") as handle:
            raw = handle.read(_MAX_TEXT_READ_BYTES)
    else:
        raw = path.read_bytes()
    text, encoding = decode_text_bytes(raw)
    sliced = _slice_lines(text, start_line=start_line, end_line=end_line, max_chars=max_chars)
    if size > _MAX_TEXT_READ_BYTES:
        sliced["truncated"] = True
    return {"is_binary": False, "byte_size": size, "encoding": encoding, **sliced}


def extract_searchable_text_for_grep(path: Path, *, max_bytes: int = 25 * 1024 * 1024) -> list[tuple[int | None, str]]:
    """Extract ``[(page_or_none, text), ...]`` for read-only grep across text, PDF, and Office files."""
    try:
        size = path.stat(follow_symlinks=False).st_size
    except OSError:
        return []
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        if size > max_bytes:
            return []
        try:
            res, _ = call_pdf_worker("extract_plain_pages", {"path": str(path), "start_page": 1, "end_page": 100})
        except PdfWorkerError:
            return []
        start_p = int(res.get("start_page") or 1)
        pages_obj = res.get("pages")
        pages = pages_obj if isinstance(pages_obj, list) else []
        return [(start_p + idx, str(t)) for idx, t in enumerate(pages) if str(t or "").strip()]
    if suffix in _PREVIEW_CONVERT_SUFFIXES or suffix in {".odt", ".ods", ".odp", ".rtf"}:
        if size > _MAX_GREP_DOC_BYTES:
            return []
        extracted = _extract_doc_markdown(path)
        return [(None, extracted)] if extracted and extracted.strip() else []
    if size > _MAX_GREP_TEXT_BYTES or detect_binary_kind(path) is not None:
        return []
    try:
        text, _enc = decode_text_bytes(path.read_bytes())
        return [(None, text)] if text else []
    except OSError:
        return []
