"""Search records, filters, responses and the query/CJK token vocabulary."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

_CJK_CHAR_CLASS = (
    r"\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0002fa1f"
    r"\u3040-\u30ff\uff66-\uff9f\u1100-\u11ff\u3130-\u318f\uac00-\ud7af"
)

_CJK_SEQUENCE_PATTERN = re.compile(rf"[{_CJK_CHAR_CLASS}]+")

_QUERY_TOKEN_PATTERN = re.compile(rf"[A-Za-z0-9_./:-]+|[{_CJK_CHAR_CLASS}]+")

def utc_now() -> datetime:
    return datetime.now(timezone.utc)

def citation_id_for(resource_id: str, version_id: str | None) -> str:
    """Citation identity anchored to a content version when one exists.

    Legacy rows without a recorded version keep the historical resource-only
    citation so old clients continue to resolve them.
    """
    normalized_resource = str(resource_id or "").strip()
    normalized_version = str(version_id or "").strip()
    if normalized_version:
        return f"citation:{normalized_resource}:{normalized_version}"
    return f"citation:{normalized_resource}"

@dataclass(slots=True)
class SearchResult:
    """A single search result with ranking scores."""

    resource_id: str
    path: str
    title: str
    snippet: str
    source: str
    source_type: str
    summary: str
    trust_score: float
    trust_state: str
    freshness: str
    file_type: str
    project_scope: str
    kind: str
    index_state: str
    citation_id: str
    can_inject_training_card: bool
    updated_at: datetime
    workspace_id: str = ""
    project_id: str = ""
    preview_tier: str = ""
    preview_kind: str = ""
    source_extension: str = ""
    rank_score: float = 0.0
    rank_reasons: list[str] = field(default_factory=list)
    matched_fields: list[str] = field(default_factory=list)
    match_summary: str = ""
    # Structured provenance is optional for legacy indexed rows.
    version_id: str | None = None
    content_hash: str | None = None
    location: dict[str, Any] = field(default_factory=dict)
    # True when the indexed row was written from an older version than the
    # resource's current head. The hit stays citable, but the UI must say so.
    stale: bool = False
    current_version_id: str | None = None
    current_content_hash: str | None = None
    # How the learner filed the resource, carried over from its record by the
    # service: the tree groups a hit by this, never by where the bytes live.
    collection_path: str | None = None
    collection_root: str | None = None

@dataclass(slots=True)
class SearchFilters:
    """Filters for search queries."""

    project_scope: str | None = None
    workspace_id: str | None = None
    project_id: str | None = None
    trust_state: str | None = None
    file_type: str | None = None
    source_type: str | None = None
    kind: str | None = None
    index_state: str | None = None

@dataclass(slots=True)
class SearchResponse:
    """Response from a search query."""

    results: list[SearchResult]
    query: str
    total: int
    filters: SearchFilters
    ranking_strategy: str = "lexical_first"
