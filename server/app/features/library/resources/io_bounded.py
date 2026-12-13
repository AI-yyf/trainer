"""Bounded readers for imported source files.

Split out of ``canonical`` so that module keeps one lane per file: every byte a
parser reads from disk or from a ZIP member goes through a cap, and optional
third-party modules are imported through one guarded helper.
"""

from __future__ import annotations

import logging
import zipfile
import zlib
from importlib import import_module
from pathlib import Path
from typing import Any

logger = logging.getLogger(__name__)


MAX_ZIP_MEMBER_BYTES = 16 * 1024 * 1024
MAX_PDF_STREAM_DECOMPRESSED_BYTES = 8 * 1024 * 1024
MAX_PDF_TOTAL_DECOMPRESSED_BYTES = 32 * 1024 * 1024
MAX_LOCAL_RESOURCE_BYTES = 128 * 1024 * 1024


def read_bounded_local_bytes(
    path: Path,
    *,
    max_bytes: int = MAX_LOCAL_RESOURCE_BYTES,
) -> bytes:
    """Stat first and read local resource bytes only within ``max_bytes``."""
    size = path.stat().st_size
    if size > max_bytes:
        raise OSError(
            f"Resource file {path.name} ({size} bytes) exceeds the {max_bytes}-byte limit."
        )
    return path.read_bytes()


def read_zip_member_bounded(
    archive: zipfile.ZipFile,
    name: str,
    *,
    max_bytes: int = MAX_ZIP_MEMBER_BYTES,
) -> bytes:
    """Read one ZIP member while enforcing an actual streamed decompressed byte cap."""
    limit = max(1, int(max_bytes))
    chunks: list[bytes] = []
    total = 0
    with archive.open(name) as handle:
        while True:
            chunk = handle.read(min(65536, limit - total + 1))
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise ValueError(
                    f"Archive member {name!r} exceeds the {limit}-byte decompression limit."
                )
            chunks.append(chunk)
    return b"".join(chunks)


def _decompress_zlib_bounded(
    stream: bytes,
    *,
    max_bytes: int = MAX_PDF_STREAM_DECOMPRESSED_BYTES,
) -> bytes | None:
    """Decompress one zlib payload strictly bounded to ``max_bytes`` inflated output."""
    limit = max(1, int(max_bytes))
    decompressor = zlib.decompressobj()
    try:
        chunk = decompressor.decompress(stream, limit + 1)
        if len(chunk) > limit or decompressor.unconsumed_tail:
            return None
        tail = decompressor.flush()
        if len(chunk) + len(tail) > limit:
            return None
        return chunk + tail
    except zlib.error:
        return None

_OPTIONAL_UNSET = object()
_OPTIONAL_MODULES: dict[str, Any] = {}


def optional_import(module_name: str) -> Any | None:
    """Import an optional runtime dependency once without static ignore pragmas."""
    cached = _OPTIONAL_MODULES.get(module_name, _OPTIONAL_UNSET)
    if cached is not _OPTIONAL_UNSET:
        return cached
    try:
        loaded = import_module(module_name)
    except Exception as exc:  # pragma: no cover - optional dependency
        logger.debug("Optional dependency %s unavailable: %s", module_name, exc)
        loaded = None
    _OPTIONAL_MODULES[module_name] = loaded
    return loaded
