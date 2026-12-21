"""Additional converged `/v1/learning/*` action routes."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from app.features.v1_dispatch import get_v1_dispatch, strip_action_keys, unknown_op_error

from .v1_action_schemas import (
    LearningActionResponse,
    LearningAttemptActionRequest,
    LearningCardActionRequest,
    LearningCardStreamRequest,
    LearningGoalActionRequest,
    LearningMemoryActionRequest,
    LearningPlanActionRequest,
    LearningStateKind,
    LearningStateResponse,
    LearningUserActionRequest,
    LearningUserResponse,
    LearningUserSection,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

_CARD_OP_PATHS: dict[str, str] = {
    "generate": "/training/generate-card",
    "library": "/training/card/library",
    "card_status": "/training/card-status",
    "transition": "/training/card-status",
    "importance": "/training/card/importance",
    "priority": "/training/card/priority",
    "merge": "/training/cards/merge",
    "flashcard_answer": "/training/flashcard/answer",
    "reflect": "/training/reflect",
    "return": "/training/return",
    "practice_return": "/training/practice-return",
    "reset": "/training/reset",
    "reset_training": "/training/reset",
    "reliability_control": "/training/reliability/control",
    "clear_reviews": "/training/reviews/clear",
}

_ATTEMPT_OP_PATHS: dict[str, str] = {
    "start": "/training/attempt/start",
    "update": "/training/attempt/update",
    "close": "/training/attempt/close",
    "recover": "/training/attempt/recover",
    "evidence": "/training/attempt/evidence",
    "evidence_enqueue": "/evidence/enqueue",
    "evidence_adopt": "/evidence/adopt",
    "evidence_defer": "/evidence/defer",
    "evidence_reject": "/evidence/reject",
}

_MEMORY_OP_ROUTES: dict[str, tuple[str, str]] = {
    "settings": ("POST", "/memory/settings"),
    "global_create": ("POST", "/memory/global"),
    "global_update": ("PUT", "/memory/global"),
    "transfer_exclude": ("POST", "/memory/transfer/exclude-workspace"),
    "transfer_include": ("POST", "/memory/transfer/include-workspace"),
    "telemetry_consent": ("POST", "/telemetry/consent"),
    "skill_register": ("POST", "/skill/register"),
    "skill_activate": ("POST", "/skill/activate"),
    "skill_deactivate": ("POST", "/skill/deactivate"),
    "skill_import": ("POST", "/skill/import"),
    "skill_review": ("POST", "/skill/review"),
}

_STATE_KIND_PATHS: dict[str, str] = {
    "goal_current": "/goal/current",
    "goal_list": "/goal/list",
    "active_card": "/training/active-card",
    "evidence_queue": "/evidence/queue",
    "evidence_records": "/evidence/records",
    "insights_local_usage": "/insights/local-usage",
    "telemetry_status": "/telemetry/status",
    "telemetry_export": "/telemetry/export",
    "skill_list": "/skill/list",
    "skill_status": "/skill/status",
}


def _safe_id(raw: str | None, label: str) -> str:
    cleaned = str(raw or "").strip()
    if not cleaned or "/" in cleaned or ".." in cleaned:
        raise HTTPException(
            status_code=422, detail={"code": f"invalid_{label}", "message": f"Invalid {label}."}
        )
    return cleaned


def register_learning_action_routes(router: APIRouter, runtime: TrainerRuntime) -> None:
    @router.post("/plan/action", response_model=LearningActionResponse)
    async def learning_plan_action(request: Request, body: LearningPlanActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        op = body.op
        payload = strip_action_keys(raw, "op")
        if op == "global_get":
            return await dispatch.call_json(request, method="GET", path="/plan/global")
        if op == "stage_material_generate":
            plan_id = _safe_id(body.plan_id, "plan_id")
            stage_id = _safe_id(body.stage_id, "stage_id")
            return await dispatch.call_json(
                request,
                method="POST",
                path=f"/plan/{plan_id}/stages/{stage_id}/material/generate",
                payload=payload,
            )
        op_map = {
            "generate": ("POST", "/plan/generate"),
            "update": ("POST", "/plan/update"),
            "clear": ("POST", "/plan/clear"),
            "global_create": ("POST", "/plan/global"),
            "global_patch": ("PATCH", "/plan/global"),
            "global_projects": ("PUT", "/plan/global/projects"),
        }
        target = op_map.get(op)
        if not target:
            raise unknown_op_error("/v1/learning/plan/action", op)
        return await dispatch.call_json(request, method=target[0], path=target[1], payload=payload)

    @router.get("/state", response_model=LearningStateResponse)
    async def get_learning_state(
        request: Request,
        kind: LearningStateKind,
        workspace_id: str | None = None,
        session_id: str | None = None,
        limit: int | None = None,
        window_days: int | None = None,
        include_body: bool | None = None,
        active_only: bool | None = None,
        skill_kind: str | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        target = _STATE_KIND_PATHS.get(kind)
        if not target:
            raise unknown_op_error("/v1/learning/state", kind)
        params: dict[str, Any] = {}
        if kind in {"goal_current", "goal_list", "active_card", "evidence_queue", "evidence_records"}:
            if workspace_id:
                params["workspace_id"] = workspace_id
            if session_id:
                params["session_id"] = session_id
            if kind == "evidence_records" and limit is not None:
                params["limit"] = limit
        elif kind in {"insights_local_usage", "telemetry_export"} and window_days is not None:
            params["window_days"] = window_days
        elif kind in {"skill_list", "skill_status"}:
            if workspace_id:
                params["workspace_id"] = workspace_id
            if kind == "skill_list":
                if include_body is not None:
                    params["include_body"] = include_body
                if active_only is not None:
                    params["active_only"] = active_only
                if skill_kind:
                    params["kind"] = skill_kind
        return await dispatch.call_json(request, method="GET", path=target, params=params or None)

    @router.post("/goal/action", response_model=LearningActionResponse)
    async def learning_goal_action(request: Request, body: LearningGoalActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        raw = body.model_dump(exclude_none=True)
        if body.op == "signal":
            return await dispatch.call_json(
                request, method="POST", path="/learning/signal", payload=strip_action_keys(raw, "op")
            )
        return await dispatch.call_json(
            request, method="POST", path="/goal/action", payload=strip_action_keys(raw, "op")
        )

    @router.post("/training/cards", response_model=LearningActionResponse)
    async def learning_training_cards(request: Request, body: LearningCardActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        target = _CARD_OP_PATHS.get(body.op)
        if not target:
            raise unknown_op_error("/v1/learning/training/cards", body.op)
        payload = strip_action_keys(body.model_dump(exclude_none=True), "op")
        return await dispatch.call_json(request, method="POST", path=target, payload=payload)

    @router.post("/training/cards/stream")
    async def learning_training_cards_stream(request: Request, body: LearningCardStreamRequest) -> Response:
        dispatch = get_v1_dispatch(runtime)
        payload = body.model_dump(exclude_none=True)
        return await dispatch.call_stream(
            request, method="POST", path="/training/generate-card/stream", payload=payload
        )

    @router.post("/training/attempts", response_model=LearningActionResponse)
    async def learning_training_attempts(
        request: Request, body: LearningAttemptActionRequest
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        target = _ATTEMPT_OP_PATHS.get(body.op)
        if not target:
            raise unknown_op_error("/v1/learning/training/attempts", body.op)
        payload = strip_action_keys(body.model_dump(exclude_none=True), "op")
        return await dispatch.call_json(request, method="POST", path=target, payload=payload)

    @router.post("/memory/action", response_model=LearningActionResponse)
    async def learning_memory_action(request: Request, body: LearningMemoryActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        route = _MEMORY_OP_ROUTES.get(body.op)
        if not route:
            raise unknown_op_error("/v1/learning/memory/action", body.op)
        payload = strip_action_keys(body.model_dump(exclude_none=True), "op")
        return await dispatch.call_json(request, method=route[0], path=route[1], payload=payload)

    @router.get("/user", response_model=LearningUserResponse)
    async def get_learning_user(
        request: Request,
        section: LearningUserSection,
        workspace_id: str | None = None,
        domain: str | None = None,
        limit: int | None = None,
        include_content: bool | None = None,
        q: str | None = None,
        query: str | None = None,
        kind: str | None = None,
        scope: str | None = None,
        status: str | None = None,
        include_inactive: bool | None = None,
    ) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        path_map = {
            "profile": "/user/profile",
            "capability": "/user/capability",
            "identity_files": "/user/identity-files",
            "memory": "/user/memory",
            "skills": "/user/skills",
            "soul": "/user/soul",
        }
        raw_params: dict[str, Any] = {
            "workspace_id": workspace_id,
            "domain": domain,
            "limit": limit,
            "include_content": include_content,
            "q": q,
            "query": query,
            "kind": kind,
            "scope": scope,
            "status": status,
            "include_inactive": include_inactive,
        }
        params = {k: v for k, v in raw_params.items() if v is not None}
        return await dispatch.call_json(request, method="GET", path=path_map[section], params=params or None)

    @router.post("/user/action", response_model=LearningActionResponse)
    async def learning_user_action(request: Request, body: LearningUserActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        op = body.op
        raw = body.model_dump(exclude_none=True)
        payload = strip_action_keys(raw, "op", "memory_id", "skill_id", "reason")
        if op in {"profile_put", "profile_patch"}:
            method = "PUT" if op == "profile_put" else "PATCH"
            return await dispatch.call_json(request, method=method, path="/user/profile", payload=payload)
        if op == "memory_create":
            return await dispatch.call_json(request, method="POST", path="/user/memory", payload=payload)
        if op in {"memory_update", "memory_patch", "memory_delete", "memory_confirm", "memory_supersede"}:
            mid = _safe_id(body.memory_id, "memory_id")
            if op == "memory_delete":
                params = {
                    k: v
                    for k, v in (("reason", body.reason), ("workspace_id", body.workspace_id), ("session_id", body.session_id))
                    if v is not None
                }
                return await dispatch.call_json(request, method="DELETE", path=f"/user/memory/{mid}", params=params or None)
            sub_map = {
                "memory_update": ("PUT", ""),
                "memory_patch": ("PATCH", ""),
                "memory_confirm": ("POST", "/confirm"),
                "memory_supersede": ("POST", "/supersede"),
            }
            method, suffix = sub_map[op]
            return await dispatch.call_json(request, method=method, path=f"/user/memory/{mid}{suffix}", payload=payload)
        if op in {"skills_create", "skills_put"}:
            method = "POST" if op == "skills_create" else "PUT"
            return await dispatch.call_json(request, method=method, path="/user/skills", payload=payload)
        if op == "skills_delete":
            sid = _safe_id(body.skill_id, "skill_id")
            params = {k: v for k, v in (("workspace_id", body.workspace_id), ("session_id", body.session_id)) if v is not None}
            return await dispatch.call_json(request, method="DELETE", path=f"/user/skills/{sid}", params=params or None)
        if op == "soul_put":
            return await dispatch.call_json(request, method="PUT", path="/user/soul", payload=payload)
        raise unknown_op_error("/v1/learning/user/action", op)
