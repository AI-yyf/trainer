"""Converged `/v1/learning/*` FastAPI routes."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter

from app.core.models import ReviewQueueActionRequest
from app.features.workspace.runtime_helpers import refresh_workspace_sessions

from .schemas import (
    LearningMemoryResponse,
    LearningPlanSummary,
    LearningReviewActionResponse,
    LearningReviewItem,
    LearningReviewQueueResponse,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

#: Snapshot fields derived from owner-wide profile/memory. A workspace running in
#: project memory scope must never receive them: the memory service already filters
#: ``personal_memory_items`` by scope, but these four carry the global profile itself.
_GLOBAL_MEMORY_FIELDS: tuple[str, ...] = (
    "profile",
    "global_user_profile",
    "global_memory",
    "user_relationship_maturity",
)


def build_learning_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/learning", tags=["learning"])

    @router.get("/plan", response_model=LearningPlanSummary)
    def get_learning_plan(workspace_id: str) -> LearningPlanSummary:
        plan = runtime.repository.get_latest_plan(workspace_id)
        if plan is None:
            return LearningPlanSummary(workspace_id=workspace_id)
        return LearningPlanSummary(
            workspace_id=workspace_id,
            active_plan_id=plan.id or None,
            goal=str(plan.objective or plan.summary or plan.title),
            milestone_count=len(plan.stages),
        )

    @router.get("/reviews", response_model=LearningReviewQueueResponse)
    def get_due_reviews(workspace_id: str) -> LearningReviewQueueResponse:
        snapshot = runtime.memory_service.snapshot(workspace_id)
        items = [
            LearningReviewItem(
                concept=item.concept,
                reason=item.reason,
                due_at=item.due_at,
                source=item.source,
                severity=item.severity,
                surface_mode=item.surface_mode,
                task_hint=item.task_hint,
                focus_area=item.focus_area,
                interval_days=item.interval_days,
                evidence_basis=item.evidence_basis,
            )
            for item in snapshot.due_reviews
        ]
        return LearningReviewQueueResponse(
            workspace_id=workspace_id,
            due_count=max(int(snapshot.due_review_count or 0), len(items)),
            items=items,
        )

    @router.get("/memory", response_model=LearningMemoryResponse)
    def get_isolated_memory(workspace_id: str) -> LearningMemoryResponse:
        snapshot = runtime.memory_service.snapshot(workspace_id)
        raw = snapshot.model_dump(mode="json")
        workspace_payload = raw.get("workspace")
        scope = (
            str(workspace_payload.get("memory_scope") or "").strip()
            if isinstance(workspace_payload, dict)
            else ""
        ) or "personal"
        isolated = scope == "project"
        if isolated:
            for leaked in _GLOBAL_MEMORY_FIELDS:
                raw.pop(leaked, None)
        return LearningMemoryResponse(
            workspace_id=workspace_id,
            memory_scope=scope,
            isolated=isolated,
            workspace_memory=raw,
        )

    @router.post("/reviews/action", response_model=LearningReviewActionResponse)
    def apply_learning_review_action(
        request: ReviewQueueActionRequest,
    ) -> LearningReviewActionResponse:
        actions = runtime.memory_service.apply_review_queue_action(
            request.workspace_id,
            concept=request.concept,
            action=request.action,
            scope=request.scope,
            focus_area=request.focus_area,
            task_hint=request.task_hint,
            note=request.note,
            batch_limit=request.batch_limit,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return LearningReviewActionResponse(
            ok=True,
            detail=f"Applied review queue action '{request.action}'.",
            actions=[item.model_dump(mode="json") for item in actions],
        )

    return router
