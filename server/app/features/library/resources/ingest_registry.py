"""The resource registry protocol and its SQLite-backed implementation."""
from __future__ import annotations

from collections import defaultdict
from dataclasses import replace
from typing import Iterable, Protocol

from .models import IndexStatus, IngestStatus, ResourceChunk, ResourceRecord, utc_now


class ResourceRegistryProtocol(Protocol):
    def register(self, resource: ResourceRecord) -> ResourceRecord:
        ...

    def attach_chunks(
        self,
        resource_id: str,
        chunks: list[ResourceChunk],
        *,
        summary: str | None = None,
        metadata_updates: dict[str, object] | None = None,
    ) -> ResourceRecord:
        ...

    def mark_indexed(self, resource_id: str, *, index_status: IndexStatus) -> ResourceRecord:
        ...

    def clone_resource(self, resource_id: str) -> ResourceRecord:
        ...

class ResourceRegistry:
    """Owned in-memory resource aggregate used by ingest and tests."""

    def __init__(self) -> None:
        self._resources: dict[str, ResourceRecord] = {}
        self._chunks: dict[str, list[ResourceChunk]] = defaultdict(list)

    def register(self, resource: ResourceRecord) -> ResourceRecord:
        resource.updated_at = utc_now()
        self._resources[resource.id] = resource
        return resource

    def get(self, resource_id: str) -> ResourceRecord | None:
        return self._resources.get(resource_id)

    def list_resources(self) -> list[ResourceRecord]:
        return sorted(self._resources.values(), key=lambda item: item.created_at)

    def list_chunks(self, resource_id: str) -> list[ResourceChunk]:
        return sorted(self._chunks.get(resource_id, []), key=lambda item: item.order)

    def attach_chunks(
        self,
        resource_id: str,
        chunks: Iterable[ResourceChunk],
        *,
        ingest_status: IngestStatus = IngestStatus.INGESTED,
        summary: str | None = None,
        metadata_updates: dict[str, object] | None = None,
    ) -> ResourceRecord:
        resource = self._require(resource_id)
        self._chunks[resource_id] = list(chunks)
        resource.ingest_status = ingest_status
        resource.summary = summary or resource.summary
        if metadata_updates:
            resource.metadata.update(metadata_updates)
        resource.updated_at = utc_now()
        return resource

    def mark_indexed(
        self,
        resource_id: str,
        *,
        index_status: IndexStatus,
        metadata_updates: dict[str, object] | None = None,
    ) -> ResourceRecord:
        resource = self._require(resource_id)
        resource.index_status = index_status
        if metadata_updates:
            resource.metadata.update(metadata_updates)
        resource.updated_at = utc_now()
        return resource

    def clone_resource(self, resource_id: str) -> ResourceRecord:
        return replace(self._require(resource_id))

    def _require(self, resource_id: str) -> ResourceRecord:
        resource = self.get(resource_id)
        if resource is None:
            raise KeyError(f"Unknown resource_id: {resource_id}")
        return resource
