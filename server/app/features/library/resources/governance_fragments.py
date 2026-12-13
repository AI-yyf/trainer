"""Fragment materialization, deduplication, ranking and focus filtering."""
from __future__ import annotations

from hashlib import sha1
from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from .governance_policy import BLOCKING_QUALITY_FLAGS
from .governance_quality import (
    _float_or_default,
    append_unique,
    evidence_summary,
    source_type_for,
    truncate_text,
)
from .versioning import provenance_payload


def canonical_resource_for_duplicate_key(
    resources: list[ApiResourceRecord],
    dup_key: str,
    *,
    exclude_id: str,
) -> ApiResourceRecord | None:
    return next((item for item in resources if item.id != exclude_id and item.duplicate_key == dup_key), None)

def canonical_resource_for_content_hash(
    resources: list[ApiResourceRecord],
    content_hash: str,
    *,
    exclude_id: str,
) -> ApiResourceRecord | None:
    wanted = str(content_hash or "").strip()
    if not wanted or wanted == "no-content":
        return None
    for item in resources:
        if item.id == exclude_id or item.index_status != "indexed":
            continue
        if str(item.content_hash or "").strip() == wanted or str(item.indexed_source_hash or "").strip() == wanted:
            return item
    return None

def conflicting_resource_for_source(
    resources: list[ApiResourceRecord],
    *,
    kind: str,
    canonical_src: str,
    dup_key: str,
    exclude_id: str,
) -> ApiResourceRecord | None:
    return next(
        (
            item
            for item in resources
            if item.id != exclude_id
            and item.kind == kind
            and item.canonical_source == canonical_src
            and item.duplicate_key
            and item.duplicate_key != dup_key
        ),
        None,
    )

def dedupe_resources(resources: list[ApiResourceRecord]) -> list[ApiResourceRecord]:
    deduped: list[ApiResourceRecord] = []
    seen_ids: set[str] = set()
    seen_keys: set[str] = set()
    for resource in resources:
        if resource.id in seen_ids:
            continue
        seen_ids.add(resource.id)
        key = resource.duplicate_key.strip()
        if key and key in seen_keys:
            continue
        if key:
            seen_keys.add(key)
        deduped.append(resource)
    return deduped

def resource_rank_key(resource: ApiResourceRecord) -> tuple[object, ...]:
    return (
        "duplicate" in resource.quality_flags,
        "source_conflict" in resource.quality_flags,
        "blocked_source" in resource.quality_flags,
        "fetch_failed" in resource.quality_flags,
        "network_disabled" in resource.quality_flags,
        "placeholder" in resource.quality_flags,
        "no_content" in resource.quality_flags,
        -(resource.trust_score or 0.0),
        resource.freshness != "fresh",
        resource.fetched_at or "",
    )

def resource_is_curatable(resource: ApiResourceRecord) -> bool:
    if any(flag in BLOCKING_QUALITY_FLAGS for flag in resource.quality_flags):
        return False
    return bool(resource.knowledge_fragments and resource.trust_score >= 0.35)

def fragment_signature(fragment: dict[str, object]) -> str:
    snippet = str(fragment.get("snippet", "") or "").strip().lower()
    kind = str(fragment.get("kind", "") or "").strip().lower()
    digest = sha1(snippet.encode("utf-8")).hexdigest()[:16] if snippet else "empty"
    return f"{kind}::{digest}"

