"""Canonical document vocabulary and dispatch tables.

Split out of ``canonical`` so that module keeps one lane per file: the source-type
and MIME tables, the parser-version labels, and the dataclasses every parser
returns (document, assets, anchors, parse error).
"""

from __future__ import annotations

from dataclasses import (
    dataclass,
    field,
)
from typing import Any

from .front_matter import render_front_matter

CANONICAL_PARSER_VERSION = "1"

SOURCE_TYPE_BY_SUFFIX: dict[str, str] = {
    ".docx": "docx",
    ".docm": "docx",
    ".pptx": "pptx",
    ".pptm": "pptx",
    ".pdf": "pdf",
    ".epub": "epub",
    ".html": "html",
    ".htm": "html",
    ".xhtml": "html",
    ".md": "markdown",
    ".markdown": "markdown",
    ".mdown": "markdown",
    ".mkd": "markdown",
    ".txt": "text",
    ".text": "text",
    ".rst": "text",
    ".log": "text",
    ".csv": "text",
    ".tsv": "text",
    ".py": "code",
    ".ts": "code",
    ".tsx": "code",
    ".js": "code",
    ".jsx": "code",
    ".mjs": "code",
    ".cjs": "code",
    ".json": "code",
    ".yaml": "code",
    ".yml": "code",
    ".toml": "code",
    ".ini": "code",
    ".cfg": "code",
    ".sh": "code",
    ".ps1": "code",
    ".rs": "code",
    ".go": "code",
    ".java": "code",
    ".kt": "code",
    ".c": "code",
    ".h": "code",
    ".cpp": "code",
    ".hpp": "code",
    ".cs": "code",
    ".rb": "code",
    ".php": "code",
    ".swift": "code",
    ".sql": "code",
    ".css": "code",
    ".scss": "code",
    ".vue": "code",
    ".svelte": "code",
    ".png": "image",
    ".jpg": "image",
    ".jpeg": "image",
    ".gif": "image",
    ".webp": "image",
    ".bmp": "image",
    ".svg": "image",
    ".tif": "image",
    ".tiff": "image",
}

PARSER_BY_SOURCE_TYPE: dict[str, str] = {
    "docx": "docx-v1",
    "pptx": "pptx-v1",
    "pdf": "pdf-v1",
    "epub": "epub-v1",
    "html": "html-v1",
    "markdown": "markdown-v1",
    "text": "text-v1",
    "code": "text-v1",
    "image": "image-v1",
}

MIME_BY_SUFFIX: dict[str, str] = {
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".docm": "application/vnd.ms-word.document.macroEnabled.12",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".pptm": "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
    ".pdf": "application/pdf",
    ".epub": "application/epub+zip",
    ".html": "text/html",
    ".htm": "text/html",
    ".xhtml": "application/xhtml+xml",
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".txt": "text/plain",
    ".rst": "text/x-rst",
    ".log": "text/plain",
    ".csv": "text/csv",
    ".tsv": "text/tab-separated-values",
    ".json": "application/json",
    ".yaml": "application/yaml",
    ".yml": "application/yaml",
    ".toml": "application/toml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".tif": "image/tiff",
    ".tiff": "image/tiff",
}

LEGACY_OFFICE_SUFFIXES = {".doc": "docx", ".ppt": "pptx", ".xls": "xlsx"}


class CanonicalParseError(ValueError):
    """A source could not be digested into a usable Markdown document."""

    def __init__(self, message: str, *, warnings: list[str] | None = None) -> None:
        super().__init__(message)
        self.warnings = list(warnings or [])


@dataclass(slots=True)
class CanonicalAsset:
    """One binary asset extracted from the source and stored next to the Markdown."""

    filename: str
    data: bytes
    source_part: str = ""
    media_type: str = ""


@dataclass(slots=True)
class DocumentAnchor:
    """A citable location inside the Markdown body."""

    kind: str  # "page" | "slide" | "heading"
    index: int
    label: str
    line: int  # 1-based line inside the Markdown body (excluding front matter)

    def as_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"kind": self.kind, "index": self.index, "line": self.line}
        if self.label:
            payload["label"] = self.label
        return payload


@dataclass(slots=True)
class CanonicalDocument:
    """The canonical Markdown projection of one source file."""

    resource_id: str
    source_type: str
    parser: str
    parser_version: str
    body: str
    original_filename: str
    original_mime: str
    original_size: int
    content_hash: str
    imported_at: str
    version_id: str = ""
    source_url: str = ""
    page_count: int | None = None
    slide_count: int | None = None
    warnings: list[str] = field(default_factory=list)
    assets: list[CanonicalAsset] = field(default_factory=list)
    anchors: list[DocumentAnchor] = field(default_factory=list)

    def front_matter(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "resource_id": self.resource_id,
            "source_type": self.source_type,
            "original_filename": self.original_filename,
            "original_mime": self.original_mime,
            "original_size": self.original_size,
            "content_hash": self.content_hash,
            "version_id": self.version_id,
            "imported_at": self.imported_at,
            "parser": self.parser,
            "parser_version": self.parser_version,
            "warnings": list(self.warnings),
        }
        if self.source_url:
            payload["source_url"] = self.source_url
        if self.page_count is not None:
            payload["page_count"] = self.page_count
        if self.slide_count is not None:
            payload["slide_count"] = self.slide_count
        if self.assets:
            payload["asset_count"] = len(self.assets)
        if self.anchors:
            payload["anchors"] = [anchor.as_payload() for anchor in self.anchors]
        return payload

    def render(self) -> str:
        return render_front_matter(self.front_matter()) + self.body.rstrip() + "\n"
