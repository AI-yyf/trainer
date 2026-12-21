"""Search facade over the FTS index plus the bounded result cache."""
from __future__ import annotations

import time
from dataclasses import asdict
from pathlib import Path
from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from .search import (
    SearchFilters,
    SearchResponse,
    enrich_search_filing,
    enrich_search_locations,
    indexed_source_text,
    mark_stale_search_versions,
    read_canonical_text_from_disk_or_index,
    read_indexed_fragment_text,
)
from .service_contract import ResourceServiceState


class ResourceSearchMixin(ResourceServiceState):
    """Search, indexed text reads and the result cache."""

    def _search_index_stamp(self, workspace_id: str) -> tuple[tuple[int, int], ...]:
        base = self._search_index_path(workspace_id)
        stamps: list[tuple[int, int]] = []
        for candidate in (base, Path(f"{base}-wal")):
            try:
                st = candidate.stat()
                stamps.append((st.st_mtime_ns, st.st_size))
            except OSError:
                stamps.append((0, 0))
        return tuple(stamps)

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
        stamp = self._search_index_stamp(workspace_id)
        with self._state_lock:
            cached = self._search_cache.get(cache_key)
            if cached is not None and cached[1] == stamp and now - cached[0] <= self._search_cache_ttl_seconds:
                self._search_cache.move_to_end(cache_key)
                self._search_cache_hits += 1
                return cached[2]
            if cached is not None and cached[1] != stamp:
                self._search_cache.pop(cache_key, None)
            self._search_cache_misses += 1
            generation = self._search_cache_generation
        index = self._search_index(workspace_id)
        response = index.search(query, filters=filters, top_k=max(1, min(top_k, 50)))
        enrich_search_locations(index, response, query)
        enrich_search_filing(self.repository.list_all_resources(), response)
        mark_stale_search_versions(workspace_id, self.version_store, response)
        after_stamp = self._search_index_stamp(workspace_id)
        with self._state_lock:
            if self._search_cache_generation == generation and after_stamp == stamp:
                self._search_cache[cache_key] = (now, after_stamp, response)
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
            self._search_cache_generation += 1
            self._search_cache.clear()
