from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timezone
from typing import Annotated, Any, cast
from uuid import uuid4

from fastapi import APIRouter, Body, HTTPException
from pydantic import ValidationError

from ...core.models import (
    CustomSkill,
    GlobalUserProfileUpdateRequest,
    PersonalMemoryCreateRequest,
    PersonalMemoryKind,
    PersonalMemoryProvenance,
    PersonalMemoryStatus,
    PersonalMemoryUpdateRequest,
    SoulUpdateRequest,
)
from ..runtime import TrainerRuntime
from ._deps import RouterDeps


def _optional_workspace_id(
    runtime: TrainerRuntime,
    *,
    workspace_id: str | None = None,
    session_id: str | None = None,
) -> str | None:
    cleaned_session = str(session_id or "").strip()
    if cleaned_session:
        state = runtime.get_session(cleaned_session)
        if state is not None and state.workspace_id:
            return state.workspace_id
    cleaned_workspace = str(workspace_id or "").strip()
    if cleaned_workspace:
        return runtime.repository.resolve_context_id(cleaned_workspace) or cleaned_workspace
    return None


def _sync_custom_skills_to_loaded_workspaces(
    runtime: TrainerRuntime,
    custom_skills: list[CustomSkill],
) -> None:
    serialized_skills = [skill.model_dump(mode="json", by_alias=False) for skill in custom_skills]
    seen_workspaces: set[str] = set()
    for state in list(runtime.sessions.values()):
        ws_id = str(state.workspace_id or "").strip()
        if not ws_id or ws_id in seen_workspaces:
            continue
        seen_workspaces.add(ws_id)
        try:
            structured = runtime.memory_service._structured_for(ws_id)
            current_defaults = (
                dict(structured._workspace.get("coach_defaults") or {})
                if isinstance(structured._workspace, dict)
                else {}
            )
            current_defaults["custom_skills"] = serialized_skills
            with runtime.memory_service.structured_write_batch(ws_id) as batch:
                if batch is not None:
                    batch.update_workspace(coach_defaults=current_defaults)
        except Exception:
            continue


def _refresh_loaded_session_snapshots(
    runtime: TrainerRuntime,
    *,
    workspace_id: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any] | None:
    global_profile = runtime.memory_service.global_user_profile()
    maturity = runtime.memory_service.user_relationship_maturity()
    selected_snapshot: dict[str, Any] | None = None
    for state in list(runtime.sessions.values()):
        ws_id = str(state.workspace_id or "").strip()
        state.snapshot.global_user_profile = global_profile
        state.snapshot.user_relationship_maturity = maturity
        if ws_id:
            state.snapshot.profile = runtime.memory_service.effective_profile(ws_id)
            state.snapshot.memory = runtime.memory_service.snapshot(ws_id)
        if session_id and state.session_id == session_id:
            selected_snapshot = state.snapshot.model_dump(mode="json", by_alias=True)
        elif workspace_id and ws_id == workspace_id and selected_snapshot is None:
            selected_snapshot = state.snapshot.model_dump(mode="json", by_alias=True)
    return selected_snapshot


def _normalize_custom_skill_record(raw: object) -> CustomSkill:
    if isinstance(raw, CustomSkill):
        payload = raw.model_dump(mode="json", by_alias=False)
    elif isinstance(raw, Mapping):
        payload = dict(raw)
    else:
        raise ValueError("Custom skill must be an object.")
    skill = CustomSkill.model_validate(payload)
    updates: dict[str, Any] = {}
    if not skill.id.strip():
        updates["id"] = f"skill-{uuid4().hex[:10]}"
    if not (skill.created_at or "").strip():
        updates["created_at"] = datetime.now(timezone.utc).isoformat()
    if updates:
        skill = skill.model_copy(update=updates)
    if not skill.trigger.strip() and not skill.title.strip():
        raise ValueError("Custom skill requires either a trigger or title.")
    return skill


def _serialize_maturity(runtime: TrainerRuntime) -> dict[str, Any]:
    return runtime.memory_service.user_relationship_maturity().model_dump(
        mode="json", by_alias=True
    )


