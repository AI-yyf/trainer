"""Learning slice persistence: ranked personal memory search."""

from __future__ import annotations

import sqlite3
from collections.abc import Sequence
from typing import TYPE_CHECKING, Any, Literal

from ....core.models import PersonalMemoryKind, PersonalMemorySearchHit
from ....platform.db import (
    build_bilingual_fts5_queries,
    extract_bilingual_query_terms,
    normalize_fts5_bm25_score,
)
from ...workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID
from .personal_memory import _row_to_personal_memory_item

_PROVENANCE_WEIGHT: dict[str, float] = {
    "explicit_user": 0.25,
    "verified_outcome": 0.18,
    "model_inferred": 0.05,
}


class LearningPersonalMemorySearchRepository:
    """Ranked personal memory search across scopes and kinds."""
    if TYPE_CHECKING:
        _connect: Any
        _personal_memory_filter_clauses: Any
        list_personal_memory_items: Any

    def search_personal_memory_items(
        self,
        query: str,
        *,
        owner_id: str = DEFAULT_LOCAL_OWNER_ID,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        workspace_id: str = "",
        limit: int = 12,
    ) -> list[PersonalMemorySearchHit]:
        normalized_limit = max(1, min(int(limit), 100))
        cleaned_query = (query or "").strip()
        if not cleaned_query:
            items = self.list_personal_memory_items(
                owner_id=owner_id,
                kind=kind,
                kinds=kinds,
                scope=scope,
                allowed_scopes=allowed_scopes,
                allowed_project_scopes=allowed_project_scopes,
                status="active",
                limit=normalized_limit,
            )
            return [
                PersonalMemorySearchHit(item=item, score=item.confidence, matchedVia="filter")
                for item in items
            ]

        filter_clauses, filter_params, impossible = self._personal_memory_filter_clauses(
            alias="m",
            owner_id=owner_id,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status="active",
        )
        if impossible:
            return []

        latin_match, cjk_match = build_bilingual_fts5_queries(cleaned_query, require_all=False)
        latin_terms, cjk_terms = extract_bilingual_query_terms(cleaned_query)
        fts_candidates: dict[str, dict[str, Any]] = {}
        matched_rows_by_id: dict[str, sqlite3.Row] = {}
        candidate_cap = max(normalized_limit * 5, 60)

        with self._connect() as connection:
            if latin_match:
                try:
                    rows = connection.execute(
                        f"""
                        SELECT m.*, bm25(personal_memory_fts) AS rank
                        FROM personal_memory_fts
                        JOIN personal_memory_items AS m
                          ON m.id = personal_memory_fts.memory_id
                         AND m.owner_id = personal_memory_fts.owner_id
                        WHERE personal_memory_fts MATCH ?
                          AND {' AND '.join(filter_clauses)}
                        ORDER BY rank ASC
                        LIMIT ?
                        """,
                        [latin_match, *filter_params, candidate_cap],
                    ).fetchall()
                    for row in rows:
                        mid = str(row["id"])
                        matched_rows_by_id[mid] = row
                        raw_rank = float(row["rank"] or 0.0)
                        strength = max(0.0, -raw_rank)
                        norm_score = normalize_fts5_bm25_score(raw_rank)
                        entry = fts_candidates.setdefault(
                            mid, {"rank": 0.0, "strength": 0.0, "via": set()}
                        )
                        if norm_score > entry["rank"]:
                            entry["rank"] = norm_score
                        if strength > entry["strength"]:
                            entry["strength"] = strength
                        entry["via"].add("fts_latin")
                except sqlite3.OperationalError:
                    pass

            if cjk_match:
                try:
                    rows = connection.execute(
                        f"""
                        SELECT m.*, bm25(personal_memory_fts_cjk) AS rank
                        FROM personal_memory_fts_cjk
                        JOIN personal_memory_items AS m
                          ON m.id = personal_memory_fts_cjk.memory_id
                         AND m.owner_id = personal_memory_fts_cjk.owner_id
                        WHERE personal_memory_fts_cjk MATCH ?
                          AND {' AND '.join(filter_clauses)}
                        ORDER BY rank ASC
                        LIMIT ?
                        """,
                        [cjk_match, *filter_params, candidate_cap],
                    ).fetchall()
                    for row in rows:
                        mid = str(row["id"])
                        matched_rows_by_id[mid] = row
                        raw_rank = float(row["rank"] or 0.0)
                        strength = max(0.0, -raw_rank)
                        norm_score = normalize_fts5_bm25_score(raw_rank)
                        entry = fts_candidates.setdefault(
                            mid, {"rank": 0.0, "strength": 0.0, "via": set()}
                        )
                        if norm_score > entry["rank"]:
                            entry["rank"] = norm_score
                        if strength > entry["strength"]:
                            entry["strength"] = strength
                        entry["via"].add("fts_cjk")
                except sqlite3.OperationalError:
                    pass

            if matched_rows_by_id:
                candidate_rows = list(matched_rows_by_id.values())
            else:
                # Filter by owner/status/kind/scope in SQL and stream substring matches
                # before truncating so unrelated rows never crowd out eligible matches.
                lowered_query_scan = cleaned_query.lower()
                cursor = connection.execute(
                    f"""
                    SELECT m.*
                    FROM personal_memory_items AS m
                    WHERE {' AND '.join(filter_clauses)}
                    ORDER BY m.updated_at DESC, m.rowid DESC
                    """,
                    filter_params,
                )
                candidate_rows = []
                for row in cursor:
                    hay = f"{row['title']} {row['content']} {row['evidence_summary']}".lower()
                    if lowered_query_scan not in hay:
                        continue
                    candidate_rows.append(row)
                    if len(candidate_rows) >= candidate_cap:
                        break

        all_query_terms = [*latin_terms, *cjk_terms]
        lowered_query = cleaned_query.lower()
        scored_hits: list[tuple[float, float, str, PersonalMemorySearchHit]] = []
        for row in candidate_rows:
            item = _row_to_personal_memory_item(row)
            haystack = f"{item.title} {item.content} {item.evidence_summary}".lower()
            cand_meta = fts_candidates.get(item.id)
            matched_via: Literal["fts_latin", "fts_cjk", "both", "filter"]
            raw_strength = 0.0
            if cand_meta is None:
                if lowered_query not in haystack:
                    continue
                coverage = 1.0
                bm25_score = 0.5
                matched_via = "filter"
            else:
                if all_query_terms:
                    matched_terms = sum(1 for term in all_query_terms if term in haystack)
                    coverage = matched_terms / len(all_query_terms)
                else:
                    coverage = 0.5
                bm25_score = float(cand_meta["rank"])
                raw_strength = float(cand_meta["strength"])
                # Drop noisy single-term OR hits on longer natural-language queries
                # unless either term coverage or BM25 signal clears the floor.
                if len(all_query_terms) >= 3 and coverage < 0.25 and raw_strength < 0.8:
                    continue
                via_set: set[str] = cand_meta["via"]
                if "fts_latin" in via_set and "fts_cjk" in via_set:
                    matched_via = "both"
                elif "fts_cjk" in via_set:
                    matched_via = "fts_cjk"
                else:
                    matched_via = "fts_latin"

            scope_bonus = 0.2
            if workspace_id and item.scope == f"project:{workspace_id}":
                scope_bonus = 0.35
            elif item.scope.startswith("domain:"):
                scope_bonus = 0.15
            elif item.scope.startswith("project:"):
                scope_bonus = 0.05

            score = (
                coverage * 0.65
                + bm25_score * 0.35
                + scope_bonus
                + _PROVENANCE_WEIGHT.get(item.provenance, 0.05)
                + (0.15 * item.confidence)
            )
            hit = PersonalMemorySearchHit(
                item=item,
                score=round(score, 8),
                matchedVia=matched_via,
            )
            scored_hits.append((score, raw_strength, item.updated_at, hit))
        scored_hits.sort(key=lambda entry: (entry[0], entry[1], entry[2]), reverse=True)
        return [entry[3] for entry in scored_hits[:normalized_limit]]
