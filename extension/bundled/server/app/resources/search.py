"""SQLite FTS5 full-text search for resources."""

from __future__ import annotations

import json
import logging
import re
import sqlite3
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, cast

from ..core.models import ResourceRecord as ApiResourceRecord
from ..db.sqlite import normalize_fts5_bm25_score, open_sqlite_connection
from .canonical import strip_front_matter
from .governance import BLOCKING_QUALITY_FLAGS, source_extension
from .models import ResourceChunk

if TYPE_CHECKING:
    from .versioning import ResourceVersionStore

logger = logging.getLogger(__name__)

_CJK_CHAR_CLASS = (
    r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f"
    r"\u3040-\u30ff\uff66-\uff9f\u1100-\u11ff\u3130-\u318f\uac00-\ud7af"
)
_CJK_SEQUENCE_PATTERN = re.compile(rf"[{_CJK_CHAR_CLASS}]+")
_QUERY_TOKEN_PATTERN = re.compile(rf"[A-Za-z0-9_./:-]+|[{_CJK_CHAR_CLASS}]+")


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def citation_id_for(resource_id: str, version_id: str | None) -> str:
    """Citation identity anchored to a content version when one exists.

    Legacy rows without a recorded version keep the historical resource-only
    citation so old clients continue to resolve them.
    """
    normalized_resource = str(resource_id or "").strip()
    normalized_version = str(version_id or "").strip()
    if normalized_version:
        return f"citation:{normalized_resource}:{normalized_version}"
    return f"citation:{normalized_resource}"


# Search result with ranking metadata
@dataclass(slots=True)
class SearchResult:
    """A single search result with ranking scores."""

    resource_id: str
    path: str
    title: str
    snippet: str
    source: str
    source_type: str
    summary: str
    trust_score: float
    trust_state: str
    freshness: str
    file_type: str
    project_scope: str
    kind: str
    index_state: str
    citation_id: str
    can_inject_training_card: bool
    updated_at: datetime
    workspace_id: str = ""
    project_id: str = ""
    preview_tier: str = ""
    preview_kind: str = ""
    source_extension: str = ""
    rank_score: float = 0.0
    rank_reasons: list[str] = field(default_factory=list)
    matched_fields: list[str] = field(default_factory=list)
    match_summary: str = ""
    # Structured provenance is optional for legacy indexed rows.
    version_id: str | None = None
    content_hash: str | None = None
    location: dict[str, Any] = field(default_factory=dict)
    # True when the indexed row was written from an older version than the
    # resource's current head. The hit stays citable, but the UI must say so.
    stale: bool = False
    current_version_id: str | None = None
    current_content_hash: str | None = None
    # How the learner filed the resource, carried over from its record by the
    # service: the tree groups a hit by this, never by where the bytes live.
    collection_path: str | None = None
    collection_root: str | None = None


@dataclass(slots=True)
class SearchFilters:
    """Filters for search queries."""

    project_scope: str | None = None
    workspace_id: str | None = None
    project_id: str | None = None
    trust_state: str | None = None
    file_type: str | None = None
    source_type: str | None = None
    kind: str | None = None
    index_state: str | None = None


@dataclass(slots=True)
class SearchResponse:
    """Response from a search query."""

    results: list[SearchResult]
    query: str
    total: int
    filters: SearchFilters
    ranking_strategy: str = "lexical_first"


