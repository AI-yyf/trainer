"""External background references: normalization, governance audit and merge ranking."""
from __future__ import annotations

from collections.abc import Mapping
from hashlib import sha1
from typing import Any

from .governance_policy import BLOCKING_QUALITY_FLAGS
from .governance_quality import (
    _float_or_default,
    _timestamp_sort_value,
    append_unique,
    evidence_summary,
    truncate_text,
)
from .governance_reuse import (
    commercial_reuse_eligibility_reason_codes,
    commercial_reuse_governance_status,
    is_external_reference_source,
    source_governance_payload,
)
from .web_research import normalize_reference_key, reference_fingerprint


def merge_external_references(
    *,
    requested_fragments: list[dict[str, object]] | None = None,
    curated_fragments: list[dict[str, object]] | None = None,
    research_findings: list[dict[str, object]] | None = None,
    focus_area: str | None = None,
    limit: int = 6,
) -> list[dict[str, Any]]:
    normalized_focus = (focus_area or "").strip().lower()
    candidates: list[dict[str, Any]] = []
    for origin, items in (
        ("requested_resource", requested_fragments or []),
        ("curated_resource", curated_fragments or []),
        ("background_research", research_findings or []),
    ):
        for item in items:
            normalized = _normalize_external_reference(item, origin=origin)
            if normalized is not None:
                candidates.append(normalized)
    ranked = sorted(candidates, key=lambda item: _external_reference_rank_key(item, normalized_focus))
    deduped: list[dict[str, Any]] = []
    seen_sigs: set[str] = set()
    seen_keys: set[str] = set()
    for item in ranked:
        dup_key = normalize_reference_key(str(item.get("duplicate_key", "") or ""))
        if dup_key and dup_key in seen_keys:
            continue
        sig = _external_reference_content_signature(item)
        if sig and sig in seen_sigs:
            continue
        if dup_key:
            seen_keys.add(dup_key)
        if sig:
            seen_sigs.add(sig)
        deduped.append(item)
        if len(deduped) >= limit:
            break
    return deduped

def _normalize_external_reference(item: object, *, origin: str) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    snippet = truncate_text(str(item.get("snippet", "") or "").strip(), max_chars=180)
    if not snippet:
        return None
    source = str(item.get("source", "") or "").strip()
    title = str(
        item.get("title") or item.get("focus_area") or item.get("summary") or item.get("resource_id") or "External reference"
    ).strip()
    source_type = str(item.get("source_type", "") or "").strip() or _external_reference_source_type(source, origin=origin)
    freshness = str(item.get("freshness", "") or "").strip() or (
        "fresh" if origin != "background_research" else "recent"
    )
    raw_flags = [str(flag).strip() for flag in item.get("quality_flags", []) if str(flag).strip()]
    src_gov, reuse_status, reuse_reasons, gov_flags = _external_reference_governance_audit(
        item, source=source, source_type=source_type
    )
    return {
        "id": str(item.get("id", "") or item.get("resource_id", "") or source or snippet[:32]).strip(),
        "resource_id": str(item.get("resource_id", "") or item.get("id", "")).strip(),
        "title": title,
        "snippet": snippet,
        "summary": truncate_text(str(item.get("summary", "") or snippet), max_chars=96),
        "evidence_summary": truncate_text(
            str(item.get("evidence_summary", "") or evidence_summary(snippet, title=title)),
            max_chars=160,
        ),
        "source": source,
        "source_type": source_type,
        "kind": str(item.get("kind", "research_finding" if origin == "background_research" else "reference")).strip(),
        "trust_score": float(item.get("trust_score", 0.0) or 0.0),
        "freshness": freshness,
        "fetched_at": item.get("fetched_at") or item.get("created_at"),
        "created_at": item.get("created_at") or item.get("fetched_at"),
        "duplicate_key": str(item.get("duplicate_key", "") or "").strip(),
        "quality_flags": append_unique(raw_flags, [origin, *gov_flags]),
        "focus_area": str(item.get("focus_area", "") or title or "external reference").strip(),
        "why_it_matters": str(
            item.get("why_it_matters")
            or item.get("fit_reason")
            or item.get("training_value")
            or f"Grounds follow-up coaching with {title}."
        ).strip(),
        "reference_origin": origin,
        "source_governance": src_gov,
        "commercial_reuse_status": reuse_status,
        "commercial_reuse_reason_codes": reuse_reasons,
    }

