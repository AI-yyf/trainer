"""Turn cleanup guards, snapshot refresh synchronization, and formal-plan gating helpers.

Extracted into a focused module so baseline-capped domain orchestrators
(``runtime.py``, ``coach_context.py``, ``session_turn.py``, ``grounding.py``)
stay within their line-count ceilings while guaranteeing:
1. Cleanup turns (clearing plan/training/reviews) never resurrect cleared state
   via post-turn reflection or recovered-plan resume hooks.
2. ``refresh_workspace_sessions`` invalidates turn-memory caches, clears stale
   ``current_task`` / ``plan_runtime_status`` when no live plan remains, and
   advances ``snapshot_revision`` so VS Code and Browser Side Panel sync cleanly.
3. Explicit formal-plan creation requests in chat or Browser Side Panel
   (``intent='plan'`` or natural remake-plan prompts) arm ``formal_plan_mutation``
   without relaxing safety gates in closed-book or browse-only mode.
"""

from __future__ import annotations

from copy import deepcopy
from typing import TYPE_CHECKING, Any

from ...core.models import TurnRequest, WorkbenchSnapshot
from ...core.workspace_scope_runtime import PLAN_RUNTIME_KEY
from ...llm.learning_intent_cues import (
    learning_task_action_label,
    message_requests_formal_plan_creation,
)
from .state import invalidate_turn_memory_snapshot

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime

_PLAN_CLEARING_ACTIONS = frozenset({"clear_learning_state", "clear_plan"})
_REVIEW_CLEARING_ACTIONS = frozenset({"clear_learning_state", "clear_reviews"})


def _succeeded_manage_task_results(
    agent_meta: dict[str, Any] | None,
) -> list[tuple[str, dict[str, Any]]]:
    if not isinstance(agent_meta, dict):
        return []
    results: list[tuple[str, dict[str, Any]]] = []
    call_actions_by_id: dict[str, str] = {}
    events = agent_meta.get("tool_events")
    if isinstance(events, list):
        for item in events:
            if not isinstance(item, dict):
                continue
            tool_name = str(item.get("name") or item.get("tool") or "").strip()
            if tool_name != "manage_learning_task":
                continue
            ev_type = str(item.get("type") or "").strip()
            call_id = str(item.get("id") or "").strip()
            if ev_type == "tool_call":
                raw_args = item.get("arguments") or item.get("args") or {}
                if isinstance(raw_args, dict) and call_id:
                    act = str(raw_args.get("action") or "").strip().lower()
                    if act:
                        call_actions_by_id[call_id] = act
                continue
            raw_result = item.get("result")
            if item.get("ok") is False or (isinstance(raw_result, dict) and raw_result.get("ok") is False):
                continue
            payload = raw_result if isinstance(raw_result, dict) else {}
            action = str(payload.get("action") or "").strip().lower() or call_actions_by_id.get(call_id, "")
            if action:
                results.append((action, payload))
    steps = agent_meta.get("steps")
    if isinstance(steps, list):
        for step in steps:
            if not isinstance(step, dict):
                continue
            for res in step.get("tool_results") or []:
                if not isinstance(res, dict):
                    continue
                if str(res.get("name") or res.get("tool") or "").strip() != "manage_learning_task":
                    continue
                payload = res.get("result") if isinstance(res.get("result"), dict) else res
                if not isinstance(payload, dict) or payload.get("ok") is False:
                    continue
                act = str(payload.get("action") or "").strip().lower()
                if act:
                    results.append((act, payload))
    return results


def _turn_saved_formal_plan(agent_meta: dict[str, Any] | None) -> bool:
    if not isinstance(agent_meta, dict):
        return False
    for item in agent_meta.get("tool_events") or []:
        if not isinstance(item, dict):
            continue
        if str(item.get("name") or item.get("tool") or "").strip() not in {"save_formal_plan", "learning_action"}:
            continue
        raw_res = item.get("result")
        if isinstance(raw_res, dict) and raw_res.get("ok") is True and (
            item.get("name") == "save_formal_plan" or str(raw_res.get("action") or "") == "save_formal_plan"
        ):
            return True
    for step in agent_meta.get("steps") or []:
        if not isinstance(step, dict):
            continue
        for res in step.get("tool_results") or []:
            if not isinstance(res, dict):
                continue
            name = str(res.get("name") or res.get("tool") or "").strip()
            payload = res.get("result") if isinstance(res.get("result"), dict) else res
            if name in {"save_formal_plan", "learning_action"} and isinstance(payload, dict) and payload.get("ok") is True:
                if name == "save_formal_plan" or str(payload.get("action") or "") == "save_formal_plan":
                    return True
    return False


def _is_full_plan_clear(action: str, payload: dict[str, Any]) -> bool:
    if action == "clear_learning_state":
        return True
    if action != "clear_plan":
        return False
    remaining = payload.get("remaining_stages")
    if isinstance(remaining, int) and remaining > 0:
        return False
    return True


def turn_cleared_plan(
    agent_meta: dict[str, Any] | None,
    *,
    runtime: TrainerRuntime | None = None,
    workspace_id: str = "",
) -> bool:
    """Return True only when a full plan clear ran and no plan remains persisted."""
    entries = _succeeded_manage_task_results(agent_meta)
    if not any(_is_full_plan_clear(action, payload) for action, payload in entries):
        return False
    if runtime is not None and workspace_id:
        return runtime.repository.get_latest_plan(workspace_id) is None
    return not _turn_saved_formal_plan(agent_meta)


