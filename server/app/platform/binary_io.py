"""Lossless binary file detection, CoW copy (APFS clonefile / FICLONE), and safe metadata."""

from __future__ import annotations

import ctypes
import ctypes.util
import hashlib
import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any

BINARY_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".tiff", ".tif", ".avif", ".heic",
        ".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".whl", ".jar", ".dmg", ".iso",
        ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".odt", ".ods", ".odp", ".epub",
        ".mp3", ".mp4", ".wav", ".flac", ".ogg", ".m4a", ".mov", ".avi", ".mkv", ".webm",
        ".so", ".dylib", ".dll", ".exe", ".bin", ".o", ".a", ".pyc", ".pyo", ".class", ".wasm",
        ".sqlite", ".sqlite3", ".db", ".parquet", ".arrow", ".npy", ".npz", ".pt", ".pth", ".safetensors",
        ".onnx", ".gguf", ".ckpt", ".ttf", ".otf", ".woff", ".woff2",
    }
)

_MAGIC_SIGNATURES: tuple[tuple[bytes, str], ...] = (
    (b"%PDF-", "pdf"),
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"\xff\xd8\xff", "jpeg"),
    (b"GIF87a", "gif"),
    (b"GIF89a", "gif"),
    (b"PK\x03\x04", "zip_or_office"),
    (b"\x1f\x8b\x08", "gzip"),
    (b"SQLite format 3\x00", "sqlite"),
    (b"\x7fELF", "elf"),
    (b"\xcf\xfa\xed\xfe", "macho"),
    (b"\xfe\xed\xfa\xcf", "macho"),
    (b"\xca\xfe\xba\xbe", "macho_or_class"),
    (b"\x00asm", "wasm"),
)

_SNIFF_BYTES = 8192
_FICLONE = 0x40049409


_TEXT_BOMS: tuple[bytes, ...] = (
    b"\xff\xfe\x00\x00",
    b"\x00\x00\xfe\xff",
    b"\xff\xfe",
    b"\xfe\xff",
)


def detect_binary_kind(path: Path) -> str | None:
    """Return a binary kind string if ``path`` is binary, or ``None`` for text files."""
    suffix = path.suffix.lower()
    try:
        with path.open("rb") as handle:
            head = handle.read(_SNIFF_BYTES)
    except OSError:
        return suffix.lstrip(".") or "binary" if suffix in BINARY_EXTENSIONS else None
    if not head:
        return None
    for magic, kind in _MAGIC_SIGNATURES:
        if head.startswith(magic):
            return kind
    if suffix not in BINARY_EXTENSIONS and any(head.startswith(bom) for bom in _TEXT_BOMS):
        return None
    if b"\x00" in head:
        return suffix.lstrip(".") or "binary"
    if suffix in BINARY_EXTENSIONS:
        return suffix.lstrip(".") or "binary"
    return None


def file_sha256(path: Path, *, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def safe_binary_metadata(path: Path, kind: str, *, include_sha256: bool = True) -> dict[str, Any]:
    """Return safe, non-corrupting metadata for a binary file without UTF-8 decoding it."""
    stat = path.stat()
    info: dict[str, Any] = {
        "is_binary": True,
        "binary_kind": kind,
        "byte_size": stat.st_size,
        "content": "",
    }
    if include_sha256 and stat.st_size <= 512 * 1024 * 1024:
        try:
            info["sha256"] = file_sha256(path)
        except OSError:
            pass
    if kind == "pdf":
        try:
            import fitz

            with fitz.open(str(path)) as doc:
                info["page_count"] = doc.page_count
                toc = doc.get_toc(simple=True) or []
                if toc:
                    info["toc_count"] = len(toc)
                    info["toc_preview"] = [
                        {"level": row[0], "title": str(row[1])[:120], "page": row[2]}
                        for row in toc[:24]
                    ]
                sample_text = "".join(
                    str(doc[i].get_text("text") or "")[:300]
                    for i in range(min(3, doc.page_count))
                ).strip()
                info["has_text_layer"] = bool(sample_text)
        except Exception:
            info["pdf_metadata_error"] = True
    return info


def binary_diagnostics_payload(path: Path, *, relpath: str, kind: str) -> dict[str, Any]:
    """Build a safe diagnostics payload for a binary file without UTF-8 decoding."""
    meta = safe_binary_metadata(path, kind)
    return {
        **meta,
        "ok": True,
        "path": relpath,
        "source": "workspace_disk",
        "language": None,
        "line_count": 0,
        "findings": [
            {
                "kind": "info",
                "detail": f"Binary {kind} file ({meta['byte_size']} bytes); text diagnostics skipped.",
            }
        ],
    }


def _try_apfs_clonefile(src: Path, dst: Path) -> bool:
    if sys.platform != "darwin":
        return False
    libc_name = ctypes.util.find_library("c") or "/usr/lib/libSystem.B.dylib"
    try:
        libc = ctypes.CDLL(libc_name, use_errno=True)
        clonefile = libc.clonefile
        clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]
        clonefile.restype = ctypes.c_int
        dst.unlink(missing_ok=True)
        return clonefile(os.fsencode(src), os.fsencode(dst), 0) == 0
    except Exception:
        return False


def _try_linux_reflink(src: Path, dst: Path) -> bool:
    if sys.platform != "linux":
        return False
    try:
        import fcntl

        with src.open("rb") as src_f, dst.open("wb") as dst_f:
            fcntl.ioctl(dst_f.fileno(), _FICLONE, src_f.fileno())
        return True
    except Exception:
        return False


def copy_file_lossless_cow(src: Path, dst: Path) -> tuple[str, int]:
    """Copy ``src`` to ``dst`` atomically and byte-identically using OS CoW clones when supported.

    Returns ``(method, byte_size)`` where ``method`` is ``same_path``,
    ``apfs_clonefile``, ``linux_reflink``, or ``copyfile``.
    """
    src_resolved = src.resolve(strict=True)
    dst_resolved = dst.resolve(strict=False)
    size = src_resolved.stat().st_size
    if src_resolved == dst_resolved:
        return "same_path", size

    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp_fd, tmp_name = tempfile.mkstemp(prefix=".cow-", suffix=".tmp", dir=dst.parent)
    os.close(tmp_fd)
    tmp_path = Path(tmp_name)
    method = "copyfile"
    try:
        if _try_apfs_clonefile(src_resolved, tmp_path):
            method = "apfs_clonefile"
        elif _try_linux_reflink(src_resolved, tmp_path):
            method = "linux_reflink"
        else:
            shutil.copyfile(src_resolved, tmp_path)
            method = "copyfile"
        os.replace(tmp_path, dst)
        return method, size
    finally:
        tmp_path.unlink(missing_ok=True)
