"""Consolidated `session_turn` domain helpers."""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, cast
from uuid import uuid4

from fastapi import HTTPException

from ...core.models import (
    AgentMeta,
    ChatMessage,
    CoachScenario,
    CoachTurnSummary,
    EvaluateCurrentFileRequest,
    LatestTokenUsage,
    SessionMessageRequest,
    SessionMessageResponse,
    SuggestedAction,
    TaskSpecifyRequest,
    TurnMemoryUpdate,
    TurnRequest,
    WorkbenchSnapshot,
)
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from ...core.workspace_scope_runtime import (
    leftover_formal_plan_is_live_for_fill,
    stamp_produced_workspace_record,
)
from ...core.workspace_snapshot_overlay import (
    live_task_converted_copy,
    live_task_picked_copy,
)
from ...features.learning.memory import collect_turn_memory_updates, current_turn_memory_updates
from ...features.learning.pedagogy.convergence_context import attach_productivity_convergence
from ...llm.harness import build_latest_token_usage
from ...llm.prompts import infer_coaching_scenario as infer_message_coaching_scenario
from ...platform.text import (
    localized_text,
    normalized_object_mapping,
    supported_response_language,
)
from ..coach_language_alignment import language_aligned_coaching_state_payload
from ..coach_text_sanitizer import (
    repair_legacy_assistant_messages,
    sanitize_visible_coach_reply_content,
    strip_visible_next_step_prefix,
)
from ..router_support import (
    _resolve_agent_loop_enabled,
    _stamp_library_sandbox_work,
    register_request_workspace_path,
)
from ..routes.core_evaluation import (
    advance_plan_after_evaluation,
    clean_active_thread_task,
    persist_evaluation_learning_loop,
    update_snapshot_plan_from_turn,
)
from .coach_context import build_coach_context, resolve_coach_turn, with_runtime_coach_context
from .common import (
    GUIDED_VISIBLE_REPAIR_SCENARIOS,
    PROVIDER_REPLY_STOP_REASONS,
    apply_attachment_delivery_metadata,
    build_resume_thread_text,
    describe_request_attachment_delivery,
    message_requests_explicit_explanation_or_example,
    normalize_current_file_payload,
    request_resource_ids,
    summarize_review_queue,
)
from .continuity import (
    should_preserve_active_thread_for_turn,
)
from .grounding import (
    apply_grounding_decision,
    apply_next_step_grounding_policy,
    formal_plan_commit_missing_next_step,
    formal_plan_commit_missing_reply,
    formal_plan_commit_verified,
    grounding_decision_from_payload,
    grounding_response_coach_turn,
    persist_recovered_plan_resume_after_turn,
    repair_generic_finalize_next_step,
    requires_formal_plan_commit,
    resolve_turn_grounding_async,
    turn_history_text,
)
from .guided_focus import (
    build_guided_lane_stable_visible_reply,
    build_local_sequence_visible_fallback,
    extract_focus_hint_from_message,
    guided_focus_display_value,
    guided_lane_visible_reply_has_foreign_markers,
    guided_lane_visible_reply_is_generic,
    repair_guided_lane_memory_snapshot_for_response,
)
from .plan_status import attach_plan_runtime_status
from .provider_recovery import (
    build_coaching_service,
    ensure_agent_tools_ready,
    ensure_coach_provider_ready,
    honest_suggested_actions_without_usable_provider,
    honest_unusable_provider_coach_turn,
    provider_is_live_usable,
)
from .resources import (
    apply_auto_resource_agent_evidence,
    auto_resource_lookup_tool_events,
    build_grounded_resource_contract_visible_fallback,
    compose_resource_context,
    grounded_resource_contract_needs_repair,
    persist_external_references_as_background,
    should_attach_auto_resource_events,
)
from .session_snapshot import hydrate_snapshot, persist_turn_reflection, review_aware_next_task
from .state import (
    CoachTurnPayload,
    invalidate_turn_memory_snapshot,
    scoped_turn_memory_cache,
    turn_memory_snapshot,
)
from .stream_ops import (
    build_conversation_history,
    coach_turn_mapping,
    extract_coach_turn_payload,
    operation_reliability_record,
)
from .training import (
    answer_mode_preference_for_persistence,
    effective_response_language,
    frozen_plan_mutation_notice,
    infer_coaching_scenario,
    infer_learner_signal,
    profile_with_teaching_style,
    request_with_workspace_defaults,
    resolved_profile,
    workspace_preferences,
)
from .training_activation import (
    guarantee_guided_learn_first_training_card,
    sync_live_selected_training_card_snapshot,
)
from .turn_metadata import (
    apply_agent_meta_to_coaching_state,
    apply_guided_lane_visible_fallback,
    apply_guided_training_visible_fallback,
    build_assistant_metadata,
    build_turn_summary,
    build_user_message_metadata,
)
from .turn_summary import (
    build_empty_response_visible_reply,
    consume_provider_empty_reply_override,
    consume_provider_reply_failure_override,
    merge_agent_finalize_into_coach_turn,
)
from .workspace import (
    closed_loop_return_blocks_task_mint,
    current_workspace_id,
    honest_suggested_actions_without_live_object,
    leftover_frozen_blocks_turn_generation,
    leftover_plan_state_fields,
    leftover_runtime_for_workspace,
    live_formal_plan_for_explicit_task_next,
    pressure_without_live_object_blocks_mint,
    streak_without_live_object_blocks_mint,
)

if TYPE_CHECKING:
    from .state import DomainState

logger = logging.getLogger(__name__)


def _refresh_coach_context_for_response(
    domain: DomainState,
    *,
    state: Any,
    request: TurnRequest | SessionMessageRequest,
    snapshot_for_response: WorkbenchSnapshot,
) -> dict[str, Any]:
    refreshed_resource_context = compose_resource_context(
        domain.runtime,
        state.workspace_id,
        request_resource_ids(request),
        message=request.message,
        resource_composer_intent=request.resource_composer_intent,
    )
    from ...features.learning.pedagogy.convergence_context import attach_productivity_convergence
    ctx = build_coach_context(domain.runtime, snapshot_for_response, refreshed_resource_context, message=request.message, active_view=request.active_view, current_file=getattr(request, "current_file", None), response_language=request.response_language, plan_runtime_recovery=getattr(request, "plan_runtime_recovery", None))
    attach_productivity_convergence(ctx, messages=snapshot_for_response.messages, event_ledger=getattr(domain.runtime, "event_ledger", None), workspace_id=state.workspace_id, answer_mode=str(getattr(request, "answer_mode", "") or ""))
    if pressure_without_live_object_blocks_mint(
        domain.runtime,
        state.workspace_id,
        snapshot=snapshot_for_response,
        current_task=snapshot_for_response.current_task,
        current_plan=snapshot_for_response.plan,
        message=getattr(request, "message", None),
    ):
        ctx["pressure_blocks_live_object_mint"] = True
    if streak_without_live_object_blocks_mint(
        domain.runtime,
        state.workspace_id,
        snapshot=snapshot_for_response,
        current_task=snapshot_for_response.current_task,
        current_plan=snapshot_for_response.plan,
    ):
        ctx["streak_blocks_live_object_mint"] = True
    if live_formal_plan_for_explicit_task_next(domain.runtime, state.workspace_id) is not None:
        ctx["live_formal_plan_for_task_mint"] = True
    if closed_loop_return_blocks_task_mint(domain.runtime, state.workspace_id):
        ctx["closed_loop_return_blocks_task_mint"] = True
    return ctx


def _resolve_latest_token_usage_model(
    raw_usage: LatestTokenUsage | dict[str, Any] | None,
    agent_meta: dict[str, object] | None,
) -> LatestTokenUsage | None:
    if isinstance(raw_usage, LatestTokenUsage):
        return raw_usage
    candidate: Any = raw_usage
    if candidate is None and isinstance(agent_meta, dict):
        candidate = agent_meta.get("latest_token_usage")
    if isinstance(candidate, LatestTokenUsage):
        return candidate
    if isinstance(candidate, dict):
        normalized = build_latest_token_usage(candidate)
        if normalized is not None:
            return LatestTokenUsage.model_validate(normalized)
    return None


def _collect_turn_memory_update_models(
    explicit_updates: list[dict[str, Any]] | None,
    agent_meta: dict[str, object] | None,
) -> list[TurnMemoryUpdate]:
    merged: dict[str, dict[str, str]] = {}

    def _add(raw: Any, default_action: Literal["added", "updated"] = "added") -> None:
        if not isinstance(raw, dict):
            return
        item_id = str(raw.get("id") or "").strip()
        content = " ".join(str(raw.get("content") or "").split()).strip()[:240]
        if not item_id or not content:
            return
        kind = str(raw.get("kind") or "preference").strip() or "preference"
        raw_action = str(raw.get("action") or default_action).strip().lower()
        action: Literal["added", "updated"] = "updated" if raw_action == "updated" else "added"
        existing = merged.get(item_id)
        if existing is not None:
            existing["kind"] = kind
            existing["content"] = content
            if existing["action"] != "added":
                existing["action"] = action
        else:
            merged[item_id] = {"id": item_id, "kind": kind, "content": content, "action": action}

    for entry in explicit_updates or []:
        _add(entry)
    for entry in current_turn_memory_updates():
        _add(entry)
    if isinstance(agent_meta, dict):
        raw_tool_events = agent_meta.get("tool_events")
        for event in raw_tool_events if isinstance(raw_tool_events, list) else ():
            if not isinstance(event, dict) or str(event.get("type") or "") != "tool_result":
                continue
            result = event.get("result")
            if not isinstance(result, dict) or result.get("ok") is not True or result.get("saved") is not True:
                continue
            tool_name = str(event.get("name") or "").strip()
            tool_action = str(result.get("action") or "").strip().lower()
            if tool_name in {"remember_personal_memory", "learning_action"} and (
                tool_name == "remember_personal_memory"
                or tool_action in {"", "remember_personal_memory"}
            ):
                item = result.get("item")
                if isinstance(item, dict):
                    _add(item, default_action="added")

    return [
        TurnMemoryUpdate.model_validate(record)
        for record in list(merged.values())[:12]
    ]


