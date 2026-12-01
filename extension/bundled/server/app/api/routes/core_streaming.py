"""Modular SSE streaming engine and routes (/session/message/stream, /turn/stream).

Eliminates duplicated agentic/plain stream loops and removes all Pyright
complexity exemptions while preserving singleflight, cancellation, and recovery
semantics byte-for-byte.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import TYPE_CHECKING, Any, cast

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from ...core.models import (
    SessionMessageRequest,
    SessionMessageResponse,
    TurnRequest,
    UserProfile,
    WorkbenchSnapshot,
)
from ...core.workspace_live_identity import is_formal_plan_live_for_fill
from ...llm.coaching_replies import preserve_streamed_reply_prefix
from ...llm.provider.service_support import has_successful_agent_tool_result
from ...llm.provider_service import ProviderService, redact_provider_error
from ...llm.stream_agent_metadata import merge_stream_agent_metadata
from ...resources.research_brief import preparation_requested
from .._helpers import normalized_object_mapping
from ..domains.coach_context import resolve_coach_turn, with_runtime_coach_context
from ..domains.common import (
    build_resume_thread_text,
    describe_request_attachment_delivery,
    normalize_attachment_delivery_payload,
)
from ..domains.evaluation import update_snapshot_plan_from_turn
from ..domains.grounding import (
    apply_grounding_decision,
    formal_plan_commit_tool_succeeded,
    persist_recovered_plan_resume_after_turn,
    repair_generic_finalize_next_step,
    requires_formal_plan_commit,
    resolve_turn_grounding_async,
    turn_history_text,
)
from ..domains.guided_focus import (
    build_local_sequence_visible_fallback,
    resource_contract_stream_recovery_requested,
)
from ..domains.provider_recovery import (
    build_coaching_service,
    ensure_agent_tools_ready,
    ensure_streaming_ready,
    provider_is_live_usable,
    reject_blank_coach_message,
)
from ..domains.resources import (
    apply_auto_resource_agent_evidence,
    auto_resource_lookup_tool_events,
    persist_external_references_as_background,
    should_attach_auto_resource_events,
)
from ..domains.session_snapshot import hydrate_snapshot, persist_turn_reflection
from ..domains.session_turn import (
    build_session_response,
    execute_turn,
    honest_unusable_provider_stream,
)
from ..domains.state import CoachTurnPayload, scoped_turn_memory_cache, turn_memory_snapshot
from ..domains.stream_ops import (
    build_conversation_history,
    coach_turn_mapping,
    extract_coach_turn_payload,
    json_object_payload,
    resolve_stream_id,
    safe_stream_delta,
    sse_complete_frame,
    stream_frame,
    stream_status_event,
    turn_request_from_stream_payload,
)
from ..domains.training import (
    answer_mode_preference_for_persistence,
    profile_with_teaching_style,
    request_with_workspace_defaults,
    resolved_profile,
    workspace_preferences,
)
from ..domains.training_activation import (
    build_guided_training_visible_fallback,
    guarantee_guided_learn_first_training_card,
    should_bypass_agent_loop_for_guided_training,
    sync_live_selected_training_card_snapshot,
)
from ..domains.turn_metadata import (
    apply_guided_lane_visible_fallback,
    apply_guided_training_visible_fallback,
    finalize_stream_persistence,
    prepare_stream_user_message,
)
from ..domains.turn_summary import (
    consume_provider_empty_reply_override,
    consume_provider_reply_failure_override,
    merge_agent_finalize_into_coach_turn,
)
from ..domains.workspace import (
    apply_host_workspace_trust_attestation,
    current_workspace_id,
    leftover_runtime_for_workspace,
    message_confirms_learning_project_folder,
    message_rejects_learning_project_folder,
    workspace_learning_project_state,
)
from ..router_support import (
    _normalize_resource_turn_request,
    _resolve_agent_loop_enabled,
    register_request_workspace_path,
)
from ..routes.resources import PrepareResearchTurn
from ..runtime import SessionState, TrainerRuntime
from ..turn_runtime import (
    StreamCancelChecker,
    StreamExecutionState,
    StreamPublishFn,
    TurnRuntime,
)
from .core_sessions import SessionMessageHandler
from .core_shared import (
    _schedule_background_tail,
    finish_research_preparation,
    observe_goal_for_request,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

logger = logging.getLogger(__name__)


def _make_stream_cancelled_checker(
    core: CoreRouteDeps,
    *,
    stream_id: str,
    http_request: Request,
) -> StreamCancelChecker:
    async def _is_cancelled() -> bool:
        if core.domain.stream_cancellation_requested(stream_id):
            return True
        try:
            return await http_request.is_disconnected()
        except RuntimeError:
            return False

    return _is_cancelled


async def _consume_agentic_coach_events(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    st: StreamExecutionState,
    *,
    coaching_service: ProviderService,
    profile: UserProfile,
    request: SessionMessageRequest | TurnRequest,
    workspace_id: str,
    state: SessionState,
    coach_context: dict[str, Any],
    attachments_payload: list[dict[str, Any]],
    stream_id: str,
    request_id: str,
    stream_cancelled: StreamCancelChecker,
    publish_fn: StreamPublishFn,
) -> AsyncIterator[str]:
    agent_context = with_runtime_coach_context(
        runtime,
        coach_context,
        workspace_id=workspace_id,
        session_id=state.session_id,
    )
    agent_context["stream_cancel_event"] = core.domain.stream_cancellation_events.get(stream_id)

    # Said once, before the first model call: this turn can be steered while it
    # runs, because the loop reads the session's steer queue at every boundary.
    yield stream_status_event("agent_loop", stream_id)
    async for event in coaching_service.coaching_reply_agentic_stream(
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
        history=build_conversation_history(
            state.snapshot.messages,
            active_view=request.active_view,
            drop_latest_user=True,
        ),
    ):
        if await stream_cancelled():
            async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                core,
                st,
                stream_id=stream_id,
                request_id=request_id,
                publish_fn=publish_fn,
            ):
                yield abort_frame
            return
        if not isinstance(event, dict):
            continue
        event_type = str(event.get("type") or "")
        if st.provider_first_event_at is None and event_type in {
            "provider_activity",
            "text",
            "tool_call",
            "final",
        }:
            st.provider_first_event_at = time.perf_counter()
        if event_type == "provider_activity":
            activity_phase = str(event.get("phase") or "")
            if activity_phase == "model_reasoning":
                yield stream_status_event("model_reasoning", stream_id)
            elif activity_phase == "tool_drafting" and event.get("name"):
                yield stream_status_event(
                    "tool_intent",
                    stream_id,
                    detail={"name": str(event.get("name"))},
                )
        elif event_type == "text":
            delta = str(event.get("delta") or "")
            if delta:
                st.full_content += delta
                st.token_count += 1
                if event.get("safe_to_stream") is True and (
                    not requires_formal_plan_commit(request)
                    or formal_plan_commit_tool_succeeded(st.agent_tool_events)
                ):
                    visible_delta, st.pending_streamed_reply_content = safe_stream_delta(
                        st.pending_streamed_reply_content,
                        delta,
                        st.full_content,
                    )
                    if visible_delta:
                        if st.visible_first_at is None:
                            st.visible_first_at = time.perf_counter()
                        st.streamed_reply_content += visible_delta
                        yield f"data: {json.dumps({'chunk': visible_delta})}\n\n"
        elif event_type == "tool_call":
            if st.visible_first_at is None:
                st.visible_first_at = time.perf_counter()
            st.agent_tool_events.append(dict(event))
            yield stream_frame("tool_call", event, stream_id)
        elif event_type == "tool_result":
            st.agent_tool_events.append(dict(event))
            yield stream_frame("tool_result", event, stream_id)
        elif event_type == "step":
            st.agent_steps.append(dict(event))
            yield stream_frame("step", event, stream_id)
        elif event_type == "final":
            final_content = str(event.get("content") or "")
            if final_content:
                st.full_content = final_content
                if event.get("visible_finalized") is True:
                    st.reply_finalized = True
            token_usage_val = event.get("token_usage")
            if isinstance(token_usage_val, dict):
                st.agent_token_usage = dict(token_usage_val)
            summary_val = event.get("summary")
            st.agent_summary = summary_val if isinstance(summary_val, str) else None
            next_step_val = event.get("next_step")
            st.agent_next_step = next_step_val if isinstance(next_step_val, str) else None
            stop_reason_val = event.get("stop_reason")
            st.agent_stop_reason = stop_reason_val if isinstance(stop_reason_val, str) else None
            decision_val = event.get("decision")
            st.agent_decision = decision_val if isinstance(decision_val, str) else None
            blocker_val = event.get("blocker")
            st.agent_blocker = blocker_val if isinstance(blocker_val, str) else None
            note_val = event.get("teaching_note")
            st.agent_teaching_note = note_val if isinstance(note_val, str) else None
            resume_val = event.get("resume_thread")
            st.agent_resume_thread = resume_val if isinstance(resume_val, str) else None
            conf_val = event.get("confidence")
            st.agent_confidence = conf_val if isinstance(conf_val, str) else None
            st.agent_evidence = (
                list(event.get("evidence") or [])
                if isinstance(event.get("evidence"), list)
                else None
            )
            if st.stream_started_at:
                st.agent_duration_ms = max(0, int((time.perf_counter() - st.stream_started_at) * 1000))
        elif event_type == "error":
            if event.get("terminal") is False:
                continue
            async for abort_frame in TurnRuntime.emit_abort_fail_closed(
                core,
                st,
                stream_id=stream_id,
                request_id=request_id,
                publish_fn=publish_fn,
                error_detail=redact_provider_error(
                    event.get("detail"),
                    api_key=getattr(coaching_service, "_api_key", None),
                ),
            ):
                yield abort_frame
            return

    if st.full_content:
        raw_before_finalize = st.full_content
        if st.reply_finalized:
            finalized = raw_before_finalize
        else:
            finalized = coaching_service.finalize_coaching_reply(
                raw_before_finalize,
                profile=profile,
                message=request.message,
                current_file=request.current_file.model_dump() if request.current_file else None,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=agent_context,
                grounded_completion=has_successful_agent_tool_result(st.agent_tool_events),
            )
        st.full_content = preserve_streamed_reply_prefix(
            st.streamed_reply_content,
            finalized,
            raw_before_finalize,
            tool_events=st.agent_tool_events,
            response_language=request.response_language,
        )


async def _consume_plain_coach_chunks(
    core: CoreRouteDeps,
    st: StreamExecutionState,
    *,
    coaching_service: ProviderService,
    profile: UserProfile,
    request: SessionMessageRequest | TurnRequest,
    state: SessionState,
    coach_context: dict[str, Any],
    stream_id: str,
    request_id: str,
    stream_cancelled: StreamCancelChecker,
    publish_fn: StreamPublishFn,
    finalize_even_if_empty: bool,
) -> AsyncIterator[str]:
    async for chunk in coaching_service.coaching_reply_stream(
        profile,
        request.message,
        request.current_file.model_dump() if request.current_file else None,
        response_language=request.response_language,
        answer_mode=request.answer_mode,
        coach_context=dict(coach_context),
        history=build_conversation_history(
            state.snapshot.messages,
            active_view=request.active_view,
            drop_latest_user=True,
        ),
        cancel_event=core.domain.stream_cancellation_events.get(stream_id),
    ):
        if await stream_cancelled():
            async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                core,
                st,
                stream_id=stream_id,
                request_id=request_id,
                publish_fn=publish_fn,
            ):
                yield abort_frame
            return
        delta = str(chunk or "")
        if not finalize_even_if_empty and not delta:
            continue
        st.full_content += delta
        st.token_count += 1
        if st.provider_first_event_at is None and delta:
            st.provider_first_event_at = time.perf_counter()
        visible_chunk, st.pending_streamed_reply_content = safe_stream_delta(
            st.pending_streamed_reply_content,
            delta,
            st.full_content,
        )
        if visible_chunk and not requires_formal_plan_commit(request):
            if st.visible_first_at is None:
                st.visible_first_at = time.perf_counter()
            st.streamed_reply_content += visible_chunk
            yield f"data: {json.dumps({'chunk': visible_chunk})}\n\n"

    raw_before_finalize = st.full_content
    stream_finalization = coaching_service.consume_stream_finalization()
    if stream_finalization is not None:
        candidate_final = stream_finalization[1]
    elif finalize_even_if_empty or st.full_content:
        candidate_final = coaching_service.finalize_coaching_reply(
            raw_before_finalize,
            profile=profile,
            message=request.message,
            current_file=request.current_file.model_dump() if request.current_file else None,
            response_language=request.response_language,
            answer_mode=request.answer_mode,
            coach_context=dict(coach_context),
        )
    else:
        candidate_final = raw_before_finalize
    if coaching_service.peek_last_reply_failure() is None:
        st.full_content = preserve_streamed_reply_prefix(
            st.streamed_reply_content,
            candidate_final,
            raw_before_finalize,
            response_language=request.response_language,
        )
    else:
        st.full_content = candidate_final


def _apply_stream_provider_overrides(
    st: StreamExecutionState,
    *,
    coaching_service: ProviderService,
    state: SessionState,
    coach_turn_map: dict[str, object],
    message: str,
    response_language: str | None,
) -> dict[str, object]:
    provider_empty_reply_override = consume_provider_empty_reply_override(
        coaching_service=coaching_service,
        snapshot=state.snapshot,
        coach_turn=coach_turn_map,
        response_language=response_language,
        assistant_content=st.full_content,
    )
    if provider_empty_reply_override is not None:
        st.provider_failure_detected = True
        st.full_content, updated_turn, override_meta = provider_empty_reply_override
        st.final_agent_meta.update(override_meta)
        return updated_turn

    provider_failure_override = consume_provider_reply_failure_override(
        coaching_service=coaching_service,
        snapshot=state.snapshot,
        coach_turn=coach_turn_map,
        message=message,
        response_language=response_language,
        workspace_id=state.workspace_id,
    )
    if provider_failure_override is not None:
        st.provider_failure_detected = True
        st.full_content, updated_turn, override_meta = provider_failure_override
        st.final_agent_meta.update(override_meta)
        return updated_turn

    return coach_turn_map


def _apply_stream_guided_repairs_and_card(
    runtime: TrainerRuntime,
    st: StreamExecutionState,
    *,
    state: SessionState,
    request: SessionMessageRequest | TurnRequest,
    profile: UserProfile,
    coaching_service: ProviderService,
    coach_turn: CoachTurnPayload,
    scenario: str,
    use_agent_stream: bool,
    guided_training_prefers_local_reply: bool,
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
) -> CoachTurnPayload:
    visible_agent_meta = {
        "stop_reason": st.agent_stop_reason,
        "summary": st.agent_summary,
        "next_step": st.agent_next_step,
        "decision": st.agent_decision,
        "blocker": st.agent_blocker,
        "teaching_note": st.agent_teaching_note,
        "resume_thread": st.agent_resume_thread,
        "confidence": st.agent_confidence,
        "evidence": st.agent_evidence,
        "steps": st.agent_steps,
        "tool_events": st.agent_tool_events,
        "agentic": use_agent_stream and not guided_training_prefers_local_reply,
        **st.final_agent_meta,
    }
    candidate_guided_reply, updated_coach_turn, st.final_agent_meta, _ = (
        apply_guided_lane_visible_fallback(
            reply=st.full_content,
            scenario=str(coach_turn.get("scenario") or scenario),
            learner_message=request.message,
            response_language=request.response_language,
            coach_turn=coach_turn_mapping(coach_turn),
            agent_meta=visible_agent_meta,
        )
    )
    st.full_content = preserve_streamed_reply_prefix(
        st.streamed_reply_content,
        candidate_guided_reply,
        st.full_content,
        tool_events=st.agent_tool_events,
        response_language=request.response_language,
    )
    coach_turn = extract_coach_turn_payload(updated_coach_turn)
    repaired_summary = st.final_agent_meta.get("summary")
    st.agent_summary = repaired_summary if isinstance(repaired_summary, str) else None
    repaired_next_step = st.final_agent_meta.get("next_step")
    st.agent_next_step = repaired_next_step if isinstance(repaired_next_step, str) else None
    repaired_decision = st.final_agent_meta.get("decision")
    st.agent_decision = repaired_decision if isinstance(repaired_decision, str) else None
    repaired_blocker = st.final_agent_meta.get("blocker")
    st.agent_blocker = repaired_blocker if isinstance(repaired_blocker, str) else None
    repaired_note = st.final_agent_meta.get("teaching_note")
    st.agent_teaching_note = repaired_note if isinstance(repaired_note, str) else None
    repaired_resume = st.final_agent_meta.get("resume_thread")
    st.agent_resume_thread = repaired_resume if isinstance(repaired_resume, str) else None
    repaired_conf = st.final_agent_meta.get("confidence")
    st.agent_confidence = repaired_conf if isinstance(repaired_conf, str) else None
    repaired_evidence = st.final_agent_meta.get("evidence")
    st.agent_evidence = list(repaired_evidence) if isinstance(repaired_evidence, list) else None

    sync_live_selected_training_card_snapshot(runtime, state)
    return coach_turn


async def _finalize_and_build_stream_response(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    st: StreamExecutionState,
    *,
    state: SessionState,
    request: SessionMessageRequest | TurnRequest,
    profile: UserProfile,
    coaching_service: ProviderService,
    workspace_id: str,
    request_id: str,
    scenario: str,
    learner_signal: str,
    coach_turn_data: dict[str, object],
    artifacts: dict[str, object],
    suggested_actions: list[dict[str, object]],
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
    coach_context: dict[str, object] | None,
    stream_id: str,
    stream_cancelled: StreamCancelChecker,
    publish_fn: StreamPublishFn,
    attachment_delivery: dict[str, object] | None = None,
    include_file_in_hydrate: bool = False,
    response_snapshot: WorkbenchSnapshot | None = None,
    pre_build_hook: Callable[[dict[str, object]], None] | None = None,
) -> tuple[bool, SessionMessageResponse | None, dict[str, object] | None, list[str]]:
    """Run final repair, grounding, persistence, and response assembly for SSE lanes."""
    coach_turn_data = (
        repair_generic_finalize_next_step(
            st.full_content,
            st.final_agent_meta if st.final_agent_meta else None,
            coach_turn_data,
            response_language=request.response_language,
        )
        or coach_turn_data
    )
    grounding_decision = await resolve_turn_grounding_async(
        runtime,
        coach_turn_payload=coach_turn_data,
        reply_content=st.full_content,
        request=request,
        agent_meta=st.final_agent_meta if st.final_agent_meta else None,
        history_text=turn_history_text(state.snapshot),
        coaching_service=coaching_service,
    )
    st.final_agent_meta = (
        apply_grounding_decision(
            coach_turn_payload=coach_turn_data,
            decision=grounding_decision,
            agent_meta=st.final_agent_meta if st.final_agent_meta else None,
        )
        or st.final_agent_meta
    )
    if not st.provider_failure_detected:
        _schedule_background_tail(
            persist_external_references_as_background,
            runtime,
            workspace_id=workspace_id,
            scenario=scenario,
            coach_turn_data=coach_turn_data,
        )
    if await stream_cancelled():
        abort_frames: list[str] = []
        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
            core,
            st,
            stream_id=stream_id,
            request_id=request_id,
            publish_fn=publish_fn,
        ):
            abort_frames.append(abort_frame)
        return True, None, None, abort_frames

    def _persist_and_build() -> tuple[SessionMessageResponse, dict[str, object]]:
        persist_turn_reflection(
            runtime,
            workspace_id=workspace_id,
            session_id=state.session_id,
            user_message=request.message,
            scenario=scenario,
            response_language=request.response_language,
            answer_mode=answer_mode_preference_for_persistence(
                raw_requested_answer_mode,
                saved_answer_mode,
                request.answer_mode,
                profile.answer_policy if profile else None,
            ),
            coach_defaults=request.coach_defaults,
            coach_turn_data=coach_turn_data,
            grounding_decision=grounding_decision,
            stop_reason=str(st.final_agent_meta.get("stop_reason") or ""),
            recovered_stop_reason=str(st.final_agent_meta.get("recovered_stop_reason") or ""),
            local_sequence_fallback=bool(st.final_agent_meta.get("local_sequence_fallback")),
            reply_content=st.full_content,
            turn_key=request_id or None,
        )
        persist_recovered_plan_resume_after_turn(
            runtime,
            workspace_id=workspace_id,
            request=request,
            reply_content=st.full_content,
            agent_meta=st.final_agent_meta,
            coach_context=coach_context,
            recovered_status=state.snapshot.plan_runtime_status
            if isinstance(state.snapshot.plan_runtime_status, dict)
            else None,
        )
        state.snapshot.memory = turn_memory_snapshot(runtime, workspace_id, refresh=True)
        state.snapshot.profile = runtime.memory_service.effective_profile(workspace_id) or profile
        if include_file_in_hydrate:
            hydrate_snapshot(
                core.domain,
                state.snapshot,
                response_language=request.response_language,
                answer_mode=request.answer_mode or (profile.answer_policy if profile else None),
                scenario=scenario,
                learner_signal=learner_signal,
                message=request.message,
                current_file=request.current_file,
                active_view=request.active_view,
                session_workspace_id=workspace_id,
            )
        else:
            hydrate_snapshot(
                core.domain,
                state.snapshot,
                response_language=request.response_language,
                answer_mode=request.answer_mode or (profile.answer_policy if profile else None),
                scenario=scenario,
                learner_signal=learner_signal,
                message=request.message,
                session_workspace_id=workspace_id,
            )
        if pre_build_hook is not None:
            pre_build_hook(coach_turn_data)
        built = build_session_response(
            core.domain,
            state=state,
            request=request,
            reply_content=st.full_content,
            artifacts=artifacts,
            suggested_actions=suggested_actions,
            scenario=scenario,
            learner_signal=learner_signal,
            coach_turn_data=coach_turn_data,
            response_snapshot=response_snapshot,
            agent_meta=st.final_agent_meta or None,
            attachment_delivery=attachment_delivery,
            streamed_prefix=st.streamed_reply_content if not st.provider_failure_detected else "",
        )
        return built, json_object_payload(built)

    built_response, response_data = await asyncio.to_thread(_persist_and_build)
    return False, built_response, response_data, []


async def _run_non_coach_prepared_turn_stream(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    st: StreamExecutionState,
    *,
    request: TurnRequest,
    payload: dict[str, Any],
    original_intent: str,
    workspace_id: str,
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
    stream_id: str,
    request_id: str,
    stream_cancelled: StreamCancelChecker,
    publish_fn: StreamPublishFn,
    set_resolved_state: Callable[[SessionState, ProviderService], None],
) -> AsyncIterator[str]:
    preparation_or_response, _prepared_artifacts, prepared_service = (
        await execute_turn(
            core.domain,
            request,
            payload,
            stream=True,
            stream_id=stream_id,
        )
    )
    if not (
        isinstance(preparation_or_response, dict)
        and preparation_or_response.get("__turn_stream_preparation__") is True
    ):
        raise TypeError("Turn stream preparation was not produced for the requested turn.")

    preparation = preparation_or_response
    prepared_state = preparation.get("state")
    prepared_request = preparation.get("request")
    prepared_profile = preparation.get("profile")
    prepared_coach_turn = preparation.get("coach_turn_data")
    if not isinstance(prepared_state, SessionState):
        raise TypeError("Turn stream preparation is missing session state.")
    if not isinstance(prepared_request, TurnRequest):
        raise TypeError("Turn stream preparation is missing the normalized request.")
    if not isinstance(prepared_profile, UserProfile):
        raise TypeError("Turn stream preparation is missing the learner profile.")
    if not isinstance(prepared_coach_turn, dict):
        raise TypeError("Turn stream preparation is missing coach-turn data.")
    if not isinstance(prepared_service, ProviderService):
        raise TypeError("Turn stream preparation is missing the provider service.")

    set_resolved_state(prepared_state, prepared_service)
    state = prepared_state
    st.preexisting_assistant_ids = {
        message.id for message in state.snapshot.messages if message.role == "assistant"
    }
    st.stream_user_message = next(
        (
            message
            for message in reversed(state.snapshot.messages)
            if message.role == "user"
            and str(message.metadata.get("stream_id") or "").strip() == stream_id
        ),
        None,
    )
    request = prepared_request
    profile = prepared_profile
    coaching_service = prepared_service
    artifacts: dict[str, object] = normalized_object_mapping(preparation.get("artifacts")) or {}
    suggested_actions = list(preparation.get("suggested_actions") or [])
    st.final_agent_meta = dict(normalized_object_mapping(preparation.get("agent_meta")) or {})
    coach_turn_data = dict(prepared_coach_turn)
    response_snapshot = preparation.get("response_snapshot")
    if not isinstance(response_snapshot, WorkbenchSnapshot):
        response_snapshot = state.snapshot
    scenario = str(preparation.get("scenario") or coach_turn_data.get("scenario") or "general")
    learner_signal = str(preparation.get("learner_signal") or "")
    raw_delivery = preparation.get("attachment_delivery")
    attachment_delivery = raw_delivery if isinstance(raw_delivery, dict) else None
    fallback_reply = str(preparation.get("fallback_reply") or "").strip()
    use_agent_stream = bool(preparation.get("use_agent_loop"))
    attachments_payload = [attachment.model_dump() for attachment in request.attachments]
    raw_coach_ctx = coach_turn_data.get("coach_context")
    coach_context = raw_coach_ctx if isinstance(raw_coach_ctx, dict) else {}

    prepared_raw_answer_mode = str(
        preparation.get("raw_requested_answer_mode") or raw_requested_answer_mode
    ).strip()
    prepared_saved_answer_mode = str(
        preparation.get("saved_answer_mode") or saved_answer_mode
    ).strip()
    st.provider_failure_detected = bool(preparation.get("provider_failure_detected"))

    st.model_requested_at = time.perf_counter()
    yield stream_status_event("requesting_model", stream_id)
    if use_agent_stream:
        async for frame in _consume_agentic_coach_events(
            runtime,
            core,
            st,
            coaching_service=coaching_service,
            profile=profile,
            request=request,
            workspace_id=workspace_id,
            state=state,
            coach_context=coach_context,
            attachments_payload=attachments_payload,
            stream_id=stream_id,
            request_id=request_id,
            stream_cancelled=stream_cancelled,
            publish_fn=publish_fn,
        ):
            yield frame
        if st.aborted:
            return
        if not st.agent_resume_thread and (st.agent_summary or st.agent_next_step):
            st.agent_resume_thread = build_resume_thread_text(
                str(st.agent_summary or "").strip(),
                str(st.agent_next_step or "").strip(),
                response_language=request.response_language,
            )
    else:
        async for frame in _consume_plain_coach_chunks(
            core,
            st,
            coaching_service=coaching_service,
            profile=profile,
            request=request,
            state=state,
            coach_context=with_runtime_coach_context(
                runtime,
                coach_context,
                workspace_id=workspace_id,
                session_id=state.session_id,
            ),
            stream_id=stream_id,
            request_id=request_id,
            stream_cancelled=stream_cancelled,
            publish_fn=publish_fn,
            finalize_even_if_empty=False,
        ):
            yield frame
        if st.aborted:
            return

    if not st.full_content:
        st.full_content = fallback_reply
    if not st.full_content:
        st.full_content = coaching_service._fallback_empty_reply(
            profile=profile,
            message=request.message,
            current_file=request.current_file.model_dump() if request.current_file else None,
            response_language=request.response_language,
            answer_mode=request.answer_mode,
            coach_context=coach_context,
        )
        st.token_count += 1

    coach_turn_data = _apply_stream_provider_overrides(
        st,
        coaching_service=coaching_service,
        state=state,
        coach_turn_map=coach_turn_data,
        message=request.message,
        response_language=request.response_language,
    )

    if use_agent_stream and not st.provider_failure_detected:
        st.final_agent_meta = merge_stream_agent_metadata(
            st.final_agent_meta,
            {
                "stop_reason": st.agent_stop_reason,
                "summary": st.agent_summary,
                "next_step": st.agent_next_step,
                "decision": st.agent_decision,
                "blocker": st.agent_blocker,
                "teaching_note": st.agent_teaching_note,
                "resume_thread": st.agent_resume_thread,
                "confidence": st.agent_confidence,
                "evidence": st.agent_evidence,
                "steps": st.agent_steps,
                "tool_events": st.agent_tool_events,
                "duration_ms": st.agent_duration_ms,
                "agentic": True,
            },
        )
        coach_turn_data = merge_agent_finalize_into_coach_turn(
            coach_turn_data,
            summary=st.agent_summary,
            next_step=st.agent_next_step,
            blocker=st.agent_blocker,
            resume_thread=st.agent_resume_thread,
            decision=st.agent_decision,
            teaching_note=st.agent_teaching_note,
            confidence=st.agent_confidence,
            evidence=st.agent_evidence,
        ) or coach_turn_data

    if await stream_cancelled():
        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
            core,
            st,
            stream_id=stream_id,
            request_id=request_id,
            publish_fn=publish_fn,
        ):
            yield abort_frame
        return

    def _post_hydrate_non_coach(_turn_data: dict[str, object]) -> None:
        if request.intent == "plan" and request.formal_plan_mutation:
            persisted_plan = runtime.repository.get_latest_plan(workspace_id)
            _leftover_after, leftover_runtime_after = leftover_runtime_for_workspace(
                runtime, workspace_id
            )
            if persisted_plan is not None and is_formal_plan_live_for_fill(
                plan=persisted_plan,
                runtime=leftover_runtime_after,
                existing=leftover_runtime_after,
            ):
                state.snapshot.plan = persisted_plan

    aborted, _built, response_data, abort_frames = await _finalize_and_build_stream_response(
        runtime,
        core,
        st,
        state=state,
        request=request,
        profile=profile,
        coaching_service=coaching_service,
        workspace_id=workspace_id,
        request_id=request_id,
        scenario=scenario,
        learner_signal=learner_signal,
        coach_turn_data=coach_turn_data,
        artifacts=artifacts,
        suggested_actions=suggested_actions,
        raw_requested_answer_mode=prepared_raw_answer_mode,
        saved_answer_mode=prepared_saved_answer_mode,
        coach_context=coach_context,
        stream_id=stream_id,
        stream_cancelled=stream_cancelled,
        publish_fn=publish_fn,
        attachment_delivery=attachment_delivery,
        include_file_in_hydrate=True,
        response_snapshot=state.snapshot,
        pre_build_hook=_post_hydrate_non_coach,
    )
    if aborted:
        for abort_frame in abort_frames:
            yield abort_frame
        return
    assert response_data is not None
    response_data["artifacts"] = artifacts
    response_data["intent"] = original_intent

    async for frame in TurnRuntime(runtime, core).commit_and_emit_complete_frame(
        st,
        state=state,
        workspace_id=workspace_id,
        response_data=response_data,
        coaching_service=coaching_service,
        stream_id=stream_id,
        request_id=request_id,
        stream_cancelled=stream_cancelled,
        publish_fn=publish_fn,
        user_message=request.message,
    ):
        yield frame


async def _run_coach_lane_stream(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    st: StreamExecutionState,
    *,
    state: SessionState,
    profile: UserProfile,
    request: SessionMessageRequest | TurnRequest,
    workspace_id: str,
    coaching_service: ProviderService,
    use_agent_stream: bool,
    attachment_delivery: dict[str, object] | None,
    attachments_payload: list[dict[str, Any]],
    stream_recovery_requested: bool,
    raw_requested_answer_mode: str,
    saved_answer_mode: str,
    stream_id: str,
    request_id: str,
    stream_cancelled: StreamCancelChecker,
    publish_fn: StreamPublishFn,
    recover_plain_stream_fn: Callable[[], Awaitable[dict[str, object]]],
    synthesize_resume_thread: bool,
    include_resume_thread_in_stream_meta: bool,
    update_plan_on_turn: bool,
    original_intent: str | None = None,
    prepare_research_turn: PrepareResearchTurn | None = None,
) -> AsyncIterator[str]:
    st.preexisting_assistant_ids = {
        message.id for message in state.snapshot.messages if message.role == "assistant"
    }
    st.stream_user_message, _ = prepare_stream_user_message(
        runtime,
        state=state,
        request=request,
        profile=profile,
        attachment_delivery=attachment_delivery,
        stream_id=stream_id,
    )

    def _prepare_coach_stream_turn() -> tuple[
        CoachTurnPayload,
        str,
        bool,
        dict[str, str] | None,
        list[dict[str, object]],
    ]:
        state.snapshot.memory = turn_memory_snapshot(runtime, state.workspace_id)
        resolved_turn: CoachTurnPayload = resolve_coach_turn(
            core.domain,
            state=state,
            profile=profile,
            request=request,
            message=request.message,
            coaching_service=coaching_service,
            current_task=state.snapshot.current_task,
            current_plan=state.snapshot.plan,
            current_evaluation=state.snapshot.evaluation,
        )
        resolved_scenario = str(resolved_turn.get("scenario") or "general")
        if guarantee_guided_learn_first_training_card(
            runtime,
            workspace_id=state.workspace_id,
            scenario=str(resolved_turn["scenario"] or ""),
            message=request.message,
            current_file=request.current_file,
            response_language=request.response_language,
            active_thread=state.snapshot.memory.active_thread,
            requested_answer_mode=raw_requested_answer_mode,
            saved_answer_mode=saved_answer_mode,
            profile=profile,
        ):
            state.snapshot.memory = turn_memory_snapshot(runtime, state.workspace_id, refresh=True)
        prefers_local = should_bypass_agent_loop_for_guided_training(
            runtime,
            workspace_id=state.workspace_id,
            scenario=str(resolved_turn["scenario"] or resolved_scenario),
            message=request.message,
            active_view=request.active_view,
            requested_answer_mode=raw_requested_answer_mode,
            saved_answer_mode=saved_answer_mode,
            profile=profile,
        )
        local_reply = (
            build_guided_training_visible_fallback(
                runtime,
                workspace_id=state.workspace_id,
                response_language=request.response_language,
            )
            if prefers_local
            else None
        )
        res_events = auto_resource_lookup_tool_events(
            dict(resolved_turn["coach_context"]),
            request.message,
        )
        return resolved_turn, resolved_scenario, prefers_local, local_reply, res_events

    (
        coach_turn,
        scenario,
        guided_training_prefers_local_reply,
        guided_training_local_reply,
        auto_resource_events,
    ) = await asyncio.to_thread(_prepare_coach_stream_turn)

    if guided_training_local_reply is None:
        st.model_requested_at = time.perf_counter()
        yield stream_status_event("requesting_model", stream_id)

    if guided_training_local_reply is not None:
        st.full_content, updated_coach_turn, guided_meta = (
            apply_guided_training_visible_fallback(
                coach_turn=coach_turn_mapping(coach_turn),
                fallback=guided_training_local_reply,
            )
        )
        coach_turn = extract_coach_turn_payload(updated_coach_turn)
        st.final_agent_meta.update(guided_meta)
        st.token_count += 1
    elif use_agent_stream and not guided_training_prefers_local_reply:
        async for frame in _consume_agentic_coach_events(
            runtime,
            core,
            st,
            coaching_service=coaching_service,
            profile=profile,
            request=request,
            workspace_id=workspace_id,
            state=state,
            coach_context=dict(coach_turn["coach_context"]),
            attachments_payload=attachments_payload,
            stream_id=stream_id,
            request_id=request_id,
            stream_cancelled=stream_cancelled,
            publish_fn=publish_fn,
        ):
            yield frame
        if st.aborted:
            return
        if synthesize_resume_thread and not st.agent_resume_thread and (
            st.agent_summary or st.agent_next_step
        ):
            st.agent_resume_thread = build_resume_thread_text(
                str(st.agent_summary or "").strip(),
                str(st.agent_next_step or "").strip(),
                response_language=request.response_language,
            )
        if not st.full_content:
            local_sequence_fallback = build_local_sequence_visible_fallback(
                coach_context=dict(coach_turn["coach_context"]),
                response_language=request.response_language,
            )
            if local_sequence_fallback is not None:
                st.full_content = local_sequence_fallback["reply"]
                coaching_service.clear_last_reply_override()
                st.agent_summary = st.agent_summary or local_sequence_fallback["summary"]
                st.agent_next_step = st.agent_next_step or local_sequence_fallback["next_step"]
                st.agent_teaching_note = (
                    st.agent_teaching_note or local_sequence_fallback["teaching_note"]
                )
                st.agent_resume_thread = (
                    st.agent_resume_thread or local_sequence_fallback["resume_thread"]
                )
                st.final_agent_meta["local_sequence_fallback"] = True
                if str(st.agent_stop_reason or "").strip() == "empty_response":
                    st.final_agent_meta["fell_back"] = True
                    st.final_agent_meta["recovered_stop_reason"] = "empty_response"
                    st.final_agent_meta["stop_reason"] = "completed"
            else:
                st.full_content = coaching_service._fallback_empty_reply(
                    profile=profile,
                    message=request.message,
                    current_file=request.current_file.model_dump() if request.current_file else None,
                    response_language=request.response_language,
                    answer_mode=request.answer_mode,
                    coach_context=dict(coach_turn["coach_context"]),
                )
            st.token_count += 1
        updated_coach_turn = merge_agent_finalize_into_coach_turn(
            coach_turn_mapping(coach_turn),
            summary=st.agent_summary,
            next_step=st.agent_next_step,
            blocker=st.agent_blocker,
            resume_thread=st.agent_resume_thread,
            decision=st.agent_decision,
            teaching_note=st.agent_teaching_note,
            confidence=st.agent_confidence,
            evidence=st.agent_evidence,
        )
        coach_turn = extract_coach_turn_payload(updated_coach_turn)
    else:
        try:
            async for frame in _consume_plain_coach_chunks(
                core,
                st,
                coaching_service=coaching_service,
                profile=profile,
                request=request,
                state=state,
                coach_context=with_runtime_coach_context(
                    runtime,
                    coach_turn["coach_context"],
                    workspace_id=workspace_id,
                    session_id=state.session_id,
                ),
                stream_id=stream_id,
                request_id=request_id,
                stream_cancelled=stream_cancelled,
                publish_fn=publish_fn,
                finalize_even_if_empty=True,
            ):
                yield frame
            if st.aborted:
                return
        except Exception:
            if not stream_recovery_requested or st.streamed_reply_content or st.full_content:
                raise
            if st.stream_user_message is not None:
                provisional_id = st.stream_user_message.id
                state.snapshot.messages = [
                    item for item in state.snapshot.messages if item.id != provisional_id
                ]
                st.stream_user_message = None
            recovered_payload = await recover_plain_stream_fn()
            reply_record = recovered_payload.get("reply")
            reply_content = (
                str(reply_record.get("content") or "").strip()
                if isinstance(reply_record, dict)
                else ""
            )
            if reply_content:
                st.token_count += 1
                yield f"data: {json.dumps({'chunk': reply_content})}\n\n"
            st.stream_committed = True
            recovered_payload = publish_fn(recovered_payload)
            st.stream_singleflight_published = True
            yield sse_complete_frame(
                core.domain,
                tokens=st.token_count,
                response_data=recovered_payload,
                stream_id=stream_id,
                provider_failure_detected=True,
            )
            return

    if await stream_cancelled():
        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
            core,
            st,
            stream_id=stream_id,
            request_id=request_id,
            publish_fn=publish_fn,
        ):
            yield abort_frame
        return

    updated_turn_map = _apply_stream_provider_overrides(
        st,
        coaching_service=coaching_service,
        state=state,
        coach_turn_map=coach_turn_mapping(coach_turn),
        message=request.message,
        response_language=request.response_language,
    )
    coach_turn = extract_coach_turn_payload(updated_turn_map)

    if not st.provider_failure_detected:
        coach_turn = await asyncio.to_thread(
            _apply_stream_guided_repairs_and_card,
            runtime,
            st,
            state=state,
            request=request,
            profile=profile,
            coaching_service=coaching_service,
            coach_turn=coach_turn,
            scenario=scenario,
            use_agent_stream=use_agent_stream,
            guided_training_prefers_local_reply=guided_training_prefers_local_reply,
            raw_requested_answer_mode=raw_requested_answer_mode,
            saved_answer_mode=saved_answer_mode,
        )

    if await stream_cancelled():
        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
            core,
            st,
            stream_id=stream_id,
            request_id=request_id,
            publish_fn=publish_fn,
        ):
            yield abort_frame
        return

    def _post_hydrate_coach(coach_turn_map: dict[str, object]) -> None:
        if update_plan_on_turn:
            update_snapshot_plan_from_turn(
                runtime,
                state=state,
                reply_content=st.full_content,
                coach_turn=coach_turn_map,
                allow_formal_plan_mutation=requires_formal_plan_commit(request),
            )
        if use_agent_stream and not guided_training_prefers_local_reply:
            stream_agent_meta: dict[str, object] = {
                "stop_reason": st.agent_stop_reason,
                "summary": st.agent_summary,
                "next_step": st.agent_next_step,
                "decision": st.agent_decision,
                "blocker": st.agent_blocker,
                "teaching_note": st.agent_teaching_note,
                "confidence": st.agent_confidence,
                "evidence": st.agent_evidence,
                "steps": st.agent_steps,
                "tool_events": st.agent_tool_events,
                "agentic": True,
                **(normalize_attachment_delivery_payload(attachment_delivery) or {}),
            }
            if include_resume_thread_in_stream_meta:
                stream_agent_meta["resume_thread"] = st.agent_resume_thread
            st.final_agent_meta = merge_stream_agent_metadata(
                st.final_agent_meta,
                stream_agent_meta,
                preserve_failure=st.provider_failure_detected,
            )
        if should_attach_auto_resource_events(st.final_agent_meta):
            st.final_agent_meta = dict(
                apply_auto_resource_agent_evidence(st.final_agent_meta, auto_resource_events)
                or st.final_agent_meta
            )

    aborted, built_response, response_data, abort_frames = (
        await _finalize_and_build_stream_response(
            runtime,
            core,
            st,
            state=state,
            request=request,
            profile=profile,
            coaching_service=coaching_service,
            workspace_id=workspace_id,
            request_id=request_id,
            scenario=str(coach_turn["scenario"]),
            learner_signal=str(coach_turn["learner_signal"]),
            coach_turn_data=coach_turn_mapping(coach_turn),
            artifacts=dict(coach_turn["artifacts"]),
            suggested_actions=list(coach_turn["suggested_actions"]),
            raw_requested_answer_mode=raw_requested_answer_mode,
            saved_answer_mode=saved_answer_mode,
            coach_context=coach_turn.get("coach_context")
            if isinstance(coach_turn, dict)
            else None,
            stream_id=stream_id,
            stream_cancelled=stream_cancelled,
            publish_fn=publish_fn,
            attachment_delivery=attachment_delivery,
            include_file_in_hydrate=False,
            pre_build_hook=_post_hydrate_coach,
        )
    )
    if aborted:
        for abort_frame in abort_frames:
            yield abort_frame
        return
    assert response_data is not None
    if original_intent is not None:
        response_data["artifacts"] = dict(coach_turn["artifacts"])
        response_data["intent"] = original_intent

    async def _maybe_finish_research(target_payload: dict[str, object]) -> None:
        if (
            prepare_research_turn is not None
            and isinstance(request, TurnRequest)
            and preparation_requested(request.message)
            and isinstance(built_response, SessionMessageResponse)
            and not st.provider_failure_detected
            and await finish_research_preparation(
                runtime,
                prepare_research_turn,
                request,
                built_response,
                workspace_id,
                coaching_service,
                stream_cancelled,
            )
        ):
            updated_response = json_object_payload(built_response)
            target_payload.update(
                reply=updated_response["reply"],
                snapshot=updated_response["snapshot"],
            )

    async for frame in TurnRuntime(runtime, core).commit_and_emit_complete_frame(
        st,
        state=state,
        workspace_id=workspace_id if original_intent is not None else state.workspace_id,
        response_data=response_data,
        coaching_service=coaching_service,
        stream_id=stream_id,
        request_id=request_id,
        stream_cancelled=stream_cancelled,
        publish_fn=publish_fn,
        post_save_hook=_maybe_finish_research if prepare_research_turn is not None else None,
        user_message=request.message,
    ):
        yield frame


def _stream_recovery_requested_for_turn(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    message: str,
) -> bool:
    requested = resource_contract_stream_recovery_requested(message)
    if requested:
        return True
    learning_project_state = workspace_learning_project_state(runtime, workspace_id)
    return learning_project_state.get("prompt_status") == "pending" and (
        message_confirms_learning_project_folder(message)
        or message_rejects_learning_project_folder(message)
    )


def _stream_finish_kwargs(
    *,
    workspace_id: str,
    session_id: str,
    request_id: str,
    message: str,
) -> dict[str, Any]:
    return {
        "workspace_id": workspace_id,
        "session_id": session_id,
        "request_id": request_id,
        "message": message,
        "record_event": False,
    }


def _register_session_message_stream_route(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    *,
    session_message_handler: SessionMessageHandler,
) -> None:
    """Register /session/message/stream."""

    @router.post("/session/message/stream")
    async def session_message_stream(payload: dict, http_request: Request) -> StreamingResponse:
        with scoped_turn_memory_cache():
            core.domain.stream_snapshot_fields.set(
                "slim" if str(payload.get("fields") or "") == "slim" else "full"
            )
            stream_id = resolve_stream_id(payload)
            request = SessionMessageRequest.model_validate(payload)
            workspace_id = current_workspace_id(
                runtime,
                session_id=request.session_id,
                workspace_id=request.workspace_id,
            )
            apply_host_workspace_trust_attestation(runtime, workspace_id, payload)
            observe_goal_for_request(runtime, request, workspace_id)
            state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
            register_request_workspace_path(runtime, state.workspace_id, payload, request)
            profile = resolved_profile(runtime, state.workspace_id)
            raw_requested_answer_mode = str(
                payload.get("answer_mode") or payload.get("answerMode") or ""
            ).strip()
            saved_answer_mode = str(
                workspace_preferences(runtime, workspace_id).get("answer_mode") or ""
            ).strip()
            request = request_with_workspace_defaults(
                runtime,
                request,
                workspace_id=workspace_id,
                profile=profile,
            )
            profile = profile_with_teaching_style(profile, request.teaching_style)
            turn_rt = TurnRuntime(runtime, core)
            coaching_service = turn_rt.resolve_coaching_service(
                payload,
                workspace_id=state.workspace_id,
                request=request,
                prefer_session_provider=True,
                ensure_ready=True,
            )

            request_id = str(request.request_id or "").strip()
            request_key = (workspace_id, str(request.session_id or "").strip(), request_id)
            publish_kwargs = _stream_finish_kwargs(
                workspace_id=workspace_id,
                session_id=str(request.session_id or ""),
                request_id=request_id,
                message=request.message,
            )

            def _publish_stream_session_response(
                payload_map: dict[str, object],
            ) -> dict[str, object]:
                return turn_rt.publish_singleflight(
                    request_key, payload_map, **publish_kwargs
                )

            def _fail_stream_session_singleflight(error: BaseException) -> None:
                if request_id:
                    turn_rt.fail_singleflight(
                        request_key, error, default_message="session message failed"
                    )

            if request_id:
                kind, cached_response, shared_future = turn_rt.claim_singleflight(request_key)
                if kind in ("wait", "cached"):
                    return StreamingResponse(
                        turn_rt.build_singleflight_waiter_stream(
                            kind=kind,
                            cached_response=cached_response,
                            shared_future=shared_future,
                            stream_id=stream_id,
                            request_id=request_id,
                            workspace_id=workspace_id,
                            session_id=request.session_id,
                            message=request.message,
                            request_key=request_key,
                            coaching_service=coaching_service,
                        ),
                        media_type="text/event-stream",
                    )

            if coaching_service is not None:
                runtime.adopt_request_provider_evidence(request, coaching_service)
            if not provider_is_live_usable(runtime, coaching_service, payload):
                turn_request = turn_request_from_stream_payload(payload, intent="coach")
                core.domain.register_stream_cancellation(stream_id)
                return StreamingResponse(
                    honest_unusable_provider_stream(
                        core.domain,
                        turn_request,
                        payload,
                        stream_id=stream_id,
                        original_intent="coach",
                        http_request=http_request,
                        publish_complete=_publish_stream_session_response if request_id else None,
                        fail_inflight=_fail_stream_session_singleflight if request_id else None,
                    ),
                    media_type="text/event-stream",
                )

            try:
                ensure_streaming_ready(runtime, coaching_service, request.response_language)
                ensure_agent_tools_ready(runtime, request, coaching_service)
                active_service = cast(ProviderService, coaching_service)
                use_agent_stream = _resolve_agent_loop_enabled(
                    request,
                    active_service,
                    stream=True,
                    payload=payload,
                )
                attachment_delivery = describe_request_attachment_delivery(
                    request,
                    active_service,
                    use_agent_loop=use_agent_stream,
                )
                attachments_payload = [a.model_dump() for a in request.attachments]
                stream_recovery_requested = _stream_recovery_requested_for_turn(
                    runtime, workspace_id=state.workspace_id, message=request.message
                )
            except BaseException as exc:
                _fail_stream_session_singleflight(exc)
                raise

        stream_cancelled = _make_stream_cancelled_checker(
            core,
            stream_id=stream_id,
            http_request=http_request,
        )

        async def _recover_session_stream() -> dict[str, object]:
            nested_payload = dict(payload)
            nested_payload["_skip_singleflight_claim"] = True
            response_data = await session_message_handler(nested_payload)
            response_payload = (
                {str(key): value for key, value in response_data.items()}
                if isinstance(response_data, dict)
                else json_object_payload(response_data)
            )
            if "agent" not in response_payload and isinstance(
                response_payload.get("agent_meta"),
                dict,
            ):
                response_payload["agent"] = response_payload["agent_meta"]
            return response_payload

        async def _generate_session_stream() -> AsyncIterator[str]:
            with scoped_turn_memory_cache():
                st = StreamExecutionState(stream_started_at=time.perf_counter())
                session_lock_cm = runtime.acquire_session_lock(state.session_id)
                session_lock_entered = False
                try:
                    await session_lock_cm.__aenter__()
                    session_lock_entered = True
                    if await stream_cancelled():
                        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                            core,
                            st,
                            stream_id=stream_id,
                            request_id=request_id,
                            publish_fn=_publish_stream_session_response,
                        ):
                            yield abort_frame
                        return
                    yield stream_status_event("preparing_context", stream_id)
                    async for frame in _run_coach_lane_stream(
                        runtime,
                        core,
                        st,
                        state=state,
                        profile=profile,
                        request=request,
                        workspace_id=workspace_id,
                        coaching_service=active_service,
                        use_agent_stream=use_agent_stream,
                        attachment_delivery=attachment_delivery,
                        attachments_payload=attachments_payload,
                        stream_recovery_requested=stream_recovery_requested,
                        raw_requested_answer_mode=raw_requested_answer_mode,
                        saved_answer_mode=saved_answer_mode,
                        stream_id=stream_id,
                        request_id=request_id,
                        stream_cancelled=stream_cancelled,
                        publish_fn=_publish_stream_session_response,
                        recover_plain_stream_fn=_recover_session_stream,
                        synthesize_resume_thread=True,
                        include_resume_thread_in_stream_meta=True,
                        update_plan_on_turn=False,
                    ):
                        yield frame
                except asyncio.CancelledError:
                    logger.info("trainer_stream_cancelled", extra={"stream_id": stream_id})
                    async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                        core,
                        st,
                        stream_id=stream_id,
                        request_id=request_id,
                        publish_fn=_publish_stream_session_response,
                    ):
                        yield abort_frame
                    return
                except Exception as exc:
                    logger.debug("Suppressed exception in core_streaming: %s", exc)
                    async for abort_frame in TurnRuntime.emit_abort_fail_closed(
                        core,
                        st,
                        stream_id=stream_id,
                        request_id=request_id,
                        publish_fn=_publish_stream_session_response,
                        error_detail=redact_provider_error(
                            exc,
                            api_key=getattr(active_service, "_api_key", None),
                        ),
                    ):
                        yield abort_frame
                finally:
                    if request_id and not st.stream_singleflight_published:
                        turn_rt.fail_singleflight(
                            request_key,
                            RuntimeError(
                                "session stream failed"
                                if st.stream_failed
                                else "session stream completed without publishing a payload"
                            ),
                        )
                    finalize_stream_persistence(
                        runtime,
                        state=state,
                        user_message=st.stream_user_message,
                        stream_id=stream_id,
                        committed=st.stream_committed,
                        assistant_message_ids=st.stream_assistant_message_ids,
                        stream_state=(
                            "completed"
                            if st.stream_committed
                            else ("failed" if st.stream_failed else "interrupted")
                        ),
                    )
                    core.domain.unregister_stream_cancellation(stream_id)
                    if session_lock_entered:
                        await session_lock_cm.__aexit__(None, None, None)

        core.domain.register_stream_cancellation(stream_id)
        return StreamingResponse(_generate_session_stream(), media_type="text/event-stream")


def _register_turn_stream_route(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    prepare_research_turn: PrepareResearchTurn,
) -> None:
    """Register /turn/stream."""

    @router.post("/turn/stream")
    async def turn_stream(payload: dict, http_request: Request) -> StreamingResponse:
        with scoped_turn_memory_cache():
            core.domain.stream_snapshot_fields.set(
                "slim" if str(payload.get("fields") or "") == "slim" else "full"
            )
            stream_id = resolve_stream_id(payload)
            parsed_request = TurnRequest.model_validate(payload)
            reject_blank_coach_message(parsed_request)
            request: TurnRequest = _normalize_resource_turn_request(parsed_request)
            original_intent = parsed_request.intent
            workspace_id = current_workspace_id(
                runtime,
                session_id=request.session_id,
                workspace_id=request.workspace_id,
            )
            apply_host_workspace_trust_attestation(runtime, workspace_id, payload)
            observe_goal_for_request(runtime, request, workspace_id)
            state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
            register_request_workspace_path(runtime, state.workspace_id, payload, request)
            profile = resolved_profile(runtime, state.workspace_id)
            raw_requested_answer_mode = str(
                payload.get("answer_mode") or payload.get("answerMode") or ""
            ).strip()
            saved_answer_mode = str(
                workspace_preferences(runtime, workspace_id).get("answer_mode") or ""
            ).strip()
            request_with_defaults = request_with_workspace_defaults(
                runtime,
                request,
                workspace_id=workspace_id,
                profile=profile,
            )
            if not isinstance(request_with_defaults, TurnRequest):
                raise TypeError("Workspace defaults did not produce a TurnRequest.")
            request = request_with_defaults
            profile = profile_with_teaching_style(profile, request.teaching_style)
            turn_rt = TurnRuntime(runtime, core)
            coaching_service = turn_rt.resolve_coaching_service(
                payload,
                workspace_id=workspace_id,
                request=request,
                prefer_session_provider=False,
                ensure_ready=True,
            )

            request_id = str(request.request_id or "").strip()
            request_key = (workspace_id, str(request.session_id or "").strip(), request_id)
            publish_kwargs = _stream_finish_kwargs(
                workspace_id=workspace_id,
                session_id=str(request.session_id or ""),
                request_id=request_id,
                message=request.message,
            )

            def _publish_stream_turn_response(
                payload_map: dict[str, object],
            ) -> dict[str, object]:
                return turn_rt.publish_singleflight(
                    request_key, payload_map, **publish_kwargs
                )

            def _fail_stream_turn_singleflight(error: BaseException) -> None:
                if request_id:
                    turn_rt.fail_singleflight(
                        request_key, error, default_message="training turn failed"
                    )

            if request_id:
                kind, cached_response, shared_future = turn_rt.claim_singleflight(request_key)
                if kind in ("wait", "cached"):
                    return StreamingResponse(
                        turn_rt.build_singleflight_waiter_stream(
                            kind=kind,
                            cached_response=cached_response,
                            shared_future=shared_future,
                            stream_id=stream_id,
                            request_id=request_id,
                            workspace_id=workspace_id,
                            session_id=request.session_id,
                            message=request.message,
                            request_key=request_key,
                            coaching_service=coaching_service,
                        ),
                        media_type="text/event-stream",
                    )

            if coaching_service is not None:
                runtime.adopt_request_provider_evidence(request, coaching_service)
            if not provider_is_live_usable(runtime, coaching_service, payload):
                core.domain.register_stream_cancellation(stream_id)
                return StreamingResponse(
                    honest_unusable_provider_stream(
                        core.domain,
                        request,
                        payload,
                        stream_id=stream_id,
                        original_intent=original_intent,
                        http_request=http_request,
                        publish_complete=_publish_stream_turn_response if request_id else None,
                        fail_inflight=_fail_stream_turn_singleflight if request_id else None,
                    ),
                    media_type="text/event-stream",
                )

            try:
                ensure_streaming_ready(runtime, coaching_service, request.response_language)
                ensure_agent_tools_ready(runtime, request, coaching_service)
                active_service = cast(ProviderService, coaching_service)
                use_agent_stream = _resolve_agent_loop_enabled(
                    request,
                    active_service,
                    stream=True,
                    payload=payload,
                )
                stream_recovery_requested = _stream_recovery_requested_for_turn(
                    runtime, workspace_id=state.workspace_id, message=request.message
                )
            except BaseException as exc:
                _fail_stream_turn_singleflight(exc)
                raise

        stream_cancelled = _make_stream_cancelled_checker(
            core,
            stream_id=stream_id,
            http_request=http_request,
        )

        async def _recover_turn_coach_stream() -> dict[str, object]:
            fallback_response, fallback_artifacts, _ = await execute_turn(
                core.domain,
                request,
                payload,
                stream=False,
            )
            response_data = json_object_payload(fallback_response)
            response_data["artifacts"] = fallback_artifacts
            response_data["intent"] = original_intent
            if "agent" not in response_data and isinstance(
                response_data.get("agent_meta"),
                dict,
            ):
                response_data["agent"] = response_data["agent_meta"]
            return response_data

        async def _generate_turn_stream() -> AsyncIterator[str]:
            with scoped_turn_memory_cache():
                st = StreamExecutionState(stream_started_at=time.perf_counter())
                resolved_state: SessionState = state
                resolved_service: ProviderService = active_service

                def _update_resolved(new_state: SessionState, new_service: ProviderService) -> None:
                    nonlocal resolved_state, resolved_service
                    resolved_state = new_state
                    resolved_service = new_service

                session_lock_cm = runtime.acquire_session_lock(state.session_id)
                session_lock_entered = False
                try:
                    await session_lock_cm.__aenter__()
                    session_lock_entered = True
                    if await stream_cancelled():
                        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                            core,
                            st,
                            stream_id=stream_id,
                            request_id=request_id,
                            publish_fn=_publish_stream_turn_response,
                        ):
                            yield abort_frame
                        return
                    yield stream_status_event("preparing_context", stream_id)
                    if request.intent != "coach":
                        async for frame in _run_non_coach_prepared_turn_stream(
                            runtime,
                            core,
                            st,
                            request=request,
                            payload=payload,
                            original_intent=original_intent,
                            workspace_id=workspace_id,
                            raw_requested_answer_mode=raw_requested_answer_mode,
                            saved_answer_mode=saved_answer_mode,
                            stream_id=stream_id,
                            request_id=request_id,
                            stream_cancelled=stream_cancelled,
                            publish_fn=_publish_stream_turn_response,
                            set_resolved_state=_update_resolved,
                        ):
                            yield frame
                        return

                    coach_ws_id = current_workspace_id(
                        runtime,
                        session_id=request.session_id,
                        workspace_id=request.workspace_id,
                    )
                    coach_service = cast(
                        ProviderService, build_coaching_service(runtime, payload)
                    )
                    resolved_service = coach_service
                    attachment_delivery = describe_request_attachment_delivery(
                        request,
                        coach_service,
                        use_agent_loop=use_agent_stream,
                    )
                    attachments_payload = [a.model_dump() for a in request.attachments]
                    async for frame in _run_coach_lane_stream(
                        runtime,
                        core,
                        st,
                        state=resolved_state,
                        profile=profile,
                        request=request,
                        workspace_id=coach_ws_id,
                        coaching_service=coach_service,
                        use_agent_stream=use_agent_stream,
                        attachment_delivery=attachment_delivery,
                        attachments_payload=attachments_payload,
                        stream_recovery_requested=stream_recovery_requested,
                        raw_requested_answer_mode=raw_requested_answer_mode,
                        saved_answer_mode=saved_answer_mode,
                        stream_id=stream_id,
                        request_id=request_id,
                        stream_cancelled=stream_cancelled,
                        publish_fn=_publish_stream_turn_response,
                        recover_plain_stream_fn=_recover_turn_coach_stream,
                        synthesize_resume_thread=False,
                        include_resume_thread_in_stream_meta=False,
                        update_plan_on_turn=True,
                        original_intent=original_intent,
                        prepare_research_turn=prepare_research_turn,
                    ):
                        yield frame
                except asyncio.CancelledError:
                    logger.info("trainer_stream_cancelled", extra={"stream_id": stream_id})
                    async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                        core,
                        st,
                        stream_id=stream_id,
                        request_id=request_id,
                        publish_fn=_publish_stream_turn_response,
                    ):
                        yield abort_frame
                    return
                except Exception as exc:
                    logger.debug("Suppressed exception in core_streaming: %s", exc)
                    async for abort_frame in TurnRuntime.emit_abort_fail_closed(
                        core,
                        st,
                        stream_id=stream_id,
                        request_id=request_id,
                        publish_fn=_publish_stream_turn_response,
                        error_detail=redact_provider_error(
                            exc,
                            api_key=getattr(resolved_service, "_api_key", None),
                        ),
                    ):
                        yield abort_frame
                finally:
                    if request_id and not st.stream_singleflight_published:
                        turn_rt.fail_singleflight(
                            request_key,
                            RuntimeError(
                                "turn stream failed"
                                if st.stream_failed
                                else "turn stream completed without publishing a payload"
                            ),
                        )
                    finalize_stream_persistence(
                        runtime,
                        state=resolved_state,
                        user_message=st.stream_user_message,
                        stream_id=stream_id,
                        committed=st.stream_committed,
                        assistant_message_ids=st.stream_assistant_message_ids,
                        stream_state=(
                            "completed"
                            if st.stream_committed
                            else ("failed" if st.stream_failed else "interrupted")
                        ),
                    )
                    core.domain.unregister_stream_cancellation(stream_id)
                    if session_lock_entered:
                        await session_lock_cm.__aexit__(None, None, None)

        core.domain.register_stream_cancellation(stream_id)
        return StreamingResponse(_generate_turn_stream(), media_type="text/event-stream")


def register_core_stream_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    prepare_research_turn: PrepareResearchTurn,
    *,
    session_message_handler: SessionMessageHandler,
) -> None:
    """Register /session/message/stream and /turn/stream in exact historical order."""
    _register_session_message_stream_route(
        router,
        runtime,
        core,
        session_message_handler=session_message_handler,
    )
    _register_turn_stream_route(router, runtime, core, prepare_research_turn)