def get_user_profile_payload(runtime: TrainerRuntime) -> dict[str, Any]:
    profile = runtime.memory_service.global_user_profile()
    return {
        "ok": True,
        "profile": profile.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
        "customSkills": [
            skill.model_dump(mode="json", by_alias=True) for skill in profile.custom_skills
        ],
    }


def update_user_profile_payload(
    runtime: TrainerRuntime,
    request: GlobalUserProfileUpdateRequest,
    *,
    actor: str = "user",
) -> dict[str, Any]:
    resolved_ws = _optional_workspace_id(
        runtime,
        workspace_id=request.workspace_id,
        session_id=request.session_id,
    )
    updated = runtime.memory_service.update_global_user_profile(
        request,
        workspace_id=resolved_ws or "",
        session_id=request.session_id or "",
        actor=actor,
    )
    if request.custom_skills is not None:
        _sync_custom_skills_to_loaded_workspaces(runtime, updated.custom_skills)
    refreshed_snapshot = _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=resolved_ws,
        session_id=request.session_id,
    )
    result: dict[str, Any] = {
        "ok": True,
        "profile": updated.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
        "customSkills": [
            skill.model_dump(mode="json", by_alias=True) for skill in updated.custom_skills
        ],
    }
    if refreshed_snapshot is not None:
        result["snapshot"] = refreshed_snapshot
    return result


def get_user_skills_payload(runtime: TrainerRuntime) -> dict[str, Any]:
    profile = runtime.memory_service.global_user_profile()
    return {
        "ok": True,
        "skills": [
            skill.model_dump(mode="json", by_alias=True) for skill in profile.custom_skills
        ],
    }


