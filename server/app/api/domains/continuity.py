"""Consolidated `continuity` domain helpers."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from ...core.models import (
    CoachingState,
    LearningPlan,
    TaskSpec,
    WorkbenchSnapshot,
)
from ...core.workspace_plan_chrome import (
    live_plan_update_persist_chrome,
)
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from ..coach_language_alignment import language_aligned_context_text
from .common import active_plan_stage
from .guided_focus import (
    active_view_owns_turn_lane,
    canonical_focus_for_scenario,
    message_keeps_existing_thread,
    should_preserve_active_thread_for_scenario,
)
from .resources import (
    resolve_turn_focus_hint,
    resource_grounding_turn_prefers_fresh_lane,
    turn_keeps_review_signals,
)

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime

logger = logging.getLogger(__name__)

def should_preserve_active_thread_for_turn(
    resolved_scenario: str,
    active_thread: object | None,
    *,
    message: str | None = None,
    grounding_context: dict[str, object] | None = None,
    active_view: str | None = None,
) -> bool:
    if resource_grounding_turn_prefers_fresh_lane(message, grounding_context):
        return False
    if active_view_owns_turn_lane(active_view):
        return False
    return should_preserve_active_thread_for_scenario(
        resolved_scenario,
        active_thread,
    )


def should_preserve_relationship_continuity_for_turn(
    memory,
    *,
    message: str | None = None,
    grounding_context: dict[str, object] | None = None,
    active_view: str | None = None,
) -> bool:
    if not message_keeps_existing_thread(message):
        return False
    if resource_grounding_turn_prefers_fresh_lane(message, grounding_context):
        return False
    if active_view_owns_turn_lane(active_view):
        return False
    return bool(
        getattr(memory, "active_thread", None)
        or getattr(memory, "learning_outcomes", [])
    )


def _has_synthetic_due_reviews(memory: Any) -> bool:
    due_review_concepts = {
        str(getattr(item, "concept", "") or "").strip().lower()
        for item in (getattr(memory, "due_reviews", None) or [])
    }
    return bool(due_review_concepts) and due_review_concepts.issubset(
        {"new-workspace", "plan-discipline", "resource-grounding"}
    )


def _extract_global_profile_and_maturity(
    runtime: Any,
    memory: Any,
    snapshot: WorkbenchSnapshot | None,
) -> tuple[Any, Any]:
    global_profile = (
        getattr(memory, "global_user_profile", None)
        or (getattr(snapshot, "global_user_profile", None) if snapshot is not None else None)
    )
    maturity = (
        getattr(memory, "user_relationship_maturity", None)
        or (
            getattr(snapshot, "user_relationship_maturity", None)
            if snapshot is not None
            else None
        )
    )
    memory_service = getattr(runtime, "memory_service", None) if runtime is not None else None
    if global_profile is None and memory_service is not None:
        gp_fn = getattr(memory_service, "global_user_profile", None)
        if callable(gp_fn):
            try:
                global_profile = gp_fn()
            except Exception:
                global_profile = None
    if maturity is None and memory_service is not None:
        rm_fn = getattr(memory_service, "user_relationship_maturity", None)
        if callable(rm_fn):
            try:
                maturity = rm_fn()
            except Exception:
                maturity = None
    return global_profile, maturity


def resolve_relationship_and_topic_state(
    *,
    memory: Any,
    snapshot: WorkbenchSnapshot | None,
    fresh_lane: bool,
    has_active_thread: bool,
    synthetic_due_reviews: bool,
    onboarding_scenario: bool = False,
    resource_fresh_lane: bool = False,
    runtime: Any = None,
) -> dict[str, Any]:
    """Split global relationship maturity from local topic-thread state."""
    global_profile, maturity = _extract_global_profile_and_maturity(runtime, memory, snapshot)
    raw_tier = str(getattr(maturity, "tier", "") or "").strip().lower()
    maturity_tier = raw_tier if raw_tier in {"new", "familiar", "long_term"} else "new"

    has_meaningful_global = bool(
        global_profile is not None
        and callable(getattr(global_profile, "has_meaningful_fields", None))
        and global_profile.has_meaningful_fields()
    )
    snapshot_profile = getattr(snapshot, "profile", None) if snapshot is not None else None
    has_legacy_profile = bool(
        snapshot_profile is not None
        and (
            str(getattr(snapshot_profile, "long_term_goal", "") or "").strip()
            or bool(getattr(snapshot_profile, "long_term_goals", None))
            or str(getattr(snapshot_profile, "background", "") or "").strip()
            or bool(getattr(snapshot_profile, "target_project", None))
            or bool(getattr(snapshot_profile, "preferred_libraries", None))
            or getattr(snapshot_profile, "weekly_hours", 4) != 4
        )
    )
    active_mem_count = int(getattr(maturity, "active_memory_count", 0) or 0)
    if active_mem_count == 0:
        active_mem_count = len(getattr(memory, "personal_memory_items", None) or [])
    session_count = int(getattr(maturity, "session_count", 0) or 0)
    workspace_count = int(getattr(maturity, "workspace_count", 0) or 0)
    has_explicit_profile = bool(getattr(maturity, "has_explicit_profile", False)) or has_meaningful_global
    has_workspace_history = bool(
        getattr(memory, "active_thread", None)
        or getattr(memory, "learning_outcomes", None)
        or (getattr(memory, "due_reviews", None) and not synthetic_due_reviews)
    )
    established_user = (
        maturity_tier in {"familiar", "long_term"}
        or has_explicit_profile
        or has_legacy_profile
        or active_mem_count > 0
        or session_count >= 2
        or workspace_count >= 2
        or has_workspace_history
    )

    if established_user:
        relationship_stage = "active"
        if maturity_tier == "new" and (
            has_meaningful_global or active_mem_count > 0 or session_count >= 2
        ):
            maturity_tier = "familiar"
    else:
        relationship_stage = "intake"

    message_count = len(getattr(snapshot, "messages", None) or []) if snapshot is not None else 0
    if fresh_lane:
        topic_thread_state = "fresh_topic"
    elif has_active_thread:
        restored = bool(getattr(snapshot, "session_history_restored", False)) if snapshot is not None else False
        topic_thread_state = "resuming" if (restored or message_count <= 2) else "continuing"
    elif message_count >= 2:
        topic_thread_state = "continuing"
    else:
        topic_thread_state = "fresh_topic"

    first_turn_priority = ""
    if relationship_stage == "intake":
        if onboarding_scenario and snapshot is not None:
            first_turn_priority = "orient, reassure, clarify learner goal and choose one coaching lane"
        else:
            first_turn_priority = "orient, reassure, clarify learner goal and choose one coaching lane"
    elif fresh_lane:
        if resource_fresh_lane:
            first_turn_priority = (
                "answer the grounded library question directly before widening into adjacent coaching"
            )
        else:
            first_turn_priority = (
                "re-anchor on the newly requested coaching lane and keep the first move compact"
            )

    return {
        "global_user_profile": global_profile,
        "user_relationship_maturity": maturity,
        "maturity_tier": maturity_tier,
        "established_user": established_user,
        "topic_thread_state": topic_thread_state,
        "relationship_stage": relationship_stage,
        "first_turn_priority": first_turn_priority,
    }


def _strategy_preference_summary_from_memory(
    memory: Any,
    response_language: str | None,
    *,
    align_text: Any,
) -> str:
    effectiveness = getattr(memory, "teaching_strategy_effectiveness", None) or []
    preferred_strategy = effectiveness[0] if effectiveness else None
    if not isinstance(preferred_strategy, dict):
        return ""
    focus_label = (
        preferred_strategy.get("focus_area")
        or preferred_strategy.get("scenario")
        or "current lane"
    )
    success_count = preferred_strategy.get("success_count")
    total_count = preferred_strategy.get("total_count")
    challenge_level = preferred_strategy.get("challenge_level")
    hint_depth = preferred_strategy.get("hint_depth")
    explanation_mode = preferred_strategy.get("explanation_mode")
    next_step_bias = preferred_strategy.get("next_step_bias")
    return str(
        align_text(
            (
                f"{focus_label}: {success_count}/{total_count} useful outcomes with "
                f"{challenge_level}/{hint_depth}/{explanation_mode}/{next_step_bias}"
            ),
            response_language,
        )
        or ""
    )


def resolve_coach_focus_and_continuity(
    runtime: TrainerRuntime,
    *,
    memory: Any,
    response_language: str | None,
    scenario: str,
    coaching_state: CoachingState | None,
    message: str | None = None,
    task: TaskSpec | None = None,
    plan: LearningPlan | None = None,
    grounding_context: dict[str, object] | None = None,
    snapshot: WorkbenchSnapshot | None = None,
    active_view: str | None = None,
    fresh_lane_override: bool | None = None,
) -> dict[str, Any]:
    """Single shared calculation for continuity, fresh-lane focus, and review signals."""
    active_stage = active_plan_stage(plan)
    persist_chrome = live_plan_update_persist_chrome(
        plan=plan,
        runtime=coach_focus_runtime_from_snapshot(snapshot),
        existing=coach_focus_runtime_from_snapshot(snapshot),
        stage_title=active_stage.title if active_stage else "",
        task_title=task.title if task else "",
    )
    stage_focus = persist_chrome["stage_focus"] or None
    task_focus = persist_chrome["active_task"] or None
    scenario_focus = canonical_focus_for_scenario(scenario, response_language) or ""
    turn_focus_hint = resolve_turn_focus_hint(
        user_message=message,
        task_focus=task_focus,
        stage_focus=stage_focus,
    )
    preserve_active_thread = should_preserve_active_thread_for_turn(
        scenario,
        getattr(memory, "active_thread", None),
        message=message,
        grounding_context=grounding_context,
    )
    keeps_review_signals = turn_keeps_review_signals(
        scenario,
        getattr(snapshot, "teaching_decision", None) if snapshot is not None else None,
    )
    resource_fresh_lane = resource_grounding_turn_prefers_fresh_lane(
        message,
        grounding_context,
    )
    if fresh_lane_override is not None:
        fresh_lane = fresh_lane_override
    else:
        view_owned_lane = False
        if snapshot is not None:
            has_prior_conversation = len(getattr(snapshot, "messages", None) or []) >= 2
            view_owned_lane = bool(
                str(active_view or "").strip().lower() in {"resources", "training", "plan", "progress"}
            )
            guided_domain_pack = scenario in {
                "remote_workspace",
                "debug_loop",
                "function_guidance",
            }
            fresh_lane = view_owned_lane or resource_fresh_lane
            if not preserve_active_thread and (not has_prior_conversation or guided_domain_pack):
                fresh_lane = fresh_lane or scenario != "general" or bool(turn_focus_hint)
        else:
            fresh_lane = not preserve_active_thread and (
                scenario != "general" or bool(turn_focus_hint) or resource_fresh_lane
            )

    suppress_review_signals = fresh_lane and not keeps_review_signals
    lane_focus = (
        turn_focus_hint
        or scenario_focus
        or task_focus
        or stage_focus
        or (coaching_state.summary if coaching_state else "")
    )
    synthetic_due_reviews = _has_synthetic_due_reviews(memory)
    continuity = resolve_relationship_and_topic_state(
        memory=memory,
        snapshot=snapshot,
        fresh_lane=fresh_lane,
        has_active_thread=bool(preserve_active_thread and getattr(memory, "active_thread", None)),
        synthetic_due_reviews=synthetic_due_reviews,
        onboarding_scenario=scenario == "onboarding",
        resource_fresh_lane=resource_fresh_lane,
        runtime=runtime,
    )
    strategy_preference_summary = _strategy_preference_summary_from_memory(
        memory,
        response_language,
        align_text=language_aligned_context_text,
    )
    if fresh_lane:
        strategy_preference_summary = ""
    return {
        "persist_chrome": persist_chrome,
        "active_stage": active_stage,
        "stage_focus": stage_focus,
        "task_focus": task_focus,
        "scenario_focus": scenario_focus,
        "turn_focus_hint": turn_focus_hint,
        "preserve_active_thread": preserve_active_thread,
        "keeps_review_signals": keeps_review_signals,
        "resource_fresh_lane": resource_fresh_lane,
        "fresh_lane": fresh_lane,
        "suppress_review_signals": suppress_review_signals,
        "lane_focus": lane_focus,
        "synthetic_due_reviews": synthetic_due_reviews,
        "strategy_preference_summary": strategy_preference_summary,
        **continuity,
    }
