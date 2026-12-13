"""Legacy index ingestion and per-document FTS indexing."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from ....platform.db import open_sqlite_connection
from .search_contract import SearchIndexState
from .search_models import utc_now


class SearchDocumentsMixin(SearchIndexState):
    """Legacy index ingestion and document indexing."""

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
