"""Stage 1 of build_memory_snapshot: load every input the snapshot needs from the service."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    LibraryAssetCatalogSnapshot,
)
from ....core.workspace_runtime_checkpoints import (
    select_resources_for_scope,
)


def _load_snapshot_inputs(state: Any, service: Any, workspace_id: str) -> None:
    context_id = service.repository.resolve_context_id(workspace_id)
    asset_catalog = (
        service._asset_library.catalog(context_id)
        if context_id
        else LibraryAssetCatalogSnapshot()
    )
    global_user_profile = service.global_user_profile()
    project_profile_override = service.project_profile_override(workspace_id)
    personal_service = getattr(service, "personal_memory_service", None)
    if personal_service is not None:
        profile = personal_service.effective_user_profile(
            workspace_id,
            global_row=global_user_profile,
            override=project_profile_override,
            has_preloaded_override=True,
        )
        user_relationship_maturity = personal_service.relationship_maturity(
            profile=global_user_profile,
        )
    else:
        profile = service.effective_profile(workspace_id)
        user_relationship_maturity = service.user_relationship_maturity()
    global_memory = service.global_memory()
    allowed_project_scopes = {
        f"project:{ws}"
        for ws in (workspace_id, context_id or "")
        if ws and ws.strip()
    }
    try:
        personal_memory_items = service.list_personal_memories(
            allowed_project_scopes=sorted(allowed_project_scopes),
            limit=60,
        )
    except TypeError:
        personal_memory_items = service.list_personal_memories(limit=60)
    identity_files = service.identity_files(workspace_id, include_content=False)
    canonical_workspace_id = context_id or workspace_id
    plan = service.repository.get_latest_plan(canonical_workspace_id)
    plan_id = (plan.id or plan.plan_id) if plan else ""
    subplans = service.repository.list_subplans(plan_id) if plan_id else []
    resources = service.repository.list_resources(canonical_workspace_id)
    if callable(service._resource_dedupe_hook):
        resources = service._resource_dedupe_hook(resources)
    resources = select_resources_for_scope(resources, canonical_workspace_id)
    structured_service = service._structured_for(workspace_id)
    lane_snapshot = structured_service.snapshot()
    workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
    coach_defaults = service._coach_defaults_from_workspace(workspace)
    toggles = service._workspace_memory_toggles(workspace)
    memory_scope = service._memory_scope(workspace)
    state.allowed_project_scopes = allowed_project_scopes
    state.asset_catalog = asset_catalog
    state.coach_defaults = coach_defaults
    state.global_memory = global_memory
    state.global_user_profile = global_user_profile
    state.identity_files = identity_files
    state.lane_snapshot = lane_snapshot
    state.memory_scope = memory_scope
    state.personal_memory_items = personal_memory_items
    state.plan = plan
    state.profile = profile
    state.project_profile_override = project_profile_override
    state.resources = resources
    state.structured_service = structured_service
    state.subplans = subplans
    state.toggles = toggles
    state.user_relationship_maturity = user_relationship_maturity
    state.workspace = workspace
