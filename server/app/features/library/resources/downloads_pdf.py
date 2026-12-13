"""Single-file artifact writes: captured PDF bytes, owned snapshot reads and base64 payloads."""
from __future__ import annotations

import base64
from hashlib import sha256
from pathlib import Path

from .downloads_models import (
    ArtifactNote,
    DownloadError,
    SavedArtifact,
    _available_path,
    _write_file_atomically,
    safe_artifact_name,
)


def save_pdf_artifact(
    destination_dir: Path,
    *,
    file_name: str,
    content: bytes,
) -> SavedArtifact:
    """Write the captured PDF bytes into ``destination_dir`` (never overwrite)."""

    if not content:
        raise DownloadError("download_source_missing", status_code=409)
    content_hash = sha256(content).hexdigest()
    name = safe_artifact_name(file_name, fallback="captured-paper", suffix=".pdf")
    if not name.lower().endswith(".pdf"):
        name = f"{name}.pdf"
    destination = destination_dir / name
    notes: list[ArtifactNote] = []
    if destination.exists() and destination.is_file():
        try:
            existing = destination.read_bytes()
        except OSError as exc:
            raise DownloadError(
                "download_failed",
                status_code=500,
                params={"target": destination.name},
            ) from exc
        if existing == content:
            return SavedArtifact(
                path=destination,
                created=False,
                content_hash=content_hash,
                notes=(ArtifactNote("warning_existing_reused", {"path": destination.name}),),
            )
        original = destination
        destination = _available_path(destination, content_hash=content_hash)
        notes.append(
            ArtifactNote(
                "warning_collision_renamed",
                {"path": original.name, "saved_path": destination.name},
            )
        )
    elif destination.exists():
        raise DownloadError(
            "download_failed",
            status_code=409,
            params={"target": destination.name},
        )
    try:
        _write_file_atomically(destination, content)
    except OSError as exc:
        raise DownloadError(
            "download_failed",
            status_code=500,
            params={"target": destination.name},
        ) from exc
    return SavedArtifact(
        path=destination,
        created=True,
        content_hash=content_hash,
        notes=tuple(notes),
    )

def snapshot_bytes_for_pdf(resource_source: str | None, resource_sandbox_path: str | None) -> bytes:
    """Read the owned PDF snapshot bytes for a re-download of a deduped capture."""

    for candidate in (resource_sandbox_path, resource_source):
        raw = str(candidate or "").strip()
        if not raw or "://" in raw:
            continue
        path = Path(raw)
        try:
            if path.is_file():
                return path.read_bytes()
        except OSError:
            continue
    return b""

def decode_base64_content(content: str | None) -> bytes:
    """Decode the base64 payload a ``CapturedSource`` carries for binary kinds."""

    raw = str(content or "")
    if not raw:
        return b""
    try:
        return base64.b64decode(raw, validate=False)
    except (ValueError, TypeError):  # pragma: no cover - defensive
        return b""