def put_user_skills_payload(
    runtime: TrainerRuntime,
    payload: Mapping[str, Any],
    *,
    workspace_id: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    raw_items = (
        payload.get("customSkills")
        if "customSkills" in payload
        else payload.get("custom_skills")
        if "custom_skills" in payload
        else payload.get("skills")
    )
    if not isinstance(raw_items, list):
        raise ValueError("customSkills or skills list is required.")
    if len(raw_items) > 24:
        raise ValueError("At most 24 custom skills are supported.")
    normalized = [_normalize_custom_skill_record(item) for item in raw_items]
    update_req = GlobalUserProfileUpdateRequest(
        workspaceId=str(payload.get("workspaceId") or payload.get("workspace_id") or workspace_id or "") or None,
        sessionId=str(payload.get("sessionId") or payload.get("session_id") or session_id or "") or None,
        customSkills=normalized,
    )
    updated_resp = update_user_profile_payload(runtime, update_req)
    return {
        "ok": True,
        "skills": updated_resp["customSkills"],
        "profile": updated_resp["profile"],
    }


def upsert_user_skill_payload(
    runtime: TrainerRuntime,
    payload: Mapping[str, Any],
    *,
    workspace_id: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    raw_skill = payload.get("skill") if isinstance(payload.get("skill"), Mapping) else payload
    incoming = _normalize_custom_skill_record(raw_skill)
    current = list(runtime.memory_service.global_user_profile().custom_skills)
    normalized_trigger = incoming.trigger.strip().lower()
    next_skills: list[CustomSkill] = []
    replaced = False
    for existing in current:
        matches_id = existing.id and existing.id == incoming.id
        matches_trigger = normalized_trigger and existing.trigger.strip().lower() == normalized_trigger
        if matches_id or matches_trigger:
            if not replaced:
                preserved_id = existing.id or incoming.id
                preserved_created = existing.created_at or incoming.created_at
                next_skills.append(
                    incoming.model_copy(update={"id": preserved_id, "created_at": preserved_created})
                )
                replaced = True
            continue
        next_skills.append(existing)
    if not replaced:
        if len(next_skills) >= 24:
            raise ValueError("At most 24 custom skills are supported.")
        next_skills.append(incoming)
    update_req = GlobalUserProfileUpdateRequest(
        workspaceId=str(payload.get("workspaceId") or payload.get("workspace_id") or workspace_id or "") or None,
        sessionId=str(payload.get("sessionId") or payload.get("session_id") or session_id or "") or None,
        customSkills=next_skills,
    )
    updated_resp = update_user_profile_payload(runtime, update_req)
    saved_skill = next(
        (
            item
            for item in updated_resp["customSkills"]
            if item.get("id") == incoming.id
            or (
                normalized_trigger
                and str(item.get("trigger") or "").strip().lower() == normalized_trigger
            )
        ),
        incoming.model_dump(mode="json", by_alias=True),
    )
    return {
        "ok": True,
        "skill": saved_skill,
        "skills": updated_resp["customSkills"],
        "profile": updated_resp["profile"],
    }


def delete_user_skill_payload(
    runtime: TrainerRuntime,
    skill_id: str,
    *,
    workspace_id: str | None = None,
    session_id: str | None = None,
) -> dict[str, Any]:
    target = skill_id.strip()
    if not target:
        raise ValueError("skill_id is required.")
    current = list(runtime.memory_service.global_user_profile().custom_skills)
    remaining = [item for item in current if item.id != target and item.trigger != target]
    if len(remaining) == len(current):
        raise KeyError(f"Unknown custom skill: {skill_id}")
    update_req = GlobalUserProfileUpdateRequest(
        workspaceId=workspace_id,
        sessionId=session_id,
        customSkills=remaining,
    )
    updated_resp = update_user_profile_payload(runtime, update_req)
    return {
        "ok": True,
        "deleted": True,
        "skillId": target,
        "skills": updated_resp["customSkills"],
        "profile": updated_resp["profile"],
    }


def list_or_search_user_memory_payload(
    runtime: TrainerRuntime,
    *,
    q: str | None = None,
    query: str | None = None,
    kind: PersonalMemoryKind | None = None,
    scope: str | None = None,
    status: PersonalMemoryStatus | None = "active",
    include_inactive: bool = False,
    workspace_id: str | None = None,
    limit: int = 200,
) -> dict[str, Any]:
    search_text = str(q if q is not None else query or "").strip()
    resolved_ws = _optional_workspace_id(runtime, workspace_id=workspace_id) or ""
    if search_text:
        hits = runtime.memory_service.search_personal_memories(
            search_text,
            kind=kind,
            scope=scope,
            workspace_id=resolved_ws,
            limit=max(1, min(limit, 200)),
        )
        return {
            "ok": True,
            "items": [hit.item.model_dump(mode="json", by_alias=True) for hit in hits],
            "hits": [hit.model_dump(mode="json", by_alias=True) for hit in hits],
            "userRelationshipMaturity": _serialize_maturity(runtime),
        }
    items = runtime.memory_service.list_personal_memories(
        kind=kind,
        scope=scope,
        status=status,
        include_inactive=include_inactive,
        limit=max(1, min(limit, 500)),
    )
    return {
        "ok": True,
        "items": [item.model_dump(mode="json", by_alias=True) for item in items],
        "userRelationshipMaturity": _serialize_maturity(runtime),
    }


def create_user_memory_payload(
    runtime: TrainerRuntime,
    request: PersonalMemoryCreateRequest,
    *,
    actor: str = "user",
) -> dict[str, Any]:
    item = runtime.memory_service.remember_personal_memory(
        kind=request.kind,
        content=request.content,
        title=request.title,
        scope=request.scope,
        evidence_summary=request.evidence_summary,
        provenance=request.provenance,
        confidence=request.confidence,
        source_workspace_id=request.source_workspace_id,
        source_session_id=request.source_session_id,
        actor=actor,
    )
    _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=request.source_workspace_id or None,
        session_id=request.source_session_id or None,
    )
    return {
        "ok": True,
        "item": item.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
    }


def update_user_memory_payload(
    runtime: TrainerRuntime,
    memory_id: str,
    request: PersonalMemoryUpdateRequest,
    *,
    actor: str = "user",
) -> dict[str, Any]:
    resolved_ws = _optional_workspace_id(
        runtime,
        workspace_id=request.workspace_id,
        session_id=request.session_id,
    )
    item = runtime.memory_service.update_personal_memory(
        memory_id,
        kind=request.kind,
        scope=request.scope,
        title=request.title,
        content=request.content,
        evidence_summary=request.evidence_summary,
        confidence=request.confidence,
        workspace_id=resolved_ws or "",
        session_id=request.session_id or "",
        actor=actor,
    )
    _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=resolved_ws,
        session_id=request.session_id,
    )
    return {
        "ok": True,
        "item": item.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
    }


