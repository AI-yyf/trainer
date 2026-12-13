"""Result metadata helpers: match positions, document locations, anchors and preview metadata."""
from __future__ import annotations

import re
from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from .governance import BLOCKING_QUALITY_FLAGS, source_extension
from .models import ResourceChunk


def _best_match_position(content: str, terms: list[str]) -> int:
    """Return a character offset inside the section that best covers query terms."""
    lines = str(content or "").splitlines()
    if not lines or not terms:
        return -1
    normalized_terms = [term.lower() for term in terms if len(term) >= 2]
    if not normalized_terms:
        return -1

    heading_pattern = re.compile(r"^#{1,6}\s+(.+?)\s*$")
    headings = [
        (index, match.group(1).strip())
        for index, line in enumerate(lines)
        if (match := heading_pattern.match(line.strip()))
    ]
    sections: list[tuple[int, int, str]] = []
    if headings:
        if headings[0][0] > 0:
            sections.append((0, headings[0][0] - 1, ""))
        for pos, (start, title) in enumerate(headings):
            end = headings[pos + 1][0] - 1 if pos + 1 < len(headings) else len(lines) - 1
            sections.append((start, end, title))
    else:
        sections.append((0, len(lines) - 1, ""))

    best_section: tuple[int, int, str] | None = None
    best_section_score = -1
    for section in sections:
        start, end, title = section
        section_text = "\n".join(lines[start : end + 1]).lower()
        covered = sum(1 for term in normalized_terms if term in section_text)
        if covered == 0:
            continue
        heading_match = bool(title) and any(term in title.lower() for term in normalized_terms)
        score = covered * 10 + (20 if heading_match else 0)
        if score > best_section_score:
            best_section_score = score
            best_section = section
    if best_section is None:
        return -1

    start, end, _title = best_section
    best_line = start
    best_line_score = -1
    for index in range(start, end + 1):
        line_lower = lines[index].lower()
        line_score = sum(1 for term in normalized_terms if term in line_lower)
        if line_score > best_line_score:
            best_line = index
            best_line_score = line_score
    if best_line_score <= 0:
        best_line = start
    return sum(len(line) + 1 for line in lines[:best_line])

def _resolve_document_location(anchors: list[dict[str, Any]], line: int) -> dict[str, Any]:
    """Resolve a Markdown line to the nearest page, slide, or heading anchor."""
    resolved: dict[str, Any] = {}
    for kind in ("page", "slide", "heading"):
        best: dict[str, Any] | None = None
        for anchor in anchors:
            if str(anchor.get("kind") or "") != kind:
                continue
            try:
                anchor_line = int(anchor.get("line") or 0)
            except (TypeError, ValueError):
                continue
            if anchor_line <= line:
                best = anchor
            else:
                break
        if best is None:
            continue
        if kind == "page":
            resolved["page"] = best.get("index")
            resolved["anchor_id"] = f"¶page{best.get('index')}@{line}"
        elif kind == "slide":
            resolved["slide"] = best.get("index")
            if best.get("label"):
                resolved["slide_title"] = best.get("label")
            resolved.setdefault("anchor_id", f"¶slide{best.get('index')}@{line}")
        else:
            resolved["heading"] = best.get("label") or ""
            resolved.setdefault("anchor_id", f"¶h{best.get('index')}@{line}")
        resolved["line_start"] = line
    return resolved

def compact_anchors(chunks: list[ResourceChunk]) -> list[dict[str, Any]]:
    anchors: list[dict[str, Any]] = []
    for chunk in chunks:
        metadata = chunk.metadata if isinstance(chunk.metadata, dict) else {}
        if not metadata:
            continue
        compact = {
            key: metadata[key]
            for key in (
                "anchor_id",
                "page",
                "slide",
                "slide_title",
                "heading",
                "markdown_path",
                "line_start",
                "line_end",
            )
            if metadata.get(key) not in {None, ""}
        }
        if compact:
            anchors.append(compact)
    return anchors

_PRESERVED_SOURCE_SUFFIXES = frozenset(
    {
        ".pdf",
        ".py",
        ".ts",
        ".tsx",
        ".mts",
        ".cts",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".go",
        ".rs",
        ".c",
        ".h",
        ".cpp",
        ".cc",
        ".cxx",
        ".hpp",
        ".hh",
        ".hxx",
        ".java",
        ".kt",
        ".rb",
        ".sh",
        ".bash",
        ".zsh",
        ".sql",
        ".json",
        ".yaml",
        ".yml",
        ".toml",
        ".csv",
        ".tsv",
        ".txt",
        ".rst",
        ".html",
        ".css",
        ".tex",
        ".xml",
    }
)

def _preserved_source_suffix(resource: ApiResourceRecord) -> str:
    for candidate in (
        resource.canonical_original_path,
        resource.sandbox_path,
        resource.source,
        resource.name,
    ):
        raw = str(candidate or "").strip()
        if not raw:
            continue
        suffix = source_extension(raw)
        if suffix in _PRESERVED_SOURCE_SUFFIXES:
            return suffix
    return ""

def search_file_type(resource: ApiResourceRecord) -> str:
    preserved_suffix = _preserved_source_suffix(resource)
    if preserved_suffix and (resource.kind in {"pdf", "code", "data"} or not resource.canonical_markdown_path or preserved_suffix != ".html"):
        return preserved_suffix.lstrip(".")
    if resource.kind == "pdf":
        return "pdf"
    if resource.canonical_markdown_path:
        return "md"
    suffix = source_extension(resource.sandbox_path or resource.source)
    return suffix.lstrip(".") if suffix else resource.kind

def search_trust_state(resource: ApiResourceRecord) -> str:
    if resource.index_status == "failed" or any(flag in BLOCKING_QUALITY_FLAGS for flag in resource.quality_flags):
        return "blocked"
    if resource.trust_score >= 0.7:
        return "trusted"
    if resource.trust_score >= 0.35:
        return "review"
    return "unverified"

def search_preview_metadata(resource: ApiResourceRecord) -> tuple[str, str, str]:
    preserved_suffix = _preserved_source_suffix(resource)
    is_preserved = bool(preserved_suffix) and (
        resource.kind in {"pdf", "code", "data"}
        or preserved_suffix != ".html"
        or not resource.canonical_markdown_path
    )
    if resource.canonical_markdown_path and not is_preserved and resource.kind != "pdf":
        return "rich", "markdown", ".md"
    suffix = preserved_suffix or source_extension(resource.sandbox_path or resource.source)
    preview_kind = "text"
    preview_tier = "rich"
    if suffix in {".csv", ".tsv", ".xlsx", ".xls", ".xlsm", ".ods"}:
        preview_kind = "table"
    elif suffix in {".pdf", ".docx", ".docm", ".pptx", ".pptm", ".epub", ".eml", ".odt", ".odp", ".rtf"}:
        preview_kind = "document"
        preview_tier = "converted"
    elif suffix in {".zip", ".tar", ".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".7z", ".rar"}:
        preview_kind = "archive"
        preview_tier = "converted"
    elif suffix == ".ipynb":
        preview_kind = "notebook"
    elif suffix in {".html", ".htm", ".xml"}:
        preview_kind = "markup"
    elif resource.kind == "image":
        preview_kind = "image"
        preview_tier = "metadata"
    elif resource.kind in {"markdown", "code"}:
        preview_kind = resource.kind
    elif resource.kind == "url":
        preview_kind = "document"
        preview_tier = "converted"
    return preview_tier, preview_kind, suffix