def _external_reference_governance_audit(
    item: Mapping[str, object],
    *,
    source: str,
    source_type: str,
) -> tuple[dict[str, Any] | None, str, list[str], list[str]]:
    source_governance = source_governance_payload(item.get("source_governance"))
    is_external = is_external_reference_source(source, source_type)
    if source_governance is None:
        if not is_external:
            return None, "", [], []
        return (
            None,
            "review_required",
            ["source_governance_missing"],
            ["commercial_reuse_review_required", "commercial_reuse_not_auto_promoted", "source_governance_missing"],
        )
    status = commercial_reuse_governance_status(source_governance)
    raw_reasons = source_governance.get("commercial_reuse_reason_codes", [])
    reason_codes = [str(code).strip() for code in (raw_reasons if isinstance(raw_reasons, list) else []) if str(code).strip()]
    if status is None:
        status = "review_required"
        reason_codes.append("source_governance_status_invalid")
    elif is_external and status == "eligible":
        eligibility_reasons = commercial_reuse_eligibility_reason_codes(source_governance)
        if eligibility_reasons:
            status = "review_required"
            reason_codes.extend(eligibility_reasons)
    reason_codes = append_unique([], reason_codes)
    if not is_external:
        return source_governance, status, reason_codes, []
    status_flag = f"commercial_reuse_{status}"
    reason_flags = [f"source_governance_reason:{code}" for code in reason_codes[:4]]
    extra = (
        [status_flag, "commercial_reuse_eligible", "controlled_source", *reason_flags]
        if status == "eligible"
        else [status_flag, "commercial_reuse_not_auto_promoted", *reason_flags]
    )
    return source_governance, status, reason_codes, extra

def _external_reference_source_type(source: str, *, origin: str) -> str:
    if source.startswith(("http://", "https://")):
        return "external:web"
    if source.startswith("teaching-asset://"):
        return "memory:teaching-asset"
    if source.startswith("workspace-understanding://"):
        return "workspace:understanding"
    return "research:background" if origin == "background_research" else "local:reference"

def _external_reference_content_signature(item: dict[str, object]) -> str:
    source = str(item.get("source", "") or "").strip().lower()
    fp = reference_fingerprint(str(item.get("snippet", "") or ""))
    if not fp:
        fp = reference_fingerprint(str(item.get("summary", "") or ""), str(item.get("why_it_matters", "") or ""))
    seed = f"{source}::{fp}" if source else fp
    return sha1(seed.encode("utf-8")).hexdigest()[:20] if seed else "empty"

def _external_reference_rank_key(item: dict[str, object], normalized_focus: str) -> tuple[object, ...]:
    origin_rank = {"requested_resource": 0, "curated_resource": 1, "background_research": 2}.get(
        str(item.get("reference_origin", "") or "").strip(), 3
    )
    freshness_rank = {"fresh": 0, "recent": 0, "stable": 1, "stale": 2, "old": 2}.get(
        str(item.get("freshness", "") or "").strip().lower(), 1
    )
    raw_flags = item.get("quality_flags", [])
    qflags = {str(flag).strip() for flag in (raw_flags if isinstance(raw_flags, list) else []) if str(flag).strip()}
    blocking_penalty = 1 if qflags.intersection(BLOCKING_QUALITY_FLAGS) else 0
    return (
        origin_rank,
        0 if _external_reference_matches_focus(item, normalized_focus) else 1,
        blocking_penalty,
        -_float_or_default(item.get("trust_score") or 0.0),
        freshness_rank,
        -_timestamp_sort_value(item.get("fetched_at") or item.get("created_at")),
        str(item.get("title", "") or "").lower(),
    )

def _external_reference_matches_focus(item: dict[str, object], normalized_focus: str) -> bool:
    if not normalized_focus:
        return True
    haystack = " ".join(
        str(item.get(k, "") or "") for k in ("title", "summary", "snippet", "focus_area", "why_it_matters")
    ).lower()
    return normalized_focus in haystack