def reconcile_post_turn_plan_snapshot(
    runtime: TrainerRuntime,
    state: Any,
    agent_meta: dict[str, Any] | None,
) -> None:
    """Keep ``state.snapshot.plan`` truthful after full clear, stage removal, or clear+remake."""
    workspace_id = str(getattr(state, "workspace_id", "") or "").strip()
    if turn_cleared_plan(agent_meta, runtime=runtime, workspace_id=workspace_id):
        state.snapshot.plan = None
        state.snapshot.current_task = None
        state.snapshot.plan_runtime_status = None
        return
    entries = _succeeded_manage_task_results(agent_meta)
    touched_plan = _turn_saved_formal_plan(agent_meta) or any(
        action in _PLAN_CLEARING_ACTIONS for action, _ in entries
    )
    if touched_plan and workspace_id:
        runtime.hydrate_plan_context(state.snapshot, workspace_id)


def should_skip_post_turn_reflection(agent_meta: dict[str, Any] | None) -> bool:
    """Skip post-turn reflection synthesis when this turn explicitly cleared reviews/state."""
    return any(action in _REVIEW_CLEARING_ACTIONS for action, _ in _succeeded_manage_task_results(agent_meta))


def should_skip_recovered_plan_resume(
    request: Any,
    agent_meta: dict[str, Any] | None,
    *,
    runtime: TrainerRuntime | None = None,
    workspace_id: str = "",
) -> bool:
    """Skip recovered-plan resume persistence for formal-plan turns or post-clear turns."""
    return (
        bool(getattr(request, "formal_plan_mutation", False))
        or _turn_saved_formal_plan(agent_meta)
        or turn_cleared_plan(agent_meta, runtime=runtime, workspace_id=workspace_id)
    )


def sync_refreshed_workspace_sessions(
    runtime: TrainerRuntime,
    workspace_id: str,
) -> int:
    """Refresh all resident session snapshots after a plan, training, review, or memory mutation."""
    resolved_workspace_id = runtime.repository.resolve_context_id(workspace_id) or workspace_id
    invalidate_turn_memory_snapshot(resolved_workspace_id)
    if workspace_id != resolved_workspace_id:
        invalidate_turn_memory_snapshot(workspace_id)
    matching_states = [
        state for state in runtime.sessions.values() if state.workspace_id == resolved_workspace_id
    ]
    if not matching_states:
        return 0

    memory = runtime.memory_service.snapshot(resolved_workspace_id)
    profile = runtime.memory_service.effective_profile(resolved_workspace_id)
    workspace_snapshot = WorkbenchSnapshot(
        contextId=resolved_workspace_id,
        memory=memory,
        profile=profile,
        goal=runtime.goals().current(resolved_workspace_id),
    )
    runtime.hydrate_plan_context(workspace_snapshot, resolved_workspace_id)
    ws_meta = workspace_snapshot.memory.workspace if isinstance(workspace_snapshot.memory.workspace, dict) else {}
    has_live_plan_runtime = bool(ws_meta.get(PLAN_RUNTIME_KEY))
    plan_cleared = workspace_snapshot.plan is None and not has_live_plan_runtime
    next_revision = runtime.next_snapshot_revision(resolved_workspace_id)

    for state in matching_states:
        state.snapshot.context_id = resolved_workspace_id
        state.snapshot.memory = deepcopy(workspace_snapshot.memory)
        state.snapshot.profile = deepcopy(workspace_snapshot.profile)
        state.snapshot.plan = deepcopy(workspace_snapshot.plan)
        state.snapshot.goal = deepcopy(workspace_snapshot.goal)
        state.snapshot.global_plan = deepcopy(workspace_snapshot.global_plan)
        state.snapshot.project_plan_link = deepcopy(workspace_snapshot.project_plan_link)
        state.snapshot.snapshot_revision = next_revision
        if plan_cleared:
            state.snapshot.current_task = None
            state.snapshot.plan_runtime_status = None
        runtime.save_session_state(state.session_id)
    return len(matching_states)


def apply_formal_plan_mutation_policy(
    coach_context: dict[str, Any],
    request: Any,
    runtime: TrainerRuntime,
    workspace_id: str,
) -> None:
    """Stamp ``formal_plan_mutation`` and read-only admission facts into ``coach_context``."""
    admission_mode = str(runtime.get_workspace_admission_mode(workspace_id) or "").strip().lower()
    if admission_mode in {"browse", "ignored"}:
        coach_context["admission_mode"] = admission_mode
        coach_context["workspace_read_only"] = True
        return

    explicit_turn = bool(
        isinstance(request, TurnRequest)
        and request.intent == "plan"
        and request.formal_plan_mutation
    )
    explicit_session = bool(
        not isinstance(request, TurnRequest)
        and getattr(request, "formal_plan_mutation", False) is True
    )
    natural_remake = bool(
        coach_context.get("closed_book_assessment") is not True
        and message_requests_formal_plan_creation(str(getattr(request, "message", "") or ""))
    )
    if explicit_turn or explicit_session or natural_remake:
        coach_context["formal_plan_mutation"] = True
        coach_context["allow_coach_only_tools"] = True


def format_tool_event_label(
    tool_name: str,
    arguments: dict[str, Any] | None,
    response_language: str | None,
) -> str | None:
    """Return a 1-Glance localized action label for ``manage_learning_task`` events."""
    if tool_name != "manage_learning_task" or not isinstance(arguments, dict):
        return None
    action = str(arguments.get("action") or "").strip().lower()
    if not action:
        return None
    return learning_task_action_label(action, response_language)
