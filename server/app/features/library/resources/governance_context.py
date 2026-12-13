"""Prompt-facing resource context: hints, summaries, context paths and workspace understanding."""
from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
from urllib.parse import urlparse

from ....core.models import ResourceRecord as ApiResourceRecord
from .governance_fragments import fragment_signature, materialize_fragment
from .governance_quality import append_unique, dedupe_text, truncate_text
from .governance_sources import (
    is_folder_resource,
    local_source_path,
    normalize_source_items,
    validate_folder_source_items,
)


def source_hint(source: str) -> str:
    local_path = local_source_path(source)
    if local_path is not None:
        return local_path.name or str(local_path)
    parsed = urlparse(source)
    if parsed.scheme and parsed.scheme != "file":
        return parsed.netloc or source
    return Path(source).name or source

def resource_summary_text(resource: ApiResourceRecord, *, max_chars: int) -> str:
    primary = (resource.summary or "").strip()
    if primary:
        return truncate_text(primary, max_chars=max_chars)
    hint = source_hint(resource.source)
    if resource.index_status == "indexed":
        fallback = f"Indexed {resource.kind} resource"
    elif resource.parse_status == "failed" or resource.index_status == "failed":
        fallback = f"{resource.kind} resource failed to process"
    elif hint:
        fallback = f"{resource.kind} resource from {hint}"
    else:
        fallback = f"{resource.kind} resource attached"
    return truncate_text(fallback, max_chars=max_chars)

def _format_context_resource(resource: Mapping[str, object]) -> str:
    title = resource.get("title", "Untitled resource")
    kind = resource.get("kind", "resource")
    summary = resource.get("summary", "")
    trust = resource.get("trust_score", "")
    freshness = resource.get("freshness", "")
    trailer = f" [trust {trust}, {freshness}]" if trust or freshness else ""
    return f"{title} ({kind}): {summary}{trailer}" if summary else f"{title} ({kind}){trailer}"

def _path_tail(value: str, *, depth: int) -> str:
    parts = [part for part in value.replace("\\", "/").split("/") if part]
    return "/".join(parts[-depth:]) if len(parts) > depth else ("/".join(parts) if parts else value)

def _relative_source_item_label(source: str, source_item: str) -> str:
    item_path = local_source_path(source_item)
    if item_path is None:
        return truncate_text(str(source_item or "").strip(), max_chars=96)
    try:
        base_path = local_source_path(source)
    except ValueError:
        base_path = None
    if base_path is not None and base_path.exists() and base_path.is_dir():
        try:
            return f"{base_path.name}/{item_path.relative_to(base_path).as_posix()}"
        except ValueError:
            pass
    return _path_tail(item_path.as_posix(), depth=3)

def resource_context_paths(resource: ApiResourceRecord, *, limit: int) -> list[str]:
    items = normalize_source_items(resource.source_items)
    if not items:
        return []
    labels: list[str] = []
    seen: set[str] = set()
    for source_item in items:
        label = _relative_source_item_label(resource.source, source_item)
        if label and label not in seen:
            seen.add(label)
            labels.append(label)
            if len(labels) >= limit:
                break
    return labels

def _resource_path_kind(path: str) -> str:
    lowered = path.lower()
    suffix = Path(lowered).suffix
    if "test" in lowered:
        return "test"
    if suffix in {".py", ".ts", ".tsx", ".js", ".jsx", ".json", ".yaml", ".yml", ".toml", ".go", ".rs"}:
        return "code"
    if suffix in {".md", ".markdown", ".txt", ".rst"}:
        return "note"
    return "other"

def build_requested_resource_context(
    resources: list[ApiResourceRecord],
    resource_ids: list[str],
    *,
    max_items: int = 4,
    summary_chars: int = 220,
    fragments_per_source: int = 2,
) -> dict[str, object]:
    normalized_ids = append_unique([str(r) for r in resource_ids], [])
    if not normalized_ids:
        return {}
    by_id = {item.id: item for item in resources}
    requested_resources: list[dict[str, object]] = []
    requested_fragments: list[dict[str, object]] = []
    missing_ids: list[str] = []
    requested_paths: list[str] = []
    seen_dup_keys: set[str] = set()
    seen_frag_sigs: set[str] = set()
    for resource_id in normalized_ids:
        resource = by_id.get(resource_id)
        if resource is None:
            missing_ids.append(resource_id)
            continue
        if is_folder_resource(resource):
            validate_folder_source_items(resource.source, resource.source_items, allow_missing=True)
        dup_key = resource.duplicate_key.strip()
        if dup_key and dup_key in seen_dup_keys:
            continue
        if dup_key:
            seen_dup_keys.add(dup_key)
        paths = resource_context_paths(resource, limit=8)
        requested_paths.extend(paths)
        requested_resources.append(
            {
                "id": resource.id,
                "title": resource.name.strip() or resource.id,
                "kind": resource.kind,
                "summary": resource_summary_text(resource, max_chars=summary_chars),
                "source": resource.canonical_source or resource.source,
                "trust_score": f"{resource.trust_score:.2f}",
                "freshness": resource.freshness,
                "source_type": resource.source_type,
                "source_items": paths,
                "item_count": len(resource.source_items),
            }
        )
        for fragment in resource.knowledge_fragments[:fragments_per_source]:
            if not isinstance(fragment, dict):
                continue
            sig = fragment_signature(fragment)
            if sig in seen_frag_sigs:
                continue
            seen_frag_sigs.add(sig)
            normalized = materialize_fragment(resource, fragment)
            if normalized is not None:
                requested_fragments.append(normalized)

    visible = requested_resources[:max_items]
    context: dict[str, object] = {
        "requested_resource_ids": normalized_ids,
        "requested_resources": visible,
        "requested_resource_count": len(requested_resources),
    }
    if visible:
        context["requested_resource_summary"] = "; ".join(_format_context_resource(item) for item in visible)
    if requested_paths:
        context["requested_resource_paths"] = dedupe_text(requested_paths, limit=12)
    if requested_fragments:
        context["resource_fragments"] = requested_fragments[:4]
    if missing_ids:
        context["missing_resource_ids"] = missing_ids
    return context

