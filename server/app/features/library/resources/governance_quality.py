"""Per-resource quality signals: type, freshness, trust score, evidence and knowledge fragments."""
from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from hashlib import sha1
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from ....core.models import ResourceRecord as ApiResourceRecord
from .governance_policy import BLOCKING_QUALITY_FLAGS
from .governance_sources import local_source_path
from .models import ResourceChunk
from .versioning import provenance_payload


def truncate_text(value: str, *, max_chars: int) -> str:
    text = " ".join(value.split())
    if len(text) <= max_chars:
        return text
    return text[: max_chars - 1].rstrip() + "…"

def append_unique(existing: list[str], extra: list[str]) -> list[str]:
    merged: list[str] = []
    seen: set[str] = set()
    for value in [*existing, *extra]:
        cleaned = str(value or "").strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            merged.append(cleaned)
    return merged

def dedupe_text(values: list[str], *, limit: int) -> list[str]:
    return append_unique(values, [])[:limit]

def source_type_for(kind: str, source: str) -> str:
    if kind == "url":
        parsed = urlparse(source)
        return f"url:{parsed.netloc or source}"
    return f"local:{kind}"

def freshness_for(
    kind: str,
    source: str,
    *,
    fetched_at: str | None = None,
) -> Literal["fresh", "stale", "unknown"]:
    if kind == "url":
        return "fresh" if fetched_at else "unknown"
    local_path = local_source_path(source)
    if local_path is None or not local_path.exists():
        return "unknown"
    modified_at = datetime.fromtimestamp(local_path.stat().st_mtime, tz=UTC)
    return "stale" if datetime.now(UTC) - modified_at > timedelta(days=365) else "fresh"

def canonical_source(source: str) -> str:
    local_path = local_source_path(source)
    if local_path is not None:
        return str(local_path)
    parsed = urlparse(source)
    if parsed.scheme and parsed.scheme != "file":
        return f"{parsed.scheme}://{parsed.netloc}{parsed.path or '/'}"
    return str(Path(source).expanduser())

def duplicate_key(kind: str, source: str, chunks: list[ResourceChunk]) -> str:
    canonical = canonical_source(source)
    text_seed = "\n".join(chunk.text for chunk in chunks[:3] if chunk.text)
    digest = sha1(text_seed.encode("utf-8")).hexdigest()[:16] if text_seed else "no-content"
    return f"{kind}:{canonical}:{digest}"

def quality_flags(
    kind: str,
    warnings: list[str],
    *,
    network_allowed: bool,
    freshness: str,
    extracted_characters: int,
    chunks: list[ResourceChunk],
) -> list[str]:
    flags: list[str] = []
    warning_blob = " ".join(warnings).lower()
    if kind == "url" and not network_allowed:
        flags.append("network_disabled")
    if "fetch failed" in warning_blob:
        flags.append("fetch_failed")
    if "fetch blocked" in warning_blob or "not allowed" in warning_blob:
        flags.append("blocked_source")
    if "placeholder" in warning_blob:
        flags.append("placeholder")
    if "vision capability disabled" in warning_blob:
        flags.append("vision_disabled")
    if freshness == "stale":
        flags.append("stale")
    if not any(chunk.text.strip() for chunk in chunks):
        flags.append("no_content")
    elif extracted_characters < 24:
        flags.append("thin_content")
    return flags

def trust_score(kind: str, flags: list[str]) -> float:
    base = (
        0.84
        if kind in {"markdown", "code", "text", "pdf", "epub", "docx", "pptx", "html"}
        else 0.74
        if kind == "url"
        else 0.55
    )
    penalties = {
        "network_disabled": 0.4,
        "fetch_failed": 0.55,
        "blocked_source": 0.6,
        "placeholder": 0.22,
        "vision_disabled": 0.1,
        "stale": 0.12,
        "thin_content": 0.08,
        "no_content": 0.25,
        "source_conflict": 0.18,
        "duplicate": 0.05,
    }
    for flag, penalty in penalties.items():
        if flag in flags:
            base -= penalty
    return max(0.05, min(round(base, 2), 0.99))

def evidence_summary(content: str, *, title: str = "") -> str:
    raw = content.strip()
    text = " ".join(raw.split())
    if not text:
        return ""
    prefer_two_sentences = False
    normalized = re.sub(r"^[\ufeff\s#>*-]+", "", raw).strip()
    title_hint = " ".join(title.lower().split())
    normalized_hint = " ".join(normalized.lower().split())
    if title_hint and normalized_hint.startswith(title_hint):
        normalized = normalized[len(title.strip()) :].lstrip(" :-—–,.;")
        prefer_two_sentences = True
    elif ":" in normalized:
        head, tail = normalized.split(":", 1)
        if len(head.strip()) < 80 and tail.strip():
            normalized = tail.strip()
            prefer_two_sentences = True
    if "\n" in normalized:
        lines = [line.strip() for line in normalized.splitlines() if line.strip()]
        if len(lines) > 1:
            normalized = " ".join(lines[1:] or lines[:1])
            prefer_two_sentences = True
    if normalized:
        text = normalized
    parts = re.split(r"(?<=[.!?。！？])\s+", text, maxsplit=2)
    sentences = [part.strip() for part in parts if part.strip()]
    if sentences:
        text = " ".join(sentences[:2] if prefer_two_sentences and len(sentences) > 1 else sentences[:1])
    return text[:160]

