"""File reading, size/binary detection and the metadata-only HTML and text renderers."""
from __future__ import annotations

import html as html_escape
import logging
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .preview_tiers import _AUDIO_EXTS, _BINARY_NON_MEDIA_SUFFIXES, _IMAGE_EXTS, _VIDEO_EXTS

logger = logging.getLogger(__name__)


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

def _render_fallback(code: str) -> str:
    lines = html_escape.escape(code).split("\n")
    numbered = "\n".join(
        f'<span class="line-number">{i + 1}</span><span class="line-content">{line}</span>'
        for i, line in enumerate(lines)
    )
    return f"<pre><code>{numbered}</code></pre>"
