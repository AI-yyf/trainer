"""Metadata-only fallback search when FTS cannot serve a query."""
from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from typing import Any, cast

from .search_contract import SearchIndexState
from .search_models import SearchFilters, SearchResponse, SearchResult, citation_id_for, utc_now

logger = logging.getLogger(__name__)



class SearchFiltersMixin(SearchIndexState):
    """Metadata filter search and stored JSON metadata parsing."""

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
