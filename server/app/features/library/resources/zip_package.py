"""ZIP / OOXML package helpers shared by the format parsers.

Split out of ``canonical`` so that module keeps one lane per file: reading one
bounded part out of an archive, resolving relationship ids, decoding text,
sanitizing original names, hashing and de-duplicating, plus the OOXML namespace
constants the DOCX/PPTX readers share.
"""

from __future__ import annotations

import logging
import re
import zipfile
from pathlib import Path

from .io_bounded import (
    MAX_ZIP_MEMBER_BYTES,
    read_zip_member_bounded,
)

logger = logging.getLogger(__name__)


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
_A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
_V = "{urn:schemas-microsoft-com:vml}"
_PKG_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def _read_zip_part(
    archive: zipfile.ZipFile,
    name: str,
    *,
    max_bytes: int = MAX_ZIP_MEMBER_BYTES,
) -> bytes | None:
    try:
        return read_zip_member_bounded(archive, name, max_bytes=max_bytes)
    except KeyError:
        return None
    except ValueError as exc:
        logger.warning("Refused oversized archive member %s: %s", name, exc)
        return None
    except (OSError, zipfile.BadZipFile):
        return None


def _read_relationships(archive: zipfile.ZipFile, part: str) -> dict[str, str]:
    raw = _read_zip_part(archive, part)
    if raw is None:
        return {}
    import xml.etree.ElementTree as ET

    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return {}
    relationships: dict[str, str] = {}
    for node in root.findall(f"{_PKG_REL}Relationship"):
        rel_id = str(node.get("Id") or "").strip()
        target = str(node.get("Target") or "").strip()
        if rel_id and target:
            relationships[rel_id] = target
    return relationships


def _decode_text(raw: bytes) -> str:
    for encoding in ("utf-8", "utf-16", "latin-1"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _safe_original_name(name: str) -> str:
    cleaned = Path(str(name or "")).name.strip()
    cleaned = re.sub(r"[\x00-\x1f\x7f]", "", cleaned)
    cleaned = re.sub(r'[<>:"|?*]', "-", cleaned)
    cleaned = cleaned.replace("/", "-").replace("\\", "-")
    if not cleaned or cleaned in {".", ".."}:
        cleaned = "source"
    if len(cleaned) > 120:
        suffix = Path(cleaned).suffix
        stem = Path(cleaned).stem[: 120 - len(suffix)]
        cleaned = f"{stem}{suffix}"
    return cleaned


def _sha256_hex(data: bytes) -> str:
    import hashlib

    return hashlib.sha256(data).hexdigest()


def _dedupe(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        if value in seen:
            continue
        seen.add(value)
        result.append(value)
    return result