def why_it_matters(resource: ApiResourceRecord, chunk: ResourceChunk) -> str:
    title = resource.name.strip() or resource.kind
    if resource.kind == "code" and chunk.start_line and chunk.end_line:
        return f"Shows a concrete implementation slice from {title} lines {chunk.start_line}-{chunk.end_line}."
    if resource.kind == "url":
        return f"Provides grounded external context from {title}."
    if resource.kind == "pdf":
        return f"Captures a reusable excerpt from {title}."
    return f"Grounds follow-up coaching with {title}."

def build_knowledge_fragments(
    *,
    resource: ApiResourceRecord,
    canonical_src: str,
    trust: float,
    freshness: str,
    chunks: list[ResourceChunk],
    flags: list[str],
    dup_key: str,
    version: dict[str, Any] | None = None,
    workspace_id: str = "",
    paragraph_anchors: list[dict[str, Any]] | None = None,
    content_language: str | None = None,
    version_store: Any | None = None,
) -> list[dict[str, Any]]:
    if any(flag in BLOCKING_QUALITY_FLAGS for flag in flags):
        return []
    fragments: list[dict[str, Any]] = []
    anchors = paragraph_anchors or []
    for idx, chunk in enumerate(chunks[:3]):
        snippet = truncate_text(chunk.text.strip(), max_chars=180)
        if not snippet:
            continue
        anchor_meta = anchors[idx] if idx < len(anchors) and isinstance(anchors[idx], dict) else {}
        paragraph_anchor = str(anchor_meta.get("anchor_id") or f"¶chunk:{chunk.order}@{chunk.start_line or 0}")
        loc_dict: dict[str, Any] = {
            "path": canonical_src,
            "chunk_id": chunk.chunk_id,
            "line_start": chunk.start_line,
            "line_end": chunk.end_line,
            "paragraph_anchor": paragraph_anchor,
        }
        for key in (
            "page", "slide", "slide_title", "heading", "markdown_path",
            "paragraph_index", "char_offset", "char_length",
            "spine_index", "spine_id", "element_path", "href",
        ):
            if key in anchor_meta and anchor_meta[key] is not None:
                loc_dict[key] = anchor_meta[key]
        fragment_payload = {
            "id": chunk.chunk_id,
            "resource_id": resource.id,
            "title": resource.name.strip() or resource.id,
            "snippet": snippet,
            "summary": truncate_text(snippet, max_chars=96),
            "evidence_summary": truncate_text(evidence_summary(chunk.text, title=resource.name), max_chars=160),
            "source": canonical_src,
            "source_type": resource.source_type or source_type_for(resource.kind, resource.source),
            "kind": resource.kind,
            "trust_score": trust,
            "freshness": freshness,
            "fetched_at": datetime.now(UTC).isoformat() if resource.kind == "url" else None,
            "duplicate_key": dup_key,
            "quality_flags": list(flags),
            "focus_area": resource.name.strip() or resource.kind,
            "line_start": chunk.start_line,
            "line_end": chunk.end_line,
            "paragraph_anchor": paragraph_anchor,
            "content_language": content_language or resource.content_language,
            "location": loc_dict,
            "why_it_matters": why_it_matters(resource, chunk),
            **provenance_payload(
                resource_id=resource.id,
                version_id=(version or {}).get("version_id"),
                content_hash=(version or {}).get("content_hash") or resource.content_hash,
                location=loc_dict,
            ),
        }
        if workspace_id and version_store is not None:
            citation = version_store.record_citation(
                workspace_id=workspace_id,
                resource_id=resource.id,
                version_id=fragment_payload.get("version_id"),
                content_hash=fragment_payload.get("content_hash"),
                location=fragment_payload.get("location"),
                payload={"fragment_id": chunk.chunk_id},
            )
            fragment_payload["citation_id"] = citation["citation_id"]
        fragments.append(fragment_payload)
    return fragments

def _timestamp_sort_value(value: object) -> float:
    raw = str(value or "").strip()
    if not raw:
        return 0.0
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0

def _float_or_default(value: object, default: float = 0.0) -> float:
    if not isinstance(value, (str, int, float)):
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default
