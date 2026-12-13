"""Resource, anchor and citation resolution for library excerpts.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: locating the resource a tool argument names (repository first, then the
workspace-scoped registry), pinning it to a version, and mapping an anchor id
onto real fragments, chunks and citations — read-only, never fabricated.
"""

from __future__ import annotations

import inspect
import logging
import re
from typing import Any

from .registry_core import ToolContext

logger = logging.getLogger("trainer.llm.tools")


async def _resolve_excerpt_resource(context: ToolContext, args: dict[str, Any]) -> tuple[Any | None, str | None]:
    resource_service = getattr(context.runtime, "resource_service", None)
    if resource_service is None:
        return None, "service_unavailable"
    registry = getattr(resource_service, "registry", None)
    if registry is None:
        return None, "registry_unavailable"
    resource_id = str(args.get("resource_id") or "").strip()
    if resource_id:
        record = _workspace_scoped_registry_resource(context, resource_id)
        if record is None:
            return None, "resource_not_found"
        return record, None
    query = str(args.get("query") or "").strip()
    if not query:
        return None, "missing_selector"
    search = getattr(resource_service, "search_resources", None)
    if search is None:
        search = getattr(resource_service, "search", None)
    if search is None:
        return None, "unsupported"
    try:
        response = search(workspace_id=context.workspace_id, query=query, top_k=1)
        if inspect.isawaitable(response):
            response = await response
    except Exception as exc:
        logger.debug("Suppressed exception in excerpt_resolution: %s", exc)
        return None, f"search_failed: {exc.__class__.__name__}"
    hits = getattr(response, "hits", None)
    if hits is None and isinstance(response, dict):
        hits = response.get("hits")
    record = None
    if hits:
        first = hits[0]
        candidate_id = getattr(first, "resource_id", None)
        if candidate_id is None and isinstance(first, dict):
            candidate_id = first.get("resource_id") or first.get("id")
        if candidate_id:
            record = _workspace_scoped_registry_resource(context, str(candidate_id))
    if record is None:
        return None, "no_resource_match"
    return record, None


def _canonical_excerpt_fallback(
    context: ToolContext,
    record: Any,
    args: dict[str, Any],
) -> dict[str, Any] | None:
    """Read excerpts from the durable canonical Markdown after a restart.

    The in-process chunk registry is empty on a fresh sidecar, but the Markdown
    digest on disk (and the persisted search index) still holds the text.
    """

    service = getattr(context.runtime, "resource_service", None)
    reader = getattr(service, "read_canonical_text", None)
    if not callable(reader):
        return None
    try:
        text = reader(context.workspace_id, str(getattr(record, "id", "") or ""))
    except Exception as exc:
        logger.debug("Suppressed exception in excerpt_resolution: %s", exc)
        return None
    if not isinstance(text, str) or not text.strip():
        return None
    try:
        max_chars = max(200, min(int(args.get("chars", 1600) or 1600), 4000))
    except Exception as exc:
        logger.debug("Suppressed exception in excerpt_resolution: %s", exc)
        max_chars = 1600
    anchor = str(args.get("anchor_id") or "").strip()
    excerpt = text.strip()
    start_line = 1
    page_match = re.search(r"page(\d+)@", anchor)
    if page_match:
        page = page_match.group(1)
        marker = f"<!-- page: {page} -->"
        position = excerpt.find(marker)
        if position >= 0:
            start_line = excerpt.count("\n", 0, position) + 1
            following = excerpt.find("<!-- page:", position + len(marker))
            excerpt = excerpt[position + len(marker) : following if following > 0 else None]
    else:
        line_match = re.search(r"@(\d+)$", anchor)
        if line_match:
            start_line = max(1, int(line_match.group(1)))
            lines = excerpt.splitlines()
            excerpt = "\n".join(lines[start_line - 1 :])
    excerpt = excerpt.strip()
    truncated = len(excerpt) > max_chars
    if truncated:
        excerpt = excerpt[:max_chars] + "…"
    current_version = _current_resource_version(context, record)
    resource_display = _resource_display(record)
    return {
        "ok": True,
        "tool": "read_resource_excerpt",
        "read_only": True,
        "resource": resource_display,
        "excerpts": [
            {
                "anchor_id": anchor or f"¶chunk:0@{start_line}",
                "paragraph_anchor": anchor or None,
                "text": excerpt,
                "start_line": start_line,
                "end_line": None,
                "citation_id": None,
                "version_id": current_version.get("version_id")
                or resource_display.get("version_id"),
                "content_hash": current_version.get("content_hash")
                or resource_display.get("content_hash"),
                "location": {
                    "anchor": anchor or f"¶chunk:0@{start_line}",
                    "start_line": start_line,
                },
                "truncated": truncated,
            }
        ],
        "note": (
            "Excerpts come from the canonical Markdown document; the chunk "
            "registry was empty (for example after a sidecar restart)."
        ),
    }


def _repository_resource(context: ToolContext, resource_id: str) -> Any | None:
    """Look up a resource in durable storage when the in-memory registry is cold.

    A restarted sidecar starts with an empty registry; the repository still has
    every resource record, so read-only tools keep working.
    """

    repository = getattr(context.runtime, "repository", None)
    lister = getattr(repository, "list_resources", None)
    if not callable(lister):
        return None
    try:
        returned = lister(context.workspace_id)
    except Exception as exc:
        logger.debug("Suppressed exception in excerpt_resolution: %s", exc)
        return None
    if not isinstance(returned, list):
        return None
    for item in returned:
        if str(getattr(item, "id", "") or "") == resource_id:
            return item
    return None