_VISIBLE_FALLBACK_STOP_REASONS = frozenset({
    "empty_response",
    "timeout",
    "provider_error",
    "agent_error",
    "streaming_unavailable",
})


def _needs_guided_visible_fallback(
    reply: str | None,
    agent_meta: dict[str, Any] | None,
) -> bool:
    """Only allow template fallbacks for genuinely empty or failed provider outputs."""
    if not str(reply or "").strip():
        return True
    if not isinstance(agent_meta, dict):
        return False
    if agent_meta.get("fell_back") is True:
        return True
    stop_reason = str(agent_meta.get("stop_reason") or "").strip().lower()
    return stop_reason in _VISIBLE_FALLBACK_STOP_REASONS


def build_session_response(domain: DomainState, 
    *,
    state,
    request: TurnRequest | SessionMessageRequest,
    reply_content: str,
    artifacts: dict[str, object],
    suggested_actions: list[dict[str, object]],
    scenario: str,
    learner_signal: str,
    coach_turn_data: dict[str, object] | None = None,
    response_snapshot: WorkbenchSnapshot | None = None,
    agent_meta: dict[str, object] | None = None,
    attachment_delivery: dict[str, object] | None = None,
    streamed_prefix: str = "",
    latest_token_usage: LatestTokenUsage | dict[str, Any] | None = None,
    memory_updates: list[dict[str, Any]] | None = None,
    reasoning_duration_ms: int | None = None,
) -> SessionMessageResponse:
    if isinstance(agent_meta, dict):
        agent_meta = {key: value for key, value in agent_meta.items() if value is not None}
    resolved_token_usage = _resolve_latest_token_usage_model(latest_token_usage, agent_meta)
    resolved_memory_updates = _collect_turn_memory_update_models(memory_updates, agent_meta)
    resolved_reasoning_duration_ms: int | None = (
        reasoning_duration_ms
        if isinstance(reasoning_duration_ms, int)
        and not isinstance(reasoning_duration_ms, bool)
        and reasoning_duration_ms >= 0
        else None
    )
    if resolved_reasoning_duration_ms is None and isinstance(agent_meta, dict):
        raw_rd = agent_meta.get("reasoning_duration_ms")
        if isinstance(raw_rd, int) and not isinstance(raw_rd, bool) and raw_rd >= 0:
            resolved_reasoning_duration_ms = raw_rd
    snapshot_for_response = response_snapshot if response_snapshot is not None else state.snapshot
    if resolved_token_usage is not None:
        state.snapshot.latest_token_usage = resolved_token_usage
        snapshot_for_response.latest_token_usage = resolved_token_usage
    snapshot_for_response.snapshot_revision = domain.runtime.next_snapshot_revision(state.workspace_id)
    repair_legacy_assistant_messages(snapshot_for_response, request.response_language)
    response_scenario = scenario
    fresh_lane_coach_turn = False
    if isinstance(coach_turn_data, dict):
        coach_turn_scenario = str(coach_turn_data.get("scenario") or "").strip()
        coach_context = coach_turn_data.get("coach_context")
        fresh_lane_coach_turn = (
            isinstance(coach_context, dict)
            and str(coach_context.get("history_mode") or "").strip().lower() == "fresh_lane"
        )
        if fresh_lane_coach_turn and coach_turn_scenario == "general":
            response_scenario = "general"
        elif coach_turn_scenario and coach_turn_scenario != "general" and response_scenario == "general":
            response_scenario = coach_turn_scenario
    if isinstance(agent_meta, dict):
        agent_scenario = str(agent_meta.get("scenario") or "").strip()
        if (
            not fresh_lane_coach_turn
            and agent_scenario
            and agent_scenario != "general"
            and response_scenario == "general"
        ):
            response_scenario = agent_scenario
    refreshed_coach_turn_data = coach_turn_data
    if isinstance(coach_turn_data, dict):
        raw_coach_ctx = coach_turn_data.get("coach_context")
        original_turn_summary = (
            coach_turn_data.get("coach_turn")
            if isinstance(coach_turn_data.get("coach_turn"), CoachTurnSummary)
            else None
        )
        if isinstance(raw_coach_ctx, dict):
            refreshed_coach_context: dict[str, Any] = {str(k): v for k, v in raw_coach_ctx.items()}
        else:
            refreshed_coach_context = _refresh_coach_context_for_response(
                domain,
                state=state,
                request=request,
                snapshot_for_response=snapshot_for_response,
            )
        if getattr(request, "goal_mode", False):
            refreshed_coach_context["goal_mode"] = True
        refreshed_coach_turn_data = {
            "scenario": response_scenario,
            "learner_signal": learner_signal,
            "artifacts": artifacts,
            "suggested_actions": suggested_actions,
            "coach_context": refreshed_coach_context,
            "coach_turn": (
                original_turn_summary
                if original_turn_summary is not None
                else build_turn_summary(
                    domain.runtime,
                    snapshot=snapshot_for_response,
                    scenario=response_scenario,
                    learner_signal=learner_signal,
                    artifacts=artifacts,
                    suggested_actions=suggested_actions,
                    coach_context=refreshed_coach_context,
                    response_language=request.response_language,
                )
            ),
        }
    if isinstance(agent_meta, dict):
        refreshed_coach_turn_data = merge_agent_finalize_into_coach_turn(
            refreshed_coach_turn_data,
            summary=agent_meta.get("summary"),
            next_step=agent_meta.get("next_step"),
            blocker=agent_meta.get("blocker"),
            resume_thread=agent_meta.get("resume_thread") or agent_meta.get("resumeThread"),
            decision=agent_meta.get("decision"),
            teaching_note=agent_meta.get("teaching_note") or agent_meta.get("teachingNote"),
            confidence=agent_meta.get("confidence"),
            evidence=agent_meta.get("evidence"),
        )
        normalized_agent_summary = str(agent_meta.get("summary") or "").strip()
        normalized_agent_next_step = strip_visible_next_step_prefix(
            agent_meta.get("next_step") or ""
        )
        resume_thread = str(
            agent_meta.get("resume_thread") or agent_meta.get("resumeThread") or ""
        ).strip()
        if (
            normalized_agent_next_step
            and normalized_agent_summary
            and (not resume_thread or normalized_agent_next_step not in resume_thread)
        ):
            resume_thread = build_resume_thread_text(
                normalized_agent_summary,
                normalized_agent_next_step,
                response_language=request.response_language,
            )
            agent_meta = dict(agent_meta)
            agent_meta["resume_thread"] = resume_thread
        if str(agent_meta.get("stop_reason") or "").strip() == "coach_finalize":
            if resume_thread and state.snapshot.coaching_state:
                state.snapshot.coaching_state = state.snapshot.coaching_state.model_copy(
                    update={"resume_thread": resume_thread}
                )
            if resume_thread and isinstance(refreshed_coach_turn_data, dict):
                coach_context = refreshed_coach_turn_data.get("coach_context")
                if isinstance(coach_context, dict):
                    coach_context["resume_thread"] = resume_thread
                refreshed_coach_turn_data = merge_agent_finalize_into_coach_turn(
                    refreshed_coach_turn_data,
                    resume_thread=resume_thread,
                )
        if (
            str(agent_meta.get("stop_reason") or "").strip() == "empty_response"
            and agent_meta.get("local_sequence_fallback") is not True
        ):
            reply_content = build_empty_response_visible_reply(
                summary=agent_meta.get("summary"),
                next_step=agent_meta.get("next_step"),
                response_language=request.response_language,
            )
    from ...llm.coaching_replies import preserve_streamed_reply_prefix

    raw_reply_before_repairs = reply_content
    allow_template_fallback = _needs_guided_visible_fallback(reply_content, agent_meta)
    if allow_template_fallback:
        candidate_reply, refreshed_coach_turn_data, repaired_agent_meta, _guided_lane_repaired = (
            apply_guided_lane_visible_fallback(
                reply=reply_content,
                scenario=response_scenario,
                learner_message=getattr(request, "message", None),
                response_language=request.response_language,
                coach_turn=refreshed_coach_turn_data,
                agent_meta=agent_meta,
            )
        )
    else:
        candidate_reply = reply_content
        repaired_agent_meta = agent_meta
    sanitized_candidate = sanitize_visible_coach_reply_content(candidate_reply, request.response_language)
    reply_content = preserve_streamed_reply_prefix(streamed_prefix, sanitized_candidate, raw_reply_before_repairs, response_language=request.response_language)
    if "trainer-image://" in reply_content:
        from ...llm.image_generation import resolve_generated_images_in_text
        reply_content = resolve_generated_images_in_text(reply_content, domain.runtime)
    agent_meta = repaired_agent_meta or None
    # T-0027/T-0035/T-0048 repair — see repair_generic_finalize_next_step.
    refreshed_coach_turn_data = repair_generic_finalize_next_step(
        reply_content,
        agent_meta,
        refreshed_coach_turn_data,
        response_language=request.response_language,
    )
    if (
        allow_template_fallback
        and not message_requests_explicit_explanation_or_example(getattr(request, "message", None))
        and str(response_scenario or "").strip().lower() in GUIDED_VISIBLE_REPAIR_SCENARIOS
        and (
            guided_lane_visible_reply_is_generic(reply_content)
            or guided_lane_visible_reply_has_foreign_markers(
                reply_content,
                scenario=response_scenario,
            )
        )
    ):
        coach_context = (
            normalized_object_mapping(refreshed_coach_turn_data.get("coach_context"))
            if isinstance(refreshed_coach_turn_data, dict)
            else None
        )
        stable_reply = build_guided_lane_stable_visible_reply(
            scenario=response_scenario,
            response_language=request.response_language,
            coach_context=coach_context,
        )
        if stable_reply is not None:
            reply_content = preserve_streamed_reply_prefix(
                streamed_prefix,
                stable_reply["reply"],
                reply_content,
                response_language=request.response_language,
            )
            stabilized_agent_meta = dict(agent_meta or {})
            stabilized_agent_meta["summary"] = stable_reply["summary"]
            stabilized_agent_meta["next_step"] = stable_reply["next_step"]
            stabilized_agent_meta["teaching_note"] = stable_reply["teaching_note"]
            stabilized_agent_meta["resume_thread"] = stable_reply["resume_thread"]
            stabilized_agent_meta["scenario"] = str(response_scenario or "").strip() or "general"
            stabilized_agent_meta["guided_lane_visible_repaired"] = True
            agent_meta = stabilized_agent_meta
            if isinstance(refreshed_coach_turn_data, dict):
                refreshed_coach_turn_data = merge_agent_finalize_into_coach_turn(
                    {
                        **refreshed_coach_turn_data,
                        "scenario": str(response_scenario or "").strip() or "general",
                    },
                    summary=stable_reply["summary"],
                    next_step=stable_reply["next_step"],
                    blocker=stabilized_agent_meta.get("blocker"),
                    resume_thread=stable_reply["resume_thread"],
                    decision=stabilized_agent_meta.get("decision"),
                    teaching_note=stable_reply["teaching_note"],
                    confidence=stabilized_agent_meta.get("confidence"),
                    evidence=stabilized_agent_meta.get("evidence"),
                )
    plan_commit_verified = formal_plan_commit_verified(domain.runtime, 
        state=state,
        request=request,
        agent_meta=agent_meta,
    )
    if requires_formal_plan_commit(request) and not plan_commit_verified:
        missing_notice = formal_plan_commit_missing_reply(request.response_language)
        if streamed_prefix:
            reply_content = (
                f"{streamed_prefix.rstrip()}\n\n{missing_notice}"
                if missing_notice not in streamed_prefix
                else streamed_prefix
            )
        else:
            reply_content = missing_notice
        next_step = formal_plan_commit_missing_next_step(request.response_language)
        blocker = localized_text(
            "The model did not complete the required save_formal_plan tool call, so no formal plan was committed.",
            "模型没有完成必须的 save_formal_plan 工具调用，因此没有正式计划被提交。",
            request.response_language,
        )
        agent_meta = {
            **(agent_meta or {}),
            "agentic": True,
            "formal_plan_commit": "missing",
            "stop_reason": "formal_plan_commit_missing",
            "summary": blocker,
            "next_step": next_step,
            "blocker": blocker,
        }
        refreshed_coach_turn_data = merge_agent_finalize_into_coach_turn(
            refreshed_coach_turn_data,
            summary=blocker,
            next_step=next_step,
            blocker=blocker,
        )
    if isinstance(agent_meta, dict):
        apply_agent_meta_to_coaching_state(
            snapshot_for_response,
            agent_meta,
            response_scenario=response_scenario,
        )
        if snapshot_for_response is not state.snapshot:
            apply_agent_meta_to_coaching_state(
                state.snapshot,
                agent_meta,
                response_scenario=response_scenario,
            )
    repaired_memory_snapshot = repair_guided_lane_memory_snapshot_for_response(
        snapshot_for_response.memory,
        scenario=response_scenario,
        response_language=request.response_language,
        learner_message=getattr(request, "message", None),
    )
    if repaired_memory_snapshot is not snapshot_for_response.memory:
        snapshot_for_response.memory = repaired_memory_snapshot
        if snapshot_for_response is not state.snapshot:
            state.snapshot.memory = repair_guided_lane_memory_snapshot_for_response(
                state.snapshot.memory,
                scenario=response_scenario,
                response_language=request.response_language,
                learner_message=getattr(request, "message", None),
            )
    assistant_reply = ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="assistant",
        content=reply_content,
        timestamp=datetime.now(UTC),
        metadata=build_assistant_metadata(domain.runtime, 
            request,
            artifacts,
            snapshot_for_response,
            snapshot_for_response.coaching_state.summary if snapshot_for_response.coaching_state else None,
            refreshed_coach_turn_data,
            agent_meta,
            attachment_delivery,
        ),
    )
    state.snapshot.messages.append(assistant_reply)
    # Make the matching session durable before its replay-only trace is committed.
    domain.runtime.save_session_state(state.session_id)
    if isinstance(agent_meta, dict) and agent_meta.get("agentic") is True:
        checkpoint = domain.runtime.record_agent_turn_checkpoint(
            state=state,
            request=request,
            assistant_reply=assistant_reply,
            agent_meta=agent_meta,
            coach_turn_data=refreshed_coach_turn_data,
        )
        agent_meta = dict(agent_meta)
        agent_meta["checkpoint_id"] = str(checkpoint.get("checkpoint_id") or "")
        recovery = checkpoint.get("recovery")
        agent_meta["recovery_available"] = bool(
            recovery.get("recovery_available") if isinstance(recovery, dict) else False
        )
        assistant_reply.metadata["agent_checkpoint"] = {
            "checkpoint_id": agent_meta["checkpoint_id"],
            "recovery_available": agent_meta["recovery_available"],
        }
    domain.runtime.memory_service.record_session_message(
        state.session_id,
        f"assistant: {assistant_reply.content}",
        workspace_id=state.workspace_id,
    )
    update_snapshot_plan_from_turn(domain.runtime, 
        state=state,
        reply_content=reply_content,
        coach_turn=refreshed_coach_turn_data,
        allow_formal_plan_mutation=bool(
            requires_formal_plan_commit(request) and plan_commit_verified
        ),
    )
    state.snapshot.plan_runtime_status = attach_plan_runtime_status(
        domain.runtime,
        workspace_id=state.workspace_id,
        snapshot=state.snapshot,
        response_language=request.response_language,
        profile=state.snapshot.profile,
        coach_turn=refreshed_coach_turn_data,
        agent_meta=agent_meta,
    )
    if snapshot_for_response is state.snapshot:
        response_payload_snapshot = state.snapshot.model_copy(deep=True)
    else:
        response_payload_snapshot = snapshot_for_response.model_copy(deep=True)
        response_payload_snapshot.messages.append(assistant_reply)
        response_payload_snapshot.plan_runtime_status = attach_plan_runtime_status(
            domain.runtime,
            workspace_id=state.workspace_id,
            snapshot=response_payload_snapshot,
            response_language=request.response_language,
            profile=response_payload_snapshot.profile,
            coach_turn=refreshed_coach_turn_data,
            agent_meta=agent_meta,
        )
        response_payload_snapshot.memory = response_payload_snapshot.memory.model_copy(
            update={
                "due_reviews": [],
                "due_review_count": 0,
            }
        )
        response_payload_snapshot.review_queue_summary = summarize_review_queue(
            [],
            request.response_language,
        )
        response_payload_snapshot.next_review_due = None
        response_payload_snapshot.memory = repair_guided_lane_memory_snapshot_for_response(
            response_payload_snapshot.memory,
            scenario=response_scenario,
            response_language=request.response_language,
            learner_message=getattr(request, "message", None),
        )
    if response_payload_snapshot.coaching_state is not None:
        aligned_coaching_state_payload = language_aligned_coaching_state_payload(
            response_payload_snapshot.coaching_state.model_dump(),
            request.response_language,
        )
        if isinstance(aligned_coaching_state_payload, dict):
            response_payload_snapshot.coaching_state = type(
                response_payload_snapshot.coaching_state
            ).model_validate(aligned_coaching_state_payload)
    domain.runtime.save_session_state(state.session_id)
    raw_response_coach_turn = (
        refreshed_coach_turn_data.get("coach_turn")
        if isinstance(refreshed_coach_turn_data, dict)
        else None
    )
    response_coach_context = (
        normalized_object_mapping(refreshed_coach_turn_data.get("coach_context"))
        if isinstance(refreshed_coach_turn_data, dict)
        else None
    )
    if isinstance(raw_response_coach_turn, CoachTurnSummary):
        response_coach_turn = raw_response_coach_turn
    else:
        response_coach_turn = build_turn_summary(domain.runtime, 
            snapshot=response_payload_snapshot,
            scenario=response_scenario,
            learner_signal=learner_signal,
            artifacts=artifacts,
            suggested_actions=suggested_actions,
            coach_context=response_coach_context,
            response_language=request.response_language,
        )
    if isinstance(agent_meta, dict):
        raw_agent_evidence = agent_meta.get("evidence")
        agent_turn_update = {
            key: value
            for key, value in {
                "summary": str(agent_meta.get("summary") or "").strip(),
                "next_step": strip_visible_next_step_prefix(agent_meta.get("next_step") or ""),
                "resume_thread": str(
                    agent_meta.get("resume_thread") or agent_meta.get("resumeThread") or ""
                ).strip(),
                "decision": str(agent_meta.get("decision") or "").strip(),
                "blocker": str(agent_meta.get("blocker") or "").strip(),
                "teaching_note": str(
                    agent_meta.get("teaching_note") or agent_meta.get("teachingNote") or ""
                ).strip(),
                "confidence": str(agent_meta.get("confidence") or "").strip(),
                "evidence": [
                    str(item).strip()
                    for item in raw_agent_evidence
                    if str(item).strip()
                ]
                if isinstance(raw_agent_evidence, list)
                else [],
            }.items()
            if value
        }
        response_coach_turn = response_coach_turn.model_copy(update=agent_turn_update)
    for flag in (
        "pressure_blocks_live_object_mint",
        "streak_blocks_live_object_mint",
        "closed_loop_return_blocks_task_mint",
    ):
        if isinstance(response_coach_context, dict) and response_coach_context.get(flag) is True:
            agent_meta = dict(agent_meta) if isinstance(agent_meta, dict) else {"agentic": False}
            agent_meta[flag] = True
    suggested_actions = honest_suggested_actions_without_live_object(domain, 
        suggested_actions,
        workspace_id=state.workspace_id,
        response_language=request.response_language,
        snapshot=snapshot_for_response,
        current_task=snapshot_for_response.current_task,
        current_plan=snapshot_for_response.plan,
        current_evaluation=snapshot_for_response.evaluation,
        message=getattr(request, "message", None),
        scenario=str(response_scenario or "general"),
    )
    response_suggested_actions = [
        SuggestedAction.model_validate(action) for action in suggested_actions
    ]
    response_cached_grounding_decision = grounding_decision_from_payload(refreshed_coach_turn_data)
    if response_cached_grounding_decision is not None:
        # Consume the per-turn decision resolved before persistence — the
        # response must never re-evaluate the turn (DESIGN.md §2.3).
        response_coach_turn = grounding_response_coach_turn(
            coach_turn=response_coach_turn,
            decision=response_cached_grounding_decision,
        )
    else:
        # Legacy path: a caller that never ran the resolve step still gets
        # the synchronous gate (kept for compatibility, not for wire flows).
        response_coach_turn = apply_next_step_grounding_policy(
            coach_turn=response_coach_turn,
            reply_content=reply_content,
            request=request,
            agent_meta=agent_meta,
            coach_turn_data=refreshed_coach_turn_data,
            history_text=turn_history_text(snapshot_for_response),
        )
    cleaned_agent_meta = (
        {
            k: v
            for k, v in agent_meta.items()
            if k not in {"reasoning_text", "_reasoning_text", "latest_token_usage"}
        }
        if isinstance(agent_meta, dict)
        else None
    )
    response_agent_meta = AgentMeta.model_validate(cleaned_agent_meta) if isinstance(cleaned_agent_meta, dict) else None
    return SessionMessageResponse(
        session_id=state.session_id,
        reply=assistant_reply,
        snapshot=response_payload_snapshot,
        suggested_actions=response_suggested_actions,
        artifacts=artifacts,
        coach_turn=response_coach_turn,
        agent_meta=response_agent_meta,
        agent=response_agent_meta,
        latest_token_usage=resolved_token_usage or response_payload_snapshot.latest_token_usage,
        memory_updates=resolved_memory_updates,
        reasoning_duration_ms=resolved_reasoning_duration_ms,
    )


