"""Library path vocabulary: directory constants, safe relative/group paths and the public records."""
from __future__ import annotations

from dataclasses import dataclass

from .library_copy import library_message
from .library_downloads import ArtifactNote

LIBRARY_DIRECTORY_NAME = "Trainer Library"

LIBRARY_TRASH_DIRECTORY_NAME = ".trash"

MAX_LIBRARY_PATH_DEPTH = 6

MAX_LIBRARY_SEGMENT_CHARS = 60

MAX_LIBRARY_PATH_CHARS = 240

_RESERVED_LIBRARY_SEGMENTS = frozenset(
    {
        ".trainer",
        ".trainer-sandbox",
        ".git",
        "inline-resources",
        "sandbox",
    }
)

class LibraryError(RuntimeError):
    """A display-safe library failure carrying its copy key and HTTP mapping."""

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
        self.params = {key: str(value) for key, value in (params or {}).items()}

    def message(self, language: str | None) -> str:
        return library_message(self.code, language, **self.params)

    def as_detail(self, language: str | None) -> dict[str, str]:
        return {"code": self.code, "message": self.message(language)}

@dataclass(frozen=True, slots=True)
class LibraryDownload:
    """One downloaded artifact, expressed relative to the workspace root."""

    relative_path: str
    kind: str
    created: bool
    notes: tuple[ArtifactNote, ...] = ()

@dataclass(frozen=True, slots=True)
class LibraryGroupsSnapshot:
    """The real-folder group tree under the library management root."""

    managed_root: str
    exists: bool
    trash_root: str
    total_resource_count: int
    groups: list[dict[str, object]]

def normalize_library_relative_path(value: str) -> str:
    """Normalize a workspace-relative folder path into its POSIX identity.

    Raises ``LibraryError(invalid_target_dir)`` for absolute paths, ``..``
    traversal, hidden and reserved segments, or an over-long path.
    """

    raw = str(value or "").strip().replace("\\", "/")
    if not raw:
        raise LibraryError("invalid_target_dir", status_code=422)
    if raw.startswith("/") or raw.startswith("~") or "://" in raw:
        raise LibraryError("invalid_target_dir", status_code=422)
    if len(raw) > MAX_LIBRARY_PATH_CHARS:
        raise LibraryError("invalid_target_dir", status_code=422)
    if any(ord(character) < 32 for character in raw):
        raise LibraryError("invalid_target_dir", status_code=422)
    if len(raw) >= 2 and raw[1] == ":" and raw[0].isalpha():
        raise LibraryError("invalid_target_dir", status_code=422)
    segments = [segment.strip() for segment in raw.split("/") if segment.strip()]
    if not segments:
        raise LibraryError("invalid_target_dir", status_code=422)
    if len(segments) > MAX_LIBRARY_PATH_DEPTH:
        raise LibraryError("invalid_target_dir", status_code=422)
    normalized: list[str] = []
    for segment in segments:
        if segment in {".", ".."}:
            raise LibraryError("invalid_target_dir", status_code=422)
        if segment.startswith("."):
            raise LibraryError("invalid_target_dir", status_code=422)
        if len(segment) > MAX_LIBRARY_SEGMENT_CHARS:
            raise LibraryError("invalid_target_dir", status_code=422)
        if segment.casefold() in _RESERVED_LIBRARY_SEGMENTS:
            raise LibraryError("invalid_target_dir", status_code=422)
        normalized.append(segment)
    return "/".join(normalized)

def normalize_group_path(value: str) -> str:
    """Normalize a group path relative to the library management root.

    A leading ``Trainer Library/`` segment is accepted and normalized away so
    both ``Papers`` and ``Trainer Library/Papers`` name the same group.
    """

    raw = str(value or "").strip().replace("\\", "/").strip("/")
    if not raw:
        raise LibraryError("group_missing_path", status_code=422)
    segments = [segment.strip() for segment in raw.split("/") if segment.strip()]
    if segments and segments[0].casefold() == LIBRARY_DIRECTORY_NAME.casefold():
        segments = segments[1:]
    if not segments:
        raise LibraryError("group_is_library_root", status_code=409)
    try:
        return normalize_library_relative_path("/".join(segments))
    except LibraryError as exc:
        raise LibraryError("group_invalid_path", status_code=422) from exc
