"""Shared artifact vocabulary: errors, notes, saved-artifact records, safe names and collision-free paths."""
from __future__ import annotations

import os
import re
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

GITHUB_REPOSITORY_API = "https://api.github.com/repos/{owner}/{repo}"

GITHUB_ARCHIVE_URL = "https://codeload.github.com/{owner}/{repo}/zip/refs/heads/{ref}"

GITHUB_ARCHIVE_HEAD_URL = "https://codeload.github.com/{owner}/{repo}/zip/HEAD"

GIT_CLONE_TIMEOUT_SECONDS = 300.0

GITHUB_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024

GITHUB_ARCHIVE_TIMEOUT_SECONDS = 120.0

MAX_ARCHIVE_ENTRIES = 20_000

MAX_EXTRACTED_BYTES = 512 * 1024 * 1024

_MAX_FILE_NAME_CHARS = 120

_CONTENT_SUFFIX_CHARS = 8

_UNSAFE_FILE_NAME = re.compile(r"[^\w. ()\[\]-]+", re.UNICODE)

class DownloadError(RuntimeError):
    """A display-safe download failure carrying its copy key and HTTP status."""

    def __init__(
        self,
        code: str,
        *,
        status_code: int,
        params: dict[str, str] | None = None,
    ) -> None:
        super().__init__(code)
        self.code = code
        self.status_code = status_code
        self.params = dict(params or {})

@dataclass(frozen=True, slots=True)
class ArtifactNote:
    """A user-visible note about a downloaded artifact (copy key + parameters)."""

    code: str
    params: dict[str, str] = field(default_factory=dict)

@dataclass(frozen=True, slots=True)
class SavedArtifact:
    """One artifact written into a library folder."""

    path: Path
    created: bool
    content_hash: str
    notes: tuple[ArtifactNote, ...] = ()

def safe_artifact_name(value: str, *, fallback: str, suffix: str = "") -> str:
    """Reduce a display title to a safe, readable file/folder name."""

    candidate = " ".join(str(value or "").split())
    candidate = _UNSAFE_FILE_NAME.sub("-", candidate).strip(" .-")
    if suffix and candidate.lower().endswith(suffix.lower()):
        candidate = candidate[: -len(suffix)]
    candidate = candidate[:_MAX_FILE_NAME_CHARS].rstrip(" .-")
    if not candidate:
        candidate = fallback
    return f"{candidate}{suffix}"

def _content_suffixed_name(name: str, content_hash: str) -> str:
    stem = Path(name).stem or name
    suffix = "".join(Path(name).suffixes)
    return f"{stem}-{content_hash[:_CONTENT_SUFFIX_CHARS]}{suffix}"

def _available_path(base: Path, *, content_hash: str) -> Path:
    """The base path when free, otherwise its content-suffixed sibling."""

    if not base.exists():
        return base
    candidate = base.with_name(_content_suffixed_name(base.name, content_hash))
    counter = 2
    while candidate.exists():
        stem = Path(_content_suffixed_name(base.name, content_hash)).stem
        candidate = candidate.with_name(f"{stem}-{counter}{base.suffix}")
        counter += 1
    return candidate

def _write_file_atomically(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(handle, "wb") as stream:
            stream.write(content)
        os.replace(temporary_path, path)
    except BaseException:
        temporary_path.unlink(missing_ok=True)
        raise