def build_agent_meta_from_outcome(
    agent_outcome: dict[str, Any],
    *,
    duration_ms: int,
    response_language: str | None,
) -> dict[str, Any]:
    """Normalize an agentic outcome dict into standard ``agent_meta`` shape."""
    summary = str(agent_outcome.get("summary") or "").strip()
    next_step = str(agent_outcome.get("next_step") or "").strip()
    agent_resume_thread = str(agent_outcome.get("resume_thread") or "").strip()
    if not agent_resume_thread:
        agent_resume_thread = build_resume_thread_text(
            summary,
            next_step,
            response_language=response_language,
        )
    agent_meta: dict[str, Any] = {
        "stop_reason": agent_outcome.get("stop_reason"),
        "summary": agent_outcome.get("summary"),
        "next_step": agent_outcome.get("next_step"),
        "decision": agent_outcome.get("decision"),
        "blocker": agent_outcome.get("blocker"),
        "teaching_note": agent_outcome.get("teaching_note"),
        "resume_thread": agent_resume_thread,
        "confidence": agent_outcome.get("confidence"),
        "evidence": agent_outcome.get("evidence"),
        "steps": agent_outcome.get("steps", []),
        "tool_events": agent_outcome.get("tool_events", []),
        "duration_ms": max(0, duration_ms),
        "fell_back": bool(agent_outcome.get("fell_back")),
        "recovered_stop_reason": agent_outcome.get("recovered_stop_reason"),
        "agentic": True,
    }
    if isinstance(agent_outcome.get("reasoning_text"), str) and agent_outcome["reasoning_text"].strip():
        agent_meta["reasoning_text"] = agent_outcome["reasoning_text"].strip()
    if isinstance(agent_outcome.get("reasoning_duration_ms"), int) and agent_outcome["reasoning_duration_ms"] >= 0:
        agent_meta["reasoning_duration_ms"] = agent_outcome["reasoning_duration_ms"]
    if isinstance(agent_outcome.get("latest_token_usage"), dict):
        agent_meta["latest_token_usage"] = dict(agent_outcome["latest_token_usage"])
    apply_attachment_delivery_metadata(agent_meta, agent_outcome)
    return agent_meta


