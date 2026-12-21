"""Workspace/session runtime helpers owned by the workspace vertical slice.

Kept free of any runtime import of ``app.api`` so ``features/*`` slices stay
strictly acyclic beneath the API layer.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, cast, get_args

from app.core.models import ResponseLanguage
from app.features.learning.memory.transfer_skills import normalize_transfer_skill_state_record
from app.features.learning.pedagogy import controls_from_profile, routing_learner_overrides

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

logger = logging.getLogger(__name__)
SUPPORTED_RESPONSE_LANGUAGES = frozenset(get_args(ResponseLanguage))


def current_workspace_id(
    runtime: TrainerRuntime,
    session_id: str | None = None,
    workspace_id: str | None = None,
) -> str:
    return runtime.resolve_workspace_id(session_id=session_id, workspace_id=workspace_id)


def refresh_workspace_sessions(runtime: TrainerRuntime, workspace_id: str) -> None:
    resolved_ws = runtime.repository.resolve_context_id(workspace_id) or workspace_id
    for state in runtime.sessions.values():
        if state.workspace_id != resolved_ws:
            continue
        state.snapshot.context_id = resolved_ws
        state.snapshot.memory = runtime.memory_service.snapshot(resolved_ws)
        state.snapshot.profile = runtime.memory_service.effective_profile(resolved_ws)
        runtime.hydrate_plan_context(state.snapshot, resolved_ws)
        runtime.save_session_state(state.session_id)


def routing_learner_state(runtime: TrainerRuntime, workspace_id: str) -> dict[str, object]:
    memory = runtime.memory_service.snapshot(workspace_id)
    workspace = memory.workspace if isinstance(memory.workspace, dict) else {}
    recent_errors: list[str] = []
    for item in list(memory.learning_outcomes)[-6:]:
        outcome = str(getattr(item, "outcome", "") or "").strip().lower()
        if outcome not in {"fail", "blocked", "repeated_error", "abandoned", "partial"}:
            continue
        focus_area = str(getattr(item, "focus_area", "") or "").strip()
        if focus_area:
            recent_errors.append(focus_area)
        for concept in list(getattr(item, "concepts", []) or [])[:2]:
            cleaned = str(concept or "").strip()
            if cleaned:
                recent_errors.append(cleaned)
    blocker_focus = str(workspace.get("latest_learning_focus_area") or "").strip()
    needs_rescue = bool(
        str(workspace.get("latest_learning_blocker") or "").strip()
        or str(workspace.get("latest_flashcard_recovery_mode") or "").strip()
    )
    overrides = routing_learner_overrides(controls_from_profile(memory.coaching_adaptation))
    transfer = normalize_transfer_skill_state_record(workspace.get("latest_transfer_state"))
    adaptation = memory.coaching_adaptation
    scene_count = 0
    if adaptation is not None:
        scene_count = int(getattr(adaptation, "transfer_scene_count", 0) or 0)
    if transfer and int(transfer.get("scene_count") or 0) > scene_count:
        scene_count = int(transfer.get("scene_count") or 0)
    return {
        "weaknesses": list(memory.weaknesses or []),
        "recent_errors": recent_errors,
        "difficulty_preference": overrides["difficulty_preference"],
        "needs_rescue": bool(overrides["needs_rescue"]) or needs_rescue,
        "active_blockers": [blocker_focus] if blocker_focus and needs_rescue else [],
        "preferred_practice_type": overrides.get("preferred_practice_type"),
        "review_frequency": overrides.get("review_frequency"),
        "material_recommendation": overrides.get("material_recommendation"),
        "transfer_scene_count": scene_count,
        "transfer_state": str((transfer or {}).get("state") or ""),
        "time_budget": overrides.get("time_budget"),
        "project_complexity": overrides.get("project_complexity"),
        "task_urgency": overrides.get("task_urgency"),
    }


def _summary_content_text(value: object) -> str:
    if isinstance(value, dict) and "__trainer_blob__" in value:
        return str(value.get("preview") or "").strip()
    return str(value or "").strip()


def summarize_session_list_payload(payload: dict[str, object]) -> dict[str, object] | None:
    snapshot = payload.get("snapshot")
    messages = list(snapshot.get("messages") or []) if isinstance(snapshot, dict) else []
    latest_user_message = next(
        (
            message
            for message in reversed(messages)
            if isinstance(message, dict)
            and message.get("role") == "user"
            and _summary_content_text(message.get("content"))
        ),
        None,
    )
    latest_assistant_message = next(
        (
            message
            for message in reversed(messages)
            if isinstance(message, dict)
            and message.get("role") == "assistant"
            and _summary_content_text(message.get("content"))
        ),
        None,
    )
    custom_title = str(payload.get("title") or "").strip()
    custom_summary = str(payload.get("summary") or "").strip()
    summary = (
        custom_title
        or custom_summary
        or _summary_content_text((latest_user_message or {}).get("content"))
        or _summary_content_text((latest_assistant_message or {}).get("content"))
        or str(payload.get("workspace_name") or "").strip()
    ).strip()
    if not summary and not messages:
        return None
    updated_at = ""
    if messages:
        last_message = messages[-1]
        if isinstance(last_message, dict):
            updated_at = str(
                last_message.get("created_at") or last_message.get("timestamp") or ""
            ).strip()
    item: dict[str, object] = {
        "session_id": str(payload.get("session_id") or "").strip(),
        "workspace_id": str(payload.get("workspace_id") or "").strip(),
        "workspace_name": str(payload.get("workspace_name") or "").strip(),
        "title": custom_title or summary,
        "summary": custom_summary or summary,
        "message_count": len(messages),
        "updated_at": updated_at or None,
    }
    if latest_user_message is not None:
        item["latest_user_message"] = str(latest_user_message.get("content") or "").strip()
    if latest_assistant_message is not None:
        item["latest_assistant_message"] = str(latest_assistant_message.get("content") or "").strip()
    if isinstance(snapshot, dict):
        parent_session_id = str(
            snapshot.get("parentSessionId") or snapshot.get("parent_session_id") or ""
        ).strip()
        if parent_session_id:
            item["parent_session_id"] = parent_session_id
            item["branch_anchor_message_id"] = str(
                snapshot.get("branchAnchorMessageId")
                or snapshot.get("branch_anchor_message_id")
                or ""
            ).strip() or None
    return item


def _supported_response_language(value: object | None) -> ResponseLanguage | None:
    candidate = str(value or "").strip()
    if candidate in SUPPORTED_RESPONSE_LANGUAGES:
        return cast(ResponseLanguage, candidate)
    return None


def effective_response_language(
    runtime: TrainerRuntime,
    workspace_id: str,
    requested: str | None = None,
    message: str | None = None,
) -> ResponseLanguage | None:
    requested_language = _supported_response_language(requested)
    if requested_language is not None:
        return requested_language
    snapshot = runtime.memory_service.snapshot(workspace_id, readonly=True)
    workspace = snapshot.workspace if isinstance(snapshot.workspace, dict) else {}
    saved_language = _supported_response_language(workspace.get("response_language"))
    if saved_language is not None:
        return saved_language
    gp_fn = getattr(runtime.memory_service, "global_user_profile", None)
    if callable(gp_fn):
        try:
            global_profile = gp_fn()
            global_lang = _supported_response_language(
                getattr(global_profile, "response_language", None)
            )
            if global_lang is not None:
                return global_lang
        except Exception:
            logger.debug("Global response language lookup skipped", exc_info=True)
    if isinstance(message, str) and any("\u3400" <= char <= "\u9fff" for char in message):
        return "zh-CN"
    return None
