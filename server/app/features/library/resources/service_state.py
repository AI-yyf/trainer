"""Resource-service wiring: resolvers, canonical/search path helpers and the shared cache primitives."""
from __future__ import annotations

import logging
from collections import OrderedDict
from pathlib import Path
from threading import Lock, RLock
from typing import Any, Callable, TypeVar

from ....core.models import ResourceRecord as ApiResourceRecord
from ....features.learning.memory.semantic import SemanticMemory
from ...repository import TrainerRepository
from . import canonical_store, governance
from .canonical_store import (
    canonical_writable_root,
    discard_managed_inline_source,
    inline_resource_root,
    resolve_canonical_markdown_file,
    resolve_canonical_original_file,
)
from .ingest import IngestService, ResourceIngestor, ResourceRegistry
from .search import SearchIndex, SearchResponse
from .service_contract import ResourceServiceState
from .versioning import ResourceVersionStore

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


class ResourceStateMixin(ResourceServiceState):
    """Construction, resolvers and the canonical/search path helpers."""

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
        self.version_store = ResourceVersionStore(repository.database_path, pool=repository)
        self.registry = ResourceRegistry()
        self.ingestor = ResourceIngestor(self.registry, ingest_service)
        self._workspace_path_resolver: Callable[[str], str | None] | None = None
        self._library_root_resolver: Callable[[str], Path | None] | None = None
        self._search_indexes: dict[str, SearchIndex] = {}
        self._resource_restore_locks: dict[tuple[str, str], RLock] = {}
        self._prepared_canonical: _BoundedLRUDict[str, dict[str, Any]] = _BoundedLRUDict(max_entries=32)
        self._search_cache: _BoundedLRUDict[
            tuple[str, str, int, tuple[tuple[str, Any], ...]],
            tuple[float, tuple[tuple[int, int], ...], SearchResponse],
        ] = _BoundedLRUDict(max_entries=128)
        self._search_cache_generation = 0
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
