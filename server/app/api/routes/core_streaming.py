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

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from ...core.models import (
    LatestTokenUsage,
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
from ...memory.personal_memory import collect_turn_memory_updates, current_turn_memory_updates
from ...resources.research_brief import preparation_requested
from .._helpers import normalized_object_mapping
from ..domains.coach_context import with_runtime_coach_context
from ..domains.common import (
    build_resume_thread_text,
    describe_request_attachment_delivery,
    normalize_attachment_delivery_payload,
)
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
    prepare_request_defaults_and_profile,
    resolve_and_prepare_coach_turn,
)
from ..domains.state import CoachTurnPayload, scoped_turn_memory_cache, turn_memory_snapshot
from ..domains.stream_ops import (
    ManagedStreamingResponse,
    attach_operation_reliability,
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
)
from ..domains.training_activation import (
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
    normalize_agent_tool_arguments,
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
from .core_sessions import SessionMessageHandler
from .core_shared import (
    _schedule_background_tail,
    finish_research_preparation,
    observe_goal_for_request,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

logger = logging.getLogger(__name__)
_STOCK_COACHING_REPLY_STREAM = ProviderService.coaching_reply_stream
_MAX_TURN_REASONING_CHARS = 64_000
_MAX_STEP_REASONING_CHARS = 10_000


def merge_stream_agent_metadata(
    prepared: dict[str, Any], live: dict[str, Any], *, preserve_failure: bool = False,
) -> dict[str, Any]:
    """Merge live agent evidence without losing it to preparation metadata."""
    merged = {**prepared, **live}
    if preserve_failure:
        merged.update(prepared)
    else:
        for key, value in live.items():
            if value is None and key in prepared:
                merged[key] = prepared[key]
    events: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str, str]] = set()
    for source in (prepared, live):
        for event in source.get("tool_events") or []:
            if not isinstance(event, dict):
                continue
            identity = (
                str(event.get("type") or ""),
                str(event.get("id") or ""),
                str(event.get("name") or ""),
                str(event.get("step") or ""),
            )
            if identity not in seen:
                seen.add(identity)
                events.append(dict(event))
    merged["tool_events"] = events
    merged["steps"] = live.get("steps") or prepared.get("steps") or []
    return merged


def _current_task_is_cancelling() -> bool:
    task = asyncio.current_task()
    return task is not None and task.cancelling() > 0


