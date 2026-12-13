"""Ranked FTS5 row retrieval for a prepared query."""
from __future__ import annotations

import sqlite3
from typing import Any

from .search_contract import SearchIndexState
from .search_models import SearchFilters


class SearchRowsMixin(SearchIndexState):
    """Ranked FTS5 row retrieval."""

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
