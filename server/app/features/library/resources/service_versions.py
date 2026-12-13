"""Source-version checks against captured snapshots and indexed URLs."""
from __future__ import annotations

import logging
from pathlib import Path, PurePosixPath

from ....core.models import ResourceRecord as ApiResourceRecord
from . import canonical_store, governance
from .canonical import (
    CANONICAL_PARSER_VERSION,
    CanonicalParseError,
    build_canonical_from_text,
    read_bounded_local_bytes,
    strip_front_matter,
)
from .canonical_store import has_readable_markdown, is_managed_inline_source, url_snapshot_filename
from .ingest import IngestionRequest, chunk_resource_text
from .models import ResourceKind
from .service_contract import ResourceServiceState
from .version_check import (
    ResourceVersionCheckResult,
    VersionCheckStatus,
    captured_source_kind,
    compare_captured_source,
)
from .versioning import compute_content_hash

logger = logging.getLogger(__name__)



class ResourceVersionsMixin(ResourceServiceState):
    """Source version checks and captured-snapshot reads."""

    def check_source_version(
        self,
        workspace_id: str,
        resource_id: str,
        version_id: str,
        content_hash: str,
    ) -> ResourceVersionCheckResult:
        resource = self.repository.get_resource(workspace_id, resource_id)
        result = ResourceVersionCheckResult(
            resource_id=resource_id, version_id=version_id, content_hash=content_hash, status="missing"
        )
        if resource is None:
            return result
        if (resource.version_id or "", resource.content_hash or "") != (version_id, content_hash):
            result.status = "stale"
            return result
        capture_kind = captured_source_kind(resource)
        if capture_kind:
            saved = self._read_captured_snapshot(workspace_id, resource) if capture_kind != "pdf" else ""
            result.status, result.basis = compare_captured_source(
                resource, capture_kind, saved, network_enabled=self.enable_network_fetch
            )
        elif resource.kind == "url":
            result.status, result.basis = self._check_indexed_url(resource), "indexed_url"
        else:
            result.status = "no_source"
        current = self.repository.get_resource(workspace_id, resource_id)
        if current is None:
            result.status = "missing"
        elif (current.version_id or "", current.content_hash or "") != (version_id, content_hash):
            result.status = "stale"
        return result

    def _read_captured_snapshot(self, workspace_id: str, resource: ApiResourceRecord) -> str:
        path = governance.local_source_path(resource.source)
        if path is not None:
            try:
                resolved = path.resolve(strict=True)
                if is_managed_inline_source(self.data_root, workspace_id, str(resolved)):
                    data = read_bounded_local_bytes(resolved, max_bytes=4 * 1024 * 1024)
                    return data.decode("utf-8")
            except (OSError, UnicodeError, ValueError) as exc:
                logger.debug("Snapshot inline read failed for %s: %s", resource.id, exc)
        markdown_path = self._resolve_canonical_markdown_file(workspace_id, resource.canonical_markdown_path)
        if markdown_path is not None:
            try:
                return strip_front_matter(markdown_path.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError) as exc:
                logger.debug("Snapshot canonical read failed for %s: %s", resource.id, exc)
        return ""

    def _check_indexed_url(self, resource: ApiResourceRecord) -> VersionCheckStatus:
        if (
            not resource.version_id
            or not resource.content_hash
            or not resource.fetched_at
            or resource.index_status != "indexed"
            or (
                not resource.indexed_source_hash
                and resource.parser_version
                and resource.parser_version != CANONICAL_PARSER_VERSION
            )
        ):
            return "no_baseline"
        if not self.enable_network_fetch:
            return "network_disabled"
        request = IngestionRequest(source_uri=resource.source, kind=ResourceKind.URL, enable_network=True)
        text, _, provenance = self.ingest_service.describe_url(request)
        if provenance.get("status") != "fetched" or not text.strip():
            return "fetch_failed"
        if resource.indexed_source_hash:
            return (
                "unchanged"
                if provenance.get("source_content_hash") == resource.indexed_source_hash
                else "changed"
            )
        chunks = chunk_resource_text(
            resource.id, text, request.chunk_size, request.chunk_overlap, kind=ResourceKind.URL
        )
        indexed_text = "\n\n".join(chunk.text for chunk in chunks if chunk.text)
        if resource.parser:
            try:
                document = build_canonical_from_text(
                    indexed_text,
                    resource_id=resource.id,
                    original_filename=(
                        PurePosixPath(resource.canonical_original_path).name
                        if resource.canonical_original_path
                        else url_snapshot_filename(resource.name)
                    ),
                )
            except CanonicalParseError:
                return "fetch_failed"
            chunks, _ = canonical_store.build_canonical_chunks(resource, document, markdown_path="")
            indexed_text = "\n\n".join(chunk.text for chunk in chunks if chunk.text)
        return "unchanged" if compute_content_hash(indexed_text) == resource.content_hash else "changed"

    def _resolve_discarded_inline_canonical_source(
        self, workspace_id: str, resource: ApiResourceRecord
    ) -> tuple[Path, bool] | None:
        """Fallback to preserved canonical storage after an inline upload snapshot is cleaned up."""
        if not is_managed_inline_source(self.data_root, workspace_id, resource.source):
            return None
        local_source = governance.local_source_path(resource.source)
        if local_source is None or local_source.exists():
            return None
        if resource.kind == "pdf" or resource.source_type == "pdf":
            original_file = self._resolve_canonical_original_file(
                workspace_id, resource.canonical_original_path
            )
            if original_file is not None and original_file.is_file():
                return original_file, False
        canonical_md = self._canonical_markdown_path(workspace_id, resource)
        if canonical_md is not None and has_readable_markdown(canonical_md):
            return canonical_md, True
        return None