class SearchIndex:
    """SQLite FTS5-powered search index for resources."""

    def __init__(
        self,
        database_path: Path | None = None,
        *,
        database_path_resolver: Callable[[], Path | None] | None = None,
    ) -> None:
        self._configured_db_path = database_path
        self._database_path_resolver = database_path_resolver
        self._connection: sqlite3.Connection | None = None
        self._initialize()

    def close(self) -> None:
        """Close the cached connection."""
        self._close()

    def _resolved_db_path(self) -> Path:
        if self._database_path_resolver is not None:
            resolved = self._database_path_resolver()
            if resolved is not None:
                path = Path(resolved)
                path.parent.mkdir(parents=True, exist_ok=True)
                return path
        if self._configured_db_path is not None:
            self._configured_db_path.parent.mkdir(parents=True, exist_ok=True)
            return self._configured_db_path
        raise RuntimeError("SearchIndex requires an explicit database path or path resolver")

    def _connect(self) -> sqlite3.Connection:
        return open_sqlite_connection(self._resolved_db_path())

    def _close(self) -> None:
        """Close the in-memory connection if cached."""
        if self._connection is not None:
            self._connection.close()
            self._connection = None

    def _initialize(self) -> None:
        """Create FTS5 virtual table and metadata table."""
        conn = self._connect()
        try:
            # FTS5 virtual table for full-text search
            conn.execute("""
                CREATE VIRTUAL TABLE IF NOT EXISTS resource_search
                USING fts5(
                    resource_id,
                    path,
                    title,
                    content,
                    file_type,
                    tokenize='porter unicode61'
                )
            """)
            conn.execute("""
                CREATE VIRTUAL TABLE IF NOT EXISTS resource_search_cjk
                USING fts5(
                    resource_id UNINDEXED,
                    terms,
                    tokenize='unicode61'
                )
            """)

            # Metadata table for filtering and ranking
            conn.execute("""
                CREATE TABLE IF NOT EXISTS search_metadata (
                    resource_id TEXT PRIMARY KEY,
                    path TEXT NOT NULL,
                    title TEXT NOT NULL,
                    file_type TEXT NOT NULL DEFAULT '',
                    project_scope TEXT NOT NULL DEFAULT '',
                    workspace_id TEXT NOT NULL DEFAULT '',
                    project_id TEXT NOT NULL DEFAULT '',
                    source_type TEXT NOT NULL DEFAULT '',
                    index_state TEXT NOT NULL DEFAULT '',
                    summary TEXT NOT NULL DEFAULT '',
                    source TEXT NOT NULL DEFAULT '',
                    kind TEXT NOT NULL DEFAULT '',
                    symbols TEXT NOT NULL DEFAULT '',
                    trust_score REAL NOT NULL DEFAULT 0.0,
                    trust_state TEXT NOT NULL DEFAULT 'unverified',
                    updated_at TEXT NOT NULL,
                    metadata_json TEXT NOT NULL DEFAULT '{}'
                )
            """)
            self._ensure_column(conn, "search_metadata", "workspace_id", "TEXT NOT NULL DEFAULT ''")
            self._ensure_column(conn, "search_metadata", "project_id", "TEXT NOT NULL DEFAULT ''")

            # Index for common filters
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_project
                ON search_metadata(project_scope)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_workspace
                ON search_metadata(workspace_id)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_project_id
                ON search_metadata(project_id)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_trust
                ON search_metadata(trust_state)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_type
                ON search_metadata(file_type)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_source_type
                ON search_metadata(source_type)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_index_state
                ON search_metadata(index_state)
            """)
            conn.execute("""
                CREATE INDEX IF NOT EXISTS idx_search_kind
                ON search_metadata(kind)
            """)
            self._backfill_cjk_index(conn)
            conn.commit()
        finally:
            conn.close()

    @staticmethod
    def _ensure_column(
        conn: sqlite3.Connection,
        table: str,
        column: str,
        declaration: str,
    ) -> None:
        existing = {
            str(row["name"])
            for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
        }
        if column not in existing:
            conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")

    def ingest_legacy_index(self, legacy_db_path: Path) -> int:
        """Idempotently copy unmigrated resource rows from a legacy per-workspace index."""
        resolved_legacy = Path(legacy_db_path).expanduser().resolve(strict=False)
        current_path = self._resolved_db_path()
        if current_path != ":memory:" and resolved_legacy == Path(current_path).resolve(strict=False):
            return 0
        if not resolved_legacy.is_file():
            return 0

        legacy_conn = open_sqlite_connection(resolved_legacy)
        try:
            tables = {
                str(row["name"])
                for row in legacy_conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                ).fetchall()
            }
            if "search_metadata" not in tables or "resource_search" not in tables:
                return 0
            rows = legacy_conn.execute(
                """
                SELECT m.*, d.content AS fts_content
                FROM search_metadata AS m
                LEFT JOIN resource_search AS d ON d.resource_id = m.resource_id
                """
            ).fetchall()
        finally:
            legacy_conn.close()

        if not rows:
            return 0

        migrated = 0
        conn = self._connect()
        try:
            existing_ids = {
                str(row["resource_id"])
                for row in conn.execute("SELECT resource_id FROM search_metadata").fetchall()
            }
            for row in rows:
                resource_id = str(row["resource_id"] or "").strip()
                if not resource_id or resource_id in existing_ids:
                    continue
                row_keys = set(row.keys())
                project_scope = str(row["project_scope"] or "").strip()
                workspace_id = (
                    str(row["workspace_id"] or "").strip()
                    if "workspace_id" in row_keys
                    else project_scope
                ) or project_scope
                project_id = (
                    str(row["project_id"] or "").strip()
                    if "project_id" in row_keys
                    else ""
                )
                content = str(row["fts_content"] or row["summary"] or row["title"] or "")
                conn.execute(
                    """
                    INSERT INTO resource_search (resource_id, path, title, content, file_type)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (resource_id, str(row["path"]), str(row["title"]), content, str(row["file_type"])),
                )
                cjk_terms = " ".join(self._cjk_index_terms(content))
                if cjk_terms:
                    conn.execute(
                        "INSERT INTO resource_search_cjk (resource_id, terms) VALUES (?, ?)",
                        (resource_id, cjk_terms),
                    )
                conn.execute(
                    """
                    INSERT OR IGNORE INTO search_metadata (
                        resource_id, path, title, file_type, project_scope,
                        workspace_id, project_id, source_type,
                        index_state, summary, source, kind, symbols,
                        trust_score, trust_state, updated_at, metadata_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        resource_id,
                        str(row["path"]),
                        str(row["title"]),
                        str(row["file_type"] or ""),
                        project_scope,
                        workspace_id,
                        project_id,
                        str(row["source_type"] or ""),
                        str(row["index_state"] or ""),
                        str(row["summary"] or ""),
                        str(row["source"] or ""),
                        str(row["kind"] or ""),
                        str(row["symbols"] or ""),
                        float(row["trust_score"] or 0.0),
                        str(row["trust_state"] or "unverified"),
                        str(row["updated_at"] or utc_now().isoformat()),
                        str(row["metadata_json"] or "{}"),
                    ),
                )
                migrated += 1
            conn.commit()
        finally:
            conn.close()
        return migrated

    def index_document(
        self,
        path: str,
        title: str,
        content: str,
        *,
        resource_id: str | None = None,
        metadata: dict[str, Any] | None = None,
    ) -> str:
        """Index a document for search.

        Args:
            path: File path or URI
            title: Document title
            content: Full text content to index
            resource_id: Optional unique ID (generated if not provided)
            metadata: Optional metadata dict (project_scope, trust_score, trust_state, file_type)

        Returns:
            The resource_id of the indexed document
        """
        if resource_id is None:
            resource_id = f"doc_{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}_{hash(path) % 100000:05d}"

        metadata = metadata or {}
        file_type = metadata.get("file_type", self._infer_file_type(path))
        project_scope = str(metadata.get("project_scope", "") or "")
        workspace_id = str(metadata.get("workspace_id") or project_scope or "").strip()
        project_id = str(metadata.get("project_id") or "").strip()
        if not project_scope and workspace_id:
            project_scope = workspace_id
        source_type = metadata.get("source_type", "")
        index_state = metadata.get("index_state", "")
        summary = metadata.get("summary", title)
        source = metadata.get("source", path)
        kind = metadata.get("kind", file_type)
        symbols_value = metadata.get("symbols", "")
        if isinstance(symbols_value, (list, tuple)):
            symbols = json.dumps([str(item) for item in symbols_value if str(item).strip()])
        else:
            symbols = str(symbols_value or "")
        searchable_content = "\n".join(
            part
            for part in (
                str(content or ""),
                str(title or ""),
                str(path or ""),
                str(summary or ""),
                str(source or ""),
                symbols,
            )
            if part.strip()
        )
        trust_score = float(metadata.get("trust_score", 0.0))
        trust_state = metadata.get("trust_state", "unverified")
        updated_at = metadata.get("updated_at")

        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM resource_search WHERE resource_id = ?", (resource_id,))
            conn.execute("DELETE FROM resource_search_cjk WHERE resource_id = ?", (resource_id,))
            conn.execute("""
                INSERT INTO resource_search (resource_id, path, title, content, file_type)
                VALUES (?, ?, ?, ?, ?)
            """, (resource_id, path, title, searchable_content, file_type))
            conn.execute(
                "INSERT INTO resource_search_cjk (resource_id, terms) VALUES (?, ?)",
                (resource_id, " ".join(self._cjk_index_terms(searchable_content))),
            )

            conn.execute("""
                INSERT OR REPLACE INTO search_metadata (
                    resource_id, path, title, file_type, project_scope,
                    workspace_id, project_id, source_type,
                    index_state, summary, source, kind, symbols,
                    trust_score, trust_state, updated_at, metadata_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                resource_id,
                path,
                title,
                file_type,
                project_scope,
                workspace_id,
                project_id,
                source_type,
                index_state,
                summary,
                source,
                kind,
                symbols,
                trust_score,
                trust_state,
                updated_at or utc_now().isoformat(),
                json.dumps(metadata),
            ))
            conn.commit()
        finally:
            conn.close()

        return resource_id

    def document_content(self, resource_id: str) -> str:
        """Return previously indexed searchable text for a resource, if any."""

        lookup_id = str(resource_id or "").strip()
        if not lookup_id:
            return ""
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT content FROM resource_search WHERE resource_id = ?",
                (lookup_id,),
            ).fetchone()
            if row is None:
                return ""
            return str(row["content"] or "")
        except sqlite3.Error:
            return ""
        finally:
            conn.close()

    def document_metadata(self, resource_id: str) -> dict[str, Any]:
        """Return the stored search metadata payload for a resource."""

        lookup_id = str(resource_id or "").strip()
        if not lookup_id:
            return {}
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT metadata_json FROM search_metadata WHERE resource_id = ?",
                (lookup_id,),
            ).fetchone()
        except sqlite3.Error:
            return {}
        finally:
            conn.close()
        if row is None:
            return {}
        return self._parse_json_metadata(row["metadata_json"])

    def indexed_document(self, resource_id: str) -> tuple[str, dict[str, Any]]:
        """Read the content and its provenance in one SQLite statement."""
        conn = self._connect()
        try:
            row = conn.execute(
                """SELECT doc.content, meta.metadata_json
                   FROM resource_search AS doc
                   JOIN search_metadata AS meta ON meta.resource_id = doc.resource_id
                   WHERE doc.resource_id = ?""",
                (resource_id,),
            ).fetchone()
        finally:
            conn.close()
        if row is None:
            return "", {}
        return str(row["content"] or ""), self._parse_json_metadata(row["metadata_json"])

    def search(
        self,
        query: str,
        *,
        filters: SearchFilters | None = None,
        top_k: int = 10,
        recency_boost_days: int = 30,
        trust_weight: float = 0.6,
        recency_weight: float = 0.4,
    ) -> SearchResponse:
        """Search indexed documents.

        Args:
            query: Search query string
            filters: Optional search filters
            top_k: Maximum number of results
            recency_boost_days: Days to consider "recent" for boosting
            trust_weight: Weight for trust score in ranking (0-1)
            recency_weight: Weight for recency in ranking (0-1)

        Returns:
            SearchResponse with ranked results
        """
        filters = filters or SearchFilters()
        query_text = query.strip()
        if not query_text:
            return self._search_by_filters(filters, top_k)

        fts_query = self._normalize_query(query_text)
        query_terms = self._query_terms(query_text)

        conn = self._connect()
        try:
            fts_results = self._search_fts_rows(
                conn,
                query_text=query_text,
                fts_query=fts_query,
                cjk_query=self._normalize_cjk_query(query_text),
                file_type=filters.file_type,
                filters=filters,
                limit=max(top_k * 3, top_k),
            )
            if not fts_results:
                return SearchResponse(results=[], query=query_text, total=0, filters=filters)

            resource_ids = [str(row["resource_id"]) for row in fts_results]
            metadata_sql = """
                SELECT
                    resource_id,
                    path,
                    title,
                    file_type,
                    project_scope,
                    workspace_id,
                    project_id,
                    source_type,
                    index_state,
                    summary,
                    source,
                    kind,
                    symbols,
                    metadata_json,
                    trust_score,
                    trust_state,
                    updated_at
                FROM search_metadata
                WHERE resource_id IN ({})
            """.format(",".join("?" * len(resource_ids)))

            metadata_rows = conn.execute(metadata_sql, resource_ids).fetchall()
            metadata_by_id = {str(row["resource_id"]): row for row in metadata_rows}

            filtered_results: list[tuple[float, float, str, str, SearchResult]] = []
            for fts_row in fts_results:
                resource_id = str(fts_row["resource_id"])
                meta = metadata_by_id.get(resource_id)
                if meta is None:
                    continue

                meta_payload = self._parse_json_metadata(meta["metadata_json"])
                preview_tier = str(
                    meta_payload.get("resource_preview_tier")
                    or meta_payload.get("preview_tier")
                    or ""
                ).strip()
                preview_kind = str(
                    meta_payload.get("resource_preview_kind")
                    or meta_payload.get("preview_kind")
                    or ""
                ).strip()
                source_extension = str(
                    meta_payload.get("resource_source_extension")
                    or meta_payload.get("source_extension")
                    or ""
                ).strip()
                row_workspace_id = str(meta["workspace_id"] or meta["project_scope"] or "").strip()
                row_project_id = str(meta["project_id"] or "").strip()
                if filters.project_scope and str(meta["project_scope"]) != filters.project_scope:
                    continue
                if filters.workspace_id and row_workspace_id != filters.workspace_id:
                    continue
                if filters.project_id and row_project_id != filters.project_id:
                    continue
                if filters.trust_state and str(meta["trust_state"]) != filters.trust_state:
                    continue
                if filters.file_type and str(meta["file_type"]) != filters.file_type:
                    continue
                if filters.source_type and str(meta["source_type"]) != filters.source_type:
                    continue
                if filters.kind and str(meta["kind"] or meta["file_type"]) != filters.kind:
                    continue
                if filters.index_state and str(meta["index_state"]) != filters.index_state:
                    continue

                try:
                    updated = datetime.fromisoformat(str(meta["updated_at"]))
                    if updated.tzinfo is None:
                        updated = updated.replace(tzinfo=timezone.utc)
                except Exception as exc:
                    logger.debug("Failed to parse resource updated_at timestamp: %s", exc)
                    updated = utc_now() - timedelta(days=365)

                trust = float(meta["trust_score"] or 0.0)
                freshness = str(meta_payload.get("resource_freshness") or meta_payload.get("freshness") or "").strip().lower()
                if freshness not in {"fresh", "stale", "unknown"}:
                    freshness = "unknown"
                days_old = max(0, (utc_now() - updated).days)
                recency = 1.0 if days_old <= 1 else max(0.0, 1.0 - (days_old / recency_boost_days))
                freshness_boost = {
                    "fresh": 1.0,
                    "stale": 0.35,
                    "unknown": 0.6,
                }.get(freshness, 0.6)

                field_matches = self._field_match_reasons(
                    query_terms,
                    title=str(meta["title"]),
                    path=str(meta["path"]),
                    summary=str(meta["summary"] or meta["title"]),
                    snippet=str(fts_row["snippet"] or ""),
                    symbols=str(meta["symbols"] or ""),
                )
                raw_fts_rank = float(fts_row["fts_rank"] or 0.0)
                lexical_score = self._lexical_score(raw_fts_rank, field_matches)
                rank_score = round(
                    (lexical_score * 0.75)
                    + (trust * max(0.0, min(trust_weight, 1.0)) * 0.15)
                    + (recency * max(0.0, min(recency_weight, 1.0)) * 0.07)
                    + (freshness_boost * 0.03),
                    3,
                )
                rank_reasons = [reason for reason, matched in field_matches.items() if matched]
                if trust >= 0.7:
                    rank_reasons.append("high trust")
                elif trust >= 0.35:
                    rank_reasons.append("moderate trust")
                if recency >= 0.8:
                    rank_reasons.append("recent")
                elif recency >= 0.5:
                    rank_reasons.append("somewhat recent")
                if freshness == "fresh":
                    rank_reasons.append("freshness fresh")
                elif freshness == "stale":
                    rank_reasons.append("freshness stale")
                else:
                    rank_reasons.append("freshness unknown")
                if str(meta["project_scope"] or "").strip():
                    rank_reasons.append(f"project scope {str(meta['project_scope'])}")
                if str(meta["source_type"] or meta_payload.get("source_type", "")).strip():
                    rank_reasons.append(f"source type {str(meta['source_type'] or meta_payload.get('source_type', ''))}")
                if str(meta["index_state"]) == "indexed":
                    rank_reasons.append("indexed")
                if bool(trust >= 0.35 and str(meta["trust_state"]) not in {"blocked", "rejected"}):
                    rank_reasons.append("training card eligible")
                matched_fields = [
                    label.removesuffix(" match")
                    for label, matched in field_matches.items()
                    if matched and label in {"title match", "path match", "symbol match", "summary match", "content match"}
                ]
                versioned_citation = citation_id_for(
                    resource_id, str(meta_payload.get("version_id") or "") or None
                )
                match_summary = self._match_summary(
                    query_text=query_text,
                    citation_id=versioned_citation,
                    project_scope=str(meta["project_scope"]),
                    field_matches=field_matches,
                    trust=trust,
                    trust_state=str(meta["trust_state"]),
                    freshness=freshness,
                    can_inject_training_card=bool(
                        trust >= 0.35 and str(meta["trust_state"]) not in {"blocked", "rejected"}
                    ),
                    metadata_only=False,
                )

                result = SearchResult(
                    resource_id=resource_id,
                    path=str(meta["path"]),
                    title=str(meta["title"]),
                    snippet=str(fts_row["snippet"]) or str(meta["summary"] or meta["title"]),
                    source=str(meta["source"] or meta["path"]),
                    source_type=str(meta["source_type"] or meta_payload.get("source_type", "")),
                    summary=str(meta["summary"] or meta["title"]),
                    trust_score=trust,
                    trust_state=str(meta["trust_state"]),
                    freshness=freshness,
                    file_type=str(meta["file_type"]),
                    project_scope=str(meta["project_scope"]),
                    workspace_id=str(meta["workspace_id"] or meta["project_scope"] or ""),
                    project_id=str(meta["project_id"] or ""),
                    kind=str(meta["kind"] or meta["file_type"]),
                    index_state=str(meta["index_state"]),
                    citation_id=versioned_citation,
                    can_inject_training_card=bool(
                        trust >= 0.35 and str(meta["trust_state"]) not in {"blocked", "rejected"}
                    ),
                    preview_tier=preview_tier,
                    preview_kind=preview_kind,
                    source_extension=source_extension,
                    updated_at=updated,
                    rank_score=rank_score,
                    rank_reasons=rank_reasons,
                    matched_fields=matched_fields,
                    match_summary=match_summary,
                    version_id=str(meta_payload.get("version_id") or "") or None,
                    content_hash=str(meta_payload.get("content_hash") or "") or None,
                    location=(
                        cast(dict[str, Any], meta_payload.get("location"))
                        if isinstance(meta_payload.get("location"), dict)
                        else {"path": str(meta["path"])}
                    ),
                )
                filtered_results.append(
                    (
                        rank_score,
                        max(0.0, -raw_fts_rank),
                        updated.isoformat(),
                        result.title.lower(),
                        result,
                    )
                )

            filtered_results.sort(
                key=lambda entry: (entry[0], entry[1], entry[2], entry[3]),
                reverse=True,
            )
            ranked = [entry[4] for entry in filtered_results]
            return SearchResponse(
                results=ranked[:top_k],
                query=query_text,
                total=len(ranked),
                filters=filters,
            )
        finally:
            conn.close()

    @staticmethod
    def _metadata_filter_clauses(
        filters: SearchFilters | None,
        *,
        alias: str = "sm",
    ) -> tuple[list[str], list[Any]]:
        if filters is None:
            return [], []
        prefix = f"{alias}." if alias else ""
        clauses: list[str] = []
        params: list[Any] = []
        if filters.project_scope:
            clauses.append(f"{prefix}project_scope = ?")
            params.append(filters.project_scope)
        if filters.workspace_id:
            clauses.append(
                f"({prefix}workspace_id = ? OR ({prefix}workspace_id = '' AND {prefix}project_scope = ?))"
            )
            params.extend([filters.workspace_id, filters.workspace_id])
        if filters.project_id:
            clauses.append(f"{prefix}project_id = ?")
            params.append(filters.project_id)
        if filters.trust_state:
            clauses.append(f"{prefix}trust_state = ?")
            params.append(filters.trust_state)
        if filters.file_type:
            clauses.append(f"{prefix}file_type = ?")
            params.append(filters.file_type)
        if filters.source_type:
            clauses.append(f"{prefix}source_type = ?")
            params.append(filters.source_type)
        if filters.kind:
            clauses.append(
                f"(CASE WHEN {prefix}kind != '' THEN {prefix}kind ELSE {prefix}file_type END) = ?"
            )
            params.append(filters.kind)
        if filters.index_state:
            clauses.append(f"{prefix}index_state = ?")
            params.append(filters.index_state)
        return clauses, params

    def _search_fts_rows(
        self,
        conn: sqlite3.Connection,
        *,
        query_text: str,
        fts_query: str,
        cjk_query: str | None,
        file_type: str | None,
        filters: SearchFilters | None = None,
        limit: int,
    ) -> list[dict[str, Any]]:
        rows_by_id: dict[str, dict[str, Any]] = {}
        meta_clauses, meta_params = self._metadata_filter_clauses(filters, alias="sm")
        if fts_query != '""':
            fts_sql = """
                SELECT DISTINCT
                    resource_search.resource_id,
                    resource_search.path,
                    resource_search.title,
                    snippet(resource_search, 3, '<mark>', '</mark>', '...', 32) as snippet,
                    bm25(resource_search) as fts_rank
                FROM resource_search
                JOIN search_metadata AS sm
                  ON sm.resource_id = resource_search.resource_id
                WHERE resource_search MATCH ?
            """
            params: list[Any] = [fts_query]
            if file_type and (filters is None or not filters.file_type):
                fts_sql += " AND resource_search.file_type = ?"
                params.append(file_type)
            if meta_clauses:
                fts_sql += " AND " + " AND ".join(meta_clauses)
                params.extend(meta_params)
            fts_sql += " ORDER BY fts_rank ASC LIMIT ?"
            params.append(limit)
            for row in conn.execute(fts_sql, params).fetchall():
                rows_by_id[str(row["resource_id"])] = dict(row)

        if not cjk_query:
            return list(rows_by_id.values())

        cjk_sql = """
            SELECT resource_search_cjk.resource_id, bm25(resource_search_cjk) as fts_rank
            FROM resource_search_cjk
            JOIN search_metadata AS sm
              ON sm.resource_id = resource_search_cjk.resource_id
            WHERE resource_search_cjk MATCH ?
        """
        cjk_params: list[Any] = [cjk_query]
        if file_type and (filters is None or not filters.file_type):
            cjk_sql += " AND sm.file_type = ?"
            cjk_params.append(file_type)
        if meta_clauses:
            cjk_sql += " AND " + " AND ".join(meta_clauses)
            cjk_params.extend(meta_params)
        cjk_sql += " ORDER BY fts_rank ASC LIMIT ?"
        cjk_params.append(limit)
        cjk_rows = conn.execute(cjk_sql, cjk_params).fetchall()
        missing_ids = [
            str(row["resource_id"])
            for row in cjk_rows
            if str(row["resource_id"]) not in rows_by_id
        ]
        if not missing_ids:
            return list(rows_by_id.values())

        document_sql = """
            SELECT resource_id, path, title, content
            FROM resource_search
            WHERE resource_id IN ({})
        """.format(",".join("?" * len(missing_ids)))
        documents_by_id = {
            str(row["resource_id"]): row
            for row in conn.execute(document_sql, missing_ids).fetchall()
        }
        for row in cjk_rows:
            resource_id = str(row["resource_id"])
            document = documents_by_id.get(resource_id)
            if document is None:
                continue
            rows_by_id[resource_id] = {
                "resource_id": resource_id,
                "path": str(document["path"]),
                "title": str(document["title"]),
                "snippet": self._cjk_snippet(str(document["content"] or ""), query_text),
                "fts_rank": float(row["fts_rank"] or 0.0),
            }
        return list(rows_by_id.values())

    def _search_by_filters(
        self,
        filters: SearchFilters,
        top_k: int,
    ) -> SearchResponse:
        """Search by filters only (no text query)."""
        conn = self._connect()
        try:
            sql = """
                SELECT
                    resource_id,
                    path,
                    title,
                    file_type,
                    project_scope,
                    workspace_id,
                    project_id,
                    source_type,
                    index_state,
                    summary,
                    source,
                    kind,
                    symbols,
                    metadata_json,
                    trust_score,
                    trust_state,
                    updated_at
                FROM search_metadata
                WHERE 1=1
            """
            params: list[Any] = []

            if filters.project_scope:
                sql += " AND project_scope = ?"
                params.append(filters.project_scope)
            if filters.workspace_id:
                sql += " AND (workspace_id = ? OR (workspace_id = '' AND project_scope = ?))"
                params.extend([filters.workspace_id, filters.workspace_id])
            if filters.project_id:
                sql += " AND project_id = ?"
                params.append(filters.project_id)
            if filters.trust_state:
                sql += " AND trust_state = ?"
                params.append(filters.trust_state)
            if filters.file_type:
                sql += " AND file_type = ?"
                params.append(filters.file_type)
            if filters.source_type:
                sql += " AND source_type = ?"
                params.append(filters.source_type)
            if filters.kind:
                sql += " AND kind = ?"
                params.append(filters.kind)
            if filters.index_state:
                sql += " AND index_state = ?"
                params.append(filters.index_state)

            sql += " ORDER BY trust_score DESC, updated_at DESC LIMIT ?"
            params.append(top_k)

            rows = conn.execute(sql, params).fetchall()

            results: list[SearchResult] = []
            for row in rows:
                try:
                    updated = datetime.fromisoformat(str(row["updated_at"]))
                    if updated.tzinfo is None:
                        updated = updated.replace(tzinfo=timezone.utc)
                except Exception as exc:
                    logger.debug("Failed to parse indexed updated_at timestamp: %s", exc)
                    updated = utc_now()
                payload = self._parse_json_metadata(row["metadata_json"])
                preview_tier = str(
                    payload.get("resource_preview_tier")
                    or payload.get("preview_tier")
                    or ""
                ).strip()
                preview_kind = str(
                    payload.get("resource_preview_kind")
                    or payload.get("preview_kind")
                    or ""
                ).strip()
                source_extension = str(
                    payload.get("resource_source_extension")
                    or payload.get("source_extension")
                    or ""
                ).strip()
                freshness = str(payload.get("resource_freshness") or payload.get("freshness") or "").strip().lower()
                if freshness not in {"fresh", "stale", "unknown"}:
                    freshness = "unknown"
                freshness_boost = {
                    "fresh": 1.0,
                    "stale": 0.35,
                    "unknown": 0.6,
                }.get(freshness, 0.6)

                rank_reasons = ["filtered result", f"freshness {freshness}"]
                if str(row["project_scope"]).strip():
                    rank_reasons.append(f"project scope {str(row['project_scope'])}")
                if str(row["source_type"] or payload.get("source_type", "")).strip():
                    rank_reasons.append(f"source type {str(row['source_type'] or payload.get('source_type', ''))}")
                if str(row["index_state"]) == "indexed":
                    rank_reasons.append("indexed")
                if float(row["trust_score"] or 0.0) >= 0.35 and str(row["trust_state"]) not in {"blocked", "rejected"}:
                    rank_reasons.append("training card eligible")
                matched_fields = ["filtered result"]
                filtered_citation = citation_id_for(
                    str(row["resource_id"]), str(payload.get("version_id") or "") or None
                )
                match_summary = self._match_summary(
                    query_text="",
                    citation_id=filtered_citation,
                    project_scope=str(row["project_scope"]),
                    field_matches={},
                    trust=float(row["trust_score"] or 0.0),
                    trust_state=str(row["trust_state"]),
                    freshness=freshness,
                    can_inject_training_card=bool(
                        float(row["trust_score"] or 0.0) >= 0.35
                        and str(row["trust_state"]) not in {"blocked", "rejected"}
                    ),
                    metadata_only=True,
                )

                results.append(
                    SearchResult(
                        resource_id=str(row["resource_id"]),
                        path=str(row["path"]),
                        title=str(row["title"]),
                        snippet=str(row["summary"] or row["title"]),
                        source=str(row["source"] or row["path"]),
                        source_type=str(row["source_type"] or payload.get("source_type", "")),
                        summary=str(row["summary"] or row["title"]),
                        trust_score=float(row["trust_score"] or 0.0),
                        trust_state=str(row["trust_state"]),
                        freshness=freshness,
                        file_type=str(row["file_type"]),
                        project_scope=str(row["project_scope"]),
                        workspace_id=str(row["workspace_id"] or row["project_scope"] or ""),
                        project_id=str(row["project_id"] or ""),
                        kind=str(row["kind"] or row["file_type"]),
                        index_state=str(row["index_state"]),
                        citation_id=filtered_citation,
                        can_inject_training_card=bool(
                            float(row["trust_score"] or 0.0) >= 0.35
                            and str(row["trust_state"]) not in {"blocked", "rejected"}
                        ),
                        preview_tier=preview_tier,
                        preview_kind=preview_kind,
                        source_extension=source_extension,
                        updated_at=updated,
                        rank_score=round(
                            (float(row["trust_score"] or 0.0) * 0.85) + (freshness_boost * 0.15),
                            3,
                        ),
                        rank_reasons=rank_reasons,
                        matched_fields=matched_fields,
                        match_summary=match_summary,
                        version_id=str(payload.get("version_id") or "") or None,
                        content_hash=str(payload.get("content_hash") or "") or None,
                        location=(
                            cast(dict[str, Any], payload.get("location"))
                            if isinstance(payload.get("location"), dict)
                            else {"path": str(row["path"])}
                        ),
                    )
                )

            results.sort(
                key=lambda item: (item.rank_score, item.updated_at.isoformat(), item.title.lower()),
                reverse=True,
            )
            return SearchResponse(
                results=results,
                query="",
                total=len(results),
                filters=filters,
                ranking_strategy="metadata_only",
            )
        finally:
            conn.close()

    def _parse_json_metadata(self, raw: object) -> dict[str, Any]:
        if not raw:
            return {}
        try:
            parsed = json.loads(str(raw))
        except Exception as exc:
            logger.debug("Failed to parse resource JSON metadata: %s", exc)
            return {}
        return parsed if isinstance(parsed, dict) else {}

    def _backfill_cjk_index(self, conn: sqlite3.Connection) -> None:
        conn.execute("""
            DELETE FROM resource_search_cjk
            WHERE resource_id NOT IN (SELECT resource_id FROM resource_search)
        """)
        source_rows = conn.execute("""
            SELECT resource_search.resource_id, resource_search.content
            FROM resource_search
            LEFT JOIN resource_search_cjk
                ON resource_search_cjk.resource_id = resource_search.resource_id
            WHERE resource_search_cjk.resource_id IS NULL
        """).fetchall()
        for row in source_rows:
            resource_id = str(row["resource_id"])
            conn.execute(
                "INSERT INTO resource_search_cjk (resource_id, terms) VALUES (?, ?)",
                (resource_id, " ".join(self._cjk_index_terms(str(row["content"] or "")))),
            )

    def _cjk_index_terms(self, value: str) -> list[str]:
        terms: list[str] = []
        for sequence in _CJK_SEQUENCE_PATTERN.findall(value):
            terms.extend(sequence)
            terms.extend(sequence[index:index + 2] for index in range(len(sequence) - 1))
        return terms

    def _normalize_cjk_query(self, query: str) -> str | None:
        terms: list[str] = []
        for sequence in _CJK_SEQUENCE_PATTERN.findall(query):
            if len(sequence) == 1:
                terms.append(sequence)
            else:
                terms.extend(sequence[index:index + 2] for index in range(len(sequence) - 1))
        if not terms:
            return None
        unique_terms = list(dict.fromkeys(terms))
        return " AND ".join(f'"{term}"' for term in unique_terms)

    def _cjk_snippet(self, content: str, query: str) -> str:
        source = content.strip()
        if not source:
            return ""
        normalized_source = source.casefold()
        for term in _CJK_SEQUENCE_PATTERN.findall(query):
            start = normalized_source.find(term.casefold())
            if start < 0:
                continue
            end = start + len(term)
            excerpt_start = max(0, start - 80)
            excerpt_end = min(len(source), end + 160)
            prefix = "..." if excerpt_start else ""
            suffix = "..." if excerpt_end < len(source) else ""
            excerpt = source[excerpt_start:excerpt_end]
            match_start = start - excerpt_start
            match_end = end - excerpt_start
            return (
                f"{prefix}{excerpt[:match_start]}<mark>{excerpt[match_start:match_end]}</mark>"
                f"{excerpt[match_end:]}{suffix}"
            )
        return source[:256]

    def _query_terms(self, query: str) -> list[str]:
        raw_tokens = _QUERY_TOKEN_PATTERN.findall(query)
        terms: list[str] = []
        seen: set[str] = set()
        for token in raw_tokens:
            if _CJK_SEQUENCE_PATTERN.fullmatch(token):
                lowered = token.lower()
                if lowered not in seen:
                    seen.add(lowered)
                    terms.append(lowered)
                continue
            for fragment in re.split(r"[./:-]+", token):
                if not fragment:
                    continue
                snake_parts = [part for part in fragment.split("_") if part]
                if not snake_parts:
                    snake_parts = [fragment]
                for snake_part in snake_parts:
                    camel_parts = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", snake_part).split()
                    for part in camel_parts:
                        lowered = part.lower()
                        if lowered and lowered not in seen:
                            seen.add(lowered)
                            terms.append(lowered)
        return terms[:12]

    def _field_match_reasons(
        self,
        query_terms: list[str],
        *,
        title: str,
        path: str,
        summary: str,
        snippet: str,
        symbols: str,
    ) -> dict[str, bool]:
        haystacks = {
            "title match": title.lower(),
            "path match": path.lower(),
            "summary match": summary.lower(),
            "symbol match": symbols.lower(),
            "content match": snippet.lower(),
        }
        if not query_terms:
            return {"title match": True, "path match": True, "summary match": False, "symbol match": False, "content match": False}
        matches: dict[str, bool] = {}
        for reason, haystack in haystacks.items():
            matches[reason] = any(term in haystack for term in query_terms)
        return matches

    def _lexical_score(self, fts_rank: float, field_matches: dict[str, bool]) -> float:
        field_score = 0.0
        field_weights = {
            "title match": 0.35,
            "path match": 0.25,
            "symbol match": 0.2,
            "summary match": 0.1,
            "content match": 0.1,
        }
        for reason, weight in field_weights.items():
            if field_matches.get(reason):
                field_score += weight
        bm25_bonus = normalize_fts5_bm25_score(fts_rank)
        return min(1.0, field_score + (bm25_bonus * 0.25))

    def _match_summary(
        self,
        *,
        query_text: str,
        citation_id: str,
        project_scope: str,
        field_matches: dict[str, bool],
        trust: float,
        trust_state: str,
        freshness: str,
        can_inject_training_card: bool,
        metadata_only: bool,
    ) -> str:
        cues: list[str] = []
        if metadata_only:
            cues.append("metadata-only search")
        else:
            matched_fields = [
                label.removesuffix(" match")
                for label, matched in field_matches.items()
                if matched and label in {"title match", "path match", "symbol match", "summary match", "content match"}
            ]
            if matched_fields:
                cues.append(f"matched {', '.join(matched_fields[:3])}")
            elif query_text.strip():
                cues.append("matched indexed content")
        if project_scope.strip():
            cues.append(f"project scope {project_scope}")
        if citation_id.strip():
            cues.append(f"citation {citation_id}")
        if freshness == "fresh":
            cues.append("fresh")
        elif freshness == "stale":
            cues.append("stale")
        else:
            cues.append("freshness unknown")
        if trust >= 0.7:
            cues.append("high trust")
        elif trust >= 0.35:
            cues.append("moderate trust")
        else:
            cues.append("low trust")
        if can_inject_training_card:
            cues.append("training card ready")
        else:
            normalized_trust_state = str(trust_state or "").strip().lower()
            if normalized_trust_state in {"blocked", "rejected"}:
                cues.append(f"training card blocked ({normalized_trust_state})")
            else:
                cues.append("training card blocked (low trust)")
        return "; ".join(cues)

    def _normalize_query(self, query: str) -> str:
        """Normalize query for FTS5 search."""
        terms = self._query_terms(query)
        if not terms:
            return '""'

        # Use OR for multiple terms, prefix match with *
        fts_terms = [f'"{term}"*' for term in terms if term.strip()]
        return " OR ".join(fts_terms) if fts_terms else '""'

    def _infer_file_type(self, path: str) -> str:
        """Infer file type from path extension."""
        suffix = Path(path).suffix.lower()
        type_map = {
            ".py": "python",
            ".js": "javascript",
            ".ts": "typescript",
            ".tsx": "typescript",
            ".jsx": "javascript",
            ".md": "markdown",
            ".txt": "text",
            ".json": "json",
            ".yaml": "yaml",
            ".yml": "yaml",
            ".pdf": "pdf",
            ".epub": "epub",
            ".eml": "email",
            ".html": "html",
            ".css": "css",
            ".go": "go",
            ".rs": "rust",
            ".java": "java",
            ".c": "c",
            ".cpp": "cpp",
            ".h": "header",
        }
        return type_map.get(suffix, "unknown")

    def delete_document(self, resource_id: str) -> bool:
        """Remove a document from the index.

        Args:
            resource_id: The resource ID to remove

        Returns:
            True if document was found and removed
        """
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute("DELETE FROM resource_search WHERE resource_id = ?", (resource_id,))
            conn.execute("DELETE FROM resource_search_cjk WHERE resource_id = ?", (resource_id,))
            conn.execute("DELETE FROM search_metadata WHERE resource_id = ?", (resource_id,))
            conn.commit()
            return conn.total_changes > 0
        finally:
            conn.close()

    def clear(self) -> None:
        """Clear all indexed documents."""
        conn = self._connect()
        try:
            conn.execute("DELETE FROM resource_search")
            conn.execute("DELETE FROM resource_search_cjk")
            conn.execute("DELETE FROM search_metadata")
            conn.commit()
        finally:
            conn.close()

    def document_count(self) -> int:
        """Get the number of indexed documents."""
        conn = self._connect()
        try:
            row = conn.execute("SELECT COUNT(*) as cnt FROM search_metadata").fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()


