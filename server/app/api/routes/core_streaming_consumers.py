"""SSE stream event/chunk consumption, provider overrides, and turn finalization."""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Callable
from typing import TYPE_CHECKING, Any

from fastapi import Request

from ...core.models import (
    LatestTokenUsage,
    SessionMessageRequest,
    SessionMessageResponse,
    TurnRequest,
    UserProfile,
    WorkbenchSnapshot,
)
from ...features.learning.memory.personal_memory import current_turn_memory_updates
from ...llm.coaching_replies import preserve_streamed_reply_prefix
from ...llm.provider.service_support import has_successful_agent_tool_result
from ...llm.provider_service import ProviderService, redact_provider_error
from .._helpers import looks_like_mojibake_text
from ..domains.coach_context import with_runtime_coach_context
from ..domains.grounding import (
    apply_grounding_decision,
    formal_plan_commit_tool_succeeded,
    persist_recovered_plan_resume_after_turn,
    repair_generic_finalize_next_step,
    requires_formal_plan_commit,
    resolve_turn_grounding_async,
    turn_history_text,
)
from ..domains.resources import persist_external_references_as_background
from ..domains.session_snapshot import hydrate_snapshot, persist_turn_reflection
from ..domains.session_turn import build_session_response
from ..domains.state import CoachTurnPayload, turn_memory_snapshot
from ..domains.stream_ops import (
    build_conversation_history,
    coach_turn_mapping,
    extract_coach_turn_payload,
    json_object_payload,
    safe_stream_delta,
    stream_frame,
    stream_status_event,
)
from ..domains.training import answer_mode_preference_for_persistence
from ..domains.training_activation import sync_live_selected_training_card_snapshot
from ..domains.turn_metadata import apply_guided_lane_visible_fallback
from ..domains.turn_summary import (
    consume_provider_empty_reply_override,
    consume_provider_reply_failure_override,
    normalize_agent_tool_arguments,
)
from ..runtime import SessionState, TrainerRuntime
from ..turn_runtime import StreamCancelChecker, StreamExecutionState, StreamPublishFn, TurnRuntime
from .core_shared import _schedule_background_tail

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


def _is_cancelled_tool_result_event(event: Any) -> bool:
    if not isinstance(event, dict) or str(event.get("type") or "") != "tool_result":
        return False
    if event.get("cancelled") is True:
        return True
    result = event.get("result")
    return isinstance(result, dict) and result.get("cancelled") is True


def _flush_pending_stream_delta(st: StreamExecutionState) -> str | None:
    pending = st.pending_streamed_reply_content
    st.pending_streamed_reply_content = ""
    if not pending or looks_like_mojibake_text(pending):
        return None
    if st.visible_first_at is None:
        st.visible_first_at = time.perf_counter()
    st.streamed_reply_content += pending
    return f"data: {json.dumps({'chunk': pending})}\n\n"