def finalize_agentic_reply_fields(
    *,
    coaching_service: Any,
    assistant_content: str,
    coach_turn: CoachTurnPayload,
    agent_meta: dict[str, Any],
    response_language: str | None,
    enforce_sequence: bool = True,
) -> tuple[str, CoachTurnPayload, dict[str, Any], dict[str, str] | None, bool]:
    """Enforce prepared sequence grounding when required and update agent_meta fields."""
    original_stop_reason = str(agent_meta.get("stop_reason") or "").strip()
    local_sequence_fallback = (
        build_local_sequence_visible_fallback(
            coach_context=dict(coach_turn["coach_context"]),
            response_language=response_language,
        )
        if enforce_sequence
        else None
    )
    force_local_sequence = bool(
        local_sequence_fallback is not None
        and (
            original_stop_reason == "empty_response"
            or not str(assistant_content or "").strip()
        )
    )
    if force_local_sequence and local_sequence_fallback is not None:
        assistant_content = local_sequence_fallback["reply"]
        coaching_service.clear_last_reply_override()
        agent_meta["summary"] = agent_meta.get("summary") or local_sequence_fallback["summary"]
        agent_meta["next_step"] = agent_meta.get("next_step") or local_sequence_fallback["next_step"]
        agent_meta["teaching_note"] = (
            agent_meta.get("teaching_note") or local_sequence_fallback["teaching_note"]
        )
        if not str(agent_meta.get("resume_thread") or "").strip():
            agent_meta["resume_thread"] = local_sequence_fallback["resume_thread"]
        if original_stop_reason == "empty_response":
            agent_meta["fell_back"] = True
            agent_meta["recovered_stop_reason"] = original_stop_reason
            agent_meta["stop_reason"] = "completed"
        else:
            agent_meta["grounded_sequence_enforced"] = True
        agent_meta["local_sequence_fallback"] = True
        return assistant_content, coach_turn, agent_meta, local_sequence_fallback, True

    return assistant_content, coach_turn, agent_meta, local_sequence_fallback, False


async def run_agentic_coach_attempt(
    domain: DomainState,
    *,
    state: Any,
    coaching_service: Any,
    request: TurnRequest | SessionMessageRequest,
    payload: dict[str, Any],
    profile: Any,
    coach_turn: CoachTurnPayload,
    workspace_id: str,
    attachments_payload: list[dict[str, Any]],
) -> tuple[str, CoachTurnPayload, dict[str, Any], dict[str, Any]]:
    """Run one agentic coaching reply with empty-reply fallback and metadata merge."""
    agent_context = with_runtime_coach_context(
        domain.runtime,
        coach_turn["coach_context"],
        workspace_id=workspace_id,
        session_id=state.session_id,
    )
    _stamp_library_sandbox_work(agent_context, request, payload)
    history = build_conversation_history(
        state.snapshot.messages,
        active_view=request.active_view,
        drop_latest_user=True,
    )
    agent_started_at = time.perf_counter()
    agent_outcome = await coaching_service.coaching_reply_agentic(
        profile,
        request.message,
        request.current_file.model_dump() if request.current_file else None,
        response_language=request.response_language,
        answer_mode=request.answer_mode,
        coach_context=agent_context,
        attachments=attachments_payload,
        protocol=getattr(coaching_service._config, "protocol", None)
        if coaching_service._config
        else None,
        history=history,
    )
    assistant_content = str(agent_outcome.get("content") or "").strip()
    agent_meta = build_agent_meta_from_outcome(
        agent_outcome,
        duration_ms=int((time.perf_counter() - agent_started_at) * 1000),
        response_language=request.response_language,
    )
    (
        assistant_content,
        coach_turn,
        agent_meta,
        local_sequence_fallback,
        enforced,
    ) = finalize_agentic_reply_fields(
        coaching_service=coaching_service,
        assistant_content=assistant_content,
        coach_turn=coach_turn,
        agent_meta=agent_meta,
        response_language=request.response_language,
        enforce_sequence=True,
    )
    if not enforced and not assistant_content:
        if local_sequence_fallback is None:
            assistant_content = await coaching_service.coaching_reply(
                profile,
                request.message,
                request.current_file.model_dump() if request.current_file else None,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=agent_context,
                history=history,
            )
        else:
            assistant_content = local_sequence_fallback["reply"]
            coaching_service.clear_last_reply_override()
            for key in ("summary", "next_step", "teaching_note"):
                agent_meta[key] = agent_meta.get(key) or local_sequence_fallback[key]
            if not str(agent_meta.get("resume_thread") or "").strip():
                agent_meta["resume_thread"] = local_sequence_fallback["resume_thread"]
        agent_meta["fell_back"] = True
        if str(agent_outcome.get("stop_reason") or "").strip() == "empty_response":
            agent_meta["recovered_stop_reason"] = "empty_response"
            agent_meta["stop_reason"] = "completed"
        agent_meta["local_sequence_fallback"] = local_sequence_fallback is not None
    updated_coach_turn = merge_agent_finalize_into_coach_turn(
        coach_turn_mapping(coach_turn),
        summary=agent_outcome.get("summary")
        or (local_sequence_fallback or {}).get("summary"),
        next_step=agent_outcome.get("next_step")
        or (local_sequence_fallback or {}).get("next_step"),
        blocker=agent_outcome.get("blocker"),
        resume_thread=agent_meta.get("resume_thread")
        or (local_sequence_fallback or {}).get("resume_thread"),
        decision=agent_outcome.get("decision"),
        teaching_note=agent_outcome.get("teaching_note")
        or (local_sequence_fallback or {}).get("teaching_note"),
        confidence=agent_outcome.get("confidence"),
        evidence=agent_outcome.get("evidence"),
    )
    coach_turn = extract_coach_turn_payload(updated_coach_turn)
    return assistant_content, coach_turn, agent_meta, agent_outcome


