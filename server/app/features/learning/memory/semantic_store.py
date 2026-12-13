"""SQLite FTS5 storage half of the semantic memory index: connection, schema and writes."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from ....core.models import utc_now_iso
from ....platform.db import cjk_index_terms, open_sqlite_connection
from .models import MemoryDocument


def _safe_collection_filename(collection_name: str) -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in {"-", "_"} else "_" for ch in collection_name.strip())
    return cleaned or "trainer_memory"


class SemanticMemoryStore:

    """SQLite FTS5 semantic/text index replacing runtime Qdrant & hashing vectors."""

    def __init__(
        self,
        storage_path: Path | str | None = None,
        *,
        collection_name: str = "trainer_memory",
        database_path: Path | str | None = None,
    ) -> None:
        self.collection = collection_name.strip() or "trainer_memory"
        self.storage_path: Path | None = (
            Path(storage_path) if storage_path is not None and str(storage_path) != ":memory:" else None
        )
        self._db_target = self._resolve_db_target(storage_path=storage_path, database_path=database_path)
        self._memory_connection: sqlite3.Connection | None = None
        if self._db_target == ":memory:":
            self._memory_connection = open_sqlite_connection(":memory:")
        self._initialize()

    def _resolve_db_target(
        self,
        *,
        storage_path: Path | str | None,
        database_path: Path | str | None,
    ) -> str:
        if database_path is not None:
            return str(database_path)
        if storage_path is None or str(storage_path) == ":memory:":
            return ":memory:"
        candidate = Path(storage_path)
        if candidate.suffix.lower() in {".sqlite", ".sqlite3", ".db"}:
            return str(candidate)
        return str(candidate / f"{_safe_collection_filename(self.collection)}.sqlite3")

    def _connect(self) -> tuple[sqlite3.Connection, bool]:
        if self._db_target == ":memory:":
            if self._memory_connection is None:
                self._memory_connection = open_sqlite_connection(":memory:")
            return self._memory_connection, False
        return open_sqlite_connection(self._db_target), True

    def _initialize(self) -> None:
        conn, should_close = self._connect()
        try:
            with conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS semantic_documents (
                        collection_name TEXT NOT NULL,
                        record_id TEXT NOT NULL,
                        text TEXT NOT NULL,
                        metadata_json TEXT NOT NULL DEFAULT '{}',
                        updated_at TEXT NOT NULL,
                        PRIMARY KEY (collection_name, record_id)
                    )
                    """
                )
                conn.execute(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS semantic_fts
                    USING fts5(
                        collection_name UNINDEXED,
                        record_id UNINDEXED,
                        text,
                        tokenize='porter unicode61'
                    )
                    """
                )
                conn.execute(
                    """
                    CREATE VIRTUAL TABLE IF NOT EXISTS semantic_fts_cjk
                    USING fts5(
                        collection_name UNINDEXED,
                        record_id UNINDEXED,
                        cjk_text,
                        tokenize='unicode61'
                    )
                    """
                )
        finally:
            if should_close:
                conn.close()

    def _upsert_tx(self, conn: sqlite3.Connection, document: MemoryDocument) -> None:
        metadata_json = json.dumps(document.metadata or {}, ensure_ascii=False)
        conn.execute(
            """
            INSERT INTO semantic_documents (
                collection_name, record_id, text, metadata_json, updated_at
            ) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(collection_name, record_id) DO UPDATE SET
                text = excluded.text,
                metadata_json = excluded.metadata_json,
                updated_at = excluded.updated_at
            """,
            (self.collection, document.id, document.text, metadata_json, utc_now_iso()),
        )
        conn.execute(
            "DELETE FROM semantic_fts WHERE collection_name = ? AND record_id = ?",
            (self.collection, document.id),
        )
        conn.execute(
            "DELETE FROM semantic_fts_cjk WHERE collection_name = ? AND record_id = ?",
            (self.collection, document.id),
        )
        conn.execute(
            """
            INSERT INTO semantic_fts (collection_name, record_id, text)
            VALUES (?, ?, ?)
            """,
            (self.collection, document.id, document.text),
        )
        cjk_blob = cjk_index_terms(document.text)
        if cjk_blob:
            conn.execute(
                """
                INSERT INTO semantic_fts_cjk (collection_name, record_id, cjk_text)
                VALUES (?, ?, ?)
                """,
                (self.collection, document.id, cjk_blob),
            )

    def upsert_text(self, record_id: str, text: str, payload: dict[str, Any]) -> None:
        self.upsert_documents([MemoryDocument(id=record_id, text=text, metadata=dict(payload))])

    def delete_text(self, record_id: str) -> bool:
        conn, should_close = self._connect()
        try:
            with conn:
                cursor = conn.execute(
                    "DELETE FROM semantic_documents WHERE collection_name = ? AND record_id = ?",
                    (self.collection, record_id),
                )
                conn.execute(
                    "DELETE FROM semantic_fts WHERE collection_name = ? AND record_id = ?",
                    (self.collection, record_id),
                )
                conn.execute(
                    "DELETE FROM semantic_fts_cjk WHERE collection_name = ? AND record_id = ?",
                    (self.collection, record_id),
                )
            return bool(cursor.rowcount and cursor.rowcount > 0)
        finally:
            if should_close:
                conn.close()

    def upsert_documents(self, documents: Sequence[MemoryDocument]) -> None:
        if not documents:
            return
        conn, should_close = self._connect()
        try:
            with conn:
                for doc in documents:
                    self._upsert_tx(conn, doc)
        finally:
            if should_close:
                conn.close()