def _make_stream_cancelled_checker(
    core: CoreRouteDeps,
    *,
    stream_id: str,
    http_request: Request,
    cancel_event: asyncio.Event | None = None,
) -> StreamCancelChecker:
    async def _is_cancelled() -> bool:
        if core.domain.stream_cancellation_requested(stream_id, cancel_event):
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
    cancel_event: asyncio.Event | None = None,
) -> AsyncIterator[str]:
    agent_context = with_runtime_coach_context(
        runtime,
        coach_context,
        workspace_id=workspace_id,
        session_id=state.session_id,
    )
    agent_context["stream_cancel_event"] = (
        cancel_event
        if cancel_event is not None
        else core.domain.stream_cancellation_events.get(stream_id)
    )

    # Said once, before the first model call: this turn can be steered while it
    # runs, because the loop reads the session's steer queue at every boundary.
    yield stream_status_event("agent_loop", stream_id)
    current_step_index: int | None = None
    last_reasoning_step_index: int | None = None
    step_reasoning_status_emitted = False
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
                cancel_event=cancel_event,
            ):
                yield abort_frame
            return
        if not isinstance(event, dict):
            continue
        event_type = str(event.get("type") or "")
        if st.provider_first_event_at is None and event_type in {
            "provider_activity",
            "reasoning_delta",
            "process_note",
            "text",
            "tool_call",
            "final",
        }:
            st.provider_first_event_at = time.perf_counter()
        if event_type == "provider_activity":
            activity_phase = str(event.get("phase") or "")
            raw_step = event.get("step")
            step_detail: dict[str, object] | None = (
                {"step": int(raw_step)}
                if isinstance(raw_step, int) and not isinstance(raw_step, bool)
                else ({"step": current_step_index} if current_step_index is not None else None)
            )
            if activity_phase == "model_reasoning":
                if not step_reasoning_status_emitted:
                    step_reasoning_status_emitted = True
                    yield stream_status_event("model_reasoning", stream_id, detail=step_detail)
            elif activity_phase == "tool_drafting" and event.get("name"):
                step_reasoning_status_emitted = False
                tool_detail: dict[str, object] = {"name": str(event.get("name"))}
                if step_detail is not None:
                    tool_detail.update(step_detail)
                yield stream_status_event(
                    "tool_intent",
                    stream_id,
                    detail=tool_detail,
                )
        elif event_type == "reasoning_delta":
            r_delta = str(event.get("delta") or "")
            if r_delta:
                now_ts = time.perf_counter()
                if st.reasoning_started_at is None:
                    st.reasoning_started_at = now_ts
                st.reasoning_ended_at = now_ts
                raw_r_step = event.get("step")
                resolved_r_step = (
                    int(raw_r_step)
                    if isinstance(raw_r_step, int) and not isinstance(raw_r_step, bool)
                    else current_step_index
                )
                step_bucket_key = resolved_r_step if resolved_r_step is not None else 0
                step_bucket = st.reasoning_by_step.setdefault(step_bucket_key, [])
                step_delta = r_delta.lstrip("\r\n") if not step_bucket else r_delta
                if step_delta:
                    if step_bucket_key not in st.reasoning_step_started_at:
                        st.reasoning_step_started_at[step_bucket_key] = now_ts
                    st.reasoning_step_ended_at[step_bucket_key] = now_ts
                    existing_step_chars = sum(len(chunk) for chunk in step_bucket)
                    if existing_step_chars < _MAX_STEP_REASONING_CHARS:
                        step_bucket.append(
                            step_delta[: _MAX_STEP_REASONING_CHARS - existing_step_chars]
                        )
                if (
                    st.reasoning_chunks
                    and resolved_r_step is not None
                    and last_reasoning_step_index is not None
                    and resolved_r_step != last_reasoning_step_index
                    and not r_delta.startswith("\n")
                    and not st.reasoning_chunks[-1].endswith("\n\n")
                ):
                    sep = "\n" if st.reasoning_chunks[-1].endswith("\n") else "\n\n"
                    r_delta = f"{sep}{r_delta}"
                if resolved_r_step is not None:
                    last_reasoning_step_index = resolved_r_step
                if st.reasoning_chars < _MAX_TURN_REASONING_CHARS:
                    clipped = r_delta[: _MAX_TURN_REASONING_CHARS - st.reasoning_chars]
                    if clipped:
                        st.reasoning_chunks.append(clipped)
                        st.reasoning_chars += len(clipped)
                raw_duration = event.get("duration_ms")
                duration_ms = (
                    int(raw_duration)
                    if isinstance(raw_duration, int) and not isinstance(raw_duration, bool) and raw_duration >= 0
                    else max(0, int((st.reasoning_ended_at - st.reasoning_started_at) * 1000))
                )
                st.reasoning_duration_ms = duration_ms
                reasoning_frame_payload: dict[str, object] = {
                    "type": "reasoning_delta",
                    "delta": r_delta,
                    "duration_ms": duration_ms,
                }
                if resolved_r_step is not None:
                    reasoning_frame_payload["step"] = resolved_r_step
                yield stream_frame(
                    "reasoning_delta",
                    reasoning_frame_payload,
                    stream_id,
                )
        elif event_type == "process_note":
            note_text = str(event.get("text") or "").strip()[:320]
            if note_text:
                raw_note_step = event.get("step")
                resolved_note_step = (
                    int(raw_note_step)
                    if isinstance(raw_note_step, int) and not isinstance(raw_note_step, bool)
                    else (current_step_index if current_step_index is not None else 0)
                )
                promoted = event.get("promoted_from_text") is True
                if promoted:
                    st.full_content = ""
                    st.streamed_reply_content = ""
                    st.pending_streamed_reply_content = ""
                if st.visible_first_at is None:
                    st.visible_first_at = time.perf_counter()
                note_entry: dict[str, object] = {
                    "step": resolved_note_step,
                    "text": note_text,
                }
                st.process_notes.append(note_entry)
                yield stream_frame(
                    "process_note",
                    {
                        "type": "process_note",
                        **note_entry,
                        **({"promoted_from_text": True} if promoted else {}),
                    },
                    stream_id,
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
            step_reasoning_status_emitted = False
            if st.visible_first_at is None:
                st.visible_first_at = time.perf_counter()
            normalized_event = dict(event)
            normalized_args = normalize_agent_tool_arguments(normalized_event.get("arguments"))
            if normalized_args is not None:
                normalized_event["arguments"] = normalized_args
            st.agent_tool_events.append(normalized_event)
            yield stream_frame("tool_call", normalized_event, stream_id)
        elif event_type == "tool_result":
            step_reasoning_status_emitted = False
            st.agent_tool_events.append(dict(event))
            yield stream_frame("tool_result", event, stream_id)
        elif event_type == "stream_restart":
            step_reasoning_status_emitted = False
            last_reasoning_step_index = None
            st.reasoning_chunks.clear()
            st.reasoning_chars = 0
            st.reasoning_started_at = None
            st.reasoning_ended_at = None
            st.reasoning_duration_ms = None
            st.reasoning_by_step.clear()
            st.reasoning_step_started_at.clear()
            st.reasoning_step_ended_at.clear()
            st.process_notes.clear()
            yield stream_frame("stream_restart", event, stream_id)
        elif event_type == "step":
            raw_index = event.get("index")
            current_step_index = (
                int(raw_index)
                if isinstance(raw_index, int) and not isinstance(raw_index, bool)
                else len(st.agent_steps)
            )
            step_reasoning_status_emitted = False
            st.agent_steps.append(dict(event))
            yield stream_frame("step", event, stream_id)
            step_reasoning_status_emitted = True
            yield stream_status_event(
                "model_reasoning",
                stream_id,
                detail={"step": current_step_index},
            )
        elif event_type == "final":
            final_content = str(event.get("content") or "")
            if final_content:
                st.full_content = final_content
                if event.get("visible_finalized") is True:
                    st.reply_finalized = True
            token_usage_val = event.get("token_usage")
            if isinstance(token_usage_val, dict):
                st.agent_token_usage = dict(token_usage_val)
            latest_usage_val = event.get("latest_token_usage")
            if isinstance(latest_usage_val, dict):
                st.latest_token_usage = dict(latest_usage_val)
            final_reasoning_text = event.get("reasoning_text")
            if isinstance(final_reasoning_text, str) and final_reasoning_text.strip():
                cleaned_final_reasoning = final_reasoning_text.strip()[:_MAX_TURN_REASONING_CHARS]
                streamed_joined = "".join(st.reasoning_chunks).strip()
                if not streamed_joined or len(cleaned_final_reasoning) > len(streamed_joined):
                    st.reasoning_text = cleaned_final_reasoning
            final_reasoning_ms = event.get("reasoning_duration_ms")
            if isinstance(final_reasoning_ms, int) and not isinstance(final_reasoning_ms, bool) and final_reasoning_ms >= 0:
                st.reasoning_duration_ms = final_reasoning_ms
            summary_val = event.get("summary")
            st.agent_summary = summary_val if isinstance(summary_val, str) else None
            next_step_val = event.get("next_step")
            st.agent_next_step = next_step_val if isinstance(next_step_val, str) else None
            stop_reason_val = event.get("stop_reason")
            st.agent_stop_reason = stop_reason_val if isinstance(stop_reason_val, str) else None
            if event.get("truncated") is True:
                st.agent_truncated = True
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
    cancel_event: asyncio.Event | None = None,
) -> AsyncIterator[str]:
    resolved_cancel_event = (
        cancel_event
        if cancel_event is not None
        else core.domain.stream_cancellation_events.get(stream_id)
    )
    resolved_history = build_conversation_history(
        state.snapshot.messages,
        active_view=request.active_view,
        drop_latest_user=True,
    )
    current_file_dump = request.current_file.model_dump() if request.current_file else None
    use_structured_stream = (
        "coaching_reply_stream" not in getattr(coaching_service, "__dict__", {})
        and type(coaching_service).coaching_reply_stream is _STOCK_COACHING_REPLY_STREAM
        and callable(getattr(coaching_service, "coaching_reply_stream_events", None))
    )

    async def _iter_plain_events() -> AsyncIterator[dict[str, Any]]:
        if use_structured_stream:
            async for event in coaching_service.coaching_reply_stream_events(
                profile,
                request.message,
                current_file_dump,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=dict(coach_context),
                history=resolved_history,
                cancel_event=resolved_cancel_event,
            ):
                yield event
        else:
            async for chunk in coaching_service.coaching_reply_stream(
                profile,
                request.message,
                current_file_dump,
                response_language=request.response_language,
                answer_mode=request.answer_mode,
                coach_context=dict(coach_context),
                history=resolved_history,
                cancel_event=resolved_cancel_event,
            ):
                yield {"type": "text", "delta": str(chunk or "")}

    emitted_reasoning_status = False
    async for event in _iter_plain_events():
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
        event_type = str(event.get("type") or "")
        if event_type == "reasoning_delta":
            r_delta = str(event.get("delta") or "")
            if not r_delta:
                continue
            now_ts = time.perf_counter()
            if st.provider_first_event_at is None:
                st.provider_first_event_at = now_ts
            if not emitted_reasoning_status:
                emitted_reasoning_status = True
                yield stream_status_event("model_reasoning", stream_id, detail={"step": 0})
            if st.reasoning_started_at is None:
                st.reasoning_started_at = now_ts
            st.reasoning_ended_at = now_ts
            step_bucket = st.reasoning_by_step.setdefault(0, [])
            step_delta = r_delta.lstrip("\r\n") if not step_bucket else r_delta
            if step_delta:
                if 0 not in st.reasoning_step_started_at:
                    st.reasoning_step_started_at[0] = now_ts
                st.reasoning_step_ended_at[0] = now_ts
                existing_step_chars = sum(len(item) for item in step_bucket)
                if existing_step_chars < _MAX_STEP_REASONING_CHARS:
                    step_bucket.append(
                        step_delta[: _MAX_STEP_REASONING_CHARS - existing_step_chars]
                    )
            if st.reasoning_chars < _MAX_TURN_REASONING_CHARS:
                clipped = r_delta[: _MAX_TURN_REASONING_CHARS - st.reasoning_chars]
                if clipped:
                    st.reasoning_chunks.append(clipped)
                    st.reasoning_chars += len(clipped)
            raw_duration = event.get("duration_ms")
            duration_ms = (
                int(raw_duration)
                if isinstance(raw_duration, int) and not isinstance(raw_duration, bool) and raw_duration >= 0
                else max(0, int((st.reasoning_ended_at - st.reasoning_started_at) * 1000))
            )
            st.reasoning_duration_ms = duration_ms
            yield stream_frame(
                "reasoning_delta",
                {
                    "type": "reasoning_delta",
                    "delta": r_delta,
                    "duration_ms": duration_ms,
                    "step": 0,
                },
                stream_id,
            )
            continue
        delta = str(event.get("delta") or "")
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
    if hasattr(coaching_service, "consume_last_reply_usage"):
        plain_usage = coaching_service.consume_last_reply_usage()
        if isinstance(plain_usage, dict):
            st.latest_token_usage = dict(plain_usage)
    if hasattr(coaching_service, "consume_last_reply_reasoning"):
        plain_reasoning = coaching_service.consume_last_reply_reasoning()
        if isinstance(plain_reasoning, dict) and str(plain_reasoning.get("text") or "").strip():
            if not st.reasoning_chunks and not st.reasoning_text:
                st.reasoning_text = str(plain_reasoning["text"]).strip()[:_MAX_TURN_REASONING_CHARS]
            raw_rd = plain_reasoning.get("duration_ms")
            if st.reasoning_duration_ms is None and isinstance(raw_rd, int) and raw_rd >= 0:
                st.reasoning_duration_ms = raw_rd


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
        **({"truncated": True} if st.agent_truncated else {}),
        **st.final_agent_meta,
    }
    stop_reason_norm = str(visible_agent_meta.get("stop_reason") or "").strip().lower()
    needs_template_fallback = (
        not str(st.full_content or "").strip()
        or visible_agent_meta.get("fell_back") is True
        or stop_reason_norm
        in {
            "empty_response",
            "timeout",
            "provider_error",
            "agent_error",
            "streaming_unavailable",
        }
    )
    if needs_template_fallback:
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
        coach_turn = extract_coach_turn_payload(updated_coach_turn)
    else:
        candidate_guided_reply = st.full_content
        st.final_agent_meta = dict(visible_agent_meta)
    st.full_content = preserve_streamed_reply_prefix(
        st.streamed_reply_content,
        candidate_guided_reply,
        st.full_content,
        tool_events=st.agent_tool_events,
        response_language=request.response_language,
    )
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
    cancel_event: asyncio.Event | None = None,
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
            cancel_event=cancel_event,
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
        hydrate_snapshot(
            core.domain,
            state.snapshot,
            response_language=request.response_language,
            answer_mode=request.answer_mode or (profile.answer_policy if profile else None),
            scenario=scenario,
            learner_signal=learner_signal,
            message=request.message,
            current_file=request.current_file if include_file_in_hydrate else None,
            active_view=request.active_view if include_file_in_hydrate else None,
            session_workspace_id=workspace_id,
        )
        if pre_build_hook is not None:
            pre_build_hook(coach_turn_data)
        streamed_reasoning = "".join(st.reasoning_chunks).strip()
        fallback_reasoning = st.reasoning_text.strip()
        combined_reasoning = (
            fallback_reasoning
            if len(fallback_reasoning) > len(streamed_reasoning)
            else (streamed_reasoning or fallback_reasoning)
        )
        resolved_reasoning_ms = st.reasoning_duration_ms
        if (
            resolved_reasoning_ms is None
            and combined_reasoning
            and st.reasoning_started_at is not None
            and st.reasoning_ended_at is not None
        ):
            resolved_reasoning_ms = max(
                0, int((st.reasoning_ended_at - st.reasoning_started_at) * 1000)
            )
        build_agent_meta: dict[str, object] | None = (
            dict(st.final_agent_meta) if st.final_agent_meta else None
        )
        if combined_reasoning:
            if build_agent_meta is None:
                build_agent_meta = {"agentic": False}
            build_agent_meta["reasoning_text"] = combined_reasoning[:_MAX_TURN_REASONING_CHARS]
            if resolved_reasoning_ms is not None:
                build_agent_meta["reasoning_duration_ms"] = resolved_reasoning_ms
                st.final_agent_meta["reasoning_duration_ms"] = resolved_reasoning_ms
            if st.reasoning_by_step:
                reasoning_segments: list[dict[str, object]] = []
                for step_key in sorted(st.reasoning_by_step):
                    seg_text = "".join(st.reasoning_by_step[step_key]).strip()
                    if not seg_text:
                        continue
                    seg_entry: dict[str, object] = {
                        "step": step_key,
                        "text": seg_text[:_MAX_STEP_REASONING_CHARS],
                    }
                    seg_start = st.reasoning_step_started_at.get(step_key)
                    seg_end = st.reasoning_step_ended_at.get(step_key)
                    if seg_start is not None and seg_end is not None:
                        seg_entry["duration_ms"] = max(0, int((seg_end - seg_start) * 1000))
                    reasoning_segments.append(seg_entry)
                if reasoning_segments:
                    build_agent_meta["reasoning_segments"] = reasoning_segments
        if st.process_notes:
            if build_agent_meta is None:
                build_agent_meta = {"agentic": True}
            build_agent_meta["process_notes"] = list(st.process_notes)
        service_usage = (
            coaching_service.consume_last_reply_usage()
            if hasattr(coaching_service, "consume_last_reply_usage")
            else None
        )
        resolved_usage = st.latest_token_usage or service_usage
        turn_mem_updates = current_turn_memory_updates()
        st.memory_updates = list(turn_mem_updates)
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
            agent_meta=build_agent_meta,
            attachment_delivery=attachment_delivery,
            streamed_prefix=st.streamed_reply_content if not st.provider_failure_detected else "",
            latest_token_usage=resolved_usage if isinstance(resolved_usage, (dict, LatestTokenUsage)) else None,
            memory_updates=turn_mem_updates,
            reasoning_duration_ms=resolved_reasoning_ms,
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
    cancel_event: asyncio.Event | None = None,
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


