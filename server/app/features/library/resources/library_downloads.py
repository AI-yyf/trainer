"""Artifact downloads for the Trainer Library folders.

Task two of the browser-capture lane: when a capture asks to ``download`` its
source, the original artifact — the PDF bytes or the whole GitHub repository —
is written into a real folder inside the opened workspace (``Trainer Library``
by default, or any workspace-relative ``target_dir``).

Everything here is deliberately non-destructive:

- an existing file with identical bytes is reused, never rewritten;
- a colliding different file is kept and the new artifact lands beside it under
  a content-suffixed name (the caller reports the actual path);
- a failed clone leaves nothing behind (the partial directory is removed) and
  falls back to the repository's default-branch ZIP archive;
- the ZIP is unpacked with explicit path-traversal and symlink protection.

Network access reuses the controlled fetch boundary for archives; ``git clone``
is the preferred transport for repositories and only ever talks to
``github.com`` (the repository URL is parsed and canonicalized first).
"""
from __future__ import annotations

import io
import json
import re
import tempfile
import zipfile
import zlib
from hashlib import sha256
from pathlib import Path
from urllib.parse import quote, urlsplit

from app.network_fetch import ControlledFetchError, ControlledFetchResponse, fetch_url

from .downloads_clone import _clone_repository, _git_executable
from .downloads_models import (
    GITHUB_ARCHIVE_HEAD_URL,
    GITHUB_ARCHIVE_MAX_BYTES,
    GITHUB_ARCHIVE_TIMEOUT_SECONDS,
    GITHUB_ARCHIVE_URL,
    GITHUB_REPOSITORY_API,
    MAX_ARCHIVE_ENTRIES,
    MAX_EXTRACTED_BYTES,
    ArtifactNote,
    DownloadError,
    SavedArtifact,
    _available_path,
    safe_artifact_name,
)
from .downloads_pdf import decode_base64_content as decode_base64_content
from .downloads_pdf import save_pdf_artifact as save_pdf_artifact
from .downloads_pdf import snapshot_bytes_for_pdf as snapshot_bytes_for_pdf