# Backward compatibility alias
FullTextSearchIndex = SearchIndex


def _best_match_position(content: str, terms: list[str]) -> int:
    """Return a character offset inside the section that best covers query terms."""
    lines = str(content or "").splitlines()
    if not lines or not terms:
        return -1
    normalized_terms = [term.lower() for term in terms if len(term) >= 2]
    if not normalized_terms:
        return -1

    heading_pattern = re.compile(r"^#{1,6}\s+(.+?)\s*$")
    headings = [
        (index, match.group(1).strip())
        for index, line in enumerate(lines)
        if (match := heading_pattern.match(line.strip()))
    ]
    sections: list[tuple[int, int, str]] = []
    if headings:
        if headings[0][0] > 0:
            sections.append((0, headings[0][0] - 1, ""))
        for pos, (start, title) in enumerate(headings):
            end = headings[pos + 1][0] - 1 if pos + 1 < len(headings) else len(lines) - 1
            sections.append((start, end, title))
    else:
        sections.append((0, len(lines) - 1, ""))

    best_section: tuple[int, int, str] | None = None
    best_section_score = -1
    for section in sections:
        start, end, title = section
        section_text = "\n".join(lines[start : end + 1]).lower()
        covered = sum(1 for term in normalized_terms if term in section_text)
        if covered == 0:
            continue
        heading_match = bool(title) and any(term in title.lower() for term in normalized_terms)
        score = covered * 10 + (20 if heading_match else 0)
        if score > best_section_score:
            best_section_score = score
            best_section = section
    if best_section is None:
        return -1

    start, end, _title = best_section
    best_line = start
    best_line_score = -1
    for index in range(start, end + 1):
        line_lower = lines[index].lower()
        line_score = sum(1 for term in normalized_terms if term in line_lower)
        if line_score > best_line_score:
            best_line = index
            best_line_score = line_score
    if best_line_score <= 0:
        best_line = start
    return sum(len(line) + 1 for line in lines[:best_line])


