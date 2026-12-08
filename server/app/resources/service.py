"""Unified ResourceService orchestrating upload, indexing, search, trash recovery, organize, and export."""

from __future__ import annotations

import logging
import time
from collections import OrderedDict
from dataclasses import asdict, replace
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path, PurePosixPath
from threading import Lock, RLock
from typing import Any, Callable, Iterable, TypeVar
from uuid import uuid4

from ..core.models import (
    ResourceIndexRequest,
    ResourceOrganizeRequest,
    ResourceTrashItem,
    ResourceUploadRequest,
)
from ..core.models import ResourceRecord as ApiResourceRecord
from ..db.repository import TrainerRepository
from ..memory.semantic import SemanticMemory
from . import canonical_store, governance, search
from .canonical import (
    CANONICAL_PARSER_VERSION,
    CanonicalParseError,
    build_canonical_document,
    build_canonical_from_text,
    canonicalizable,
    read_bounded_local_bytes,
    strip_front_matter,
)
from .canonical_store import (
    analyze_canonical_resources,
    canonical_local_ingest,
    canonical_version_bytes,
    canonical_writable_root,
    canonicalize_url_ingest,
    discard_managed_inline_source,
    has_readable_markdown,
    inline_resource_root,
    is_managed_inline_source,
    is_managed_sandbox_source,
    is_pdf_original_path,
    managed_workspace_root,
    materialize_canonical_resources,
    original_filename_for,
    persist_pdf_original_copy,
    resolve_canonical_markdown_file,
    resolve_canonical_original_file,
    run_markdown_only_migration,
    url_snapshot_filename,
)
from .ingest import (
    MAX_FOLDER_INGEST_ITEMS,
    IngestionRequest,
    IngestService,
    ResourceIngestor,
    ResourceRegistry,
    chunk_resource_text,
    ingest_folder_resource,
)
from .models import IndexStatus, IngestStatus, ResourceKind
from .pdf_export import render_markdown_pdf_bytes
from .search import (
    SearchFilters,
    SearchIndex,
    SearchResponse,
    enrich_search_filing,
    enrich_search_locations,
    index_search_resource,
    indexed_source_text,
    mark_stale_search_versions,
    read_canonical_text_from_disk_or_index,
    read_indexed_fragment_text,
)
from .version_check import (
    ResourceVersionCheckResult,
    VersionCheckStatus,
    captured_source_kind,
    compare_captured_source,
    effective_capture_tags,
)
from .versioning import ResourceVersionStore, compute_content_hash

logger = logging.getLogger(__name__)

_INDEX_FAILURE_FLAGS = frozenset(
    {"fetch_failed", "blocked_source", "network_disabled", "placeholder", "no_content"}
)
_RESERVED_GROUP_SEGMENTS = frozenset(
    {".trainer", ".trainer-sandbox", "collections", "groups", "inline-resources", "sandbox", "trainer"}
)

_CacheKey = TypeVar("_CacheKey")
_CacheValue = TypeVar("_CacheValue")


class _BoundedLRUDict(OrderedDict[_CacheKey, _CacheValue]):
    """Bounded LRU dict preserving compatibility with standard dict interfaces."""

    def __init__(self, *, max_entries: int) -> None:
        super().__init__()
        self._max_entries = max(1, int(max_entries))

    def __setitem__(self, key: _CacheKey, value: _CacheValue) -> None:
        super().__setitem__(key, value)
        self.move_to_end(key)
        while len(self) > self._max_entries:
            self.popitem(last=False)


