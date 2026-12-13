"""Semantic memory read surface: FTS5 search, collection info and the service facade."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from ....platform.db import (
    build_bilingual_fts5_queries,
    extract_bilingual_query_terms,
    normalize_fts5_bm25_score,
)
from .models import MemoryDocument, SearchHit, SemanticCollectionInfo
from .semantic_store import SemanticMemoryStore


class SemanticMemory(SemanticMemoryStore):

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