def _resolve_document_location(anchors: list[dict[str, Any]], line: int) -> dict[str, Any]:
    """Resolve a Markdown line to the nearest page, slide, or heading anchor."""
    resolved: dict[str, Any] = {}
    for kind in ("page", "slide", "heading"):
        best: dict[str, Any] | None = None
        for anchor in anchors:
            if str(anchor.get("kind") or "") != kind:
                continue
            try:
                anchor_line = int(anchor.get("line") or 0)
            except (TypeError, ValueError):
                continue
            if anchor_line <= line:
                best = anchor
            else:
                break
        if best is None:
            continue
        if kind == "page":
            resolved["page"] = best.get("index")
            resolved["anchor_id"] = f"¶page{best.get('index')}@{line}"
        elif kind == "slide":
            resolved["slide"] = best.get("index")
            if best.get("label"):
                resolved["slide_title"] = best.get("label")
            resolved.setdefault("anchor_id", f"¶slide{best.get('index')}@{line}")
        else:
            resolved["heading"] = best.get("label") or ""
            resolved.setdefault("anchor_id", f"¶h{best.get('index')}@{line}")
        resolved["line_start"] = line
    return resolved


def compact_anchors(chunks: list[ResourceChunk]) -> list[dict[str, Any]]:
    anchors: list[dict[str, Any]] = []
    for chunk in chunks:
        metadata = chunk.metadata if isinstance(chunk.metadata, dict) else {}
        if not metadata:
            continue
        compact = {
            key: metadata[key]
            for key in (
                "anchor_id",
                "page",
                "slide",
                "slide_title",
                "heading",
                "markdown_path",
                "line_start",
                "line_end",
            )
            if metadata.get(key) not in {None, ""}
        }
        if compact:
            anchors.append(compact)
    return anchors


