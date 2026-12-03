from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from ..core.models import utc_now_iso
from ..db.sqlite import (
    build_bilingual_fts5_queries,
    cjk_index_terms,
    extract_bilingual_query_terms,
    normalize_fts5_bm25_score,
    open_sqlite_connection,
)
from .models import MemoryDocument, SearchHit, SemanticCollectionInfo


def _safe_collection_filename(collection_name: str) -> str:
    cleaned = "".join(ch if ch.isalnum() or ch in {"-", "_"} else "_" for ch in collection_name.strip())
    return cleaned or "trainer_memory"


class SemanticMemory:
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

    def search(
        self,
        text: str,
        limit: int = 5,
        metadata_filter: dict[str, Any] | None = None,
        *,
        top_k: int | None = None,
    ) -> list[SearchHit]:
        effective_limit = top_k if top_k is not None else limit
        return self.search_hits(
            text,
            top_k=effective_limit,
            metadata_filter=metadata_filter,
        )

    def search_hits(
        self,
        text: str,
        *,
        top_k: int = 5,
        metadata_filter: dict[str, Any] | None = None,
    ) -> list[SearchHit]:
        limit = max(1, int(top_k))
        expected_meta = metadata_filter or {}
        cleaned = (text or "").strip()
        conn, should_close = self._connect()
        try:
            if not cleaned:
                cursor = conn.execute(
                    """
                    SELECT record_id, text, metadata_json
                    FROM semantic_documents
                    WHERE collection_name = ?
                    ORDER BY updated_at DESC
                    """,
                    (self.collection,),
                )
                hits: list[SearchHit] = []
                for row in cursor:
                    metadata = json.loads(str(row["metadata_json"] or "{}"))
                    if not _match_metadata(metadata, expected_meta):
                        continue
                    hits.append(
                        SearchHit(
                            document=MemoryDocument(
                                id=str(row["record_id"]),
                                text=str(row["text"]),
                                metadata=metadata,
                            ),
                            score=0.0,
                        )
                    )
                    if len(hits) >= limit:
                        break
                return hits

            latin_match, cjk_match = build_bilingual_fts5_queries(cleaned, require_all=False)
            latin_terms, cjk_terms = extract_bilingual_query_terms(cleaned)
            candidate_ranks: dict[str, float] = {}
            candidate_strengths: dict[str, float] = {}
            matched_docs: dict[str, tuple[str, dict[str, Any]]] = {}
            candidate_cap = max(limit * 10, 60)

            if latin_match:
                try:
                    cursor = conn.execute(
                        """
                        SELECT d.record_id, d.text, d.metadata_json, bm25(semantic_fts) AS rank
                        FROM semantic_fts
                        JOIN semantic_documents AS d
                          ON d.collection_name = semantic_fts.collection_name
                         AND d.record_id = semantic_fts.record_id
                        WHERE semantic_fts MATCH ? AND semantic_fts.collection_name = ?
                        ORDER BY rank ASC
                        """,
                        (latin_match, self.collection),
                    )
                    collected = 0
                    for row in cursor:
                        metadata = json.loads(str(row["metadata_json"] or "{}"))
                        if not _match_metadata(metadata, expected_meta):
                            continue
                        rid = str(row["record_id"])
                        raw_rank = float(row["rank"] or 0.0)
                        strength = max(0.0, -raw_rank)
                        score = normalize_fts5_bm25_score(raw_rank)
                        candidate_ranks[rid] = max(candidate_ranks.get(rid, 0.0), score)
                        candidate_strengths[rid] = max(candidate_strengths.get(rid, 0.0), strength)
                        matched_docs[rid] = (str(row["text"]), metadata)
                        collected += 1
                        if collected >= candidate_cap:
                            break
                except sqlite3.OperationalError:
                    pass

            if cjk_match:
                try:
                    cursor = conn.execute(
                        """
                        SELECT d.record_id, d.text, d.metadata_json, bm25(semantic_fts_cjk) AS rank
                        FROM semantic_fts_cjk
                        JOIN semantic_documents AS d
                          ON d.collection_name = semantic_fts_cjk.collection_name
                         AND d.record_id = semantic_fts_cjk.record_id
                        WHERE semantic_fts_cjk MATCH ? AND semantic_fts_cjk.collection_name = ?
                        ORDER BY rank ASC
                        """,
                        (cjk_match, self.collection),
                    )
                    collected = 0
                    for row in cursor:
                        metadata = json.loads(str(row["metadata_json"] or "{}"))
                        if not _match_metadata(metadata, expected_meta):
                            continue
                        rid = str(row["record_id"])
                        raw_rank = float(row["rank"] or 0.0)
                        strength = max(0.0, -raw_rank)
                        score = normalize_fts5_bm25_score(raw_rank)
                        candidate_ranks[rid] = max(candidate_ranks.get(rid, 0.0), score)
                        candidate_strengths[rid] = max(candidate_strengths.get(rid, 0.0), strength)
                        matched_docs[rid] = (str(row["text"]), metadata)
                        collected += 1
                        if collected >= candidate_cap:
                            break
                except sqlite3.OperationalError:
                    pass

            fallback_docs: list[tuple[str, str, dict[str, Any]]] = []
            if not matched_docs:
                lowered_query_scan = cleaned.lower()
                cursor = conn.execute(
                    """
                    SELECT record_id, text, metadata_json
                    FROM semantic_documents
                    WHERE collection_name = ?
                    ORDER BY updated_at DESC
                    """,
                    (self.collection,),
                )
                for row in cursor:
                    metadata = json.loads(str(row["metadata_json"] or "{}"))
                    if not _match_metadata(metadata, expected_meta):
                        continue
                    doc_text = str(row["text"])
                    if lowered_query_scan not in doc_text.lower():
                        continue
                    fallback_docs.append((str(row["record_id"]), doc_text, metadata))
                    if len(fallback_docs) >= candidate_cap:
                        break
        finally:
            if should_close:
                conn.close()

        all_terms = [*latin_terms, *cjk_terms]
        scored_hits: list[tuple[float, float, SearchHit]] = []
        if matched_docs:
            for rid, (doc_text, metadata) in matched_docs.items():
                haystack = doc_text.lower()
                coverage = (
                    sum(1 for term in all_terms if term in haystack) / len(all_terms)
                    if all_terms
                    else 0.5
                )
                raw_score = coverage * 0.65 + candidate_ranks[rid] * 0.35
                scored_hits.append(
                    (
                        raw_score,
                        candidate_strengths.get(rid, 0.0),
                        SearchHit(
                            document=MemoryDocument(id=rid, text=doc_text, metadata=metadata),
                            score=round(raw_score, 8),
                        ),
                    )
                )
        else:
            for rid, doc_text, metadata in fallback_docs:
                scored_hits.append(
                    (
                        0.5,
                        0.0,
                        SearchHit(
                            document=MemoryDocument(id=rid, text=doc_text, metadata=metadata),
                            score=0.5,
                        ),
                    )
                )
        scored_hits.sort(key=lambda item: (item[0], item[1]), reverse=True)
        return [entry[2] for entry in scored_hits[:limit]]

    def info(self) -> SemanticCollectionInfo:
        conn, should_close = self._connect()
        try:
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM semantic_documents WHERE collection_name = ?",
                (self.collection,),
            ).fetchone()
            count = int(row["cnt"] if row is not None else 0)
        finally:
            if should_close:
                conn.close()
        return SemanticCollectionInfo(
            backend="sqlite-fts5",
            collection_name=self.collection,
            document_count=count,
            path=None if self._db_target == ":memory:" else self._db_target,
        )

    def close(self) -> None:
        conn = self._memory_connection
        self._memory_connection = None
        if conn is not None:
            conn.close()

    def __del__(self) -> None:  # pragma: no cover - best-effort cleanup
        try:
            self.close()
        except (OSError, sqlite3.Error, RuntimeError, AttributeError):
            pass


def _match_metadata(actual: dict[str, Any], expected: dict[str, Any]) -> bool:
    return all(actual.get(key) == value for key, value in expected.items())


class SemanticMemoryService(SemanticMemory):
    def __init__(
        self,
        storage_path: Path | str | None = None,
        *,
        collection_name: str = "trainer_memory",
    ) -> None:
        super().__init__(
            storage_path=storage_path,
            collection_name=collection_name,
        )

    def search(
        self,
        text: str,
        limit: int = 5,
        metadata_filter: dict[str, Any] | None = None,
        *,
        top_k: int | None = None,
    ) -> list[SearchHit]:
        return self.search_hits(text, top_k=top_k if top_k is not None else limit, metadata_filter=metadata_filter)