def apply_coach_reply_overrides_and_repairs(
    domain: DomainState,
    *,
    state: Any,
    coaching_service: Any,
    request: TurnRequest | SessionMessageRequest,
    profile: Any,
    coach_turn: CoachTurnPayload,
    assistant_content: str,
    agent_meta: dict[str, Any],
    scenario: str,
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
    allow_training_card_after_reply: bool = True,
) -> tuple[str, CoachTurnPayload, dict[str, Any], bool]:
    """Shared empty/failure override, resource-contract repair, guided repair, and post-reply card activation."""
    provider_failure_detected = False
    empty_override = consume_provider_empty_reply_override(
        coaching_service=coaching_service,
        snapshot=state.snapshot,
        coach_turn=coach_turn_mapping(coach_turn),
        response_language=request.response_language,
        assistant_content=assistant_content,
    )
    if empty_override is not None:
        provider_failure_detected = True
        assistant_content, updated_coach_turn, override_meta = empty_override
        coach_turn = extract_coach_turn_payload(updated_coach_turn)
        agent_meta.update(override_meta)
    else:
        failure_override = consume_provider_reply_failure_override(
            coaching_service=coaching_service,
            snapshot=state.snapshot,
            coach_turn=coach_turn_mapping(coach_turn),
            message=request.message,
            response_language=request.response_language,
            workspace_id=state.workspace_id,
        )
        if failure_override is not None:
            provider_failure_detected = True
            assistant_content, updated_coach_turn, override_meta = failure_override
            coach_turn = extract_coach_turn_payload(updated_coach_turn)
            agent_meta.update(override_meta)

    if not provider_failure_detected:
        allow_fallback = _needs_guided_visible_fallback(assistant_content, agent_meta)
        coach_ctx_dict = dict(coach_turn["coach_context"])
        if allow_fallback and grounded_resource_contract_needs_repair(
            assistant_content, coach_context=coach_ctx_dict
        ):
            resource_fallback = build_grounded_resource_contract_visible_fallback(
                domain.runtime,
                workspace_id=state.workspace_id,
                coach_context=coach_ctx_dict,
                agent_meta=agent_meta,
                response_language=request.response_language,
            )
            if resource_fallback is not None:
                assistant_content = resource_fallback["reply"]
                agent_meta["summary"] = resource_fallback["summary"]
                agent_meta["next_step"] = resource_fallback["next_step"]
                agent_meta["teaching_note"] = resource_fallback["teaching_note"]
                agent_meta["resume_thread"] = resource_fallback["resume_thread"]
                agent_meta["grounded_resource_contract_repaired"] = True
                agent_meta["scenario"] = str(coach_turn.get("scenario") or scenario)
                coach_turn = extract_coach_turn_payload(
                    merge_agent_finalize_into_coach_turn(
                        coach_turn_mapping(coach_turn),
                        summary=resource_fallback["summary"],
                        next_step=resource_fallback["next_step"],
                        blocker=agent_meta.get("blocker"),
                        resume_thread=resource_fallback["resume_thread"],
                        decision=agent_meta.get("decision"),
                        teaching_note=resource_fallback["teaching_note"],
                        confidence=agent_meta.get("confidence"),
                        evidence=agent_meta.get("evidence"),
                    )
                )

        if allow_fallback:
            assistant_content, updated_coach_turn, agent_meta, _guided_lane_repaired = (
                apply_guided_lane_visible_fallback(
                    reply=assistant_content,
                    scenario=str(coach_turn.get("scenario") or scenario),
                    learner_message=request.message,
                    response_language=request.response_language,
                    coach_turn=coach_turn_mapping(coach_turn),
                    agent_meta=agent_meta,
                )
            )
            coach_turn = extract_coach_turn_payload(updated_coach_turn)
        if allow_training_card_after_reply:
            sync_live_selected_training_card_snapshot(domain.runtime, state)

    return assistant_content, coach_turn, agent_meta, provider_failure_detected


async def persist_and_build_coach_turn(
    domain: DomainState,
    *,
    state: Any,
    request: TurnRequest | SessionMessageRequest,
    profile: Any,
    coaching_service: Any,
    coach_turn_payload: dict[str, Any],
    assistant_content: str,
    agent_meta: dict[str, Any] | None,
    scenario: str,
    learner_signal: str,
    artifacts: dict[str, object],
    suggested_actions: list[dict[str, object]],
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
    provider_failure_detected: bool,
    provider_live_usable: bool = True,
    frozen_formal_plan_mutation_requested: bool = False,
    attachment_delivery: dict[str, object] | None = None,
    streamed_prefix: str = "",
    response_snapshot: WorkbenchSnapshot | None = None,
) -> SessionMessageResponse:
    """Shared turn grounding, reflection persistence, hydration, and SessionMessageResponse assembly."""
    coach_turn_payload = (
        repair_generic_finalize_next_step(
            assistant_content,
            agent_meta if isinstance(agent_meta, dict) and agent_meta else None,
            coach_turn_payload,
            response_language=request.response_language,
        )
        or coach_turn_payload
    )
    grounding_decision = await resolve_turn_grounding_async(
        domain.runtime,
        coach_turn_payload=coach_turn_payload,
        reply_content=assistant_content,
        request=request,
        agent_meta=agent_meta if isinstance(agent_meta, dict) else None,
        history_text=turn_history_text(state.snapshot),
        coaching_service=coaching_service,
    )
    agent_meta = (
        apply_grounding_decision(
            coach_turn_payload=coach_turn_payload,
            decision=grounding_decision,
            agent_meta=agent_meta if isinstance(agent_meta, dict) else None,
        )
        or agent_meta
    )
    def _persist_and_build_sync() -> SessionMessageResponse:
        nonlocal assistant_content, suggested_actions, response_snapshot
        from . import learning_cleanup_guard as _cleanup_guard
        meta_map = agent_meta if isinstance(agent_meta, dict) else {}
        if not _cleanup_guard.should_skip_post_turn_reflection(meta_map):
            persist_turn_reflection(
                domain.runtime,
                workspace_id=state.workspace_id,
                session_id=state.session_id,
                user_message=request.message,
                scenario=scenario,
                response_language=request.response_language,
                answer_mode=answer_mode_preference_for_persistence(
                    raw_requested_answer_mode,
                    saved_answer_mode,
                    request.answer_mode,
                    profile.answer_policy,
                ),
                coach_defaults=request.coach_defaults,
                coach_turn_data=coach_turn_payload,
                grounding_decision=grounding_decision,
                stop_reason=str(meta_map.get("stop_reason") or ""),
                recovered_stop_reason=str(meta_map.get("recovered_stop_reason") or ""),
                local_sequence_fallback=bool(meta_map.get("local_sequence_fallback")),
                reply_content=assistant_content,
                turn_key=str(request.request_id or "").strip() or None,
            )
        _cleanup_guard.reconcile_post_turn_plan_snapshot(domain.runtime, state, meta_map)
        req_coach_context = coach_turn_payload.get("coach_context")
        persist_recovered_plan_resume_after_turn(
            domain.runtime,
            workspace_id=state.workspace_id,
            request=request,
            reply_content=assistant_content,
            agent_meta=agent_meta if isinstance(agent_meta, dict) else None,
            coach_context=req_coach_context if isinstance(req_coach_context, dict) else None,
            recovered_status=state.snapshot.plan_runtime_status if isinstance(state.snapshot.plan_runtime_status, dict) else None,
        )
        if not provider_failure_detected:
            persist_external_references_as_background(
                domain.runtime,
                workspace_id=state.workspace_id,
                scenario=scenario,
                coach_turn_data=coach_turn_payload,
            )
        if not provider_live_usable:
            suggested_actions = honest_suggested_actions_without_usable_provider(
                domain,
                suggested_actions,
                response_language=request.response_language,
                snapshot=state.snapshot,
                current_task=state.snapshot.current_task,
                current_plan=state.snapshot.plan,
                current_evaluation=state.snapshot.evaluation,
            )
        if agent_meta:
            agent_meta["reliability"] = operation_reliability_record(
                phase="acked",
                outcome=(
                    "failure"
                    if not provider_live_usable or provider_failure_detected
                    else "success"
                ),
                request_id=str(request.request_id or "").strip() or None,
            )
        invalidate_turn_memory_snapshot(state.workspace_id)
        state.snapshot.memory = turn_memory_snapshot(
            domain.runtime, state.workspace_id, refresh=True
        )
        state.snapshot.profile = (
            domain.runtime.memory_service.effective_profile(state.workspace_id) or profile
        )
        hydrate_snapshot(
            domain,
            state.snapshot,
            response_language=request.response_language,
            answer_mode=request.answer_mode or profile.answer_policy,
            scenario=scenario,
            learner_signal=learner_signal,
            message=request.message,
            current_file=request.current_file,
            active_view=request.active_view,
            session_workspace_id=state.workspace_id,
        )
        if frozen_formal_plan_mutation_requested:
            assistant_content = "\n\n".join(
                part
                for part in (
                    frozen_plan_mutation_notice(request.response_language),
                    assistant_content,
                )
                if part
            )
            if isinstance(agent_meta, dict):
                agent_meta["formal_plan_mutation_blocked"] = True
        if response_snapshot is None and not (
            scenario == "idea_implementation" and request.current_file is not None
        ):
            response_snapshot = state.snapshot

        service_usage = (
            coaching_service.consume_last_reply_usage()
            if coaching_service is not None and hasattr(coaching_service, "consume_last_reply_usage")
            else None
        )
        service_reasoning = (
            coaching_service.consume_last_reply_reasoning()
            if coaching_service is not None and hasattr(coaching_service, "consume_last_reply_reasoning")
            else None
        )
        effective_agent_meta: dict[str, Any] | None = dict(agent_meta) if isinstance(agent_meta, dict) else None
        if isinstance(service_reasoning, dict) and str(service_reasoning.get("text") or "").strip():
            if effective_agent_meta is None:
                effective_agent_meta = {"agentic": False}
            if not str(effective_agent_meta.get("reasoning_text") or "").strip():
                effective_agent_meta["reasoning_text"] = str(service_reasoning["text"]).strip()
            if (
                "reasoning_duration_ms" not in effective_agent_meta
                and isinstance(service_reasoning.get("duration_ms"), int)
            ):
                effective_agent_meta["reasoning_duration_ms"] = service_reasoning["duration_ms"]
        resolved_usage = (
            effective_agent_meta.get("latest_token_usage")
            if isinstance(effective_agent_meta, dict) and effective_agent_meta.get("latest_token_usage")
            else service_usage
        )

        return build_session_response(
            domain,
            state=state,
            request=request,
            reply_content=assistant_content,
            artifacts=artifacts,
            suggested_actions=suggested_actions,
            scenario=scenario,
            learner_signal=learner_signal,
            coach_turn_data=coach_turn_payload,
            response_snapshot=response_snapshot,
            agent_meta=effective_agent_meta,
            attachment_delivery=attachment_delivery,
            streamed_prefix=streamed_prefix,
            latest_token_usage=resolved_usage if isinstance(resolved_usage, (dict, LatestTokenUsage)) else None,
            memory_updates=current_turn_memory_updates(),
        )

    return await asyncio.to_thread(_persist_and_build_sync)