def _github_default_branch(owner: str, repo: str) -> str:
    """Best-effort default-branch lookup; the archive falls back to HEAD."""

    api_url = GITHUB_REPOSITORY_API.format(owner=owner, repo=repo)
    try:
        response = fetch_url(
            api_url,
            network_enabled=True,
            headers={"Accept": "application/vnd.github+json"},
            max_response_bytes=1024 * 1024,
            timeout_seconds=20.0,
        )
    except ControlledFetchError:
        return ""
    try:
        payload = json.loads(response.body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return ""
    if not isinstance(payload, dict):
        return ""
    branch = str(payload.get("default_branch") or "").strip()
    if not branch or not re.fullmatch(r"[A-Za-z0-9._/-]{1,120}", branch):
        return ""
    return branch

def _download_repository_archive(owner: str, repo: str, canonical_url: str = "") -> bytes:
    """Fetch the default-branch ZIP through the controlled fetch boundary."""

    host = (urlsplit(canonical_url).hostname or "").lower().rstrip(".") if canonical_url else "github.com"
    candidates: list[str] = []
    if host.endswith("gitee.com"):
        for branch in ("master", "main"):
            candidates.append(
                f"https://gitee.com/{quote(owner, safe='/')}/{quote(repo, safe='')}/repository/archive/{quote(branch, safe='')}.zip"
            )
    elif host.endswith("gitlab.com"):
        for branch in ("main", "master"):
            candidates.append(
                f"https://gitlab.com/{quote(owner, safe='/')}/{quote(repo, safe='')}/-/archive/{quote(branch, safe='')}/{quote(repo, safe='')}-{quote(branch, safe='')}.zip"
            )
    else:
        default_branch = _github_default_branch(owner, repo)
        if default_branch:
            candidates.append(
                GITHUB_ARCHIVE_URL.format(owner=owner, repo=repo, ref=default_branch)
            )
        candidates.append(GITHUB_ARCHIVE_HEAD_URL.format(owner=owner, repo=repo))
    last_error: ControlledFetchError | None = None
    for url in dict.fromkeys(candidates):
        try:
            response: ControlledFetchResponse = fetch_url(
                url,
                network_enabled=True,
                max_response_bytes=GITHUB_ARCHIVE_MAX_BYTES,
                timeout_seconds=GITHUB_ARCHIVE_TIMEOUT_SECONDS,
            )
        except ControlledFetchError as exc:
            last_error = exc
            continue
        if response.body:
            return response.body
    raise DownloadError(
        "download_failed",
        status_code=502,
        params={"target": f"{owner}/{repo}"},
    ) from last_error

def _extract_repository_archive(body: bytes, destination: Path) -> None:
    """Unpack the single top-level archive folder into ``destination``.

    Extraction is fail-closed: absolute paths, ``..`` segments, symlink entries
    and oversized archives are refused, and nothing is left on disk when the
    extraction fails.
    """

    try:
        archive = zipfile.ZipFile(io.BytesIO(body))
    except zipfile.BadZipFile as exc:
        raise DownloadError(
            "download_failed",
            status_code=502,
            params={"target": destination.name},
        ) from exc
    with archive, tempfile.TemporaryDirectory(
        prefix=".trainer-archive-", dir=str(destination.parent)
    ) as staging_name:
        staging = Path(staging_name)
        declared_total_bytes = 0
        actual_total_bytes = 0
        extracted = 0
        for entry in archive.infolist():
            if extracted >= MAX_ARCHIVE_ENTRIES:
                raise DownloadError(
                    "download_failed",
                    status_code=502,
                    params={"target": destination.name},
                )
            name = entry.filename
            if not name or name.startswith("/") or "\\" in name or ":" in name:
                raise DownloadError(
                    "download_failed",
                    status_code=502,
                    params={"target": destination.name},
                )
            parts = [segment for segment in name.split("/") if segment not in {"", "."}]
            if any(segment == ".." for segment in parts):
                raise DownloadError(
                    "download_failed",
                    status_code=502,
                    params={"target": destination.name},
                )
            mode = entry.external_attr >> 16
            if mode and (mode & 0o170000) == 0o120000:
                # Symlink entries are never materialized.
                continue
            declared_total_bytes += max(0, int(entry.file_size))
            if declared_total_bytes > MAX_EXTRACTED_BYTES:
                raise DownloadError(
                    "download_failed",
                    status_code=502,
                    params={"target": destination.name},
                )
            if entry.is_dir():
                (staging.joinpath(*parts)).mkdir(parents=True, exist_ok=True)
                continue
            target = staging.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                with archive.open(entry) as source, open(target, "wb") as sink:
                    while True:
                        remaining = MAX_EXTRACTED_BYTES - actual_total_bytes
                        chunk = source.read(min(65536, remaining + 1))
                        if not chunk:
                            break
                        actual_total_bytes += len(chunk)
                        if actual_total_bytes > MAX_EXTRACTED_BYTES:
                            raise DownloadError(
                                "download_failed",
                                status_code=502,
                                params={"target": destination.name},
                            )
                        sink.write(chunk)
            except DownloadError:
                raise
            except (zipfile.BadZipFile, zlib.error, EOFError, RuntimeError) as exc:
                raise DownloadError(
                    "download_failed",
                    status_code=502,
                    params={"target": destination.name},
                ) from exc
            extracted += 1
        roots = [item for item in staging.iterdir()] if staging.exists() else []
        if len(roots) != 1 or not roots[0].is_dir():
            raise DownloadError(
                "download_failed",
                status_code=502,
                params={"target": destination.name},
            )
        if destination.exists():
            raise DownloadError(
                "download_failed",
                status_code=409,
                params={"target": destination.name},
            )
        try:
            roots[0].replace(destination)
        except OSError as exc:
            raise DownloadError(
                "download_failed",
                status_code=500,
                params={"target": destination.name},
            ) from exc

def save_github_repository(
    destination_dir: Path,
    *,
    owner: str,
    repo: str,
    canonical_url: str,
    network_enabled: bool,
) -> SavedArtifact:
    """Materialize a whole repository into ``destination_dir/<repo>``.

    Preferred transport is ``git clone --depth 1``; when git is missing or the
    clone fails, the default-branch ZIP archive is downloaded and unpacked.
    """

    if not network_enabled:
        raise DownloadError("download_network_disabled", status_code=409)
    folder_name = safe_artifact_name(repo, fallback="repository")
    content_hash = sha256(canonical_url.encode("utf-8")).hexdigest()
    destination = destination_dir / folder_name
    notes: list[ArtifactNote] = []
    if destination.exists():
        if destination.is_dir() and not any(destination.iterdir()):
            # An empty leftover folder is Trainer's own; clone into it.
            destination.rmdir()
        else:
            original = destination
            destination = _available_path(destination, content_hash=content_hash)
            notes.append(
                ArtifactNote(
                    "warning_collision_renamed",
                    {"path": original.name, "saved_path": destination.name},
                )
            )
    destination_dir.mkdir(parents=True, exist_ok=True)
    if not _clone_repository(f"{canonical_url}.git", destination):
        notes.append(
            ArtifactNote("warning_clone_fallback")
            if _git_executable()
            else ArtifactNote("warning_git_unavailable")
        )
        body = _download_repository_archive(owner, repo, canonical_url=canonical_url)
        _extract_repository_archive(body, destination)
    return SavedArtifact(
        path=destination,
        created=True,
        content_hash=content_hash,
        notes=tuple(notes),
    )

__all__ = [
    "ArtifactNote",
    "DownloadError",
    "GITHUB_ARCHIVE_MAX_BYTES",
    "SavedArtifact",
    "decode_base64_content",
    "safe_artifact_name",
    "save_github_repository",
    "save_pdf_artifact",
    "snapshot_bytes_for_pdf",
]