def _workspace_scoped_registry_resource(context: ToolContext, resource_id: str) -> Any | None:
    """Resolve a resource only when it belongs to the current workspace.

    The in-process registry is shared by every workspace in the sidecar, so a
    raw ``registry.get(resource_id)`` can cross the workspace boundary. The
    durable repository is the authority; the registry remains a fallback only
    for embedded/test runtimes that have no repository lister at all.
    """

    durable = _repository_resource(context, resource_id)
    if durable is not None:
        return durable
    repository = getattr(context.runtime, "repository", None)
    lister = getattr(repository, "list_resources", None)
    if callable(lister):
        return None
    resource_service = getattr(context.runtime, "resource_service", None)
    registry = getattr(resource_service, "registry", None)
    return registry.get(resource_id) if registry is not None else None


def _resource_fragments(resource: Any) -> list[dict[str, Any]]:
    """Knowledge fragments for either resource record shape.

    The registry dataclass stores them under ``metadata["knowledge_fragments"]``;
    the API Pydantic model also carries a top-level ``knowledge_fragments`` list.
    """
    fragments: Any = getattr(resource, "knowledge_fragments", None)
    if not isinstance(fragments, list):
        metadata = getattr(resource, "metadata", None)
        fragments = metadata.get("knowledge_fragments") if isinstance(metadata, dict) else None
    return [item for item in fragments if isinstance(item, dict)] if isinstance(fragments, list) else []


def _fragment_for_anchor(resource: Any, anchor_id: str) -> dict[str, Any] | None:
    """Return the knowledge fragment that carries this ¶ anchor, when present."""
    for fragment in _resource_fragments(resource):
        if fragment.get("paragraph_anchor") == anchor_id:
            return fragment
    return None


def _citation_for_anchor(resource: Any, anchor_id: str) -> str | None:
    """Look up the version-scoped citation for a ¶ anchor, when present."""
    fragment = _fragment_for_anchor(resource, anchor_id)
    if fragment is None:
        return None
    citation = fragment.get("citation_id")
    if isinstance(citation, str) and citation.strip():
        return citation
    return None


def _resource_display(resource: Any) -> dict[str, Any]:
    """Display fields for either resource record shape."""
    metadata = getattr(resource, "metadata", None)
    metadata = metadata if isinstance(metadata, dict) else {}
    name = str(getattr(resource, "name", None) or getattr(resource, "title", None) or "")
    source = str(
        getattr(resource, "canonical_source", None)
        or getattr(resource, "source", None)
        or getattr(resource, "source_uri", None)
        or ""
    )
    kind = getattr(resource, "kind", None)
    kind = getattr(kind, "value", kind)  # ResourceKind enum (registry dataclass shape)
    fragments = _resource_fragments(resource)
    first_fragment = fragments[0] if fragments else {}
    return {
        "id": str(resource.id),
        "name": name,
        "kind": str(kind or ""),
        "source": source,
        "content_language": (
            getattr(resource, "content_language", None) or metadata.get("content_language") or None
        ),
        "content_hash": (
            getattr(resource, "content_hash", None)
            or metadata.get("content_hash")
            or first_fragment.get("content_hash")
            or None
        ),
        "version_id": first_fragment.get("version_id") or None,
        "trust_score": getattr(resource, "trust_score", None),
        "freshness": getattr(resource, "freshness", None),
    }


def _chunk_for_anchor(chunks: list[Any], anchor_id: str) -> list[Any]:
    """Resolve an anchor id to the chunks that contain its location.

    Handles exact chunk ids, synthetic ``¶chunk:order@line`` anchors, and real
    heading/page/slide anchors (``¶h2@5``, ``¶page3@42``). The line fallback
    matters for long documents: only the first few chunks may have knowledge
    fragments, but every heading/page line still belongs to a chunk.
    """

    matched = [c for c in chunks if getattr(c, "chunk_id", None) == anchor_id]
    if matched:
        return matched
    matched = [
        c for c in chunks
        if f"¶chunk:{getattr(c, 'order', 0)}@{getattr(c, 'start_line', 0)}" == anchor_id
    ]
    if matched:
        return matched
    line_match = re.search(r"@(\d+)$", anchor_id)
    if line_match:
        line = int(line_match.group(1))
        containing = [
            c
            for c in chunks
            if (getattr(c, "start_line", None) or 0) <= line
            and (getattr(c, "end_line", None) or getattr(c, "start_line", None) or 0) >= line
        ]
        if containing:
            return containing[:1]
        following = [
            c for c in chunks if (getattr(c, "start_line", None) or 0) >= line
        ]
        if following:
            return sorted(following, key=lambda c: getattr(c, "start_line", 0))[:1]
    return []


def _chunk_id_for_paragraph_anchor(resource: Any, anchor_id: str) -> str | None:
    fragment = _fragment_for_anchor(resource, anchor_id)
    if fragment is None:
        return None
    location = fragment.get("location")
    if isinstance(location, dict) and location.get("chunk_id"):
        return str(location["chunk_id"])
    return None


def _current_resource_version(context: ToolContext, resource: Any) -> dict[str, Any]:
    """Best-effort current version for a resource; never blocks the read."""

    store = getattr(context.runtime, "resource_version_store", None)
    current_version = getattr(store, "current_version", None)
    if not callable(current_version):
        return {}
    try:
        payload = current_version(context.workspace_id, str(getattr(resource, "id", "") or ""))
    except Exception as exc:
        logger.debug("Suppressed exception in excerpt_resolution: %s", exc)
        return {}
    return payload if isinstance(payload, dict) else {}