async def execute_turn(
    domain: DomainState,
    request: TurnRequest,
    payload: dict,
    *,
    stream: bool = False,
    stream_id: str | None = None,
) -> tuple[object, object, object]:
    with scoped_turn_memory_cache(), collect_turn_memory_updates():
        return await _execute_turn_scoped(
            domain,
            request,
            payload,
            stream=stream,
            stream_id=stream_id,
        )


def prepare_request_defaults_and_profile(
    runtime: Any,
    request: Any,
    payload: dict[str, Any],
    *,
    workspace_id: str,
) -> tuple[Any, Any, str, str]:
    """Resolve workspace profile, persisted/requested answer mode, and workspace defaults."""
    register_request_workspace_path(runtime, workspace_id, payload, request)
    profile = resolved_profile(runtime, workspace_id)
    raw_requested_answer_mode = str(
        payload.get("answer_mode") or payload.get("answerMode") or ""
    ).strip()
    saved_answer_mode = str(
        workspace_preferences(runtime, workspace_id).get("answer_mode") or ""
    ).strip()
    updated_request = request_with_workspace_defaults(
        runtime,
        request,
        workspace_id=workspace_id,
        profile=profile,
    )
    updated_profile = profile_with_teaching_style(profile, updated_request.teaching_style)
    return updated_request, updated_profile, raw_requested_answer_mode, saved_answer_mode


def resolve_and_prepare_coach_turn(
    domain: DomainState,
    *,
    state: Any,
    profile: Any,
    request: TurnRequest | SessionMessageRequest,
    coaching_service: Any,
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
) -> tuple[CoachTurnPayload, str, bool, dict[str, str] | None]:
    """Resolve coach turn payload, seed first guided training card, and check local fallback."""
    coach_turn: CoachTurnPayload = resolve_coach_turn(
        domain,
        state=state,
        profile=profile,
        request=request,
        message=request.message,
        coaching_service=coaching_service,
        current_task=state.snapshot.current_task,
        current_plan=state.snapshot.plan,
        current_evaluation=state.snapshot.evaluation,
    )
    scenario = str(coach_turn.get("scenario") or "general")
    if guarantee_guided_learn_first_training_card(
        domain.runtime,
        workspace_id=state.workspace_id,
        scenario=scenario,
        message=request.message,
        current_file=request.current_file,
        response_language=request.response_language,
        active_thread=state.snapshot.memory.active_thread,
        requested_answer_mode=raw_requested_answer_mode,
        saved_answer_mode=saved_answer_mode,
        profile=profile,
    ):
        state.snapshot.memory = turn_memory_snapshot(
            domain.runtime, state.workspace_id, refresh=True
        )
    # Pi-style coach autonomy: never bypass a live LLM coaching turn with a
    # hardcoded local template. Fallbacks remain reserved strictly for empty or
    # failed provider outputs.
    guided_prefers_local = False
    guided_local_reply = None
    return coach_turn, scenario, guided_prefers_local, guided_local_reply


def _unusable_provider_outcome(
    domain: DomainState,
    *,
    response_language: str | None,
    snapshot: WorkbenchSnapshot,
    coaching_service: Any,
    object_kind: Literal["task", "plan", "coach"],
    scenario: CoachScenario | str = "general",
) -> tuple[CoachTurnPayload, str, list[dict[str, object]], str, dict[str, Any]]:
    coach_turn = honest_unusable_provider_coach_turn(
        domain,
        response_language=response_language,
        snapshot=snapshot,
        coaching_service=coaching_service,
        object_kind=object_kind,
        scenario=cast(CoachScenario, scenario),
    )
    return (
        coach_turn,
        str(coach_turn.get("scenario") or scenario),
        list(coach_turn["suggested_actions"]),
        str(coach_turn["coach_turn"].summary),
        {
            "summary": coach_turn["coach_turn"].summary,
            "next_step": coach_turn["coach_turn"].next_step,
        },
    )


def _build_non_coach_stream_preparation(
    domain: DomainState,
    *,
    state: Any,
    request: TurnRequest,
    profile: Any,
    workspace_id: str,
    scenario: str,
    learner_signal: str,
    coach_turn_payload: dict[str, Any],
    artifacts: dict[str, object],
    suggested_actions: list[dict[str, object]],
    agent_meta: dict[str, Any],
    attachment_delivery: dict[str, object] | None,
    assistant_content: str,
    use_agent_loop: bool,
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
    provider_failure_detected: bool,
    provider_live_usable: bool,
    frozen_formal_plan_mutation_requested: bool,
    preserved_response_snapshot: WorkbenchSnapshot | None,
    coaching_service: Any,
) -> tuple[object, object, object]:
    if not provider_live_usable:
        suggested_actions = honest_suggested_actions_without_usable_provider(
            domain,
            suggested_actions,
            response_language=request.response_language,
            snapshot=state.snapshot,
            current_task=state.snapshot.current_task,
            current_plan=state.snapshot.plan,
            current_evaluation=state.snapshot.evaluation,
        )
    if agent_meta:
        agent_meta["reliability"] = operation_reliability_record(
            phase="acked",
            outcome=(
                "failure"
                if not provider_live_usable or provider_failure_detected
                else "success"
            ),
            request_id=str(request.request_id or "").strip() or None,
        )
    state.snapshot.memory = turn_memory_snapshot(domain.runtime, state.workspace_id)
    state.snapshot.profile = (
        domain.runtime.memory_service.effective_profile(workspace_id) or profile
    )
    hydrate_snapshot(
        domain,
        state.snapshot,
        response_language=request.response_language,
        answer_mode=request.answer_mode or profile.answer_policy,
        scenario=scenario,
        learner_signal=learner_signal,
        message=request.message,
        current_file=request.current_file,
        active_view=request.active_view,
        session_workspace_id=workspace_id,
    )
    if frozen_formal_plan_mutation_requested:
        assistant_content = "\n\n".join(
            part
            for part in (
                frozen_plan_mutation_notice(request.response_language),
                assistant_content,
            )
            if part
        )
        agent_meta["formal_plan_mutation_blocked"] = True
    response_snapshot = (
        preserved_response_snapshot
        if preserved_response_snapshot is not None
        else state.snapshot
    )
    return (
        {
            "__turn_stream_preparation__": True,
            "state": state,
            "request": request,
            "profile": profile,
            "scenario": scenario,
            "learner_signal": learner_signal,
            "coach_turn_data": coach_turn_payload,
            "artifacts": artifacts,
            "suggested_actions": suggested_actions,
            "agent_meta": agent_meta,
            "response_snapshot": response_snapshot,
            "attachment_delivery": attachment_delivery,
            "fallback_reply": assistant_content,
            "use_agent_loop": use_agent_loop,
            "raw_requested_answer_mode": raw_requested_answer_mode,
            "saved_answer_mode": saved_answer_mode,
            "provider_failure_detected": provider_failure_detected,
        },
        artifacts,
        coaching_service,
    )


