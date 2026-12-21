"""Coach and non-coach prepared turn SSE streaming lane orchestrators."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import TYPE_CHECKING, Any

from ...core.models import (
    SessionMessageRequest,
    SessionMessageResponse,
    TurnRequest,
    UserProfile,
    WorkbenchSnapshot,
)
from ...core.workspace_live_identity import is_formal_plan_live_for_fill
from ...features.library.resources.research_brief import preparation_requested
from ...llm.provider_service import ProviderService
from ...platform.text import normalized_object_mapping
from ..domains.coach_context import with_runtime_coach_context
from ..domains.common import (
    build_resume_thread_text,
    normalize_attachment_delivery_payload,
)
from ..domains.grounding import (
    requires_formal_plan_commit,
)
from ..domains.guided_focus import (
    build_local_sequence_visible_fallback,
)
from ..domains.resources import (
    apply_auto_resource_agent_evidence,
    auto_resource_lookup_tool_events,
    should_attach_auto_resource_events,
)
from ..domains.session_turn import (
    execute_turn,
    resolve_and_prepare_coach_turn,
)
from ..domains.state import CoachTurnPayload, turn_memory_snapshot
from ..domains.stream_ops import (
    coach_turn_mapping,
    extract_coach_turn_payload,
    json_object_payload,
    sse_complete_frame,
    stream_status_event,
)
from ..domains.turn_metadata import (
    apply_guided_training_visible_fallback,
    prepare_stream_user_message,
)
from ..domains.turn_summary import (
    merge_agent_finalize_into_coach_turn,
)
from ..domains.workspace import (
    leftover_runtime_for_workspace,
)
from ..routes.resources import PrepareResearchTurn
from ..runtime import SessionState, TrainerRuntime
from ..turn_runtime import (
    StreamCancelChecker,
    StreamExecutionState,
    StreamPublishFn,
    TurnRuntime,
)
from .core_evaluation import update_snapshot_plan_from_turn
from .core_shared import (
    finish_research_preparation,
)
from .core_streaming_consumers import (
    _apply_stream_guided_repairs_and_card,
    _apply_stream_provider_overrides,
    _consume_agentic_coach_events,
    _consume_plain_coach_chunks,
    _finalize_and_build_stream_response,
    merge_stream_agent_metadata,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

logger = logging.getLogger(__name__)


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
    cancel_event: asyncio.Event | None = None,
    execute_turn_fn: Callable[..., Awaitable[tuple[Any, Any, Any]]] | None = None,
) -> AsyncIterator[str]:
    try:
        preparation_or_response, _prepared_artifacts, prepared_service = (
            await (execute_turn_fn or execute_turn)(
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
    except BaseException:
        if st.stream_user_message is None:
            for sess in runtime.sessions.values():
                found = next(
                    (
                        msg
                        for msg in reversed(sess.snapshot.messages)
                        if msg.role == "user"
                        and str(msg.metadata.get("stream_id") or "").strip() == stream_id
                    ),
                    None,
                )
                if found is not None:
                    st.stream_user_message = found
                    break
        raise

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
            cancel_event=cancel_event,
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
            cancel_event=cancel_event,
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
                **({"truncated": True} if st.agent_truncated else {}),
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
            cancel_event=cancel_event,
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
        cancel_event=cancel_event,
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
        cancel_event=cancel_event,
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
    cancel_event: asyncio.Event | None = None,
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
        resolved_turn, resolved_scenario, prefers_local, local_reply = (
            resolve_and_prepare_coach_turn(
                core.domain,
                state=state,
                profile=profile,
                request=request,
                coaching_service=coaching_service,
                raw_requested_answer_mode=raw_requested_answer_mode,
                saved_answer_mode=saved_answer_mode,
            )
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
            cancel_event=cancel_event,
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
                cancel_event=cancel_event,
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
                core.domain, tokens=st.token_count, response_data=recovered_payload, stream_id=stream_id,
                provider_failure_detected=True, repository=runtime.repository, workspace_id=workspace_id, session_id=state.session_id,
            )
            return

    if await stream_cancelled():
        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
            core,
            st,
            stream_id=stream_id,
            request_id=request_id,
            publish_fn=publish_fn,
            cancel_event=cancel_event,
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
            cancel_event=cancel_event,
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
                **({"truncated": True} if st.agent_truncated else {}),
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
            cancel_event=cancel_event,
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
        cancel_event=cancel_event,
    ):
        yield frame