def confirm_user_memory_payload(
    runtime: TrainerRuntime,
    memory_id: str,
    payload: Mapping[str, Any] | None = None,
    *,
    actor: str = "user",
) -> dict[str, Any]:
    body = dict(payload or {})
    raw_confidence = body.get("confidence")
    confidence = float(raw_confidence) if raw_confidence is not None else None
    raw_evidence = body.get("evidenceSummary", body.get("evidence_summary"))
    evidence_summary = str(raw_evidence) if raw_evidence is not None else None
    raw_provenance = body.get("provenance")
    provenance: PersonalMemoryProvenance | None = (
        cast(PersonalMemoryProvenance, raw_provenance)
        if raw_provenance in {"explicit_user", "verified_outcome", "model_inferred"}
        else None
    )
    workspace_id = str(body.get("workspaceId") or body.get("workspace_id") or "")
    session_id = str(body.get("sessionId") or body.get("session_id") or "")
    resolved_ws = _optional_workspace_id(
        runtime,
        workspace_id=workspace_id or None,
        session_id=session_id or None,
    )
    item = runtime.memory_service.confirm_personal_memory(
        memory_id,
        confidence=confidence,
        evidence_summary=evidence_summary,
        provenance=provenance,
        workspace_id=resolved_ws or "",
        session_id=session_id,
        actor=actor,
    )
    _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=resolved_ws,
        session_id=session_id or None,
    )
    return {
        "ok": True,
        "item": item.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
    }


def supersede_user_memory_payload(
    runtime: TrainerRuntime,
    memory_id: str,
    payload: Mapping[str, Any],
    *,
    actor: str = "user",
) -> dict[str, Any]:
    content = str(payload.get("content") or "").strip()
    if not content:
        raise ValueError("content is required to supersede a personal memory item.")
    raw_kind = payload.get("kind")
    kind: PersonalMemoryKind | None = (
        cast(PersonalMemoryKind, raw_kind)
        if raw_kind
        in {
            "preference",
            "cognitive_habit",
            "shared_episode",
            "coach_correction",
            "teaching_insight",
        }
        else None
    )
    raw_provenance = payload.get("provenance")
    provenance: PersonalMemoryProvenance = (
        cast(PersonalMemoryProvenance, raw_provenance)
        if raw_provenance in {"explicit_user", "verified_outcome", "model_inferred"}
        else "explicit_user"
    )
    raw_confidence = payload.get("confidence")
    confidence = float(raw_confidence) if raw_confidence is not None else 1.0
    source_ws = str(
        payload.get("sourceWorkspaceId")
        or payload.get("source_workspace_id")
        or payload.get("workspaceId")
        or payload.get("workspace_id")
        or ""
    )
    source_sess = str(
        payload.get("sourceSessionId")
        or payload.get("source_session_id")
        or payload.get("sessionId")
        or payload.get("session_id")
        or ""
    )
    old_item, new_item = runtime.memory_service.supersede_personal_memory(
        memory_id,
        content=content,
        kind=kind,
        title=str(payload["title"]) if payload.get("title") is not None else None,
        scope=str(payload["scope"]) if payload.get("scope") is not None else None,
        evidence_summary=str(
            payload.get("evidenceSummary") or payload.get("evidence_summary") or ""
        ),
        provenance=provenance,
        confidence=confidence,
        source_workspace_id=source_ws,
        source_session_id=source_sess,
        actor=actor,
    )
    _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=source_ws or None,
        session_id=source_sess or None,
    )
    return {
        "ok": True,
        "item": new_item.model_dump(mode="json", by_alias=True),
        "superseded": old_item.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
    }