def _normalize_recovered_stream_payload(response_data: object) -> dict[str, object]:
    response_payload = (
        {str(key): value for key, value in response_data.items()}
        if isinstance(response_data, dict)
        else json_object_payload(response_data)
    )
    if "agent" not in response_payload and isinstance(response_payload.get("agent_meta"), dict):
        response_payload["agent"] = response_payload["agent_meta"]
    return response_payload


async def honest_unusable_provider_stream(
    domain: Any,
    request: TurnRequest,
    payload: dict[str, Any],
    *,
    stream_id: str,
    original_intent: str,
    http_request: Request,
    publish_complete: Callable[[dict[str, object]], dict[str, object]] | None = None,
    fail_inflight: Callable[[BaseException], None] | None = None,
    session_id: str | None = None,
    cancel_event: asyncio.Event | None = None,
) -> AsyncIterator[str]:
    """Local honest completion: no model call, no invented objects, visible timeline."""
    stream_failed = False
    stream_singleflight_published = False
    request_id = str(request.request_id or "").strip() or None
    lock_session_id = str(session_id or request.session_id or "").strip()
    runtime = getattr(domain, "runtime", None)
    session_lock_cm = (
        runtime.acquire_session_lock(lock_session_id)
        if runtime is not None and lock_session_id
        else None
    )
    session_lock_entered = False

    def _is_explicitly_cancelled() -> bool:
        if cancel_event is not None:
            return cancel_event.is_set()
        return bool(domain.stream_cancellation_requested(stream_id))

    async def _abort_fail_closed(
        *,
        error_detail: object | None = None,
        status_code: int | None = None,
    ) -> AsyncIterator[str]:
        nonlocal stream_failed, stream_singleflight_published
        stream_failed = True
        failure_payload: dict[str, object] = attach_operation_reliability(
            {},
            phase="acked",
            outcome="failure",
            request_id=request_id,
        )
        if publish_complete is not None and not stream_singleflight_published:
            failure_payload = publish_complete(failure_payload)
            stream_singleflight_published = True
        yield stream_status_event("failed", stream_id)
        if error_detail is not None:
            error_payload: dict[str, object] = {
                "error": error_detail,
                "stream_id": stream_id,
                "terminal": True,
            }
            if status_code is not None:
                error_payload["status_code"] = status_code
            yield f"event: error\ndata: {json.dumps(error_payload)}\n\n"
        yield stream_status_event("acked", stream_id)
        yield sse_complete_frame(
            domain,
            tokens=0,
            response_data=failure_payload,
            stream_id=stream_id,
            outcome="failure",
            request_id=request_id,
            provider_live_usable=False,
        )

    try:
        if session_lock_cm is not None:
            await session_lock_cm.__aenter__()
            session_lock_entered = True
        yield stream_status_event("pending", stream_id)
        yield stream_status_event("executing", stream_id)
        try:
            if _is_explicitly_cancelled():
                async for _abort_frame in _abort_fail_closed():
                    yield _abort_frame
                return
            try:
                if await http_request.is_disconnected():
                    return
            except RuntimeError:
                pass
            response, artifacts, _service = await execute_turn(
                domain,
                request,
                payload,
                stream=False,
            )
        except HTTPException as exc:
            detail = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
            async for _abort_frame in _abort_fail_closed(
                error_detail=redact_provider_error(detail),
                status_code=exc.status_code,
            ):
                yield _abort_frame
            return
        response_data = json_object_payload(response)
        if artifacts:
            response_data["artifacts"] = artifacts
        response_data["intent"] = original_intent
        response_data = attach_operation_reliability(
            response_data,
            phase="acked",
            outcome="failure",
            request_id=request_id,
        )
        reply_record = response_data.get("reply")
        visible_content = (
            str(reply_record.get("content") or "").strip()
            if isinstance(reply_record, dict)
            else ""
        )
        token_count = 0
        if visible_content:
            token_count = 1
            yield f"data: {json.dumps({'chunk': visible_content})}\n\n"
        yield stream_status_event("failed", stream_id)
        yield stream_status_event("acked", stream_id)
        if publish_complete is not None:
            response_data = publish_complete(response_data)
            stream_singleflight_published = True
        yield sse_complete_frame(
            domain,
            tokens=token_count,
            response_data=response_data,
            stream_id=stream_id,
            outcome="failure",
            request_id=request_id,
            provider_live_usable=False,
        )
    except asyncio.CancelledError:
        if _current_task_is_cancelling() or not _is_explicitly_cancelled():
            raise
        async for _abort_frame in _abort_fail_closed():
            yield _abort_frame
        return
    except Exception as exc:
        redacted = redact_provider_error(exc)
        logger.warning("Stream aborted fail-closed due to error: %s", redacted)
        async for _abort_frame in _abort_fail_closed(error_detail=redacted):
            yield _abort_frame
    finally:
        try:
            if fail_inflight is not None and not stream_singleflight_published:
                try:
                    fail_inflight(
                        RuntimeError(
                            "unusable provider stream failed"
                            if stream_failed
                            else "unusable provider stream completed without publishing a payload"
                        )
                    )
                except Exception as exc:  # noqa: BLE001
                    logger.warning("Failed to fail unusable stream singleflight: %s", exc)
        finally:
            try:
                domain.unregister_stream_cancellation(stream_id, cancel_event)
            finally:
                if session_lock_entered and session_lock_cm is not None:
                    await session_lock_cm.__aexit__(None, None, None)