def materialize_fragment(
    resource: ApiResourceRecord,
    fragment: dict[str, object],
) -> dict[str, Any] | None:
    snippet = truncate_text(str(fragment.get("snippet", "") or "").strip(), max_chars=180)
    if not snippet:
        return None
    raw_quality_flags = fragment.get("quality_flags", [])
    frag_flags = raw_quality_flags if isinstance(raw_quality_flags, list) else []
    flags = append_unique([str(i) for i in resource.quality_flags], [i for i in frag_flags if isinstance(i, str)])
    if any(flag in BLOCKING_QUALITY_FLAGS for flag in flags):
        return None
    source = str(fragment.get("source", resource.canonical_source or resource.source))
    location = fragment.get("location")
    if not isinstance(location, dict):
        location = {
            "path": source,
            "chunk_id": str(fragment.get("id", "") or "").strip() or None,
            "line_start": fragment.get("line_start"),
            "line_end": fragment.get("line_end"),
        }
    normalized_prov = provenance_payload(
        resource_id=str(fragment.get("resource_id", "") or resource.id),
        version_id=str(fragment.get("version_id", "") or "").strip() or None,
        content_hash=str(fragment.get("content_hash", "") or "").strip() or resource.content_hash,
        location=location,
        fallback_path=source,
    )
    return {
        "id": str(fragment.get("id", "") or resource.id),
        "resource_id": normalized_prov["resource_id"],
        "title": str(fragment.get("title", "") or resource.name.strip() or resource.id),
        "snippet": snippet,
        "summary": truncate_text(str(fragment.get("summary", "") or snippet), max_chars=96),
        "evidence_summary": truncate_text(
            str(fragment.get("evidence_summary", "") or evidence_summary(snippet, title=resource.name)),
            max_chars=160,
        ),
        "source": source,
        "source_type": str(fragment.get("source_type", resource.source_type or source_type_for(resource.kind, resource.source))),
        "kind": str(fragment.get("kind", resource.kind)),
        "trust_score": _float_or_default(fragment.get("trust_score") or resource.trust_score, default=resource.trust_score),
        "freshness": str(fragment.get("freshness", resource.freshness) or resource.freshness),
        "fetched_at": fragment.get("fetched_at", resource.fetched_at),
        "duplicate_key": str(fragment.get("duplicate_key", resource.duplicate_key)),
        "quality_flags": flags,
        "focus_area": str(fragment.get("focus_area", resource.name.strip() or resource.kind)),
        "line_start": fragment.get("line_start"),
        "line_end": fragment.get("line_end"),
        "location": normalized_prov["location"],
        "why_it_matters": str(fragment.get("why_it_matters") or f"Grounds follow-up coaching with {resource.name}.").strip(),
        "source_governance": resource.source_governance.model_dump(mode="json"),
        **normalized_prov,
    }

def _fragment_matches_focus(
    fragment: dict[str, object],
    resource: ApiResourceRecord,
    normalized_focus: str,
) -> bool:
    haystack = " ".join(
        [
            str(resource.name or ""),
            str(resource.summary or ""),
            str(fragment.get("snippet", "") or ""),
            str(fragment.get("why_it_matters", "") or ""),
        ]
    ).lower()
    return normalized_focus in haystack

def top_knowledge_fragments(
    resources: list[ApiResourceRecord],
    *,
    max_fragments: int = 8,
) -> list[dict[str, Any]]:
    ranked = sorted(dedupe_resources(resources), key=resource_rank_key)
    fragments: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    for resource in ranked:
        if not resource_is_curatable(resource):
            continue
        for fragment in resource.knowledge_fragments:
            if not isinstance(fragment, dict):
                continue
            normalized = materialize_fragment(resource, fragment)
            if normalized is None:
                continue
            sig = fragment_signature(normalized)
            if sig in seen_sigs:
                continue
            seen_sigs.add(sig)
            fragments.append(normalized)
            if len(fragments) >= max_fragments:
                return fragments
    return fragments

def curated_background_references(
    resources: list[ApiResourceRecord],
    *,
    max_fragments: int = 6,
    focus_area: str | None = None,
) -> list[dict[str, Any]]:
    ranked = sorted(dedupe_resources(resources), key=resource_rank_key)
    normalized_focus = (focus_area or "").strip().lower()
    fragments: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    for resource in ranked:
        if not resource_is_curatable(resource):
            continue
        for fragment in resource.knowledge_fragments:
            if not isinstance(fragment, dict):
                continue
            normalized = materialize_fragment(resource, fragment)
            if normalized is None:
                continue
            if normalized_focus and not _fragment_matches_focus(normalized, resource, normalized_focus):
                continue
            sig = fragment_signature(normalized)
            if sig in seen_sigs or not str(normalized.get("snippet", "") or "").strip():
                continue
            seen_sigs.add(sig)
            fragments.append(normalized)
            if len(fragments) >= max_fragments:
                return fragments
    return fragments
