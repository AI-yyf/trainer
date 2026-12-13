"""Canonical version bytes, captured source URLs, filenames, anchors and markdown probes."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from .canonical import CanonicalDocument
from .capture import capture_url_from_tags
from .version_check import effective_capture_tags


def canonical_version_bytes(document: CanonicalDocument) -> bytes:
    """Stable content identity for a canonical Markdown body."""
    return document.body.replace(f"assets/{document.resource_id}/", "assets/").encode("utf-8")

def captured_pdf_source_url(resource: ApiResourceRecord) -> str:
    if resource.kind != "pdf":
        return ""
    return capture_url_from_tags(effective_capture_tags(resource))

def count_markdown_tables(body: str) -> int:
    """Count Markdown table blocks (header row + separator row)."""
    return len(re.findall(r"(?m)^\|[^\n]*\|\s*\n\|[\s:|-]+\|\s*$", body or ""))

def original_filename_for(resource: Any, source_path: Path) -> str:
    """Prefer the resource display name over its internal materialized filename."""
    suffix = source_path.suffix
    display = str(getattr(resource, "name", "") or "").strip()
    if not display:
        return source_path.name
    display_name = Path(display).name
    if Path(display_name).suffix.lower() == suffix.lower():
        return display_name
    return f"{Path(display_name).stem}{suffix}" if Path(display_name).suffix else f"{display_name}{suffix}"

def has_readable_markdown(markdown_path: Path | None) -> bool:
    """Return True only when a non-empty canonical Markdown file exists on disk."""
    if markdown_path is None:
        return False
    try:
        return markdown_path.is_file() and markdown_path.stat().st_size > 0
    except OSError:
        return False

def url_snapshot_filename(name: str) -> str:
    display_name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "-", name.strip()).strip() or "capture"
    if not display_name.lower().endswith(".md"):
        display_name = f"{display_name}.md"
    return display_name[:120]

def last_anchor_before(anchors: list[Any], line: int) -> Any | None:
    match = None
    for anchor in anchors:
        if anchor.line <= line:
            match = anchor
        else:
            break
    return match