def delete_user_memory_payload(
    runtime: TrainerRuntime,
    memory_id: str,
    *,
    reason: str = "",
    workspace_id: str = "",
    session_id: str = "",
    actor: str = "user",
) -> dict[str, Any]:
    resolved_ws = _optional_workspace_id(
        runtime,
        workspace_id=workspace_id or None,
        session_id=session_id or None,
    )
    deleted = runtime.memory_service.delete_personal_memory(
        memory_id,
        reason=reason,
        workspace_id=resolved_ws or "",
        session_id=session_id,
        actor=actor,
    )
    _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=resolved_ws,
        session_id=session_id or None,
    )
    return {
        "ok": True,
        "deleted": True,
        "item": deleted.model_dump(mode="json", by_alias=True),
        "userRelationshipMaturity": _serialize_maturity(runtime),
    }


def get_user_identity_files_payload(
    runtime: TrainerRuntime,
    *,
    workspace_id: str | None = None,
    include_content: bool = True,
) -> dict[str, Any]:
    resolved_ws = _optional_workspace_id(runtime, workspace_id=workspace_id)
    snapshot = runtime.memory_service.identity_files(
        resolved_ws,
        include_content=include_content,
    )
    return snapshot.model_dump(mode="json", by_alias=True)


def get_user_soul_payload(
    runtime: TrainerRuntime,
    *,
    workspace_id: str | None = None,
) -> dict[str, Any]:
    resolved_ws = _optional_workspace_id(runtime, workspace_id=workspace_id)
    content = runtime.memory_service.get_soul(resolved_ws)
    snapshot = runtime.memory_service.identity_files(resolved_ws, include_content=True)
    return {
        "ok": True,
        "content": content,
        "file": snapshot.soul.model_dump(mode="json", by_alias=True)
        if snapshot.soul is not None
        else None,
        "identityDir": snapshot.identity_dir,
    }


def update_user_soul_payload(
    runtime: TrainerRuntime,
    request: SoulUpdateRequest,
    *,
    actor: str = "user",
) -> dict[str, Any]:
    resolved_ws = _optional_workspace_id(
        runtime,
        workspace_id=request.workspace_id,
        session_id=request.session_id,
    )
    file_info = runtime.memory_service.update_soul(
        request.content,
        workspace_id=resolved_ws,
        session_id=request.session_id,
        actor=actor,
    )
    identity_files = runtime.memory_service.identity_files(resolved_ws, include_content=True)
    _refresh_loaded_session_snapshots(
        runtime,
        workspace_id=resolved_ws,
        session_id=request.session_id,
    )
    return {
        "ok": True,
        "file": file_info.model_dump(mode="json", by_alias=True),
        "identityFiles": identity_files.model_dump(mode="json", by_alias=True),
    }