async def _serve_streaming_turn(
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    *,
    payload: dict[str, Any],
    http_request: Request,
    parsed_request: SessionMessageRequest | TurnRequest,
    original_intent: str,
    prefer_session_provider: bool,
    singleflight_fail_message: str,
    stream_label: str,
    recover_fn: Callable[[dict[str, Any], SessionMessageRequest | TurnRequest], Awaitable[dict[str, object]]],
    turn_intent_route: bool,
    prepare_research_turn: PrepareResearchTurn | None = None,
) -> StreamingResponse:
    with scoped_turn_memory_cache():
        core.domain.stream_snapshot_fields.set(
            "slim" if str(payload.get("fields") or "") == "slim" else "full"
        )
        stream_id = resolve_stream_id(payload)
        workspace_id = current_workspace_id(
            runtime,
            session_id=parsed_request.session_id,
            workspace_id=parsed_request.workspace_id,
        )
        apply_host_workspace_trust_attestation(runtime, workspace_id, payload)
        observe_goal_for_request(runtime, parsed_request, workspace_id)
        state = runtime.ensure_session(parsed_request.session_id, workspace_id=workspace_id)
        request, profile, raw_requested_answer_mode, saved_answer_mode = (
            prepare_request_defaults_and_profile(
                runtime, parsed_request, payload, workspace_id=workspace_id
            )
        )
        if turn_intent_route and not isinstance(request, TurnRequest):
            raise TypeError("Workspace defaults did not produce a TurnRequest.")
        turn_rt = TurnRuntime(runtime, core)
        coaching_service = turn_rt.resolve_coaching_service(
            payload,
            workspace_id=state.workspace_id,
            request=request,
            prefer_session_provider=prefer_session_provider,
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

        singleflight_settled = False

        def _publish_response(payload_map: dict[str, object]) -> dict[str, object]:
            nonlocal singleflight_settled
            result = turn_rt.publish_singleflight(request_key, payload_map, **publish_kwargs)
            singleflight_settled = True
            return result

        def _fail_singleflight(error: BaseException) -> None:
            nonlocal singleflight_settled
            if singleflight_settled:
                return
            singleflight_settled = True
            if request_id:
                turn_rt.fail_singleflight(
                    request_key, error, default_message=singleflight_fail_message
                )

        if request_id:
            kind, cached_response, shared_future = turn_rt.claim_singleflight(request_key)
            if kind in ("wait", "cached"):
                return ManagedStreamingResponse(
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

        cancel_event: asyncio.Event | None = None
        try:
            if coaching_service is not None:
                runtime.adopt_request_provider_evidence(request, coaching_service)
            if not provider_is_live_usable(runtime, coaching_service, payload):
                unusable_req = (
                    request
                    if isinstance(request, TurnRequest)
                    else turn_request_from_stream_payload(payload, intent="coach")
                )
                cancel_event = core.domain.register_stream_cancellation(stream_id)
                registered_unusable_event = cancel_event

                def _cleanup_unusable_stream() -> None:
                    try:
                        if not singleflight_settled:
                            _fail_singleflight(
                                RuntimeError(
                                    "unusable provider stream closed before completion"
                                )
                            )
                    finally:
                        core.domain.unregister_stream_cancellation(
                            stream_id, registered_unusable_event
                        )

                return ManagedStreamingResponse(
                    honest_unusable_provider_stream(
                        core.domain,
                        unusable_req,
                        payload,
                        stream_id=stream_id,
                        original_intent=original_intent,
                        http_request=http_request,
                        publish_complete=_publish_response if request_id else None,
                        fail_inflight=_fail_singleflight if request_id else None,
                        session_id=state.session_id,
                        cancel_event=registered_unusable_event,
                    ),
                    media_type="text/event-stream",
                    on_close=_cleanup_unusable_stream,
                )

            ensure_streaming_ready(runtime, coaching_service, request.response_language)
            ensure_agent_tools_ready(runtime, request, coaching_service)
            active_service = cast(ProviderService, coaching_service)
            use_agent_stream = _resolve_agent_loop_enabled(
                request,
                active_service,
                stream=True,
                payload=payload,
                state=state,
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
            cancel_event = core.domain.register_stream_cancellation(stream_id)
        except BaseException as exc:
            if cancel_event is not None:
                core.domain.unregister_stream_cancellation(stream_id, cancel_event)
            _fail_singleflight(exc)
            raise

    registered_cancel_event = cancel_event
    stream_cancelled = _make_stream_cancelled_checker(
        core,
        stream_id=stream_id,
        http_request=http_request,
        cancel_event=registered_cancel_event,
    )

    async def _recover_plain() -> dict[str, object]:
        return _normalize_recovered_stream_payload(await recover_fn(payload, request))

    async def _generate_stream() -> AsyncIterator[str]:
        with scoped_turn_memory_cache(), collect_turn_memory_updates():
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
                        publish_fn=_publish_response,
                        cancel_event=registered_cancel_event,
                    ):
                        yield abort_frame
                    return
                yield stream_status_event("preparing_context", stream_id)
                if turn_intent_route and isinstance(request, TurnRequest) and request.intent != "coach":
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
                        publish_fn=_publish_response,
                        set_resolved_state=_update_resolved,
                        cancel_event=registered_cancel_event,
                    ):
                        yield frame
                    return

                lane_ws_id = workspace_id
                lane_service = active_service
                lane_delivery = attachment_delivery
                if turn_intent_route:
                    lane_ws_id = current_workspace_id(
                        runtime,
                        session_id=request.session_id,
                        workspace_id=request.workspace_id,
                    )
                    lane_service = cast(ProviderService, build_coaching_service(runtime, payload))
                    resolved_service = lane_service
                    lane_delivery = describe_request_attachment_delivery(
                        request, lane_service, use_agent_loop=use_agent_stream
                    )
                async for frame in _run_coach_lane_stream(
                    runtime,
                    core,
                    st,
                    state=resolved_state,
                    profile=profile,
                    request=request,
                    workspace_id=lane_ws_id,
                    coaching_service=lane_service,
                    use_agent_stream=use_agent_stream,
                    attachment_delivery=lane_delivery,
                    attachments_payload=attachments_payload,
                    stream_recovery_requested=stream_recovery_requested,
                    raw_requested_answer_mode=raw_requested_answer_mode,
                    saved_answer_mode=saved_answer_mode,
                    stream_id=stream_id,
                    request_id=request_id,
                    stream_cancelled=stream_cancelled,
                    publish_fn=_publish_response,
                    recover_plain_stream_fn=_recover_plain,
                    synthesize_resume_thread=not turn_intent_route,
                    include_resume_thread_in_stream_meta=not turn_intent_route,
                    update_plan_on_turn=turn_intent_route,
                    original_intent=original_intent if turn_intent_route else None,
                    prepare_research_turn=prepare_research_turn if turn_intent_route else None,
                    cancel_event=registered_cancel_event,
                ):
                    yield frame
            except asyncio.CancelledError:
                logger.info("trainer_stream_cancelled", extra={"stream_id": stream_id})
                if _current_task_is_cancelling() or not registered_cancel_event.is_set():
                    raise
                async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                    core,
                    st,
                    stream_id=stream_id,
                    request_id=request_id,
                    publish_fn=_publish_response,
                    cancel_event=registered_cancel_event,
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
                    publish_fn=_publish_response,
                    error_detail=redact_provider_error(
                        exc, api_key=getattr(resolved_service, "_api_key", None)
                    ),
                ):
                    yield abort_frame
            finally:
                try:
                    if request_id and not st.stream_singleflight_published:
                        try:
                            _fail_singleflight(
                                RuntimeError(
                                    f"{stream_label} failed"
                                    if st.stream_failed
                                    else f"{stream_label} completed without publishing a payload"
                                )
                            )
                        except Exception as exc:  # noqa: BLE001
                            logger.warning("Failed to fail stream singleflight: %s", exc)
                    try:
                        explicit_cancel = core.domain.stream_cancellation_requested(
                            stream_id, registered_cancel_event
                        )
                        stopped_partial = (
                            st.streamed_reply_content.strip()
                            if (not st.stream_committed and explicit_cancel and st.streamed_reply_content.strip())
                            else None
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
                            stopped_partial_reply=stopped_partial,
                        )
                    except Exception as exc:  # noqa: BLE001
                        logger.warning("Failed to finalize stream persistence: %s", exc)
                finally:
                    try:
                        core.domain.unregister_stream_cancellation(
                            stream_id, registered_cancel_event
                        )
                    finally:
                        if session_lock_entered:
                            await session_lock_cm.__aexit__(None, None, None)

    def _cleanup_turn_stream() -> None:
        try:
            if not singleflight_settled:
                _fail_singleflight(RuntimeError(f"{stream_label} closed before completion"))
        finally:
            core.domain.unregister_stream_cancellation(stream_id, registered_cancel_event)

    return ManagedStreamingResponse(
        _generate_stream(),
        media_type="text/event-stream",
        on_close=_cleanup_turn_stream,
    )


