"""Instance-state and method contract for the SearchIndex mixin lanes.

The class is split across several mixin modules that call each other in both
directions, so no linear mixin chain can express the dependency. Every lane
therefore inherits this base, which declares the attributes ``__init__`` sets
and a stub for each method carrying its real signature.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from .search_models import SearchFilters, SearchResponse


class SearchIndexState:
    """Attributes and method signatures every SearchIndex mixin lane may rely on."""

    _configured_db_path: Path | None
    _database_path_resolver: Callable[[], Path | None] | None

    def __init__(self, database_path: Path | None=None, *, database_path_resolver: Callable[[], Path | None] | None=None) -> None:
        ...

    def close(self) -> None:
        ...

    def _resolved_db_path(self) -> Path:
        ...

    def _connect(self) -> sqlite3.Connection:
        ...

    def _close(self) -> None:
        ...

    def _initialize(self) -> None:
        ...

    @staticmethod
    def _ensure_column(conn: sqlite3.Connection, table: str, column: str, declaration: str) -> None:
        ...

    def ingest_legacy_index(self, legacy_db_path: Path) -> int:
        ...

    def index_document(self, path: str, title: str, content: str, *, resource_id: str | None=None, metadata: dict[str, Any] | None=None) -> str:
        ...

    def document_content(self, resource_id: str) -> str:
        ...

    def document_metadata(self, resource_id: str) -> dict[str, Any]:
        ...

    def indexed_document(self, resource_id: str) -> tuple[str, dict[str, Any]]:
        ...

    def search(self, query: str, *, filters: SearchFilters | None=None, top_k: int=10, recency_boost_days: int=30, trust_weight: float=0.6, recency_weight: float=0.4) -> SearchResponse:
        ...

    @staticmethod
    def _metadata_filter_clauses(filters: SearchFilters | None, *, alias: str='sm') -> tuple[list[str], list[Any]]:
        ...

    def _search_fts_rows(self, conn: sqlite3.Connection, *, query_text: str, fts_query: str, cjk_query: str | None, file_type: str | None, filters: SearchFilters | None=None, limit: int) -> list[dict[str, Any]]:
        ...

    def _search_by_filters(self, filters: SearchFilters, top_k: int) -> SearchResponse:
        ...

    def _parse_json_metadata(self, raw: object) -> dict[str, Any]:
        ...

    def _backfill_cjk_index(self, conn: sqlite3.Connection) -> None:
        ...

    def _cjk_index_terms(self, value: str) -> list[str]:
        ...

    def _normalize_cjk_query(self, query: str) -> str | None:
        ...

    def _cjk_snippet(self, content: str, query: str) -> str:
        ...

    def _query_terms(self, query: str) -> list[str]:
        ...

    def _field_match_reasons(self, query_terms: list[str], *, title: str, path: str, summary: str, snippet: str, symbols: str) -> dict[str, bool]:
        ...

    def _lexical_score(self, fts_rank: float, field_matches: dict[str, bool]) -> float:
        ...

    def _match_summary(self, *, query_text: str, citation_id: str, project_scope: str, field_matches: dict[str, bool], trust: float, trust_state: str, freshness: str, can_inject_training_card: bool, metadata_only: bool) -> str:
        ...

    def _normalize_query(self, query: str) -> str:
        ...

    def _infer_file_type(self, path: str) -> str:
        ...

    def delete_document(self, resource_id: str) -> bool:
        ...

    def clear(self) -> None:
        ...

    def document_count(self) -> int:
        ...