def get_user_capability_payload(
    runtime: TrainerRuntime,
    *,
    domain: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    global_memory = runtime.memory_service.global_memory()
    profile = runtime.memory_service.global_user_profile()
    maturity = runtime.memory_service.user_relationship_maturity()
    teaching_insights = runtime.memory_service.list_teaching_insights(
        domain=domain,
        limit=max(1, min(limit, 200)),
    )
    return {
        "ok": True,
        "ownerId": global_memory.owner_id,
        "capabilityProfile": {
            key: value.model_dump(mode="json", by_alias=True)
            for key, value in global_memory.capability_profile.items()
        },
        "growthHistory": [
            record.model_dump(mode="json", by_alias=True)
            for record in global_memory.growth_history
        ],
        "teachingInsights": [
            item.model_dump(mode="json", by_alias=True) for item in teaching_insights
        ],
        "userRelationshipMaturity": maturity.model_dump(mode="json", by_alias=True),
        "longTermGoals": list(profile.long_term_goals or global_memory.long_term_goals),
        "preferences": dict(global_memory.preferences),
        "workspaceCount": int(maturity.workspace_count),
    }


def _http_call(fn: Any, *args: Any, **kwargs: Any) -> Any:
    try:
        return fn(*args, **kwargs)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (ValueError, ValidationError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def build_user_router(runtime: TrainerRuntime, deps: RouterDeps) -> APIRouter:
    del deps
    router = APIRouter()

    @router.get("/user/profile")
    def user_profile() -> dict[str, Any]:
        return get_user_profile_payload(runtime)

    @router.put("/user/profile")
    @router.patch("/user/profile")
    def update_user_profile(request: GlobalUserProfileUpdateRequest) -> dict[str, Any]:
        return _http_call(update_user_profile_payload, runtime, request)

    @router.get("/user/skills")
    def user_skills() -> dict[str, Any]:
        return get_user_skills_payload(runtime)

    @router.put("/user/skills")
    def put_user_skills(payload: dict[str, Any]) -> dict[str, Any]:
        return _http_call(put_user_skills_payload, runtime, payload)

    @router.post("/user/skills")
    def upsert_user_skill(payload: dict[str, Any]) -> dict[str, Any]:
        return _http_call(upsert_user_skill_payload, runtime, payload)

    @router.delete("/user/skills/{skill_id}")
    def delete_user_skill(
        skill_id: str,
        workspace_id: str | None = None,
        session_id: str | None = None,
    ) -> dict[str, Any]:
        return _http_call(
            delete_user_skill_payload,
            runtime,
            skill_id,
            workspace_id=workspace_id,
            session_id=session_id,
        )

    @router.get("/user/memory")
    def list_user_memory(
        q: str | None = None,
        query: str | None = None,
        kind: PersonalMemoryKind | None = None,
        scope: str | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
        workspace_id: str | None = None,
        limit: int = 200,
    ) -> dict[str, Any]:
        return list_or_search_user_memory_payload(
            runtime,
            q=q,
            query=query,
            kind=kind,
            scope=scope,
            status=status,
            include_inactive=include_inactive,
            workspace_id=workspace_id,
            limit=limit,
        )

    @router.post("/user/memory")
    def create_user_memory(request: PersonalMemoryCreateRequest) -> dict[str, Any]:
        return _http_call(create_user_memory_payload, runtime, request)

    @router.patch("/user/memory/{memory_id}")
    @router.put("/user/memory/{memory_id}")
    def update_user_memory(
        memory_id: str,
        request: PersonalMemoryUpdateRequest,
    ) -> dict[str, Any]:
        return _http_call(update_user_memory_payload, runtime, memory_id, request)

    @router.post("/user/memory/{memory_id}/confirm")
    def confirm_user_memory(
        memory_id: str,
        payload: Annotated[dict[str, Any] | None, Body()] = None,
    ) -> dict[str, Any]:
        return _http_call(confirm_user_memory_payload, runtime, memory_id, payload)

    @router.post("/user/memory/{memory_id}/supersede")
    def supersede_user_memory(
        memory_id: str,
        payload: dict[str, Any],
    ) -> dict[str, Any]:
        return _http_call(supersede_user_memory_payload, runtime, memory_id, payload)

    @router.delete("/user/memory/{memory_id}")
    def delete_user_memory(
        memory_id: str,
        reason: str = "",
        workspace_id: str = "",
        session_id: str = "",
    ) -> dict[str, Any]:
        return _http_call(
            delete_user_memory_payload,
            runtime,
            memory_id,
            reason=reason,
            workspace_id=workspace_id,
            session_id=session_id,
        )

    @router.get("/user/identity-files")
    def user_identity_files(
        workspace_id: str | None = None,
        include_content: bool = True,
    ) -> dict[str, Any]:
        return get_user_identity_files_payload(
            runtime,
            workspace_id=workspace_id,
            include_content=include_content,
        )

    @router.get("/user/soul")
    def user_soul(workspace_id: str | None = None) -> dict[str, Any]:
        return get_user_soul_payload(runtime, workspace_id=workspace_id)

    @router.put("/user/soul")
    def update_user_soul(request: SoulUpdateRequest) -> dict[str, Any]:
        return _http_call(update_user_soul_payload, runtime, request)

    @router.get("/user/capability")
    def user_capability(domain: str | None = None, limit: int = 50) -> dict[str, Any]:
        return get_user_capability_payload(runtime, domain=domain, limit=limit)

    return router
