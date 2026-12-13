"""Converted-tier renderers: PDF, ODF, RTF and archive to Markdown, plus Markdown to HTML."""
from __future__ import annotations

import html as html_escape
import logging
import re
import tarfile
import zipfile
from pathlib import Path

from .canonical import extract_pdf_literal_text, extract_pdf_stream_texts
from .pdf_worker import PdfWorkerError, call_pdf_worker
from .preview_odf import (
    _odf_content_root,
    _odf_presentation_preview,
    _odf_spreadsheet_preview,
    _odf_text_preview,
)
from .preview_tiers import ARCHIVE_CONVERTED_SUFFIXES

logger = logging.getLogger(__name__)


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