def register_core_stream_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
    prepare_research_turn: PrepareResearchTurn,
    *,
    session_message_handler: SessionMessageHandler,
) -> None:
    """Register /session/message/stream and /turn/stream in exact historical order."""

    @router.post("/session/message/stream")
    async def session_message_stream(payload: dict, http_request: Request) -> StreamingResponse:
        request = SessionMessageRequest.model_validate(payload)

        async def _recover(req_payload: dict[str, Any], _req: SessionMessageRequest | TurnRequest) -> dict[str, object]:
            nested_payload = {**req_payload, "_skip_singleflight_claim": True}
            result = await session_message_handler(nested_payload)
            return result if isinstance(result, dict) else json_object_payload(result)

        return await _serve_streaming_turn(
            runtime,
            core,
            payload=payload,
            http_request=http_request,
            parsed_request=request,
            original_intent="coach",
            prefer_session_provider=True,
            singleflight_fail_message="session message failed",
            stream_label="session stream",
            recover_fn=_recover,
            turn_intent_route=False,
        )

    @router.post("/turn/stream")
    async def turn_stream(payload: dict, http_request: Request) -> StreamingResponse:
        parsed_request = TurnRequest.model_validate(payload)
        reject_blank_coach_message(parsed_request)
        normalized = _normalize_resource_turn_request(parsed_request)

        async def _recover(req_payload: dict[str, Any], req: SessionMessageRequest | TurnRequest) -> dict[str, object]:
            assert isinstance(req, TurnRequest)
            fallback_response, fallback_artifacts, _ = await execute_turn(
                core.domain, req, req_payload, stream=False
            )
            response_data = json_object_payload(fallback_response)
            response_data["artifacts"] = fallback_artifacts
            response_data["intent"] = parsed_request.intent
            return response_data

        return await _serve_streaming_turn(
            runtime,
            core,
            payload=payload,
            http_request=http_request,
            parsed_request=normalized,
            original_intent=parsed_request.intent,
            prefer_session_provider=False,
            singleflight_fail_message="training turn failed",
            stream_label="turn stream",
            recover_fn=_recover,
            turn_intent_route=True,
            prepare_research_turn=prepare_research_turn,
        )
