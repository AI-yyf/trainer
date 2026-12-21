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
from pydantic import ValidationError

from ...core.models import SessionMessageRequest, TurnRequest
from ...features.learning.memory.personal_memory import collect_turn_memory_updates
from ...llm.provider_service import ProviderService, redact_provider_error
from ..domains.common import describe_request_attachment_delivery
from ..domains.guided_focus import resource_contract_stream_recovery_requested
from ..domains.provider_recovery import (
    ensure_agent_tools_ready,
    ensure_streaming_ready,
    provider_is_live_usable,
    reject_blank_coach_message,
)
from ..domains.session_turn import execute_turn, prepare_request_defaults_and_profile
from ..domains.state import scoped_turn_memory_cache
from ..domains.stream_ops import (
    ManagedStreamingResponse,
    attach_operation_reliability,
    json_object_payload,
    resolve_stream_id,
    sse_complete_frame,
    stream_status_event,
    turn_request_from_stream_payload,
)
from ..domains.turn_metadata import (
    finalize_stream_persistence,
)
from ..domains.workspace import (
    apply_host_workspace_trust_attestation,
    current_workspace_id,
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
    StreamExecutionState,
    TurnRuntime,
)
from .core_sessions import SessionMessageHandler
from .core_shared import (
    observe_goal_for_request,
)
from .core_streaming_consumers import (
    _apply_stream_guided_repairs_and_card as _apply_stream_guided_repairs_and_card,
)
from .core_streaming_consumers import (
    _apply_stream_provider_overrides as _apply_stream_provider_overrides,
)
from .core_streaming_consumers import (
    _consume_agentic_coach_events as _consume_agentic_coach_events,
)
from .core_streaming_consumers import (
    _consume_plain_coach_chunks as _consume_plain_coach_chunks,
)
from .core_streaming_consumers import (
    _current_task_is_cancelling as _current_task_is_cancelling,
)
from .core_streaming_consumers import (
    _finalize_and_build_stream_response as _finalize_and_build_stream_response,
)
from .core_streaming_consumers import (
    _make_stream_cancelled_checker as _make_stream_cancelled_checker,
)
from .core_streaming_consumers import (
    _normalize_recovered_stream_payload as _normalize_recovered_stream_payload,
)
from .core_streaming_consumers import (
    merge_stream_agent_metadata as merge_stream_agent_metadata,
)
from .core_streaming_lanes import (
    _run_coach_lane_stream as _run_coach_lane_stream,
)
from .core_streaming_lanes import (
    _run_non_coach_prepared_turn_stream as _run_non_coach_prepared_turn_stream,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

logger = logging.getLogger(__name__)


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
            domain, tokens=0, response_data=failure_payload,
            stream_id=stream_id, outcome="failure", request_id=request_id,
            provider_live_usable=False,
            repository=getattr(runtime, "repository", None),
            workspace_id=str(getattr(request, "workspace_id", "") or ""),
            session_id=str(lock_session_id or ""),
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
            domain, tokens=token_count, response_data=response_data,
            stream_id=stream_id, outcome="failure", request_id=request_id,
            provider_live_usable=False,
            repository=getattr(runtime, "repository", None),
            workspace_id=str(getattr(request, "workspace_id", "") or ""),
            session_id=str(lock_session_id or ""),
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
                        execute_turn_fn=execute_turn,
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
                        combined_streamed = (
                            f"{st.streamed_reply_content}{st.pending_streamed_reply_content}"
                        ).strip()
                        stopped_partial = (
                            combined_streamed
                            if (not st.stream_committed and explicit_cancel and combined_streamed)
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
        try:
            request = SessionMessageRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=exc.errors()) from exc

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
        try:
            parsed_request = TurnRequest.model_validate(payload)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=exc.errors()) from exc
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
