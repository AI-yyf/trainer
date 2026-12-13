"""Index lifecycle and schema: connection, DDL initialization, legacy ingest and document indexing."""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any, Callable

from ....platform.db import open_sqlite_connection
from .search_contract import SearchIndexState


class SearchSchemaMixin(SearchIndexState):
    """Connection management, schema initialization and document indexing."""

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