class ResourceService:
    """Orchestrates workspace resources across ingestion, canonical storage, search, and lifecycle."""

    MAX_RESOURCE_TAGS = 20
    MAX_RESOURCE_TAG_CHARS = 40
    MAX_RESOURCE_TITLE_CHARS = 200

    def __init__(
        self,
        repository: TrainerRepository,
        ingest_service: IngestService,
        semantic_memory: SemanticMemory,
        *,
        enable_network_fetch: bool = False,
        data_root: Path | None = None,
    ) -> None:
        self.repository = repository
        self.ingest_service = ingest_service
        self.semantic_memory = semantic_memory
        self.enable_network_fetch = enable_network_fetch
        self.data_root = data_root or repository.database_path.parent
        self.version_store = ResourceVersionStore(repository.database_path)
        self.registry = ResourceRegistry()
        self.ingestor = ResourceIngestor(self.registry, ingest_service)
        self._workspace_path_resolver: Callable[[str], str | None] | None = None
        self._library_root_resolver: Callable[[str], Path | None] | None = None
        self._search_indexes: dict[str, SearchIndex] = {}
        self._resource_restore_locks: dict[tuple[str, str], RLock] = {}
        self._prepared_canonical: _BoundedLRUDict[str, dict[str, Any]] = _BoundedLRUDict(max_entries=32)
        self._search_cache: _BoundedLRUDict[
            tuple[str, str, int, tuple[tuple[str, Any], ...]],
            tuple[float, SearchResponse],
        ] = _BoundedLRUDict(max_entries=128)
        self._search_cache_ttl_seconds = 120.0
        self._search_cache_hits = 0
        self._search_cache_misses = 0
        self._resource_restore_locks_guard = Lock()
        self._state_lock = RLock()

    def set_workspace_path_resolver(
        self,
        resolver: Callable[[str], str | None] | None,
    ) -> None:
        self._workspace_path_resolver = resolver

    def set_library_root_resolver(
        self,
        resolver: Callable[[str], Path | None] | None,
    ) -> None:
        self._library_root_resolver = resolver

    def close(self) -> None:
        close = getattr(self.semantic_memory, "close", None)
        if callable(close):
            close()

    # ------------------------------------------------------------------ #
    # Workspace & storage path resolution
    # ------------------------------------------------------------------ #

    def _require_workspace_resource(self, workspace_id: str, resource_id: str) -> ApiResourceRecord:
        for item in self.repository.list_resources(workspace_id):
            if item.id == resource_id:
                return item
        raise KeyError(f"Unknown resource_id: {resource_id}")

    def _resolved_workspace_path(self, workspace_id: str) -> Path | None:
        if self._workspace_path_resolver is None:
            return None
        normalized = str(self._workspace_path_resolver(workspace_id) or "").strip()
        return Path(normalized).expanduser().resolve(strict=False) if normalized else None

    def _resolved_library_root(self, workspace_id: str) -> Path | None:
        if self._library_root_resolver is None:
            return None
        resolved = self._library_root_resolver(workspace_id)
        return Path(resolved).expanduser().resolve(strict=False) if resolved is not None else None

    def _canonical_writable_root(self, workspace_id: str) -> Path:
        return canonical_writable_root(
            self.data_root, workspace_id, self._resolved_library_root(workspace_id)
        )

    def _resolve_canonical_markdown_file(
        self, workspace_id: str, canonical_markdown_path: str | None
    ) -> Path | None:
        return resolve_canonical_markdown_file(
            self.data_root,
            workspace_id,
            canonical_markdown_path,
            library_root_path=self._resolved_library_root(workspace_id),
            workspace_root_path=self._resolved_workspace_path(workspace_id),
        )

    def _resolve_canonical_original_file(
        self, workspace_id: str, canonical_original_path: str | None
    ) -> Path | None:
        return resolve_canonical_original_file(
            self.data_root,
            workspace_id,
            canonical_original_path,
            library_root_path=self._resolved_library_root(workspace_id),
            workspace_root_path=self._resolved_workspace_path(workspace_id),
        )

    def _canonical_markdown_path(
        self, workspace_id: str, resource: ApiResourceRecord
    ) -> Path | None:
        return self._resolve_canonical_markdown_file(
            workspace_id, resource.canonical_markdown_path
        )

    def _remove_originals_behind_markdown(
        self, workspace_root: Path, resource: ApiResourceRecord
    ) -> tuple[bool, str]:
        return canonical_store.remove_originals_behind_markdown(workspace_root, resource)

    def _search_index_path(self, workspace_id: str) -> Path:
        del workspace_id
        return self.data_root / "search-indexes" / "library" / "index.sqlite3"

    def _inline_resource_root(self, workspace_id: str) -> Path:
        return inline_resource_root(self.data_root, workspace_id)

    def _discard_managed_inline_source(
        self, workspace_id: str, resource: ApiResourceRecord
    ) -> None:
        discard_managed_inline_source(
            self.data_root,
            workspace_id,
            resource,
            library_root_path=self._resolved_library_root(workspace_id),
            workspace_root_path=self._resolved_workspace_path(workspace_id),
        )

    def _local_source_path(self, source: str) -> Path | None:
        return governance.local_source_path(source)

    def _safe_slug(self, value: str) -> str:
        return governance.safe_slug(value)

    def _search_index(self, workspace_id: str) -> SearchIndex:
        database_path = self._search_index_path(workspace_id)
        cache_key = str(database_path.resolve(strict=False)).lower()
        with self._state_lock:
            cached = self._search_indexes.get(cache_key)
            if cached is not None:
                return cached
            created = SearchIndex(database_path)
            indexes_root = self.data_root / "search-indexes"
            if indexes_root.is_dir():
                for legacy_db in sorted(indexes_root.glob("*/index.sqlite3")):
                    if legacy_db.parent.name == "library":
                        continue
                    try:
                        created.ingest_legacy_index(legacy_db)
                    except Exception as exc:
                        logger.debug("Skipping legacy search index %s: %s", legacy_db, exc)
            self._search_indexes[cache_key] = created
            return created

    def _search_index_for_workspace(self, workspace_id: str) -> SearchIndex:
        return self._search_index(workspace_id)

    # ------------------------------------------------------------------ #
    # Versioning & upload
    # ------------------------------------------------------------------ #

    def _record_resource_version(
        self,
        workspace_id: str,
        resource: ApiResourceRecord,
        content: str | bytes,
    ) -> dict[str, Any] | None:
        version = self.version_store.record_version_if_changed(
            workspace_id=workspace_id,
            resource_id=resource.id,
            content=content,
            location={"path": resource.canonical_source or resource.source},
        )
        current = version or self.version_store.current_version(workspace_id, resource.id)
        if current is not None:
            resource.content_hash = current["content_hash"]
            resource.version_id = current["version_id"]
        return current

    def upload(
        self,
        workspace_id: str,
        request: ResourceUploadRequest,
        *,
        workspace_path: str | None = None,
    ) -> ApiResourceRecord:
        resolved_ws = governance.resolved_workspace_root(workspace_path) or self._resolved_workspace_path(workspace_id)
        allowed_roots = [
            root
            for root in (resolved_ws, self._resolved_library_root(workspace_id))
            if root is not None
        ]
        original_source = str(request.source or "").strip()
        had_inline_content = bool(request.content)
        request = governance.materialize_inline_content(
            request, materialized_dir=self._inline_resource_root(workspace_id)
        )
        if allowed_roots and original_source and not had_inline_content:
            governance.validate_source_within_allowed_roots(
                original_source, allowed_roots, source_type=request.source_type
            )
        governance.validate_source(request.source, source_type=request.source_type)
        canonical_src = governance.canonical_source(request.source)
        source_items = governance.normalize_source_items(request.source_items)
        collection_path = governance.normalize_collection_path(request.collection_path)
        collection_root = governance.normalize_collection_root(request.collection_root)
        governance.validate_collection_identity(
            request.source, collection_path=collection_path, collection_root=collection_root
        )
        if request.source_type == "folder" or source_items:
            governance.validate_folder_source_items(request.source, source_items)
        src_governance = governance.evaluate_source_intake_governance(
            source_uri=request.source,
            source_text="",
            declaration=request.source_declaration,
        )
        resource = ApiResourceRecord(
            id=f"resource-{uuid4().hex[:10]}",
            kind=request.kind,
            name=request.name,
            source=request.source,
            tags=request.tags,
            content_language=str(request.content_language).strip() if request.content_language else None,
            summary="Registered and waiting for parsing.",
            source_type=governance.source_type_for(request.kind, request.source),
            canonical_source=canonical_src,
            freshness=governance.freshness_for(request.kind, request.source, fetched_at=None),
            source_items=source_items,
            collection_path=collection_path,
            collection_root=collection_root,
            source_declaration=request.source_declaration,
            source_governance=src_governance,
        )
        source_path = governance.local_source_path(resource.source)
        if source_path is not None and source_path.is_file():
            if resource.kind == "pdf" and source_path.suffix.lower() == ".pdf":
                try:
                    raw_pdf = read_bounded_local_bytes(source_path)
                    if raw_pdf:
                        _, original_rel = persist_pdf_original_copy(
                            self._canonical_writable_root(workspace_id),
                            resource.id,
                            original_bytes=raw_pdf,
                            original_filename=original_filename_for(resource, source_path),
                        )
                        resource.canonical_original_path = original_rel
                except OSError as exc:
                    logger.debug("Initial PDF original copy skipped for %s: %s", resource.id, exc)
            try:
                if canonicalizable(source_path):
                    document = build_canonical_document(
                        source_path, resource_id=resource.id, original_name=source_path.name
                    )
                    self._record_resource_version(workspace_id, resource, canonical_version_bytes(document))
                else:
                    self._record_resource_version(
                        workspace_id, resource, read_bounded_local_bytes(source_path)
                    )
            except (OSError, CanonicalParseError, ValueError) as exc:
                logger.debug("Initial upload version digest skipped for %s: %s", resource.id, exc)
        self.repository.save_resource(workspace_id, resource)
        governance.ensure_registry_resource(self.registry, resource)
        return resource

    # ------------------------------------------------------------------ #
    # Soft-delete trash & atomic restoration
    # ------------------------------------------------------------------ #

    def delete(
        self,
        workspace_id: str,
        resource_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> dict[str, Any]:
        return self.delete_resource(workspace_id, resource_id, sandbox_service=sandbox_service)

    def delete_resource(
        self,
        workspace_id: str,
        resource_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> dict[str, Any]:
        resource = self._require_workspace_resource(workspace_id, resource_id)
        if sandbox_service is None and (
            str(resource.sandbox_path or "").strip() or str(resource.extracted_artifact_path or "").strip()
        ):
            raise PermissionError(
                "Resource is linked to an active workspace sandbox. Trash the workspace artifact first, then retry deletion."
            )
        if sandbox_service is not None:
            removal_result = dict(
                sandbox_service.remove_resource(
                    workspace_id, resource, linked_resources=self.repository.list_resources(workspace_id)
                )
            )
        else:
            removal_result = {
                "primary_trashed_path": None,
                "trashed_paths": {},
                "patch": [],
                "diff_summary": "",
                "checkpoint_id": "",
                "ledger_entry_id": "",
                "authority_summary": {},
            }
        deleted_at = datetime.now(UTC).isoformat()
        removed = self.repository.archive_and_delete_resource(
            workspace_id, resource, deletion_payload=removal_result, deleted_at=deleted_at
        )
        if not removed:
            return {"removed": False, "detail": "Resource deletion did not complete.", **removal_result}
        search_index_removed = self._search_index(workspace_id).delete_document(resource_id)
        semantic_removed = False
        delete_text = getattr(self.semantic_memory, "delete_text", None)
        if callable(delete_text):
            try:
                semantic_removed = bool(delete_text(resource_id))
            except Exception as exc:
                logger.debug("Failed to delete semantic index for resource %s: %s", resource_id, exc)
        self.registry._resources.pop(resource_id, None)
        self.registry._chunks.pop(resource_id, None)
        self.invalidate_search_cache(workspace_id)
        try:
            artifact_paths = self._archived_artifact_paths(removal_result)
        except ValueError:
            recoverable = False
        else:
            recoverable = not artifact_paths or bool(
                sandbox_service and sandbox_service.can_restore_resource_artifacts(workspace_id, artifact_paths)
            )
        return {
            "removed": removed,
            "detail": (
                "Resource removed from workspace and sandbox trash updated."
                if removal_result.get("patch")
                else "Resource removed from workspace."
            ),
            "search_index_removed": search_index_removed,
            "semantic_removed": semantic_removed,
            "recoverable": recoverable,
            "deleted_at": deleted_at,
            **removal_result,
        }

    def restore_resource(
        self,
        workspace_id: str,
        resource_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> dict[str, Any]:
        with self._resource_restore_lock(workspace_id, resource_id):
            archived = self.repository.get_deleted_resource(workspace_id, resource_id)
            if archived is None:
                raise KeyError(f"Unknown deleted resource_id: {resource_id}")
            resource, deletion_payload = archived
            artifact_paths = self._archived_artifact_paths(deletion_payload)
            sandbox_state = None
            artifact_restore: dict[str, Any] | None = None
            if artifact_paths:
                if sandbox_service is None:
                    raise PermissionError("Resource artifacts require the workspace sandbox for restoration.")
                try:
                    artifact_restore = sandbox_service.restore_resource_artifacts(workspace_id, artifact_paths)
                except Exception as exc:
                    raise ValueError("Resource artifacts could not be restored atomically.") from exc
            warnings = governance.append_unique(
                list(resource.warnings),
                ["Restored from Trash. Re-index this resource before relying on search or mastery evidence."],
            )
            restored = resource.model_copy(
                update={"parse_status": "pending", "index_status": "pending", "fetched_at": None, "warnings": warnings}
            )
            try:
                activated = self.repository.restore_deleted_resource(workspace_id, restored)
            except Exception as exc:
                self._compensate_tombstone_activation_failure(
                    workspace_id, sandbox_service=sandbox_service, artifact_restore=artifact_restore
                )
                raise ValueError("Resource record could not be activated from Trash.") from exc
            if not activated:
                self._compensate_tombstone_activation_failure(
                    workspace_id, sandbox_service=sandbox_service, artifact_restore=artifact_restore
                )
                raise ValueError("Resource record could not be activated from Trash.")
            governance.ensure_registry_resource(self.registry, restored)
            self.registry._chunks.pop(restored.id, None)
            if sandbox_service is not None:
                try:
                    sandbox_state = sandbox_service.list_state(
                        workspace_id, self.repository.list_resources(workspace_id)
                    )
                except Exception:
                    logger.warning(
                        "Resource restored but sandbox state refresh failed for %s/%s.",
                        workspace_id,
                        resource_id,
                        exc_info=True,
                    )
            return {
                "restored": True,
                "resource": restored,
                "sandbox_state": sandbox_state,
                "reindex_required": True,
            }

    def _resource_restore_lock(self, workspace_id: str, resource_id: str) -> RLock:
        key = (workspace_id, resource_id)
        with self._resource_restore_locks_guard:
            lock = self._resource_restore_locks.get(key)
            if lock is None:
                lock = RLock()
                self._resource_restore_locks[key] = lock
            return lock

    @staticmethod
    def _compensate_tombstone_activation_failure(
        workspace_id: str,
        *,
        sandbox_service: Any | None,
        artifact_restore: dict[str, Any] | None,
    ) -> None:
        if artifact_restore is None:
            return
        if sandbox_service is None:
            raise ValueError("Resource artifact compensation requires the workspace sandbox.")
        restore_handle = artifact_restore.get("restore_handle")
        if not isinstance(restore_handle, list):
            raise ValueError("Resource artifact restore did not return a valid compensation handle.")
        try:
            sandbox_service.compensate_resource_artifact_restore(workspace_id, restore_handle)
        except Exception as exc:
            raise ValueError(
                "Resource artifacts could not be returned to Trash after activation failed."
            ) from exc

    def list_trash(
        self,
        workspace_id: str,
        *,
        sandbox_service: Any | None = None,
    ) -> list[ResourceTrashItem]:
        items: list[ResourceTrashItem] = []
        for resource, deleted_at in self.repository.list_deleted_resources(workspace_id):
            try:
                col_path = governance.normalize_collection_path(resource.collection_path)
            except ValueError:
                col_path = None
            archived = self.repository.get_deleted_resource(workspace_id, resource.id)
            if archived is None:
                recoverable = False
            else:
                try:
                    artifact_paths = self._archived_artifact_paths(archived[1])
                    recoverable = not artifact_paths or bool(
                        sandbox_service and sandbox_service.can_restore_resource_artifacts(workspace_id, artifact_paths)
                    )
                except ValueError:
                    recoverable = False
            items.append(
                ResourceTrashItem(
                    resource_id=resource.id,
                    title=resource.name,
                    collection_path=col_path,
                    deleted_at=deleted_at,
                    recoverable=recoverable,
                )
            )
        return items

    @staticmethod
    def _archived_artifact_paths(deletion_payload: dict[str, Any]) -> dict[str, str]:
        raw_paths = deletion_payload.get("trashed_paths")
        if raw_paths is not None and not isinstance(raw_paths, dict):
            raise ValueError("Resource Trash metadata contains invalid artifact paths.")
        artifact_paths: dict[str, str] = {}
        for raw_dest, raw_src in (raw_paths or {}).items():
            dest, src = str(raw_dest or "").strip(), str(raw_src or "").strip()
            if not dest or not src:
                raise ValueError("Resource Trash metadata contains an incomplete artifact path.")
            artifact_paths[dest] = src
        primary_path = str(deletion_payload.get("primary_trashed_path") or "").strip()
        if primary_path and primary_path not in artifact_paths.values():
            artifact_paths[""] = primary_path
        return artifact_paths

    # ------------------------------------------------------------------ #
    # Version checking & indexing
    # ------------------------------------------------------------------ #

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

    def index(self, workspace_id: str, request: ResourceIndexRequest) -> ApiResourceRecord:
        resource = self._require_workspace_resource(workspace_id, request.resource_id)
        governance.ensure_registry_resource(self.registry, resource)
        is_folder = governance.is_folder_resource(resource)
        effective_source_type = "folder" if is_folder else resource.source_type
        canonical_fallback = (
            None
            if is_folder
            else self._resolve_discarded_inline_canonical_source(workspace_id, resource)
        )
        effective_source_path = canonical_fallback[0] if canonical_fallback is not None else None
        reuse_existing_canonical = canonical_fallback[1] if canonical_fallback is not None else False
        effective_source = str(effective_source_path) if effective_source_path is not None else resource.source
        allowed_roots = [
            root
            for root in (self._resolved_workspace_path(workspace_id), self._resolved_library_root(workspace_id))
            if root is not None
        ]
        if (
            allowed_roots
            and effective_source_path is None
            and not is_managed_inline_source(self.data_root, workspace_id, resource.source)
            and not is_managed_sandbox_source(self.data_root, workspace_id, resource.source)
        ):
            governance.validate_source_within_allowed_roots(
                resource.source, allowed_roots, source_type=effective_source_type
            )
        governance.validate_source(effective_source, source_type=effective_source_type)
        if is_folder:
            governance.validate_folder_source_items(
                resource.source, resource.source_items, allow_missing=True
            )
        network_allowed = bool(request.enable_network) and self.enable_network_fetch
        writable_root = self._canonical_writable_root(workspace_id)
        canonical_meta: dict[str, Any] = {}
        initial_source_hash: str | None = None
        local_source = effective_source_path or governance.local_source_path(resource.source)
        if local_source is not None and local_source.is_file():
            try:
                initial_source_hash = compute_content_hash(read_bounded_local_bytes(local_source))
            except OSError:
                initial_source_hash = None

        canonical_ingest = canonical_local_ingest(
            registry=self.registry,
            prepared_cache=self._prepared_canonical,
            writable_root=writable_root,
            workspace_id=workspace_id,
            resource=resource,
            record_version_fn=self._record_resource_version,
            source_path_override=effective_source_path,
            reuse_existing_canonical=reuse_existing_canonical,
        )
        if canonical_ingest is not None:
            ingest_result, canonical_meta = canonical_ingest
        else:
            if is_folder:
                ingest_result = ingest_folder_resource(
                    self.registry,
                    self.ingest_service,
                    resource_id=resource.id,
                    source=resource.source,
                    source_items=list(resource.source_items),
                    kind=ResourceKind(resource.kind),
                    network_allowed=network_allowed,
                )
            else:
                ingest_result = self.ingestor.ingest(
                    IngestionRequest(
                        source_uri=resource.source,
                        display_name=resource.name,
                        kind=ResourceKind(resource.kind),
                        metadata={"tags": list(resource.tags), "source_items": list(resource.source_items)},
                        enable_network=network_allowed,
                    ),
                    vision_enabled=False,
                )
            source_hash = (ingest_result.source_provenance or {}).get("source_content_hash")
            initial_source_hash = source_hash if isinstance(source_hash, str) else initial_source_hash
            url_canonical = canonicalize_url_ingest(
                registry=self.registry,
                writable_root=writable_root,
                workspace_id=workspace_id,
                resource=resource,
                ingest_result=ingest_result,
                record_version_fn=self._record_resource_version,
            )
            if url_canonical is not None:
                ingest_result, canonical_meta = url_canonical

        normalized_chunks = [
            replace(chunk, resource_id=resource.id) if chunk.resource_id != resource.id else chunk
            for chunk in ingest_result.chunks
        ]
        combined_text = "\n\n".join(chunk.text for chunk in normalized_chunks if chunk.text)
        if ingest_result.canonical_body is not None:
            current_version = self.version_store.current_version(workspace_id, resource.id)
        else:
            version_content: str | bytes = combined_text
            source_path = governance.local_source_path(resource.source)
            if not is_folder and source_path is not None and source_path.is_file():
                try:
                    version_content = read_bounded_local_bytes(source_path)
                except OSError as exc:
                    logger.debug("Using extracted text for version digest of %s: %s", resource.id, exc)
            current_version = self._record_resource_version(workspace_id, resource, version_content)

        source_provenance = ingest_result.source_provenance if isinstance(ingest_result.source_provenance, dict) else {}
        url_fetch_succeeded = resource.kind == "url" and source_provenance.get("status") == "fetched"
        source_for_canon = str(source_provenance.get("final_url") or resource.source) if url_fetch_succeeded else resource.source
        canon_source = governance.canonical_source(source_for_canon)
        fetched_at = (
            str(source_provenance.get("fetched_at") or "").strip() or None
            if resource.kind == "url"
            else datetime.now(UTC).isoformat()
        )
        freshness = governance.freshness_for(resource.kind, resource.source, fetched_at=fetched_at)
        dup_key = governance.duplicate_key(resource.kind, resource.source, normalized_chunks)
        warnings = list(ingest_result.warnings)
        content_type = str(source_provenance.get("content_type") or "").strip()
        if url_fetch_succeeded and content_type:
            warnings = governance.append_unique(
                warnings, [f"Source provenance: final_url={canon_source}; content_type={content_type}."]
            )
        src_governance = governance.evaluate_source_intake_governance(
            source_uri=resource.source,
            source_text=combined_text,
            source_provenance=source_provenance,
            declaration=resource.source_declaration,
        )
        qflags = governance.quality_flags(
            resource.kind,
            warnings,
            network_allowed=network_allowed,
            freshness=freshness,
            extracted_characters=ingest_result.summary.extracted_characters,
            chunks=normalized_chunks,
        )
        workspace_resources = self.repository.list_resources(workspace_id)
        canonical_duplicate = governance.canonical_resource_for_duplicate_key(
            workspace_resources, dup_key, exclude_id=resource.id
        )
        dedupe_hash = initial_source_hash or resource.content_hash
        if canonical_duplicate is None and dedupe_hash:
            canonical_duplicate = governance.canonical_resource_for_content_hash(
                workspace_resources, dedupe_hash, exclude_id=resource.id
            )
        if canonical_duplicate is not None:
            qflags = governance.append_unique(qflags, ["duplicate"])
        if governance.conflicting_resource_for_source(
            workspace_resources,
            kind=resource.kind,
            canonical_src=canon_source,
            dup_key=dup_key,
            exclude_id=resource.id,
        ):
            qflags = governance.append_unique(qflags, ["source_conflict"])
            warnings = governance.append_unique(
                warnings, [f"Source content conflicts with an existing indexed version of {resource.name}."]
            )
        score = governance.trust_score(resource.kind, qflags)
        raw_anchors = source_provenance.get("paragraph_anchors")
        paragraph_anchors = list(raw_anchors) if isinstance(raw_anchors, list) else []
        detected_lang = str(resource.content_language or source_provenance.get("content_language") or "").strip() or None
        knowledge_fragments = (
            []
            if canonical_duplicate is not None
            else governance.build_knowledge_fragments(
                resource=resource,
                canonical_src=canon_source,
                trust=score,
                freshness=freshness,
                chunks=normalized_chunks,
                flags=qflags,
                dup_key=dup_key,
                version=current_version,
                workspace_id=workspace_id,
                paragraph_anchors=paragraph_anchors,
                content_language=detected_lang,
                version_store=self.version_store,
            )
        )
        indexing_failed = any(flag in _INDEX_FAILURE_FLAGS for flag in qflags)
        meta_original_path = str(canonical_meta.get("canonical_original_path") or resource.canonical_original_path or "").strip()
        meta_source_type = str(canonical_meta.get("source_type") or resource.source_type or "").strip().lower()
        meta_preserve_pdf = (
            (resource.kind == "pdf" or meta_source_type == "pdf")
            and is_pdf_original_path(meta_original_path)
        )
        self.registry.attach_chunks(
            resource.id,
            normalized_chunks,
            ingest_status=IngestStatus.FAILED if indexing_failed else IngestStatus.INGESTED,
            summary=ingest_result.summary.text_preview or resource.summary,
            metadata_updates={
                "workspace_id": workspace_id,
                "kind": (
                    "pdf"
                    if meta_preserve_pdf
                    else ("markdown" if canonical_meta.get("canonical_markdown_path") else resource.kind)
                ),
                "name": resource.name,
                "chunk_count": len(normalized_chunks),
                "character_count": ingest_result.summary.extracted_characters,
                "warnings": list(warnings),
                "duplicate_key": dup_key,
                "trust_score": score,
                "freshness": freshness,
                "quality_flags": list(qflags),
                "knowledge_fragments": list(knowledge_fragments),
                "source_governance": src_governance.model_dump(mode="json"),
                "source_provenance": {
                    "status": str(source_provenance.get("status") or ""),
                    "final_url": canon_source if url_fetch_succeeded else "",
                    "fetched_at": fetched_at or "",
                    "content_type": content_type,
                },
                "paragraph_anchors": paragraph_anchors[:64],
                "content_language": detected_lang or "",
                "canonical_markdown_path": str(canonical_meta.get("canonical_markdown_path") or ""),
                "canonical_original_path": meta_original_path if meta_preserve_pdf else "",
                "parser": str(canonical_meta.get("parser") or ""),
                "parser_version": str(canonical_meta.get("parser_version") or ""),
                "page_count": canonical_meta.get("page_count"),
                "slide_count": canonical_meta.get("slide_count"),
            },
        )
        self.registry.mark_indexed(
            resource.id, index_status=IndexStatus.FAILED if indexing_failed else IndexStatus.INDEXED
        )
        self.invalidate_search_cache(workspace_id)
        if indexing_failed:
            self.semantic_memory.delete_text(resource.id)
        else:
            self.semantic_memory.upsert_text(
                resource.id,
                combined_text[:4000],
                {"workspace_id": workspace_id, "kind": resource.kind, "name": resource.name},
            )
        def canon_field(name: str, fallback: Any) -> Any:
            value = canonical_meta.get(name)
            return fallback if value in {None, ""} else value
        canonical_markdown_path = str(canon_field("canonical_markdown_path", resource.canonical_markdown_path) or "").strip()
        preserved_original_path = str(canon_field("canonical_original_path", resource.canonical_original_path) or "").strip()
        canonical_source_type = str(canon_field("source_type", resource.source_type) or "").strip().lower()
        preserve_pdf = (
            (resource.kind == "pdf" or canonical_source_type == "pdf")
            and is_pdf_original_path(preserved_original_path)
        )
        md_only = bool(canonical_markdown_path) and not preserve_pdf
        updated = resource.model_copy(
            update={
                "parse_status": "failed" if indexing_failed else "parsed",
                "index_status": "failed" if indexing_failed else "indexed",
                "summary": (
                    canonical_duplicate.summary
                    if canonical_duplicate and canonical_duplicate.summary
                    else ingest_result.summary.text_preview or resource.summary
                ),
                "kind": "pdf" if preserve_pdf else ("markdown" if md_only else resource.kind),
                "source_type": (
                    "pdf"
                    if preserve_pdf
                    else ("markdown" if md_only else governance.source_type_for(resource.kind, resource.source))
                ),
                "canonical_source": canon_source,
                "fetched_at": fetched_at,
                "trust_score": score,
                "freshness": freshness,
                "duplicate_key": dup_key,
                "quality_flags": qflags,
                "warnings": list(warnings),
                "knowledge_fragments": knowledge_fragments,
                "source_governance": src_governance,
                "content_hash": (current_version or {}).get("content_hash") or resource.content_hash,
                "indexed_source_hash": initial_source_hash or resource.indexed_source_hash,
                "content_language": detected_lang or resource.content_language,
                "canonical_markdown_path": canonical_markdown_path,
                "canonical_original_path": preserved_original_path if preserve_pdf else "",
                "parser": canon_field("parser", resource.parser),
                "parser_version": canon_field("parser_version", resource.parser_version),
                "page_count": canon_field("page_count", resource.page_count),
                "slide_count": canon_field("slide_count", resource.slide_count),
            }
        )
        if canonical_duplicate is not None:
            updated = updated.model_copy(
                update={
                    "quality_flags": governance.append_unique(updated.quality_flags, ["duplicate"]),
                    "summary": canonical_duplicate.summary or updated.summary,
                    "knowledge_fragments": [],
                    "trust_score": max(updated.trust_score, canonical_duplicate.trust_score),
                }
            )
        self.repository.save_resource(workspace_id, updated)
        if preserve_pdf and canonical_markdown_path:
            self._discard_managed_inline_source(workspace_id, updated)
        if updated.index_status == "indexed":
            doc_anchors = source_provenance.get("document_anchors")
            index_search_resource(
                search_index=self._search_index(workspace_id),
                version_store=self.version_store,
                workspace_id=workspace_id,
                resource=updated,
                combined_text=combined_text,
                chunks=normalized_chunks,
                canonical_body=ingest_result.canonical_body,
                document_anchors=list(doc_anchors) if isinstance(doc_anchors, list) else None,
            )
        else:
            self._search_index(workspace_id).delete_document(updated.id)
        return updated

    # ------------------------------------------------------------------ #
    # Canonical analysis, materialization, migration, organize & export
    # ------------------------------------------------------------------ #

    def analyze_canonical(self, workspace_id: str, resource_ids: list[str]) -> list[dict[str, Any]]:
        return analyze_canonical_resources(
            repository=self.repository,
            prepared_cache=self._prepared_canonical,
            workspace_id=workspace_id,
            resource_ids=resource_ids,
        )

    def materialize_canonical(self, workspace_id: str, resource_ids: list[str]) -> list[dict[str, Any]]:
        return materialize_canonical_resources(
            repository=self.repository,
            prepared_cache=self._prepared_canonical,
            writable_root=self._canonical_writable_root(workspace_id),
            workspace_id=workspace_id,
            resource_ids=resource_ids,
            record_version_fn=self._record_resource_version,
        )

    def markdown_only_migration(
        self, workspace_id: str, *, dry_run: bool = True, confirm: bool = False
    ) -> dict[str, Any]:
        return run_markdown_only_migration(
            repository=self.repository,
            data_root=self.data_root,
            writable_root=self._canonical_writable_root(workspace_id),
            workspace_id=workspace_id,
            dry_run=dry_run,
            confirm=confirm,
            index_fn=lambda rid: self.index(
                workspace_id, ResourceIndexRequest(resource_id=rid, enable_network=False)
            ),
        )

    def organize_resource(self, workspace_id: str, request: ResourceOrganizeRequest) -> ApiResourceRecord:
        resource = self._require_workspace_resource(workspace_id, request.resource_id)
        updates: dict[str, Any] = {}
        if request.action == "rename":
            updates["name"] = self._normalize_resource_title(request.title)
        elif request.action == "set_tags":
            updates["capture_provenance_tags"] = list(effective_capture_tags(resource))
            updates["tags"] = self._normalize_resource_tags(request.tags or [])
        elif request.action == "set_group":
            group_path, collection_root = self._group_resource_file(workspace_id, resource, request.group or "")
            updates["source"] = group_path
            updates["collection_path"] = (
                f"{Path(collection_root).name}/{Path(group_path).name}" if collection_root is not None else None
            )
            updates["collection_root"] = collection_root
        else:  # pragma: no cover
            raise ValueError(f"Unsupported organize action: {request.action}")

        updated = resource.model_copy(update=updates)
        self.repository.save_resource(workspace_id, updated)
        governance.ensure_registry_resource(self.registry, updated)
        if updated.index_status == "indexed":
            chunks = self.registry.list_chunks(updated.id)
            combined_text = "\n\n".join(c.text for c in chunks if getattr(c, "text", None))
            if not combined_text.strip():
                combined_text = (
                    self._search_index(workspace_id).document_content(updated.id)
                    or updated.summary
                    or updated.name
                )
            index_search_resource(
                search_index=self._search_index(workspace_id),
                version_store=self.version_store,
                workspace_id=workspace_id,
                resource=updated,
                combined_text=combined_text,
                chunks=chunks,
            )
        return updated

    def _normalize_resource_title(self, value: str | None) -> str:
        text = " ".join(str(value or "").split())
        if not text:
            raise ValueError("A resource title cannot be empty.")
        if any(ord(ch) < 32 for ch in text):
            raise ValueError("A resource title cannot contain control characters.")
        return text[: self.MAX_RESOURCE_TITLE_CHARS - 1].rstrip() + "…" if len(text) > self.MAX_RESOURCE_TITLE_CHARS else text

    def _normalize_resource_tags(self, values: Iterable[str]) -> list[str]:
        normalized: list[str] = []
        seen: set[str] = set()
        for value in values:
            text = " ".join(str(value or "").split())[: self.MAX_RESOURCE_TAG_CHARS]
            if text and text.casefold() not in seen:
                seen.add(text.casefold())
                normalized.append(text)
                if len(normalized) >= self.MAX_RESOURCE_TAGS:
                    break
        return normalized

    def _group_resource_file(
        self, workspace_id: str, resource: ApiResourceRecord, group: str
    ) -> tuple[str, str | None]:
        source_path = governance.local_source_path(resource.source)
        inline_root = self._inline_resource_root(workspace_id).resolve(strict=False)
        if source_path is None or not source_path.is_file():
            if has_readable_markdown(self._resolve_canonical_markdown_file(workspace_id, resource.canonical_markdown_path)):
                segments = self._normalize_group_segments(group)
                return str(resource.source), (str(inline_root.joinpath("groups", *segments)) if segments else None)
            raise ValueError("Only local library snapshots can be grouped.")
        resolved_source = source_path.resolve(strict=False)
        try:
            relative = resolved_source.relative_to(inline_root)
        except ValueError as exc:
            raise PermissionError(
                "This resource is not in Trainer's managed library storage; use the Coach organize flow for project files."
            ) from exc
        if relative.parts and relative.parts[0] == "collections":
            raise PermissionError("Imported folder collections keep their structure; group a copy instead.")
        segments = self._normalize_group_segments(group)
        target_dir = inline_root.joinpath("groups", *segments) if segments else inline_root
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / resolved_source.name
        if target_path.resolve(strict=False) == resolved_source:
            return str(resolved_source), str(resource.collection_root or "").strip() or None
        if target_path.exists():
            target_path = target_dir / f"{target_path.stem}-{resource.id.rsplit('-', 1)[-1][:8]}{target_path.suffix}"
        try:
            resolved_source.replace(target_path)
        except OSError as exc:
            raise ValueError(f"The resource file could not be moved: {exc}") from exc
        return str(target_path), (str(target_dir) if segments else None)

    def _normalize_group_segments(self, group: str) -> list[str]:
        candidate = str(group or "").strip().replace("\\", "/").strip("/")
        if not candidate:
            return []
        parts = [segment.strip() for segment in candidate.split("/")]
        if any(not segment or segment in {".", ".."} for segment in parts):
            raise ValueError("A group name cannot contain empty, current or parent segments.")
        if len(parts) > 3:
            raise ValueError("A group path may have at most three nested levels.")
        for segment in parts:
            if len(segment) > 60:
                raise ValueError("Each group segment must be 60 characters or fewer.")
            if any(ord(ch) < 32 for ch in segment):
                raise ValueError("Group names cannot contain control characters.")
            if segment.casefold() in _RESERVED_GROUP_SEGMENTS:
                raise ValueError(f"'{segment}' is reserved for Trainer storage.")
        return parts

    def export_resource(
        self, workspace_id: str, resource_id: str, *, export_format: str = "markdown"
    ) -> dict[str, Any]:
        fmt = str(export_format or "markdown").strip().lower()
        if fmt in {"md", "markdown"}:
            fmt = "markdown"
        elif fmt != "pdf":
            raise ValueError(f"Unsupported export format: {export_format!r}")
        resource = self._require_workspace_resource(workspace_id, resource_id)
        if fmt == "pdf" and str(resource.kind or "").strip().lower() == "pdf":
            orig_pdf = self._resolve_canonical_original_file(
                workspace_id,
                resource.canonical_original_path,
            )
            if orig_pdf is not None and orig_pdf.is_file() and orig_pdf.suffix.lower() == ".pdf":
                stem = self._safe_export_name(resource.name) or orig_pdf.stem
                filename = stem if stem.lower().endswith(".pdf") else f"{stem}.pdf"
                return {
                    "path": str(orig_pdf),
                    "filename": filename,
                    "media_type": "application/pdf",
                }
        resolved = self._resolve_markdown_export_target(workspace_id, resource)
        if fmt == "markdown":
            return resolved
        md_path = Path(str(resolved["path"]))
        pdf_bytes = render_markdown_pdf_bytes(resource.name or md_path.stem, md_path.read_text(encoding="utf-8", errors="replace"))
        cache_dir = md_path.parent / ".export-cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        pdf_path = cache_dir / f"{resource.id}-{sha256(pdf_bytes).hexdigest()[:12]}.pdf"
        if not pdf_path.is_file():
            pdf_path.write_bytes(pdf_bytes)
        md_name = str(resolved["filename"])
        stem = md_name[:-3] if md_name.lower().endswith(".md") else md_name
        return {"path": str(pdf_path), "filename": f"{stem}.pdf", "media_type": "application/pdf"}

    def _resolve_markdown_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any]:
        resolved = self._canonical_export_target(workspace_id, resource)
        if resolved is not None:
            return resolved
        try:
            self.analyze_canonical(workspace_id, [resource.id])
            self.materialize_canonical(workspace_id, [resource.id])
        except Exception as exc:
            logger.debug("On-demand canonical conversion failed for %s: %s", resource.id, exc)
        refreshed = self._require_workspace_resource(workspace_id, resource.id)
        resolved = self._canonical_export_target(workspace_id, refreshed) or self._text_snapshot_export_target(
            workspace_id, refreshed
        )
        if resolved is not None:
            return resolved
        raise ValueError("This resource has no canonical Markdown to export; convert or index it first.")

    def _canonical_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any] | None:
        md_path = self._resolve_canonical_markdown_file(workspace_id, resource.canonical_markdown_path)
        if md_path is None or not md_path.is_file():
            return None
        stem = self._safe_export_name(resource.name) or md_path.stem
        return {
            "path": str(md_path),
            "filename": stem if stem.lower().endswith(".md") else f"{stem}.md",
            "media_type": "text/markdown",
        }

    def _text_snapshot_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any] | None:
        if str(resource.kind or "").strip().lower() == "pdf":
            return None
        path = governance.local_source_path(resource.source)
        if path is None or not path.is_file() or not is_managed_inline_source(self.data_root, workspace_id, str(path)):
            return None
        try:
            path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            return None
        stem = self._safe_export_name(resource.name) or path.stem
        return {
            "path": str(path),
            "filename": stem if stem.lower().endswith(".md") else f"{stem}.md",
            "media_type": "text/markdown",
        }

    @staticmethod
    def _safe_export_name(value: str) -> str:
        text = str(value or "").strip()
        if not text:
            return ""
        return "".join(ch if (ch.isalnum() or ch in "._- ") else "-" for ch in text).strip(" .")[:120]

    # ------------------------------------------------------------------ #
    # Search, reading, curation & grounding contexts
    # ------------------------------------------------------------------ #

    def search_resources(
        self,
        workspace_id: str,
        query: str,
        *,
        top_k: int = 10,
        project_scope: str | None = None,
        project_id: str | None = None,
        workspace_only: bool = False,
        trust_state: str | None = None,
        file_type: str | None = None,
        source_type: str | None = None,
        kind: str | None = None,
        index_state: str | None = None,
    ) -> SearchResponse:
        effective_ws = workspace_id if (workspace_only and not project_scope) else None
        filters = SearchFilters(
            project_scope=project_scope,
            workspace_id=effective_ws,
            project_id=project_id,
            trust_state=trust_state,
            file_type=file_type,
            source_type=source_type,
            kind=kind,
            index_state=index_state,
        )
        cache_key = (
            effective_ws or "__library__",
            query.strip().casefold(),
            max(1, min(top_k, 50)),
            tuple(sorted((k, v) for k, v in asdict(filters).items() if v)),
        )
        now = time.monotonic()
        with self._state_lock:
            cached = self._search_cache.get(cache_key)
            if cached is not None and now - cached[0] <= self._search_cache_ttl_seconds:
                self._search_cache.move_to_end(cache_key)
                self._search_cache_hits += 1
                return cached[1]
            self._search_cache_misses += 1
        index = self._search_index(workspace_id)
        response = index.search(query, filters=filters, top_k=max(1, min(top_k, 50)))
        enrich_search_locations(index, response, query)
        enrich_search_filing(self.repository.list_all_resources(), response)
        mark_stale_search_versions(workspace_id, self.version_store, response)
        with self._state_lock:
            self._search_cache[cache_key] = (now, response)
        return response

    def read_canonical_text(self, workspace_id: str, resource_id: str) -> str | None:
        record = self.repository.get_resource(workspace_id, resource_id) or self.repository.get_resource_by_id(resource_id)
        if record is None:
            raise KeyError(f"Unknown resource_id: {resource_id}")
        index = self._search_index(workspace_id)
        meta = index.document_metadata(record.id)
        target_ws = str(meta.get("workspace_id") or meta.get("project_scope") or "").strip() or workspace_id
        md_path = self._resolve_canonical_markdown_file(target_ws, record.canonical_markdown_path)
        return read_canonical_text_from_disk_or_index(index, md_path, record.id)

    def read_indexed_fragment_text(
        self, workspace_id: str, resource: ApiResourceRecord, fragment: dict[str, Any]
    ) -> str:
        return read_indexed_fragment_text(self._search_index(workspace_id), resource, fragment)

    def indexed_source_text(
        self, workspace_id: str, resource: ApiResourceRecord
    ) -> tuple[str, list[dict[str, Any]]]:
        return indexed_source_text(
            self._search_index(workspace_id),
            self.version_store,
            workspace_id,
            resource,
            read_canonical_fn=lambda: self.read_canonical_text(workspace_id, resource.id),
        )

    def search_cache_stats(self) -> dict[str, Any]:
        with self._state_lock:
            total = self._search_cache_hits + self._search_cache_misses
            return {
                "hits": self._search_cache_hits,
                "misses": self._search_cache_misses,
                "hit_rate": round(self._search_cache_hits / total, 3) if total else 0.0,
                "ttl_seconds": int(self._search_cache_ttl_seconds),
            }

    def invalidate_search_cache(self, workspace_id: str | None = None) -> None:
        del workspace_id
        with self._state_lock:
            self._search_cache.clear()

    def dedupe_resources(self, resources: list[ApiResourceRecord]) -> list[ApiResourceRecord]:
        return governance.dedupe_resources(resources)

    def top_knowledge_fragments(
        self, workspace_id: str, *, max_fragments: int = 8
    ) -> list[dict[str, Any]]:
        return governance.top_knowledge_fragments(
            self.repository.list_resources(workspace_id), max_fragments=max_fragments
        )

    def curated_background_references(
        self, workspace_id: str, *, max_fragments: int = 6, focus_area: str | None = None
    ) -> list[dict[str, Any]]:
        return governance.curated_background_references(
            self.repository.list_resources(workspace_id), max_fragments=max_fragments, focus_area=focus_area
        )

    def merge_external_references(
        self,
        *,
        requested_fragments: list[dict[str, object]] | None = None,
        curated_fragments: list[dict[str, object]] | None = None,
        research_findings: list[dict[str, object]] | None = None,
        focus_area: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        return governance.merge_external_references(
            requested_fragments=requested_fragments,
            curated_fragments=curated_fragments,
            research_findings=research_findings,
            focus_area=focus_area,
            limit=limit,
        )

    def is_curatable_resource(self, resource: ApiResourceRecord) -> bool:
        return governance.resource_is_curatable(resource)

    def is_commercial_reuse_eligible(self, resource: ApiResourceRecord) -> bool:
        return governance.is_commercial_reuse_eligible(resource.source_governance)

    def build_requested_resource_context(
        self,
        workspace_id: str,
        resource_ids: list[str],
        *,
        max_items: int = 4,
        summary_chars: int = 220,
        fragments_per_source: int = 2,
    ) -> dict[str, object]:
        return governance.build_requested_resource_context(
            self.repository.list_resources(workspace_id),
            resource_ids,
            max_items=max_items,
            summary_chars=summary_chars,
            fragments_per_source=fragments_per_source,
        )

    def build_workspace_understanding_context(
        self,
        workspace_id: str,
        resource_ids: list[str],
        *,
        max_items: int = 100,
    ) -> dict[str, object]:
        return governance.build_workspace_understanding_context(
            self.repository.list_resources(workspace_id),
            resource_ids,
            max_items=max_items,
        )


__all__ = [
    "MAX_FOLDER_INGEST_ITEMS",
    "ResourceRegistry",
    "ResourceService",
    "canonical_store",
    "managed_workspace_root",
    "search",
]
