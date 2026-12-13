"""FTS5 query execution: term extraction, metadata filter clauses and ranked row retrieval."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, cast

from .search_contract import SearchIndexState
from .search_models import SearchFilters, SearchResponse, SearchResult, citation_id_for, utc_now

logger = logging.getLogger(__name__)



class SearchFtsMixin(SearchIndexState):
    """Full-text query execution over the FTS5 index."""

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