def search_file_type(resource: ApiResourceRecord) -> str:
    if resource.canonical_markdown_path:
        return "md"
    suffix = source_extension(resource.sandbox_path or resource.source)
    return suffix.lstrip(".") if suffix else resource.kind


def search_trust_state(resource: ApiResourceRecord) -> str:
    if resource.index_status == "failed" or any(flag in BLOCKING_QUALITY_FLAGS for flag in resource.quality_flags):
        return "blocked"
    if resource.trust_score >= 0.7:
        return "trusted"
    if resource.trust_score >= 0.35:
        return "review"
    return "unverified"


def search_preview_metadata(resource: ApiResourceRecord) -> tuple[str, str, str]:
    if resource.canonical_markdown_path:
        return "rich", "markdown", ".md"
    suffix = source_extension(resource.source)
    preview_kind = "text"
    preview_tier = "rich"
    if suffix in {".csv", ".tsv", ".xlsx", ".xls", ".xlsm", ".ods"}:
        preview_kind = "table"
    elif suffix in {".pdf", ".docx", ".docm", ".pptx", ".pptm", ".epub", ".eml", ".odt", ".odp", ".rtf"}:
        preview_kind = "document"
        preview_tier = "converted"
    elif suffix in {".zip", ".tar", ".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".txz", ".7z", ".rar"}:
        preview_kind = "archive"
        preview_tier = "converted"
    elif suffix == ".ipynb":
        preview_kind = "notebook"
    elif suffix in {".html", ".htm", ".xml"}:
        preview_kind = "markup"
    elif resource.kind == "image":
        preview_kind = "image"
        preview_tier = "metadata"
    elif resource.kind in {"markdown", "code"}:
        preview_kind = resource.kind
    elif resource.kind == "url":
        preview_kind = "document"
        preview_tier = "converted"
    return preview_tier, preview_kind, suffix


def index_search_resource(
    *,
    search_index: SearchIndex,
    version_store: ResourceVersionStore,
    workspace_id: str,
    resource: ApiResourceRecord,
    combined_text: str,
    chunks: list[ResourceChunk],
    document_anchors: list[dict[str, Any]] | None = None,
    canonical_body: str | None = None,
) -> None:
    """Write or update one resource inside the unified SQLite FTS5 search index."""
    preview_tier, preview_kind, suffix = search_preview_metadata(resource)
    if canonical_body is None and document_anchors is None:
        previous, metadata = search_index.indexed_document(resource.id)
        length = metadata.get("content_length")
        if (
            metadata.get("canonical_text") is True
            and metadata.get("version_id") == resource.version_id
            and metadata.get("content_hash") == resource.content_hash
            and isinstance(length, int)
            and 0 < length <= len(previous)
        ):
            canonical_body = previous[:length]
            previous_anchors = metadata.get("document_anchors")
            if isinstance(previous_anchors, list):
                document_anchors = previous_anchors
    content = (
        canonical_body
        or combined_text.strip()
        or "\n\n".join(chunk.text for chunk in chunks if chunk.text).strip()
        or resource.summary
        or resource.name
    )
    search_path = str(resource.canonical_markdown_path or resource.sandbox_path or resource.source or "")
    current_version = version_store.current_version(workspace_id, resource.id)
    version_id = current_version.get("version_id") if current_version else ""
    search_index.index_document(
        path=search_path,
        title=resource.name,
        content=content,
        resource_id=resource.id,
        metadata={
            "workspace_id": workspace_id,
            "project_id": "",
            "project_scope": workspace_id,
            "trust_score": resource.trust_score,
            "trust_state": search_trust_state(resource),
            "file_type": search_file_type(resource),
            "source_type": resource.source_type,
            "index_state": resource.index_status,
            "summary": resource.summary,
            "source": resource.canonical_source or resource.source,
            "sandbox_path": resource.sandbox_path or "",
            "kind": resource.kind,
            "symbols": [],
            "updated_at": resource.fetched_at or datetime.now(timezone.utc).isoformat(),
            "freshness": resource.freshness,
            "resource_freshness": resource.freshness,
            "resource_preview_tier": preview_tier,
            "resource_preview_kind": preview_kind,
            "resource_source_extension": suffix,
            "version_id": version_id,
            "content_hash": resource.content_hash or "",
            "content_length": len(content),
            "canonical_text": bool(canonical_body),
            "canonical_anchors": compact_anchors(chunks),
            "document_anchors": list(document_anchors or []),
            "location": {
                "path": search_path,
                "resource_id": resource.id,
                "markdown_path": resource.canonical_markdown_path or "",
                "version_id": version_id,
                "content_hash": resource.content_hash or "",
            },
        },
    )


def enrich_search_locations(search_index: SearchIndex, response: SearchResponse, query: str) -> None:
    """Resolve matched page/slide/heading anchors for search hits."""
    terms = [term.lower() for term in re.split(r"\W+", str(query or "")) if len(term) >= 2][:8]
    if not terms:
        return
    for hit in response.results:
        metadata = search_index.document_metadata(hit.resource_id)
        doc_anchors = metadata.get("document_anchors")
        anchors = (
            doc_anchors
            if isinstance(doc_anchors, list) and doc_anchors
            else metadata.get("canonical_anchors")
        )
        if not isinstance(anchors, list) or not anchors:
            continue
        content = search_index.document_content(hit.resource_id)
        content_length = metadata.get("content_length")
        if isinstance(content_length, int) and content_length > 0:
            content = content[:content_length]
        position = _best_match_position(content, terms)
        if position < 0:
            continue
        line = content.count("\n", 0, position) + 1
        resolved = _resolve_document_location([item for item in anchors if isinstance(item, dict)], line)
        if resolved:
            location = dict(hit.location or {})
            location.update(resolved)
            hit.location = location


def enrich_search_filing(all_resources: list[ApiResourceRecord], response: SearchResponse) -> None:
    """Carry collection_path and collection_root filing over onto each hit."""
    by_id = {str(record.id): record for record in all_resources}
    for hit in response.results:
        record = by_id.get(str(hit.resource_id))
        if record is None:
            continue
        hit.collection_path = str(getattr(record, "collection_path", "") or "") or None
        hit.collection_root = str(getattr(record, "collection_root", "") or "") or None


def mark_stale_search_versions(
    workspace_id: str,
    version_store: ResourceVersionStore,
    response: SearchResponse,
) -> None:
    """Flag indexed hits whose indexed version no longer matches current head."""
    for hit in response.results:
        indexed_version = str(hit.version_id or "").strip()
        if not indexed_version:
            continue
        hit_workspace = str(hit.workspace_id or hit.project_scope or workspace_id).strip() or workspace_id
        try:
            current = version_store.current_version(hit_workspace, hit.resource_id) or {}
        except Exception as exc:
            logger.debug("Failed to fetch current version for %s: %s", hit.resource_id, exc)
            current = {}
        current_version = str(current.get("version_id") or "").strip()
        if current_version and current_version != indexed_version:
            hit.stale = True
            hit.current_version_id = current_version
            hit.current_content_hash = str(current.get("content_hash") or "") or None


def read_indexed_fragment_text(
    search_index: SearchIndex,
    resource: ApiResourceRecord,
    fragment: dict[str, Any],
) -> str:
    """Return the version-verified indexed span for a fragment citation."""
    location = fragment.get("location")
    if not isinstance(location, dict) or not resource.version_id or not resource.content_hash:
        return ""
    start, end = location.get("line_start"), location.get("line_end")
    if not isinstance(start, int) or start < 1:
        return ""
    if end is not None and (not isinstance(end, int) or end < start):
        return ""
    metadata = search_index.document_metadata(resource.id)
    if metadata.get("version_id") != resource.version_id or metadata.get("content_hash") != resource.content_hash:
        return ""
    if fragment.get("version_id") != resource.version_id or fragment.get("content_hash") != resource.content_hash:
        return ""
    content = search_index.document_content(resource.id)
    content_length = metadata.get("content_length")
    if isinstance(content_length, int) and content_length > 0:
        content = content[:content_length]
    lines = content.splitlines()
    if end is None:
        raw_anchors = metadata.get("canonical_anchors")
        enclosing_ends = [
            anchor["line_end"]
            for anchor in raw_anchors
            if isinstance(anchor, dict)
            and isinstance(anchor.get("line_start"), int)
            and isinstance(anchor.get("line_end"), int)
            and anchor["line_start"] <= start <= anchor["line_end"]
        ] if isinstance(raw_anchors, list) else []
        end = min(min(enclosing_ends, default=start), start + 11, len(lines))
    return "\n".join(lines[start - 1 : end]).strip()[:1600]


def indexed_source_text(
    search_index: SearchIndex,
    version_store: ResourceVersionStore,
    workspace_id: str,
    resource: ApiResourceRecord,
    *,
    read_canonical_fn: Callable[[], str | None] | None = None,
) -> tuple[str, list[dict[str, Any]]]:
    """Read version-verified indexed Markdown body and document anchors."""
    if resource.index_status != "indexed" or not resource.version_id or not resource.content_hash:
        return "", []
    version = version_store.current_version(workspace_id, resource.id) or {}
    if version.get("version_id") != resource.version_id or version.get("content_hash") != resource.content_hash:
        return "", []
    content, metadata = search_index.indexed_document(resource.id)
    if metadata.get("version_id") != resource.version_id or metadata.get("content_hash") != resource.content_hash:
        return "", []
    length = metadata.get("content_length")
    if not isinstance(length, int) or length <= 0 or length > len(content):
        return "", []
    raw_anchors = metadata.get("document_anchors")
    anchors = [anchor for anchor in raw_anchors if isinstance(anchor, dict)] if isinstance(raw_anchors, list) else []
    if metadata.get("canonical_text") is not True:
        canonical = read_canonical_fn() if read_canonical_fn and resource.canonical_markdown_path else None
        if not canonical or not content[:length].startswith(canonical.strip()):
            return "", []
        return canonical.strip(), anchors
    return content[:length], anchors


def read_canonical_text_from_disk_or_index(
    search_index: SearchIndex,
    markdown_path: Path | None,
    resource_id: str,
) -> str | None:
    if markdown_path is not None:
        try:
            return strip_front_matter(markdown_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError) as exc:
            logger.debug("Canonical Markdown read fallback to search index for %s: %s", resource_id, exc)
    content = search_index.document_content(resource_id)
    return content or None
