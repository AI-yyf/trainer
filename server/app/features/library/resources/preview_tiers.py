"""Preview tier vocabulary, extension maps, bounded readers and the shared XML/text primitives."""
from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from typing import Any

from .canonical import MAX_ZIP_MEMBER_BYTES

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

def _xml_local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag

def _normalize_preview_text(value: str) -> str:
    return " ".join(str(value or "").split())