async def _execute_turn_scoped(
    domain: DomainState,
    request: TurnRequest,
    payload: dict,
    *,
    stream: bool = False,
    stream_id: str | None = None,
) -> tuple[object, object, object]:
    workspace_id = current_workspace_id(
        domain.runtime, session_id=request.session_id, workspace_id=request.workspace_id
    )
    state = domain.runtime.ensure_session(request.session_id, workspace_id=workspace_id)
    frozen_formal_plan_mutation_requested = bool(
        request.intent == "plan"
        and request.formal_plan_mutation
        and leftover_frozen_blocks_turn_generation(domain.runtime, state.workspace_id)
    )
    request, profile, raw_requested_answer_mode, saved_answer_mode = (
        prepare_request_defaults_and_profile(
            domain.runtime, request, payload, workspace_id=workspace_id
        )
    )
    coaching_service = build_coaching_service(domain.runtime, payload)
    use_agent_loop = _resolve_agent_loop_enabled(
        request, coaching_service, stream=stream, payload=payload, state=state
    )
    ensure_coach_provider_ready(
        coaching_service,
        response_language=request.response_language,
    )
    provider_live_usable = provider_is_live_usable(domain.runtime, coaching_service, payload)
    if provider_live_usable:
        ensure_agent_tools_ready(domain.runtime, request, coaching_service)
    attachments_payload = [a.model_dump() for a in request.attachments]
    attachment_delivery = describe_request_attachment_delivery(
        request,
        coaching_service,
        use_agent_loop=use_agent_loop,
    )

    user_message = ChatMessage(
        id=f"message-{uuid4().hex[:10]}",
        role="user",
        content=request.message,
        timestamp=datetime.now(UTC),
        metadata=build_user_message_metadata(
            request,
            profile,
            attachment_delivery,
            stream_id=stream_id,
            stream_state="in_progress" if stream_id else None,
        ),
    )
    state.snapshot.messages.append(user_message)
    state.snapshot.profile = profile
    if stream:
        domain.runtime.save_session_state(state.session_id)

    scenario = infer_coaching_scenario(request)
    suggested_actions: list[dict[str, object]] = []
    artifacts: dict[str, object] = {}
    assistant_content = ""
    learner_signal = infer_learner_signal(request.message, getattr(request, "current_file", None))
    agent_meta: dict[str, Any] = {}
    provider_failure_detected = False

    effective_intent = (
        "coach"
        if request.intent == "review" and request.current_file is None and any(getattr(a, "kind", "") == "image" for a in (request.attachments or []))
        else request.intent
    )
    if effective_intent == "coach" and provider_live_usable:
        if stream:
            return state, coaching_service, user_message
        state.snapshot.memory = turn_memory_snapshot(domain.runtime, state.workspace_id)
        state.snapshot.profile = profile
        (
            coach_turn,
            scenario,
            guided_training_prefers_local_reply,
            guided_training_local_reply,
        ) = resolve_and_prepare_coach_turn(
            domain,
            state=state,
            profile=profile,
            request=request,
            coaching_service=coaching_service,
            raw_requested_answer_mode=raw_requested_answer_mode,
            saved_answer_mode=saved_answer_mode,
        )
        learner_signal = str(coach_turn["learner_signal"])
        if infer_learner_signal(request.message, getattr(request, "current_file", None)) == "blocked":
            learner_signal = "blocked"
        artifacts = dict(coach_turn["artifacts"])
        suggested_actions = list(coach_turn["suggested_actions"])
        if guided_training_local_reply is not None:
            assistant_content, updated_coach_turn, agent_meta = apply_guided_training_visible_fallback(
                coach_turn=coach_turn_mapping(coach_turn),
                fallback=guided_training_local_reply,
            )
            coach_turn = extract_coach_turn_payload(updated_coach_turn)
        elif use_agent_loop and not guided_training_prefers_local_reply:
            assistant_content, coach_turn, agent_meta, _ = await run_agentic_coach_attempt(
                domain,
                state=state,
                coaching_service=coaching_service,
                request=request,
                payload=payload,
                profile=profile,
                coach_turn=coach_turn,
                workspace_id=workspace_id,
                attachments_payload=attachments_payload,
            )
        else:
            assistant_content = await coaching_service.coaching_reply(
                profile,
                request.message,
                request.current_file.model_dump() if request.current_file else None,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=with_runtime_coach_context(
                    domain.runtime,
                    coach_turn["coach_context"],
                    workspace_id=workspace_id,
                    session_id=state.session_id,
                ),
                history=build_conversation_history(
                    state.snapshot.messages,
                    active_view=request.active_view,
                    drop_latest_user=True,
                ),
            )
        assistant_content, coach_turn, agent_meta, provider_failure_detected = (
            apply_coach_reply_overrides_and_repairs(
                domain,
                state=state,
                coaching_service=coaching_service,
                request=request,
                profile=profile,
                coach_turn=coach_turn,
                assistant_content=assistant_content,
                agent_meta=agent_meta,
                scenario=scenario,
                raw_requested_answer_mode=raw_requested_answer_mode,
                saved_answer_mode=saved_answer_mode,
            )
        )
    elif effective_intent == "coach":
        raw_intent = str(payload.get("intent") or "").strip()
        unusable_kind: Literal["task", "plan", "coach"] = (
            "task" if raw_intent in {"task", "next_task"} else "coach"
        )
        if scenario == "general":
            scenario = infer_message_coaching_scenario(
                request.message,
                normalize_current_file_payload(getattr(request, "current_file", None)),
                default="general",
            )
        coach_turn, scenario, suggested_actions, assistant_content, agent_meta = (
            _unusable_provider_outcome(
                domain,
                response_language=request.response_language,
                snapshot=state.snapshot,
                coaching_service=coaching_service,
                object_kind=unusable_kind,
                scenario=scenario,
            )
        )
    elif request.intent in {"next_task", "task"}:
        if not provider_live_usable:
            coach_turn, scenario, suggested_actions, assistant_content, agent_meta = (
                _unusable_provider_outcome(
                    domain,
                    response_language=request.response_language,
                    snapshot=state.snapshot,
                    coaching_service=coaching_service,
                    object_kind="task",
                )
            )
        else:
            if request.intent == "next_task":
                task = clean_active_thread_task(
                    review_aware_next_task(
                        domain.runtime,
                        workspace_id=workspace_id,
                        profile=profile,
                        focus_area=request.focus_area,
                        response_language=request.response_language,
                    ),
                    request.response_language,
                    turn_memory_snapshot(domain.runtime, state.workspace_id).active_thread,
                    plan=state.snapshot.plan,
                    snapshot=state.snapshot,
                )
                scenario = "next_task"
            else:
                task = domain.runtime.spec_service.specify(
                    TaskSpecifyRequest(
                        session_id=request.session_id,
                        workspace_id=workspace_id,
                        natural_language_goal=request.message,
                    )
                )
                scenario = "task"
            state.snapshot.current_task = task
            state.snapshot.memory = turn_memory_snapshot(domain.runtime, state.workspace_id)
            state.snapshot.profile = profile
            coach_turn = resolve_coach_turn(
                domain,
                state=state,
                profile=profile,
                request=request,
                message=request.message,
                coaching_service=coaching_service,
                current_task=task,
                current_plan=state.snapshot.plan,
                current_evaluation=state.snapshot.evaluation,
                force_scenario=scenario,
            )
            learner_signal = str(coach_turn["learner_signal"])
            artifacts = dict(coach_turn["artifacts"])
            suggested_actions = list(coach_turn["suggested_actions"])
            leftover_runtime = coach_focus_runtime_from_snapshot(state.snapshot)
            copy_fn = (
                live_task_picked_copy
                if request.intent == "next_task"
                else live_task_converted_copy
            )
            copy = copy_fn(
                plan=state.snapshot.plan,
                task=task,
                runtime=leftover_runtime,
                existing=leftover_runtime,
                task_title=task.title,
            )
            assistant_content = localized_text(copy["en"], copy["zh"], request.response_language)
    elif request.intent == "plan":
        leftover_plan, leftover_runtime = leftover_runtime_for_workspace(
            domain.runtime, workspace_id
        )
        plan = (
            leftover_plan
            if leftover_formal_plan_is_live_for_fill(
                plan=leftover_plan,
                runtime=leftover_runtime,
                existing=leftover_runtime,
            )
            else None
        )
        domain.runtime.memory_service.record_profile(workspace_id, profile)
        state.snapshot.plan = plan
        state.snapshot.memory = turn_memory_snapshot(
            domain.runtime, state.workspace_id, refresh=True
        )
        state.snapshot.profile = profile
        scenario = "plan"
        if not provider_live_usable:
            coach_turn, scenario, suggested_actions, assistant_content, agent_meta = (
                _unusable_provider_outcome(
                    domain,
                    response_language=request.response_language,
                    snapshot=state.snapshot,
                    coaching_service=coaching_service,
                    object_kind="plan",
                    scenario="plan",
                )
            )
        else:
            coach_turn = resolve_coach_turn(
                domain,
                state=state,
                profile=profile,
                request=request,
                message=request.message,
                coaching_service=coaching_service,
                current_task=state.snapshot.current_task,
                current_plan=plan,
                current_evaluation=state.snapshot.evaluation,
                force_scenario="plan",
            )
            stage_count = len(plan.phases) if plan is not None else 0
            learner_signal = str(coach_turn["learner_signal"])
            artifacts = dict(coach_turn["artifacts"])
            suggested_actions = list(coach_turn["suggested_actions"])
            assistant_content = (
                ""
                if request.formal_plan_mutation
                else localized_text(
                    (
                        f"I refreshed your learning plan with {stage_count} stages. "
                        "Anchor on the current stage first, then convert it into a small set of actions you can actually finish."
                    ),
                    f"\u6211\u5df2\u7ecf\u66f4\u65b0\u4e86\u4f60\u7684\u5b66\u4e60\u8ba1\u5212\uff0c\u5171 {stage_count} \u4e2a\u9636\u6bb5\u3002"
                    "\u5148\u56f4\u7ed5\u5f53\u524d\u9636\u6bb5\u63a8\u8fdb\uff0c\u518d\u628a\u5b83\u62c6\u6210\u4f60\u73b0\u5728\u80fd\u5b8c\u6210\u7684\u5c0f\u52a8\u4f5c\u3002",
                    request.response_language,
                )
            )
    elif request.intent == "review":
        if request.current_file is None:
            raise HTTPException(status_code=400, detail="Current file is required for review turns.")
        leftover = leftover_plan_state_fields(domain.runtime, workspace_id)
        leftover_runtime = leftover.get("leftover_runtime")
        workspace_payload = turn_memory_snapshot(domain.runtime, workspace_id).workspace
        review_project_root = (
            str(
                workspace_payload.get("canonical_project_path")
                or workspace_payload.get("project_path")
                or ""
            ).strip()
            or None
        )
        lib_carrier = domain.runtime.resolve_library_carrier_root(workspace_id)
        verifier_cache_dir = (
            str(Path(lib_carrier) / ".trainer" / "runtime" / "verifier-cache")
            if lib_carrier
            else str(domain.runtime.repository.database_path.parent / "verifier-cache")
        )
        report = stamp_produced_workspace_record(
            domain.runtime.evaluator_service.evaluate_current_file(
                EvaluateCurrentFileRequest(
                    session_id=request.session_id,
                    workspace_id=workspace_id,
                    task_spec_id=state.snapshot.current_task.id
                    if state.snapshot.current_task
                    else None,
                    file_path=request.current_file.path,
                    language_id=request.current_file.language_id,
                    content=request.current_file.content,
                ),
                state.snapshot.current_task,
                leftover_plan=leftover.get("leftover_plan"),
                leftover_runtime=leftover_runtime if isinstance(leftover_runtime, dict) else {},
                leftover_task_title=str(leftover.get("leftover_task_title") or ""),
                response_language=(
                    supported_response_language(request.response_language)
                    or effective_response_language(domain.runtime, workspace_id)
                ),
                project_root=review_project_root,
                cache_dir=verifier_cache_dir,
            ),
            workspace_id,
        )
        state.snapshot.evaluation = report
        persist_evaluation_learning_loop(
            domain.runtime,
            workspace_id=workspace_id,
            state=state,
            report=report,
            action_type="review",
            fallback_focus_area=(
                Path(str(request.current_file.path or "")).stem.strip() or "review"
            ),
        )
        advance_plan_after_evaluation(
            domain.runtime,
            workspace_id=workspace_id,
            state=state,
            report=report,
        )
        state.snapshot.memory = turn_memory_snapshot(
            domain.runtime, state.workspace_id, refresh=True
        )
        state.snapshot.profile = profile
        coach_turn = resolve_coach_turn(
            domain,
            state=state,
            profile=profile,
            request=request,
            message=request.message,
            coaching_service=coaching_service,
            current_task=state.snapshot.current_task,
            current_plan=state.snapshot.plan,
            current_evaluation=report,
            force_scenario="review",
        )
        scenario = "review"
        learner_signal = str(coach_turn["learner_signal"])
        artifacts = dict(coach_turn["artifacts"])
        suggested_actions = list(coach_turn["suggested_actions"])
        assistant_content = localized_text(
            f"Review finished. {report.summary} Highest-leverage next step: {report.next_step}",
            f"\u8bc4\u5ba1\u5b8c\u6210\u3002{report.summary} \u5f53\u524d\u6700\u503c\u5f97\u5148\u505a\u7684\u4e0b\u4e00\u6b65\uff1a{report.next_step}",
            request.response_language,
        )
    else:
        raise HTTPException(status_code=400, detail="Unsupported turn intent.")

    domain.runtime.memory_service.record_session_message(
        state.session_id,
        f"user: {request.message}",
        workspace_id=state.workspace_id,
    )
    raw_coach_context = coach_turn.get("coach_context")
    if isinstance(raw_coach_context, dict):
        request_coach_context = dict(raw_coach_context)
    else:
        final_resource_context = compose_resource_context(
            domain.runtime,
            state.workspace_id,
            request_resource_ids(request),
            message=request.message,
            resource_composer_intent=request.resource_composer_intent,
        )
        request_coach_context = build_coach_context(domain.runtime, state.snapshot, final_resource_context, message=request.message, active_view=request.active_view, current_file=request.current_file, response_language=request.response_language, plan_runtime_recovery=getattr(request, "plan_runtime_recovery", None))
        attach_productivity_convergence(request_coach_context, messages=state.snapshot.messages, event_ledger=getattr(domain.runtime, "event_ledger", None), workspace_id=state.workspace_id, answer_mode=str(getattr(request, "answer_mode", "") or ""))
    if getattr(request, "goal_mode", False):
        request_coach_context["goal_mode"] = True
    if request.intent == "plan" and not stream and provider_live_usable:
        history = build_conversation_history(
            state.snapshot.messages,
            active_view=request.active_view,
            drop_latest_user=True,
        )
        agent_context = with_runtime_coach_context(
            domain.runtime,
            request_coach_context,
            workspace_id=workspace_id,
            session_id=state.session_id,
        )
        if use_agent_loop:
            _stamp_library_sandbox_work(agent_context, request, payload)
            agent_started_at = time.perf_counter()
            agent_outcome = await coaching_service.coaching_reply_agentic(
                profile,
                request.message,
                request.current_file.model_dump() if request.current_file else None,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=agent_context,
                attachments=attachments_payload,
                protocol=(
                    getattr(coaching_service._config, "protocol", None)
                    if coaching_service._config
                    else None
                ),
                history=history,
            )
            assistant_content = str(agent_outcome.get("content") or "").strip()
            agent_meta = build_agent_meta_from_outcome(
                agent_outcome,
                duration_ms=int((time.perf_counter() - agent_started_at) * 1000),
                response_language=request.response_language,
            )
            if request.formal_plan_mutation:
                persisted_plan = domain.runtime.repository.get_latest_plan(workspace_id)
                _leftover_after, leftover_runtime_after = leftover_runtime_for_workspace(
                    domain.runtime, workspace_id
                )
                if persisted_plan is not None and leftover_formal_plan_is_live_for_fill(
                    plan=persisted_plan,
                    runtime=leftover_runtime_after,
                    existing=leftover_runtime_after,
                ):
                    state.snapshot.plan = persisted_plan
        else:
            assistant_content = await coaching_service.coaching_reply(
                profile,
                request.message,
                request.current_file.model_dump() if request.current_file else None,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=agent_context,
                history=history,
            )
    if should_attach_auto_resource_events(agent_meta):
        agent_meta = apply_auto_resource_agent_evidence(
            agent_meta,
            auto_resource_lookup_tool_events(request_coach_context, request.message),
        )
    if not use_agent_loop and agent_meta:
        agent_meta["agentic"] = False
    request_turn_summary = coach_turn.get("coach_turn")
    coach_turn_payload: dict[str, Any] = {
        "scenario": scenario,
        "learner_signal": learner_signal,
        "coach_context": request_coach_context,
        "coach_turn": (
            request_turn_summary
            if isinstance(request_turn_summary, CoachTurnSummary)
            else build_turn_summary(
                domain.runtime,
                snapshot=state.snapshot,
                scenario=scenario,
                learner_signal=learner_signal,
                artifacts=artifacts,
                suggested_actions=suggested_actions,
                coach_context=request_coach_context,
                response_language=request.response_language,
            )
        ),
    }
    if isinstance(agent_meta, dict):
        coach_turn_payload = (
            merge_agent_finalize_into_coach_turn(
                coach_turn_payload,
                summary=agent_meta.get("summary"),
                next_step=agent_meta.get("next_step"),
                blocker=agent_meta.get("blocker"),
                resume_thread=agent_meta.get("resume_thread") or agent_meta.get("resumeThread"),
                decision=agent_meta.get("decision"),
                teaching_note=agent_meta.get("teaching_note") or agent_meta.get("teachingNote"),
                confidence=agent_meta.get("confidence"),
                evidence=agent_meta.get("evidence"),
            )
            or coach_turn_payload
        )
        stop_reason = str(agent_meta.get("stop_reason") or "").strip()
        if not should_preserve_active_thread_for_turn(
            scenario,
            state.snapshot.memory.active_thread,
            message=request.message,
            grounding_context=request_coach_context,
            active_view=request.active_view,
        ) and stop_reason in PROVIDER_REPLY_STOP_REASONS:
            coach_context = coach_turn_payload.get("coach_context")
            turn_summary = coach_turn_payload.get("coach_turn")
            if isinstance(coach_context, dict) and isinstance(turn_summary, CoachTurnSummary):
                focus_hint = extract_focus_hint_from_message(request.message) or ""
                visible_focus_hint = guided_focus_display_value(
                    focus_hint,
                    scenario=scenario,
                    response_language=request.response_language,
                )
                if visible_focus_hint:
                    coach_context["current_focus"] = visible_focus_hint
                coach_context["active_thread"] = {
                    "scenario": scenario,
                    "focus_area": visible_focus_hint or focus_hint,
                    "summary": turn_summary.summary,
                    "next_step": turn_summary.next_step,
                    "blocker": turn_summary.blocker,
                    "decision": turn_summary.decision,
                    "teaching_note": turn_summary.teaching_note,
                    "confidence": turn_summary.confidence,
                    "evidence": list(turn_summary.evidence or []),
                }
    preserved_response_snapshot = (
        state.snapshot.model_copy(deep=True)
        if scenario == "idea_implementation" and request.current_file is not None
        else None
    )
    if stream and effective_intent != "coach":
        return _build_non_coach_stream_preparation(
            domain,
            state=state,
            request=request,
            profile=profile,
            workspace_id=workspace_id,
            scenario=scenario,
            learner_signal=learner_signal,
            coach_turn_payload=coach_turn_payload,
            artifacts=artifacts,
            suggested_actions=suggested_actions,
            agent_meta=agent_meta,
            attachment_delivery=attachment_delivery,
            assistant_content=assistant_content,
            use_agent_loop=use_agent_loop,
            raw_requested_answer_mode=raw_requested_answer_mode,
            saved_answer_mode=saved_answer_mode,
            provider_failure_detected=provider_failure_detected,
            provider_live_usable=provider_live_usable,
            frozen_formal_plan_mutation_requested=frozen_formal_plan_mutation_requested,
            preserved_response_snapshot=preserved_response_snapshot,
            coaching_service=coaching_service,
        )

    session_response = await persist_and_build_coach_turn(
        domain,
        state=state,
        request=request,
        profile=profile,
        coaching_service=coaching_service,
        coach_turn_payload=coach_turn_payload,
        assistant_content=assistant_content,
        agent_meta=agent_meta,
        scenario=scenario,
        learner_signal=learner_signal,
        artifacts=artifacts,
        suggested_actions=suggested_actions,
        raw_requested_answer_mode=raw_requested_answer_mode,
        saved_answer_mode=saved_answer_mode,
        provider_failure_detected=provider_failure_detected,
        provider_live_usable=provider_live_usable,
        frozen_formal_plan_mutation_requested=frozen_formal_plan_mutation_requested,
        attachment_delivery=attachment_delivery,
        response_snapshot=preserved_response_snapshot,
    )
    return session_response, artifacts, coaching_service
