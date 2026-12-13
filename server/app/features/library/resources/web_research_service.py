"""Workspace-scoped background reference store and the live web research service."""
from __future__ import annotations

import json
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from ....network_fetch import ControlledFetchError
from ....platform.db import managed_sqlite_connection
from ....platform.http_safe import redact_sensitive_text
from .web_research_client import SearchResultEnricher, WebSearchClient
from .web_research_refs import (
    BackgroundReference,
    _background_reference_key,
    _evidence_summary,
    _tag_value,
    normalize_reference_key,
    reference_fingerprint,
)

logger = logging.getLogger(__name__)


_BACKGROUND_SCHEMA = """\
CREATE TABLE IF NOT EXISTS background_references (
    id               TEXT PRIMARY KEY,
    workspace_id     TEXT NOT NULL,
    focus_area       TEXT NOT NULL,
    reference_key    TEXT NOT NULL,
    source           TEXT NOT NULL,
    content          TEXT NOT NULL,
    evidence_summary TEXT NOT NULL DEFAULT '',
    confidence       REAL NOT NULL,
    tags_json        TEXT NOT NULL,
    created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_background_refs_workspace
    ON background_references(workspace_id, confidence DESC, created_at DESC);
"""

class WebResearchService:
    """Live web research and workspace-scoped background reference store."""

    def __init__(
        self,
        database_path: Path | None = None,
        web_search: WebSearchClient | None = None,
        *,
        network_enabled: bool = False,
    ) -> None:
        self.database_path = Path(database_path) if database_path is not None else None
        self._web_search = web_search or WebSearchClient(network_enabled=network_enabled)
        self._search_enricher = SearchResultEnricher(self._web_search)
        self._refs_by_workspace: dict[str, list[BackgroundReference]] = {}
        if self.database_path is not None:
            self.database_path.parent.mkdir(parents=True, exist_ok=True)
            with managed_sqlite_connection(self.database_path) as conn:
                conn.executescript(_BACKGROUND_SCHEMA)

    @property
    def network_enabled(self) -> bool:
        return self._web_search.network_enabled

    def _workspace_refs(self, workspace_id: str) -> list[BackgroundReference]:
        key = workspace_id.strip() or "default"
        if key in self._refs_by_workspace:
            return self._refs_by_workspace[key]
        refs: list[BackgroundReference] = []
        if self.database_path is not None:
            with managed_sqlite_connection(self.database_path) as conn:
                rows = conn.execute(
                    """
                    SELECT id, workspace_id, focus_area, source, content,
                           evidence_summary, confidence, tags_json, created_at
                    FROM background_references
                    WHERE workspace_id = ?
                    ORDER BY created_at ASC
                    """,
                    (key,),
                ).fetchall()
            for row in rows:
                refs.append(
                    BackgroundReference(
                        id=str(row["id"]),
                        workspace_id=str(row["workspace_id"]),
                        focus_area=str(row["focus_area"]),
                        source=str(row["source"]),
                        content=str(row["content"]),
                        evidence_summary=str(row["evidence_summary"] or ""),
                        confidence=float(row["confidence"]),
                        tags=list(json.loads(str(row["tags_json"] or "[]"))),
                        created_at=datetime.fromisoformat(str(row["created_at"])),
                    )
                )
        self._refs_by_workspace[key] = refs
        return refs

    def _persist_ref(self, ref: BackgroundReference, reference_key: str) -> None:
        if self.database_path is None:
            return
        with managed_sqlite_connection(self.database_path) as conn:
            conn.execute(
                """
                INSERT INTO background_references (
                    id, workspace_id, focus_area, reference_key, source,
                    content, evidence_summary, confidence, tags_json, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    evidence_summary = excluded.evidence_summary,
                    confidence = excluded.confidence,
                    tags_json = excluded.tags_json
                """,
                (
                    ref.id,
                    ref.workspace_id,
                    ref.focus_area,
                    reference_key,
                    ref.source,
                    ref.content,
                    ref.evidence_summary,
                    ref.confidence,
                    json.dumps(ref.tags),
                    ref.created_at.isoformat(),
                ),
            )

    def record_background_reference(
        self,
        *,
        workspace_id: str,
        focus_area: str,
        source: str,
        content: str,
        trust_score: float,
        tags: list[str] | None = None,
        duplicate_key: str | None = None,
        evidence_summary: str | None = None,
        created_at: datetime | None = None,
        source_type: str | None = None,
        freshness: str | None = None,
        fetched_at: str | None = None,
        why_it_matters: str | None = None,
    ) -> BackgroundReference:
        ws_key = workspace_id.strip() or "default"
        cleaned_focus = focus_area.strip() or "Current training focus"
        normalized_content = " ".join(content.strip().split())
        normalized_source = source.strip().lower()
        normalized_summary = " ".join(
            str(
                evidence_summary
                or _evidence_summary(content, source=source, title=cleaned_focus)
                or ""
            )
            .strip()
            .split()
        )
        reference_key = _background_reference_key(
            normalized_source,
            normalized_content,
            duplicate_key=duplicate_key,
        )
        refs = self._workspace_refs(ws_key)
        for existing in refs:
            if existing.focus_area.strip().lower() != cleaned_focus.lower():
                continue
            existing_key = _tag_value(existing.tags, prefix="reference_key:") or _background_reference_key(
                existing.source, existing.content
            )
            if normalize_reference_key(existing_key) == reference_key:
                if normalized_summary and not existing.evidence_summary:
                    existing.evidence_summary = normalized_summary
                    self._persist_ref(existing, reference_key)
                return existing

        metadata_tags = [str(tag).strip() for tag in (tags or ["background", "grounding"]) if str(tag).strip()]
        metadata_tags.append(f"reference_key:{reference_key}")
        if source_type:
            metadata_tags.append(f"source_type:{source_type}")
        if freshness:
            metadata_tags.append(f"freshness:{freshness}")
        if fetched_at:
            metadata_tags.append(f"fetched_at:{fetched_at}")
        if why_it_matters:
            metadata_tags.append(f"why:{why_it_matters[:120]}")

        ref = BackgroundReference(
            id=f"find_{uuid4().hex[:8]}",
            workspace_id=ws_key,
            focus_area=cleaned_focus,
            content=normalized_content,
            source=source,
            confidence=trust_score,
            tags=list(dict.fromkeys(metadata_tags)),
            evidence_summary=normalized_summary,
            created_at=created_at or datetime.now(UTC),
        )
        refs.append(ref)
        self._persist_ref(ref, reference_key)
        return ref

    def recent_background_references(
        self,
        *,
        workspace_id: str,
        focus_area: str | None = None,
        tags: list[str] | None = None,
        min_confidence: float = 0.0,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        refs = self._workspace_refs(workspace_id)
        normalized_focus = (focus_area or "").strip().lower()
        required_tags = {str(tag).strip().lower() for tag in (tags or []) if str(tag).strip()}
        candidates: list[dict[str, Any]] = []
        for ref in refs:
            if normalized_focus and normalized_focus not in ref.focus_area.strip().lower():
                continue
            if ref.confidence < min_confidence:
                continue
            ref_tags = {str(tag).strip().lower() for tag in ref.tags if str(tag).strip()}
            if required_tags and not required_tags.intersection(ref_tags):
                continue
            dup_key = _tag_value(ref.tags, prefix="reference_key:") or _background_reference_key(
                ref.source, ref.content
            )
            candidates.append(
                {
                    "id": ref.id,
                    "focus_area": ref.focus_area,
                    "thread_angle": "grounding",
                    "snippet": ref.content,
                    "evidence_summary": ref.evidence_summary
                    or _evidence_summary(ref.content, source=ref.source, title=ref.focus_area),
                    "duplicate_key": normalize_reference_key(dup_key),
                    "source": ref.source,
                    "trust_score": round(float(ref.confidence), 2),
                    "tags": list(ref.tags),
                    "created_at": ref.created_at.isoformat(),
                    "source_type": _tag_value(ref.tags, prefix="source_type:"),
                    "freshness": _tag_value(ref.tags, prefix="freshness:"),
                    "fetched_at": _tag_value(ref.tags, prefix="fetched_at:"),
                    "why_it_matters": _tag_value(ref.tags, prefix="why:")
                    or f"Background reference collected for {ref.focus_area}.",
                }
            )

        ranked = sorted(
            candidates,
            key=lambda item: (float(item["trust_score"]), str(item["created_at"])),
            reverse=True,
        )
        deduped: list[dict[str, Any]] = []
        seen_signatures: set[str] = set()
        for item in ranked:
            signature = normalize_reference_key(
                str(item.get("duplicate_key", "")).strip()
                or f"{str(item.get('source', '')).strip().lower()}::{reference_fingerprint(str(item.get('snippet', '') or ''), str(item.get('why_it_matters', '') or ''))}"
            )
            if signature in seen_signatures:
                continue
            seen_signatures.add(signature)
            deduped.append(item)
            if len(deduped) >= limit:
                break
        return deduped

    def search_web(
        self,
        query: str,
        *,
        workspace_id: str = "default",
        focus_area: str = "Web Search",
        limit: int = 3,
    ) -> dict[str, Any]:
        """Perform a controlled web search and record verified page findings."""
        if not self._web_search.network_enabled:
            return {
                "error": "Trainer network source acquisition is disabled.",
                "reason_code": "network_disabled",
                "query": query,
                "results": [],
            }
        try:
            results = self._search_enricher.enrich(query, limit=limit)
        except ControlledFetchError as exc:
            return {
                "error": redact_sensitive_text(exc.detail),
                "reason_code": exc.code,
                "query": query,
                "results": [],
            }
        except Exception as exc:
            safe_exc = redact_sensitive_text(str(exc))
            logger.warning("Research web search failed for query %r: %s", query, safe_exc)
            return {"error": safe_exc, "query": query, "results": []}

        if not results:
            return {"query": query, "results": [], "message": "No results found."}

        fetched_results = [
            result
            for result in results
            if str(result.get("content_snippet", "")).strip()
            and str(result.get("fetched_at", "")).strip()
        ]
        if not fetched_results:
            reason_code = next(
                (
                    str(result.get("reason_code", "")).strip()
                    for result in results
                    if str(result.get("reason_code", "")).strip()
                ),
                "fetch_failed",
            )
            return {
                "error": "No search result page could be fetched and verified.",
                "reason_code": reason_code,
                "query": query,
                "results": [],
            }

        recorded_findings: list[dict[str, Any]] = []
        for result in fetched_results:
            ref = self.record_background_reference(
                workspace_id=workspace_id,
                focus_area=focus_area,
                source=result["url"],
                content=f"{result['title']}\n{result.get('content_snippet', '')}",
                trust_score=0.7,
                tags=["web_search", f"source:{result['source']}"],
                source_type="web_search",
                freshness=str(result["freshness"]),
                fetched_at=str(result["fetched_at"]),
                why_it_matters=result["title"],
            )
            recorded_findings.append(
                {
                    "id": ref.id,
                    "title": result["title"],
                    "source": result["source"],
                    "url": result["url"],
                    "snippet": result.get("content_snippet", "")[:200],
                    "evidence_excerpt": result.get("content_snippet", "")[:1200],
                    "fetched_at": result["fetched_at"],
                    "freshness": result["freshness"],
                    "trust_score": 0.7,
                }
            )

        return {
            "query": query,
            "results_count": len(recorded_findings),
            "results": recorded_findings,
        }
