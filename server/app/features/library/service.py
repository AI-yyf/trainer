"""Library search, trash, and folder groups — the single implementation behind `/v1/library/*`.

`/v1/library/search` is the only search route: the browser lane (`/browser/chat/resource/search`)
dispatches to it in-process. The converged route used to be a lossy copy of the retired
`/resource/search` (no filters, forced workspace-only, no material recommendation, a reduced
hit shape), so this module is the one place that resolves the workspace, searches, applies
material recommendation, and serializes the hits.

Trash and folder groups follow the same rule: `/v1/library/trash` and `/v1/library/groups`
own those contracts, and the browser lane dispatches to them.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException

from app.core.models import (
    LibraryGroupNode,
    LibraryGroupsResponse,
    ResourceSearchRequest,
    ResourceTrashResponse,
)
from app.features.learning.pedagogy.material_recommendation import (
    apply_material_recommendation_to_search_results,
    routing_from_learner_state,
)
from app.features.library.resources.library import LibraryError, LibraryService
from app.features.workspace.runtime_helpers import (
    current_workspace_id,
    effective_response_language,
    routing_learner_state,
)

from .write_service import payload_workspace_id

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

_FILTER_KEYS = (
    "project_scope",
    "workspace_id",
    "project_id",
    "trust_state",
    "file_type",
    "source_type",
    "kind",
    "index_state",
)
_STR_FIELDS = (
    "title",
    "source",
    "source_type",
    "summary",
    "trust_state",
    "freshness",
    "file_type",
    *_FILTER_KEYS[0:3],
    "kind",
    "index_state",
    "citation_id",
    "preview_tier",
    "preview_kind",
    "match_summary",
)
_OPT_STR_FIELDS = ("version_id", "content_hash", "collection_path", "collection_root")


def _hit_dict(item: Any) -> dict[str, object]:
    resource_id = str(getattr(item, "resource_id", "") or "")
    entry: dict[str, object] = {
        "id": resource_id,
        "resource_id": resource_id,
        "trust_score": float(getattr(item, "trust_score", 0.0) or 0.0),
        "location": dict(getattr(item, "location", {}) or {}),
        "can_inject_training_card": bool(getattr(item, "can_inject_training_card", False)),
        "rank_score": float(getattr(item, "rank_score", 0.0) or 0.0),
        "rank_reasons": list(getattr(item, "rank_reasons", []) or []),
        "matched_fields": list(getattr(item, "matched_fields", []) or []),
        "updated_at": getattr(item, "updated_at", None),
    }
    for key in _STR_FIELDS:
        entry[key] = str(getattr(item, key, "") or "")
    for key in _OPT_STR_FIELDS:
        entry[key] = str(getattr(item, key, "") or "") or None
    return entry


def serialize_resource_search_response(workspace_id: str, response: object) -> dict[str, object]:
    results = list(getattr(response, "results", []) or [])
    filters = getattr(response, "filters", None)
    return {
        "workspace_id": workspace_id,
        "query": str(getattr(response, "query", "") or ""),
        "total": int(getattr(response, "total", len(results)) or 0),
        "ranking_strategy": str(
            getattr(response, "ranking_strategy", "lexical_first") or "lexical_first"
        ),
        "filters": {key: str(getattr(filters, key, "") or "") for key in _FILTER_KEYS},
        "hits": [_hit_dict(item) for item in results],
    }


def search_library_resources(
    runtime: TrainerRuntime,
    request: ResourceSearchRequest,
) -> dict[str, object]:
    """Resolve the workspace, search, apply material recommendation, and serialize."""
    workspace_id = current_workspace_id(
        runtime,
        session_id=request.session_id,
        workspace_id=request.workspace_id,
    )
    response = runtime.resource_service.search_resources(
        workspace_id,
        request.query,
        top_k=request.top_k,
        project_scope=request.project_scope,
        project_id=request.project_id,
        workspace_only=request.workspace_only,
        trust_state=request.trust_state,
        file_type=request.file_type,
        source_type=request.source_type,
        kind=request.kind,
        index_state=request.index_state,
    )
    response.results = apply_material_recommendation_to_search_results(
        list(response.results),
        routing_from_learner_state(routing_learner_state(runtime, workspace_id)),
        current_workspace_id=workspace_id,
    )
    return serialize_resource_search_response(workspace_id, response)


def build_library_service(runtime: TrainerRuntime) -> LibraryService:
    """The one place that wires ``LibraryService`` to the runtime."""

    return LibraryService(
        runtime.repository,
        workspace_authority_resolver=runtime.library_carrier_authority,
        inline_resource_root_resolver=runtime.resource_service._inline_resource_root,
    )


def list_library_trash(
    runtime: TrainerRuntime,
    *,
    session_id: str | None = None,
    workspace_id: str | None = None,
) -> ResourceTrashResponse:
    """Recoverable library Trash for one workspace."""

    resolved_workspace_id = current_workspace_id(
        runtime,
        session_id=session_id,
        workspace_id=workspace_id,
    )
    return ResourceTrashResponse(
        workspace_id=resolved_workspace_id,
        items=runtime.resource_service.list_trash(
            resolved_workspace_id,
            sandbox_service=runtime.sandbox_service,
        ),
    )


def _run_group_op(
    runtime: TrainerRuntime,
    workspace_id: str,
    operation: Callable[[], Any],
) -> Any:
    """Run one folder operation, translating ``LibraryError`` into its localized HTTP detail."""

    language = effective_response_language(runtime, workspace_id, None, None)
    try:
        return operation()
    except LibraryError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.as_detail(str(language) if language else None),
        ) from exc


def list_library_groups(
    runtime: TrainerRuntime,
    *,
    session_id: str | None = None,
    workspace_id: str | None = None,
) -> LibraryGroupsResponse:
    """Real folders under the library root, with per-group resource counts."""

    resolved_workspace_id = current_workspace_id(
        runtime,
        session_id=session_id,
        workspace_id=workspace_id,
    )
    library = build_library_service(runtime)
    snapshot = _run_group_op(runtime, resolved_workspace_id, lambda: library.list_groups(resolved_workspace_id))
    return LibraryGroupsResponse(
        workspace_id=resolved_workspace_id,
        managed_root=snapshot.managed_root,
        exists=snapshot.exists,
        trash_root=snapshot.trash_root,
        total_resource_count=snapshot.total_resource_count,
        groups=[LibraryGroupNode.model_validate(node) for node in snapshot.groups],
    )


def create_library_group(runtime: TrainerRuntime, body: Mapping[str, Any]) -> dict[str, object]:
    """Create one library folder for real (``mkdir``, ``REORGANIZE`` level)."""

    workspace_id = payload_workspace_id(runtime, body)
    library = build_library_service(runtime)
    return _run_group_op(
        runtime,
        workspace_id,
        lambda: library.create_group(workspace_id, str(body.get("path") or "")),
    )


def rename_library_group(runtime: TrainerRuntime, body: Mapping[str, Any]) -> dict[str, object]:
    """Rename (move) one library folder for real (``rename``, ``REORGANIZE``)."""

    workspace_id = payload_workspace_id(runtime, body)
    library = build_library_service(runtime)
    source = str(
        body.get("from") or body.get("from_path") or body.get("fromPath") or body.get("path") or ""
    )
    target = str(
        body.get("to") or body.get("to_path") or body.get("toPath") or body.get("new_path") or body.get("newPath") or ""
    )
    return _run_group_op(runtime, workspace_id, lambda: library.rename_group(workspace_id, source, target))


def trash_library_group(runtime: TrainerRuntime, body: Mapping[str, Any]) -> dict[str, object]:
    """Move a library folder into the library recycle bin (never a hard delete)."""

    workspace_id = payload_workspace_id(runtime, body)
    library = build_library_service(runtime)
    return _run_group_op(
        runtime,
        workspace_id,
        lambda: library.trash_group(workspace_id, str(body.get("path") or "")),
    )
