"""Learning slice persistence: personal memory items and FTS5 sync."""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any

from ....core.models import (
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemoryStatus,
    utc_now_iso,
)
from ....platform.db import cjk_index_terms
from ...workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID

PERSONAL_MEMORY_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS personal_memory_items (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'global',
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL,
        evidence_summary TEXT NOT NULL DEFAULT '',
        provenance TEXT NOT NULL DEFAULT 'explicit_user',
        confidence REAL NOT NULL DEFAULT 1.0,
        status TEXT NOT NULL DEFAULT 'active',
        superseded_by_id TEXT,
        source_workspace_id TEXT NOT NULL DEFAULT '',
        source_session_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(owner_id) REFERENCES local_owners(owner_id) ON DELETE CASCADE
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_personal_memory_owner_status_kind
    ON personal_memory_items(owner_id, status, kind, updated_at DESC);
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_personal_memory_owner_scope
    ON personal_memory_items(owner_id, scope, status);
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_personal_memory_scope
    ON personal_memory_items(scope);
    """,
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS personal_memory_fts
    USING fts5(
        memory_id UNINDEXED,
        owner_id UNINDEXED,
        title,
        content,
        evidence_summary,
        tokenize='porter unicode61'
    );
    """,
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS personal_memory_fts_cjk
    USING fts5(
        memory_id UNINDEXED,
        owner_id UNINDEXED,
        cjk_text,
        tokenize='unicode61'
    );
    """,
)


def _row_to_personal_memory_item(row: sqlite3.Row) -> PersonalMemoryItem:
    return PersonalMemoryItem(
        id=str(row["id"]),
        ownerId=str(row["owner_id"]),
        kind=row["kind"],
        scope=str(row["scope"] or "global"),
        title=str(row["title"] or ""),
        content=str(row["content"] or ""),
        evidenceSummary=str(row["evidence_summary"] or ""),
        provenance=row["provenance"],
        confidence=float(row["confidence"] if row["confidence"] is not None else 1.0),
        status=row["status"],
        supersededById=row["superseded_by_id"],
        sourceWorkspaceId=str(row["source_workspace_id"] or ""),
        sourceSessionId=str(row["source_session_id"] or ""),
        createdAt=str(row["created_at"] or utc_now_iso()),
        updatedAt=str(row["updated_at"] or utc_now_iso()),
    )


class LearningPersonalMemoryRepository:
    """Personal memory items with bilingual FTS5 indexing."""
    if TYPE_CHECKING:
        _connect: Any
        _ensure_owner_for_personal_write: Any

    @staticmethod
    def _sync_personal_memory_fts(
        connection: sqlite3.Connection,
        item: PersonalMemoryItem,
    ) -> None:
        connection.execute(
            "DELETE FROM personal_memory_fts WHERE memory_id = ?",
            (item.id,),
        )
        connection.execute(
            "DELETE FROM personal_memory_fts_cjk WHERE memory_id = ?",
            (item.id,),
        )
        if item.status != "active":
            return
        connection.execute(
            """
            INSERT INTO personal_memory_fts (
                memory_id, owner_id, title, content, evidence_summary
            ) VALUES (?, ?, ?, ?, ?)
            """,
            (
                item.id,
                item.owner_id,
                item.title,
                item.content,
                item.evidence_summary,
            ),
        )
        cjk_blob = cjk_index_terms(
            "\n".join(part for part in (item.title, item.content, item.evidence_summary) if part)
        )
        if cjk_blob:
            connection.execute(
                """
                INSERT INTO personal_memory_fts_cjk (memory_id, owner_id, cjk_text)
                VALUES (?, ?, ?)
                """,
                (item.id, item.owner_id, cjk_blob),
            )

    def _upsert_personal_memory_item_tx(
        self,
        connection: sqlite3.Connection,
        item: PersonalMemoryItem,
        *,
        insert_only: bool = False,
    ) -> bool:
        self._ensure_owner_for_personal_write(connection, item.owner_id)
        if insert_only:
            cursor = connection.execute(
                """
                INSERT OR IGNORE INTO personal_memory_items (
                    id, owner_id, kind, scope, title, content, evidence_summary,
                    provenance, confidence, status, superseded_by_id,
                    source_workspace_id, source_session_id, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item.id,
                    item.owner_id,
                    item.kind,
                    item.scope,
                    item.title,
                    item.content,
                    item.evidence_summary,
                    item.provenance,
                    item.confidence,
                    item.status,
                    item.superseded_by_id,
                    item.source_workspace_id,
                    item.source_session_id,
                    item.created_at,
                    item.updated_at,
                ),
            )
            inserted = bool(cursor.rowcount and cursor.rowcount > 0)
            if inserted:
                self._sync_personal_memory_fts(connection, item)
            return inserted

        connection.execute(
            """
            INSERT INTO personal_memory_items (
                id, owner_id, kind, scope, title, content, evidence_summary,
                provenance, confidence, status, superseded_by_id,
                source_workspace_id, source_session_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                owner_id = excluded.owner_id,
                kind = excluded.kind,
                scope = excluded.scope,
                title = excluded.title,
                content = excluded.content,
                evidence_summary = excluded.evidence_summary,
                provenance = excluded.provenance,
                confidence = excluded.confidence,
                status = excluded.status,
                superseded_by_id = excluded.superseded_by_id,
                source_workspace_id = excluded.source_workspace_id,
                source_session_id = excluded.source_session_id,
                updated_at = excluded.updated_at
            """,
            (
                item.id,
                item.owner_id,
                item.kind,
                item.scope,
                item.title,
                item.content,
                item.evidence_summary,
                item.provenance,
                item.confidence,
                item.status,
                item.superseded_by_id,
                item.source_workspace_id,
                item.source_session_id,
                item.created_at,
                item.updated_at,
            ),
        )
        self._sync_personal_memory_fts(connection, item)
        return True

    def save_personal_memory_item(
        self,
        item: PersonalMemoryItem,
    ) -> PersonalMemoryItem:
        with self._connect() as connection:
            self._upsert_personal_memory_item_tx(connection, item, insert_only=False)
        return item

    def get_personal_memory_item(
        self,
        memory_id: str,
        *,
        owner_id: str | None = None,
    ) -> PersonalMemoryItem | None:
        with self._connect() as connection:
            if owner_id:
                row = connection.execute(
                    """
                    SELECT * FROM personal_memory_items
                    WHERE id = ? AND owner_id = ?
                    LIMIT 1
                    """,
                    (memory_id, owner_id),
                ).fetchone()
            else:
                row = connection.execute(
                    "SELECT * FROM personal_memory_items WHERE id = ? LIMIT 1",
                    (memory_id,),
                ).fetchone()
        return _row_to_personal_memory_item(row) if row is not None else None

    @staticmethod
    def _personal_memory_filter_clauses(
        *,
        alias: str = "",
        owner_id: str,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
    ) -> tuple[list[str], list[Any], bool]:
        prefix = f"{alias}." if alias else ""
        clauses = [f"{prefix}owner_id = ?"]
        params: list[Any] = [owner_id]
        if kind is not None:
            clauses.append(f"{prefix}kind = ?")
            params.append(kind)
        if kinds is not None:
            clean_kinds = [str(k) for k in kinds if k]
            if not clean_kinds:
                return clauses, params, True
            placeholders = ",".join("?" for _ in clean_kinds)
            clauses.append(f"{prefix}kind IN ({placeholders})")
            params.extend(clean_kinds)
        if scope is not None:
            clauses.append(f"{prefix}scope = ?")
            params.append(scope)
        if allowed_scopes is not None:
            clean_scopes = [str(s).strip() for s in allowed_scopes if str(s).strip()]
            if not clean_scopes:
                return clauses, params, True
            placeholders = ",".join("?" for _ in clean_scopes)
            clauses.append(f"{prefix}scope IN ({placeholders})")
            params.extend(clean_scopes)
        if allowed_project_scopes is not None:
            clean_proj = [str(s).strip() for s in allowed_project_scopes if str(s).strip()]
            if clean_proj:
                placeholders = ",".join("?" for _ in clean_proj)
                clauses.append(
                    f"({prefix}scope NOT LIKE 'project:%' OR {prefix}scope IN ({placeholders}))"
                )
                params.extend(clean_proj)
            else:
                clauses.append(f"{prefix}scope NOT LIKE 'project:%'")
        if not include_inactive and status is not None:
            clauses.append(f"{prefix}status = ?")
            params.append(status)
        return clauses, params, False

    def list_personal_memory_items(
        self,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
        *,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
        limit: int = 200,
    ) -> list[PersonalMemoryItem]:
        clauses, params, impossible = self._personal_memory_filter_clauses(
            owner_id=owner_id,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status=status,
            include_inactive=include_inactive,
        )
        if impossible:
            return []
        params.append(max(1, min(int(limit), 1000)))
        sql = (
            "SELECT * FROM personal_memory_items "
            f"WHERE {' AND '.join(clauses)} "
            "ORDER BY updated_at DESC, rowid DESC LIMIT ?"
        )
        with self._connect() as connection:
            rows = connection.execute(sql, params).fetchall()
        return [_row_to_personal_memory_item(row) for row in rows]

    def count_personal_memory_stats(
        self,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
    ) -> dict[str, int]:
        with self._connect() as connection:
            active_row = connection.execute(
                """
                SELECT COUNT(*) AS cnt FROM personal_memory_items
                WHERE owner_id = ? AND status = 'active'
                """,
                (owner_id,),
            ).fetchone()
            session_row = connection.execute(
                "SELECT COUNT(DISTINCT session_id) AS cnt FROM sessions"
            ).fetchone()
            workspace_row = connection.execute(
                "SELECT COUNT(*) AS cnt FROM project_contexts"
            ).fetchone()
            legacy_ws_row = connection.execute(
                "SELECT COUNT(DISTINCT workspace_id) AS cnt FROM structured_memory"
            ).fetchone()
        workspace_count = max(
            int(workspace_row["cnt"] if workspace_row else 0),
            int(legacy_ws_row["cnt"] if legacy_ws_row else 0),
        )
        return {
            "active_memory_count": int(active_row["cnt"] if active_row else 0),
            "session_count": int(session_row["cnt"] if session_row else 0),
            "workspace_count": workspace_count,
        }