def build_workspace_understanding_context(
    resources: list[ApiResourceRecord],
    resource_ids: list[str],
    *,
    max_items: int = 100,
) -> dict[str, object]:
    requested = build_requested_resource_context(
        resources, resource_ids, max_items=max_items, summary_chars=260
    )
    if not requested:
        return {}
    req_res = requested.get("requested_resources")
    frags = requested.get("resource_fragments")
    req_paths = requested.get("requested_resource_paths")
    entry_points: list[str] = []
    feature_lanes: list[str] = []
    risk_zones: list[str] = []
    training_opportunities: list[str] = []
    resource_names: list[str] = []
    code_paths: list[str] = []
    note_paths: list[str] = []
    test_paths: list[str] = []
    if isinstance(req_paths, list):
        for path in req_paths[:max_items]:
            norm = str(path or "").strip()
            if not norm:
                continue
            entry_points.append(norm)
            pk = _resource_path_kind(norm)
            if pk == "code":
                code_paths.append(norm)
            elif pk == "note":
                note_paths.append(norm)
            elif pk == "test":
                test_paths.append(norm)
    if isinstance(req_res, list):
        for item in req_res[:max_items]:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title", "") or "").strip()
            summary = str(item.get("summary", "") or "").strip()
            source = str(item.get("source", "") or "").strip()
            source_items = item.get("source_items", [])
            if title:
                resource_names.append(title)
                if title not in entry_points and not source_items:
                    entry_points.append(title)
            if source and source not in entry_points:
                entry_points.append(source)
            if summary:
                feature_lanes.append(summary)
                if len(training_opportunities) < 4:
                    training_opportunities.append(summary)
            if isinstance(source_items, list):
                for s_item in source_items[:4]:
                    if text := str(s_item or "").strip():
                        entry_points.append(text)
    if code_paths:
        feature_lanes.append(f"Start from {code_paths[0]} as the first attached implementation boundary.")
        training_opportunities.append(f"Use {code_paths[0]} as the first attached implementation lane.")
        if len(code_paths) >= 2:
            feature_lanes.append(f"Keep the first cut inside {code_paths[0]} before widening to {code_paths[1]}.")
    if note_paths:
        feature_lanes.append(f"Use {note_paths[0]} as the first explanation or spec anchor.")
        if code_paths:
            training_opportunities.append(
                f"Cross-check {note_paths[0]} against {code_paths[0]} before widening the patch."
            )
    if test_paths:
        training_opportunities.append(f"Use {test_paths[0]} as the first verification anchor.")
    if len(entry_points) >= 5:
        risk_zones.append("Attached resources span multiple files, so the first coaching step should stay inside one boundary.")
    if code_paths and note_paths:
        risk_zones.append(
            "The attached material mixes implementation and notes, so confirm whether the first move is code-facing or explanation-facing."
        )
    if isinstance(frags, list):
        for fragment in frags[:max_items]:
            if not isinstance(fragment, dict):
                continue
            if snippet := str(fragment.get("snippet", "") or "").strip():
                training_opportunities.append(snippet)
            if why := str(fragment.get("why_it_matters", "") or "").strip():
                risk_zones.append(why)
    repo_summary = f"Attached resources: {', '.join(resource_names[:4])}." if resource_names else ""
    if isinstance(req_paths, list) and req_paths:
        repo_summary = f"{repo_summary} Attached file anchors: {', '.join(dedupe_text([str(i) for i in req_paths], limit=3))}.".strip()
    if requested.get("requested_resource_summary"):
        repo_summary = f"{repo_summary} {requested['requested_resource_summary']}".strip()
    return {
        "repo_summary": repo_summary.strip(),
        "entry_points": dedupe_text(entry_points, limit=4),
        "feature_lanes": dedupe_text(feature_lanes, limit=4),
        "risk_zones": dedupe_text(risk_zones, limit=4),
        "training_opportunities": dedupe_text(training_opportunities, limit=6),
        "resource_brief": str(requested.get("requested_resource_summary") or "").strip(),
    }
