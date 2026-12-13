"""Stage 4 of build_memory_snapshot: build the workspace payload and item lists."""

from __future__ import annotations

from typing import Any, cast

from ....core.workspace_plan_chrome import leftover_bound_plan_competing_identity_labels
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    select_plan_runtime_for_scope,
)
from .snapshot_support import _localize_plan_runtime_next_after


def _build_snapshot_payload(state: Any, service: Any, workspace_id: str) -> None:
    active_lane_snapshot = state.active_lane_snapshot
    current_focus_context = state.current_focus_context
    plan = state.plan
    resources = state.resources
    structured_service = state.structured_service
    workspace_payload = state.workspace_payload
    workspace_payload.setdefault("workspace_id", workspace_id)
    _localize_plan_runtime_next_after(workspace_payload, current_focus_context)
    user_feedback_items = [
        {
            "kind": item.kind,
            "message": item.message,
            "focus_area": item.focus_area,
            "scenario": item.scenario,
            "training_card_id": item.training_card_id,
            "plan_id": item.plan_id,
            "created_at": item.created_at.isoformat(),
            **({"reply_message_id": item.reply_message_id} if item.reply_message_id else {}),
        }
        for item in active_lane_snapshot.user_feedback[:8]
    ]
    teaching_strategy_items = [
        {
            "key": item.key,
            "scenario": item.scenario,
            "focus_area": item.focus_area,
            "challenge_level": item.challenge_level,
            "hint_depth": item.hint_depth,
            "review_urgency": item.review_urgency,
            "explanation_mode": item.explanation_mode,
            "next_step_bias": item.next_step_bias,
            "success_count": item.success_count,
            "failure_count": item.failure_count,
            "total_count": item.total_count,
            "last_outcome": item.last_outcome,
            "last_summary": item.last_summary,
            "last_verified_result": item.last_verified_result,
            "last_updated_at": item.last_updated_at.isoformat(),
        }
        for item in active_lane_snapshot.teaching_strategy_effectiveness[:6]
    ]
    learning_outcome_items = [
        {
            "concept": item.concept,
            "outcome": item.outcome,
            "summary": item.summary,
            "checks": list(item.checks),
            "missing_requirements": list(item.missing_requirements),
            "repetition_count": item.repetition_count,
            "action_type": item.action_type,
            "updated_at": item.updated_at.isoformat(),
        }
        for item in active_lane_snapshot.learning_outcomes[:8]
    ]
    recovered = select_plan_runtime_for_scope(
        workspace_payload.get(PLAN_RUNTIME_KEY) or workspace_payload.get("latestPlanRuntime"),
        workspace_id,
    )
    teaching_asset_items = service.list_teaching_assets(workspace_id=workspace_id)
    training_card_items = service.get_cards(workspace_id)
    leftover_plans: list[Any] | tuple[Any, ...] | None = []
    list_plans = getattr(service.repository, "list_plans", None)
    if callable(list_plans):
        leftover_plans = cast("list[Any]", list_plans(workspace_id))
    competing_identity = leftover_bound_plan_competing_identity_labels(
        plan=plan,
        runtime=recovered if isinstance(recovered, dict) else {},
        existing=recovered if isinstance(recovered, dict) else {},
        card_titles=[
            str(getattr(card, "title", "") or "")
            for card in training_card_items
        ],
        leftover_plans=leftover_plans,
    )
    if competing_identity:
        resources = [
            item
            for item in resources
            if str(getattr(item, "name", "") or getattr(item, "title", "") or "").strip()
            not in competing_identity
        ]
    dependency_mastery = service._drills._dependency_mastery_snapshots(structured_service)
    flash_deck = structured_service._flash_deck or (
        service._drills._build_flash_deck_snapshot(structured_service) if dependency_mastery else None
    )
    state.dependency_mastery = dependency_mastery
    state.flash_deck = flash_deck
    state.learning_outcome_items = learning_outcome_items
    state.recovered = recovered
    state.resources = resources
    state.teaching_asset_items = teaching_asset_items
    state.teaching_strategy_items = teaching_strategy_items
    state.training_card_items = training_card_items
    state.user_feedback_items = user_feedback_items
