"""Markdown notes, downloads and the artifact writer that lands files in the library."""
from __future__ import annotations

import re
from pathlib import Path

from ....core.models import ResourceRecord
from ....features.workspace.authority import OperationType
from .capture import parse_source_repo
from .library_contract import LibraryServiceState
from .library_downloads import (
    DownloadError,
    SavedArtifact,
    decode_base64_content,
    safe_artifact_name,
    save_github_repository,
    save_pdf_artifact,
    snapshot_bytes_for_pdf,
)
from .library_paths import (
    LIBRARY_DIRECTORY_NAME,
    LibraryDownload,
    LibraryError,
    normalize_group_path,
)


class LibraryArtifactsMixin(LibraryServiceState):
    """Note and download artifact writes for the library service."""

    @staticmethod
    def _safe_note_filename(filename: str) -> str:
        raw = str(filename or "").strip()
        base = Path(raw).name if raw else ""
        cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f\r\n\t]+', " ", base).strip()
        stem = cleaned[:-3] if cleaned.lower().endswith(".md") else cleaned
        stem = re.sub(r"\s+", "-", stem).strip(".-")
        if not stem:
            stem = "lecture-note"
        if len(stem) > 72:
            stem = stem[:72].rstrip(".-")
        return f"{stem}.md"

    def save_markdown_note(
        self,
        workspace_id: str,
        *,
        filename: str,
        markdown_content: str,
        folder: str | None = None,
    ) -> tuple[LibraryDownload, Path]:
        """Persist a learner-requested Markdown note inside ``<LibraryRoot>/Trainer Library/``."""

        raw_folder = str(folder or "").strip()
        group_path = normalize_group_path(raw_folder) if raw_folder else ""
        target_dir_rel = (
            f"{LIBRARY_DIRECTORY_NAME}/{group_path}" if group_path else LIBRARY_DIRECTORY_NAME
        )
        directory, _ = self.resolve_target_dir(
            workspace_id,
            target_dir_rel,
            create=True,
        )
        library_root = self.library_root(workspace_id, create=True)
        safe_name = self._safe_note_filename(filename)
        target_path = directory / safe_name
        existed = target_path.exists()
        self._authorize(
            workspace_id,
            library_root,
            OperationType.GENERATE if not existed else OperationType.WRITE,
            target_path,
            details={"kind": "markdown", "target": str(target_path)},
        )
        try:
            target_path.write_bytes(str(markdown_content or "").encode("utf-8"))
        except OSError as exc:
            raise LibraryError(
                "group_mutation_failed",
                status_code=500,
                params={"path": safe_name},
            ) from exc
        workspace_root = self.workspace_root(workspace_id)
        relative_path = self._relative_to_workspace(target_path, workspace_root)
        return (
            LibraryDownload(
                relative_path=relative_path,
                kind="markdown",
                created=not existed,
            ),
            target_path,
        )

    def save_download(
        self,
        workspace_id: str,
        *,
        kind: str,
        url: str,
        title: str,
        target_dir: str | None,
        network_enabled: bool,
        content_base64: str | None = None,
        existing_resource: ResourceRecord | None = None,
    ) -> LibraryDownload:
        """Download the captured artifact into the target folder.

        ``content_base64`` carries the already-fetched PDF bytes of a fresh
        capture; ``existing_resource`` carries the owned snapshot when the
        capture deduped against an earlier one, so a PDF re-download never
        fetches the same file twice.
        """

        repo_kinds = {"github_repo", "gitee_repo", "gitlab_repo", "repo"}
        if kind not in {"pdf", *repo_kinds}:
            raise LibraryError("download_kind_unsupported", status_code=422)
        if kind in repo_kinds and not network_enabled:
            # A repository can only be downloaded from the network; refuse
            # before creating any folder.
            raise LibraryError("download_network_disabled", status_code=409)
        directory, _target_relative = self.resolve_target_dir(
            workspace_id,
            target_dir,
            create=True,
        )
        library_root = self.library_root(workspace_id, create=True)
        try:
            discovered = self._write_artifact(
                workspace_id,
                library_root,
                directory,
                kind=kind,
                url=url,
                title=title,
                network_enabled=network_enabled,
                content_base64=content_base64,
                existing_resource=existing_resource,
            )
        except DownloadError as exc:
            raise LibraryError(exc.code, status_code=exc.status_code, params=exc.params) from exc
        workspace_root = self.workspace_root(workspace_id)
        relative_path = self._relative_to_workspace(discovered.path, workspace_root)
        return LibraryDownload(
            relative_path=relative_path,
            kind=kind,
            created=discovered.created,
            notes=discovered.notes,
        )

    def _write_artifact(
        self,
        workspace_id: str,
        library_root: Path,
        directory: Path,
        *,
        kind: str,
        url: str,
        title: str,
        network_enabled: bool,
        content_base64: str | None,
        existing_resource: ResourceRecord | None,
    ) -> SavedArtifact:
        if kind == "pdf":
            name = safe_artifact_name(
                self._pdf_artifact_title(title, url),
                fallback="captured-paper",
                suffix=".pdf",
            )
            intended = directory / name
            self._authorize(
                workspace_id,
                library_root,
                OperationType.GENERATE if not intended.exists() else OperationType.WRITE,
                intended,
                details={"kind": kind, "target": str(intended)},
            )
            content = decode_base64_content(content_base64)
            if not content and existing_resource is not None:
                content = snapshot_bytes_for_pdf(
                    existing_resource.source,
                    existing_resource.sandbox_path,
                )
            if not content:
                raise LibraryError("download_source_missing", status_code=409)
            artifact = save_pdf_artifact(directory, file_name=name, content=content)
            return artifact

        repository = parse_source_repo(url)
        if repository is None:
            raise LibraryError("download_kind_unsupported", status_code=422)
        _repo_kind, owner, repo, canonical_url = repository
        intended = directory / safe_artifact_name(repo, fallback="repository")
        self._authorize(
            workspace_id,
            library_root,
            OperationType.GENERATE if not intended.exists() else OperationType.WRITE,
            intended,
            details={"kind": kind, "target": str(intended), "repository": canonical_url},
        )
        return save_github_repository(
            directory,
            owner=owner,
            repo=repo,
            canonical_url=canonical_url,
            network_enabled=network_enabled,
        )

    @staticmethod
    def _pdf_artifact_title(title: str, url: str) -> str:
        candidate = " ".join(str(title or "").split())
        if not candidate:
            candidate = Path(str(url or "").split("?")[0]).name or "captured-paper"
        return candidate

    @staticmethod
    def _relative_to_workspace(path: Path, workspace_root: Path) -> str:
        try:
            return path.resolve(strict=False).relative_to(workspace_root).as_posix()
        except ValueError:  # pragma: no cover - downloads are validated in-boundary
            return path.name

    def remember_download(
        self,
        workspace_id: str,
        resource: ResourceRecord | None,
        download: LibraryDownload | None,
    ) -> ResourceRecord | None:
        """Record the downloaded folder on the resource (idempotent)."""

        if resource is None or download is None:
            return resource
        existing = [str(item) for item in (resource.library_paths or [])]
        if download.relative_path in existing:
            return resource
        updated = resource.model_copy(
            update={"library_paths": [*existing, download.relative_path]}
        )
        self._repository.save_resource(workspace_id, updated)
        return updated