def _sum_step_reasoning_ms(st: StreamExecutionState) -> int | None:
    if st.reasoning_step_started_at:
        total = 0
        for step_key, started in st.reasoning_step_started_at.items():
            ended = st.reasoning_step_ended_at.get(step_key)
            if ended is not None and ended >= started:
                total += max(0, int((ended - started) * 1000))
        return total
    if st.reasoning_started_at is not None and st.reasoning_ended_at is not None:
        return max(0, int((st.reasoning_ended_at - st.reasoning_started_at) * 1000))
    return None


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
        profile, request.message, request.current_file.model_dump() if request.current_file else None,
        response_language=request.response_language, answer_mode=request.answer_mode, coach_context=agent_context,
        attachments=attachments_payload,
        protocol=getattr(coaching_service._config, "protocol", None) if coaching_service._config else None,
        history=build_conversation_history(state.snapshot.messages, active_view=request.active_view, drop_latest_user=True),
    ):
        if await stream_cancelled():
            if _is_cancelled_tool_result_event(event):
                st.agent_tool_events.append(dict(event))
                yield stream_frame("tool_result", event, stream_id)
                continue
            async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
                core, st, stream_id=stream_id, request_id=request_id, publish_fn=publish_fn, cancel_event=cancel_event,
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
                    else (_sum_step_reasoning_ms(st) or 0)
                )
                st.reasoning_duration_ms = duration_ms
                reasoning_frame_payload: dict[str, object] = {
                    "type": "reasoning_delta", "delta": r_delta, "duration_ms": duration_ms,
                }
                if resolved_r_step is not None:
                    reasoning_frame_payload["step"] = resolved_r_step
                yield stream_frame("reasoning_delta", reasoning_frame_payload, stream_id)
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
            if (pending_frame := _flush_pending_stream_delta(st)) is not None:
                yield pending_frame
            step_reasoning_status_emitted = False
            if st.visible_first_at is None:
                st.visible_first_at = time.perf_counter()
            normalized_event = dict(event)
            normalized_args = normalize_agent_tool_arguments(normalized_event.get("arguments"))
            if normalized_args is not None:
                normalized_event["arguments"] = normalized_args
            from ..domains.learning_cleanup_guard import format_tool_event_label
            display_label = format_tool_event_label(
                str(normalized_event.get("name") or ""),
                normalized_args if isinstance(normalized_args, dict) else None,
                request.response_language,
            )
            if display_label:
                normalized_event["display_label"] = display_label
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
                core, st, stream_id=stream_id, request_id=request_id, publish_fn=publish_fn,
                error_detail=redact_provider_error(event.get("detail"), api_key=getattr(coaching_service, "_api_key", None)),
            ):
                yield abort_frame
            return

    if await stream_cancelled():
        async for abort_frame in TurnRuntime.emit_abort_for_cancellation(
            core, st, stream_id=stream_id, request_id=request_id, publish_fn=publish_fn, cancel_event=cancel_event,
        ):
            yield abort_frame
        return
    if (
        not requires_formal_plan_commit(request)
        or formal_plan_commit_tool_succeeded(st.agent_tool_events)
    ) and (pending_frame := _flush_pending_stream_delta(st)) is not None:
        yield pending_frame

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
                else (_sum_step_reasoning_ms(st) or 0)
            )
            st.reasoning_duration_ms = duration_ms
            yield stream_frame(
                "reasoning_delta",
                {"type": "reasoning_delta", "delta": r_delta, "duration_ms": duration_ms, "step": 0},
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
            st.pending_streamed_reply_content, delta, st.full_content,
        )
        if visible_chunk and not requires_formal_plan_commit(request):
            if st.visible_first_at is None:
                st.visible_first_at = time.perf_counter()
            st.streamed_reply_content += visible_chunk
            yield f"data: {json.dumps({'chunk': visible_chunk})}\n\n"

    if not requires_formal_plan_commit(request) and (pending_frame := _flush_pending_stream_delta(st)) is not None:
        yield pending_frame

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
        from ..domains import learning_cleanup_guard as _cleanup_guard

        if not _cleanup_guard.should_skip_post_turn_reflection(st.final_agent_meta):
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
        if _cleanup_guard.turn_cleared_plan(st.final_agent_meta):
            state.snapshot.plan, state.snapshot.current_task, state.snapshot.plan_runtime_status = None, None, None
        persist_recovered_plan_resume_after_turn(
            runtime,
            workspace_id=workspace_id,
            request=request,
            reply_content=st.full_content,
            agent_meta=st.final_agent_meta,
            coach_context=coach_context,
            recovered_status=state.snapshot.plan_runtime_status if isinstance(state.snapshot.plan_runtime_status, dict) else None,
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
        if resolved_reasoning_ms is None and combined_reasoning:
            resolved_reasoning_ms = _sum_step_reasoning_ms(st)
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



def _normalize_recovered_stream_payload(response_data: object) -> dict[str, object]:
    response_payload = (
        {str(key): value for key, value in response_data.items()}
        if isinstance(response_data, dict)
        else json_object_payload(response_data)
    )
    if "agent" not in response_payload and isinstance(response_payload.get("agent_meta"), dict):
        response_payload["agent"] = response_payload["agent_meta"]
    return response_payload

