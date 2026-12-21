"""Instance-state and method contract for the ResourceService mixin lanes.

The class is split across several mixin modules that call each other in both
directions, so no linear mixin chain can express the dependency. Every lane
therefore inherits this base, which declares the attributes ``__init__`` sets
and a stub for each method carrying its real signature.
"""

from __future__ import annotations

from pathlib import Path
from threading import Lock, RLock
from typing import TYPE_CHECKING, Any, Callable, Iterable

from ....core.models import (
    ResourceIndexRequest,
    ResourceOrganizeRequest,
    ResourceTrashItem,
    ResourceUploadRequest,
)
from ....core.models import ResourceRecord as ApiResourceRecord
from ....features.learning.memory.semantic import SemanticMemory
from ...repository import TrainerRepository
from .ingest import IngestService, ResourceIngestor, ResourceRegistry
from .search import SearchIndex, SearchResponse
from .version_check import ResourceVersionCheckResult, VersionCheckStatus
from .versioning import ResourceVersionStore

if TYPE_CHECKING:
    from .service import _BoundedLRUDict


class ResourceServiceState:
    """Attributes and method signatures every ResourceService mixin lane may rely on."""

    MAX_RESOURCE_TAGS: int
    MAX_RESOURCE_TAG_CHARS: int
    MAX_RESOURCE_TITLE_CHARS: int
    _library_root_resolver: Callable[[str], Path | None] | None
    _prepared_canonical: _BoundedLRUDict[str, dict[str, Any]]
    _resource_restore_locks: dict[tuple[str, str], RLock]
    _resource_restore_locks_guard: Lock
    _search_cache: _BoundedLRUDict[tuple[str, str, int, tuple[tuple[str, Any], ...]], tuple[float, tuple[tuple[int, int], ...], SearchResponse]]
    _search_cache_generation: int
    _search_cache_hits: int
    _search_cache_misses: int
    _search_cache_ttl_seconds: float
    _search_indexes: dict[str, SearchIndex]
    _state_lock: RLock
    _workspace_path_resolver: Callable[[str], str | None] | None
    data_root: Path
    enable_network_fetch: bool
    ingest_service: IngestService
    ingestor: ResourceIngestor
    registry: ResourceRegistry
    repository: TrainerRepository
    semantic_memory: SemanticMemory
    version_store: ResourceVersionStore

    def __init__(self, repository: TrainerRepository, ingest_service: IngestService, semantic_memory: SemanticMemory, *, enable_network_fetch: bool=False, data_root: Path | None=None) -> None:
        ...

    def set_workspace_path_resolver(self, resolver: Callable[[str], str | None] | None) -> None:
        ...

    def set_library_root_resolver(self, resolver: Callable[[str], Path | None] | None) -> None:
        ...

    def close(self) -> None:
        ...

    def _require_workspace_resource(self, workspace_id: str, resource_id: str) -> ApiResourceRecord:
        ...

    def _resolved_workspace_path(self, workspace_id: str) -> Path | None:
        ...

    def _resolved_library_root(self, workspace_id: str) -> Path | None:
        ...

    def _canonical_writable_root(self, workspace_id: str) -> Path:
        ...

    def _resolve_canonical_markdown_file(self, workspace_id: str, canonical_markdown_path: str | None) -> Path | None:
        ...

    def _resolve_canonical_original_file(self, workspace_id: str, canonical_original_path: str | None) -> Path | None:
        ...

    def _canonical_markdown_path(self, workspace_id: str, resource: ApiResourceRecord) -> Path | None:
        ...

    def _remove_originals_behind_markdown(self, workspace_root: Path, resource: ApiResourceRecord) -> tuple[bool, str]:
        ...

    def _search_index_path(self, workspace_id: str) -> Path:
        ...

    def _inline_resource_root(self, workspace_id: str) -> Path:
        ...

    def _discard_managed_inline_source(self, workspace_id: str, resource: ApiResourceRecord) -> None:
        ...

    def _local_source_path(self, source: str) -> Path | None:
        ...

    def _safe_slug(self, value: str) -> str:
        ...

    def _search_index(self, workspace_id: str) -> SearchIndex:
        ...

    def _search_index_for_workspace(self, workspace_id: str) -> SearchIndex:
        ...

    def _record_resource_version(self, workspace_id: str, resource: ApiResourceRecord, content: str | bytes) -> dict[str, Any] | None:
        ...

    def upload(self, workspace_id: str, request: ResourceUploadRequest, *, workspace_path: str | None=None) -> ApiResourceRecord:
        ...

    def delete(self, workspace_id: str, resource_id: str, *, sandbox_service: Any | None=None) -> dict[str, Any]:
        ...

    def delete_resource(self, workspace_id: str, resource_id: str, *, sandbox_service: Any | None=None) -> dict[str, Any]:
        ...

    def restore_resource(self, workspace_id: str, resource_id: str, *, sandbox_service: Any | None=None) -> dict[str, Any]:
        ...

    def _resource_restore_lock(self, workspace_id: str, resource_id: str) -> RLock:
        ...

    @staticmethod
    def _compensate_tombstone_activation_failure(workspace_id: str, *, sandbox_service: Any | None, artifact_restore: dict[str, Any] | None) -> None:
        ...

    def list_trash(self, workspace_id: str, *, sandbox_service: Any | None=None) -> list[ResourceTrashItem]:
        ...

    @staticmethod
    def _archived_artifact_paths(deletion_payload: dict[str, Any]) -> dict[str, str]:
        ...

    def check_source_version(self, workspace_id: str, resource_id: str, version_id: str, content_hash: str) -> ResourceVersionCheckResult:
        ...

    def _read_captured_snapshot(self, workspace_id: str, resource: ApiResourceRecord) -> str:
        ...

    def _check_indexed_url(self, resource: ApiResourceRecord) -> VersionCheckStatus:
        ...

    def _resolve_discarded_inline_canonical_source(self, workspace_id: str, resource: ApiResourceRecord) -> tuple[Path, bool] | None:
        ...

    def index(self, workspace_id: str, request: ResourceIndexRequest) -> ApiResourceRecord:
        ...

    def analyze_canonical(self, workspace_id: str, resource_ids: list[str]) -> list[dict[str, Any]]:
        ...

    def materialize_canonical(self, workspace_id: str, resource_ids: list[str]) -> list[dict[str, Any]]:
        ...

    def markdown_only_migration(self, workspace_id: str, *, dry_run: bool=True, confirm: bool=False) -> dict[str, Any]:
        ...

    def organize_resource(self, workspace_id: str, request: ResourceOrganizeRequest) -> ApiResourceRecord:
        ...

    def _normalize_resource_title(self, value: str | None) -> str:
        ...

    def _normalize_resource_tags(self, values: Iterable[str]) -> list[str]:
        ...

    def _group_resource_file(self, workspace_id: str, resource: ApiResourceRecord, group: str) -> tuple[str, str | None]:
        ...

    def _normalize_group_segments(self, group: str) -> list[str]:
        ...

    def export_resource(self, workspace_id: str, resource_id: str, *, export_format: str='markdown') -> dict[str, Any]:
        ...

    def _resolve_markdown_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any]:
        ...

    def _canonical_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any] | None:
        ...

    def _text_snapshot_export_target(self, workspace_id: str, resource: ApiResourceRecord) -> dict[str, Any] | None:
        ...

    @staticmethod
    def _safe_export_name(value: str) -> str:
        ...

    def search_resources(self, workspace_id: str, query: str, *, top_k: int=10, project_scope: str | None=None, project_id: str | None=None, workspace_only: bool=False, trust_state: str | None=None, file_type: str | None=None, source_type: str | None=None, kind: str | None=None, index_state: str | None=None) -> SearchResponse:
        ...

    def read_canonical_text(self, workspace_id: str, resource_id: str) -> str | None:
        ...

    def read_indexed_fragment_text(self, workspace_id: str, resource: ApiResourceRecord, fragment: dict[str, Any]) -> str:
        ...

    def indexed_source_text(self, workspace_id: str, resource: ApiResourceRecord) -> tuple[str, list[dict[str, Any]]]:
        ...

    def search_cache_stats(self) -> dict[str, Any]:
        ...

    def invalidate_search_cache(self, workspace_id: str | None=None) -> None:
        ...

    def dedupe_resources(self, resources: list[ApiResourceRecord]) -> list[ApiResourceRecord]:
        ...

    def top_knowledge_fragments(self, workspace_id: str, *, max_fragments: int=8) -> list[dict[str, Any]]:
        ...

    def curated_background_references(self, workspace_id: str, *, max_fragments: int=6, focus_area: str | None=None) -> list[dict[str, Any]]:
        ...

    def merge_external_references(self, *, requested_fragments: list[dict[str, object]] | None=None, curated_fragments: list[dict[str, object]] | None=None, research_findings: list[dict[str, object]] | None=None, focus_area: str | None=None, limit: int=6) -> list[dict[str, Any]]:
        ...

    def is_curatable_resource(self, resource: ApiResourceRecord) -> bool:
        ...

    def is_commercial_reuse_eligible(self, resource: ApiResourceRecord) -> bool:
        ...

    def build_requested_resource_context(self, workspace_id: str, resource_ids: list[str], *, max_items: int=4, summary_chars: int=220, fragments_per_source: int=2) -> dict[str, object]:
        ...

    def build_workspace_understanding_context(self, workspace_id: str, resource_ids: list[str], *, max_items: int=100) -> dict[str, object]:
        ...
