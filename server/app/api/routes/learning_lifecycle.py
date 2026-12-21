"""Host routes for clearing learning plans, resetting training state, and clearing due reviews.

Non-``/v1/`` lifecycle endpoints shared by VS Code commands and the paired Browser
Side Panel (via ``/browser/chat/plan`` and ``/browser/chat/training/cards``).
Never modifies ``<ProjectRoot>`` or deletes ``<LibraryRoot>`` user files.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from ...core.models import WorkbenchSnapshot
from ...llm.tool_handlers.learning_lifecycle import handle_learning_lifecycle_action
from ...llm.tool_handlers.registry_core import ToolContext
from ..domains.session_snapshot import hydrate_snapshot
from ..domains.state import DomainState, invalidate_turn_memory_snapshot, turn_memory_snapshot
from ..domains.training import effective_response_language
from ..domains.workspace import trusted_write_workspace_id
from ..runtime import TrainerRuntime


class PlanClearRequest(BaseModel):
    workspace_id: str | None = None
    session_id: str | None = None
    reason: str = ""
    stage_id: str | None = None
    response_language: str | None = None


class TrainingResetRequest(BaseModel):
    workspace_id: str | None = None
    session_id: str | None = None
    include_reviews: bool = False
    reason: str = ""
    response_language: str | None = None


class ReviewsClearRequest(BaseModel):
    workspace_id: str | None = None
    session_id: str | None = None
    reason: str = ""
    response_language: str | None = None


def _snapshot_payload_after_mutation(
    runtime: TrainerRuntime,
    domain: DomainState,
    *,
    workspace_id: str,
    session_id: str | None,
    response_language: str | None,
) -> dict[str, Any]:
    invalidate_turn_memory_snapshot(workspace_id)
    target_state = runtime.get_session(session_id) if session_id else None
    if target_state is None or target_state.workspace_id != workspace_id:
        target_state = next(
            (s for s in reversed(list(runtime.sessions.values())) if s.workspace_id == workspace_id),
            None,
        )
    if target_state is not None:
        snapshot = target_state.snapshot
    else:
        snapshot = WorkbenchSnapshot(
            contextId=workspace_id,
            memory=turn_memory_snapshot(runtime, workspace_id, refresh=True),
            profile=runtime.memory_service.effective_profile(workspace_id),
            goal=runtime.goals().current(workspace_id),
        )
        runtime.hydrate_plan_context(snapshot, workspace_id)
    hydrate_snapshot(
        domain,
        snapshot,
        response_language=response_language,
        answer_mode=getattr(snapshot.profile, "answer_policy", None),
        session_workspace_id=workspace_id,
    )
    snapshot.snapshot_revision = runtime.next_snapshot_revision(workspace_id)
    if target_state is not None:
        runtime.save_session_state(target_state.session_id)
    return snapshot.model_dump(mode="json", by_alias=True)


def build_learning_lifecycle_router(
    runtime: TrainerRuntime,
    domain: DomainState,
) -> APIRouter:
    router = APIRouter(tags=["learning-lifecycle"])

    async def _run_lifecycle(
        *,
        action: str,
        workspace_id: str | None,
        session_id: str | None,
        response_language: str | None,
        args: dict[str, Any],
    ) -> dict[str, Any]:
        resolved_ws = trusted_write_workspace_id(
            runtime,
            session_id=session_id,
            workspace_id=workspace_id,
        )
        resolved_lang = effective_response_language(runtime, resolved_ws, response_language) or "en-US"
        ctx = ToolContext(
            runtime=runtime,
            workspace_id=resolved_ws,
            session_id=str(session_id or "").strip(),
            response_language=resolved_lang,
            extra={},
        )
        result = await handle_learning_lifecycle_action(ctx, action, args)
        if result.get("ok") is not True:
            status = 409 if result.get("blocked") else 404
            raise HTTPException(
                status_code=status,
                detail=str(result.get("message") or "Learning state update could not be completed."),
            )
        snapshot_payload = _snapshot_payload_after_mutation(
            runtime,
            domain,
            workspace_id=resolved_ws,
            session_id=session_id,
            response_language=response_language,
        )
        return {
            **result,
            "workspace_id": resolved_ws,
            "snapshot": snapshot_payload,
        }

    @router.post("/plan/clear")
    async def clear_learning_plan(request: PlanClearRequest) -> dict[str, Any]:
        return await _run_lifecycle(
            action="clear_plan",
            workspace_id=request.workspace_id,
            session_id=request.session_id,
            response_language=request.response_language,
            args={
                "reason": request.reason,
                **({"stage_id": request.stage_id} if request.stage_id else {}),
            },
        )

    @router.post("/training/reset")
    async def reset_training_cards(request: TrainingResetRequest) -> dict[str, Any]:
        return await _run_lifecycle(
            action="clear_training",
            workspace_id=request.workspace_id,
            session_id=request.session_id,
            response_language=request.response_language,
            args={
                "reason": request.reason,
                "include_reviews": request.include_reviews,
            },
        )

    @router.post("/training/reviews/clear")
    async def clear_due_reviews(request: ReviewsClearRequest) -> dict[str, Any]:
        return await _run_lifecycle(
            action="clear_reviews",
            workspace_id=request.workspace_id,
            session_id=request.session_id,
            response_language=request.response_language,
            args={"reason": request.reason},
        )

    return router
