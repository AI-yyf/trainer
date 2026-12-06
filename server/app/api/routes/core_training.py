"""Training card lifecycle, streaming card generation, recall drills, and artifact/lab actions."""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Callable
from typing import TYPE_CHECKING, Literal, cast

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse

from ...core.models import (
    ActiveCardSelectionResult,
    CardGenerationRequest,
    CardGenerationResponse,
    CardImportanceRequest,
    CardLibraryActionRequest,
    CardMergeRequest,
    CardPriorityRequest,
    CardStatusTransitionRequest,
    CardStatusTransitionResponse,
    DependencySkillMapActionRequest,
    DependencySkillMapRestoreRequest,
    FlashcardAnswerRequest,
    PracticeReturnRequest,
    ReviewArtifactActionRequest,
    ReviewArtifactRestoreRequest,
    ReviewQueueActionRequest,
    ScenarioLabActionRequest,
    ScenarioLabRestoreRequest,
    TheoryDrillAnswerRequest,
    TheoryDrillRestoreRequest,
    TrainingCardCandidateSnapshot,
    TrainingHandoffActionResponse,
    TrainingHandoffReflectionRequest,
    TrainingHandoffReturnRequest,
    TrainingReliabilityControlRequest,
)
from ...llm.provider_service import ProviderService, redact_provider_error
from ...training.card_generator import CardGenerationProviderFailure
from ...training.drills_and_labs import theory_answer_matches
from ...training.evidence import (
    record_recall_evidence,
    resolve_recall_assistance_level,
    schedule_recall_reinforcement,
)
from ...training.reliability import busy_marker, should_replay
from .._helpers import localized_text
from .._singleflight import (
    claim_session_request_singleflight,
    fail_session_request_singleflight,
    publish_session_request_singleflight,
)
from ..domains.provider_recovery import (
    build_coaching_service,
    ensure_coach_provider_ready,
    ensure_streaming_ready,
    reject_if_provider_not_live_usable,
)
from ..domains.state import scoped_turn_memory_cache, turn_memory_snapshot
from ..domains.stream_ops import (
    ManagedStreamingResponse,
    attach_operation_reliability,
    resolve_stream_id,
    sse_complete_frame,
    stream_status_event,
)
from ..domains.training import (
    effective_response_language,
    routing_changed,
    select_active_training_card,
    trusted_training_card_request_from_api,
)
from ..domains.training_activation import (
    card_generation_service_for,
    existing_open_resource_training_card,
    prepare_training_card_request,
    training_card_library_action,
    training_generate_candidate,
)
from ..domains.workspace import (
    current_workspace_id,
    refresh_workspace_sessions,
    require_live_selected_card_for_status,
)
from ..runtime import TrainerRuntime, _provider_test_record_matches
from .core_shared import (
    _card_generation_failure_response,
    session_messages_for_workspace,
    trigger_memory_distillation,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

logger = logging.getLogger(__name__)


async def _waiter_training_card_stream(
    core: CoreRouteDeps,
    *,
    kind: Literal["wait", "cached"],
    cached_response: dict[str, object] | None,
    shared_future: asyncio.Future[dict[str, object]] | None,
    stream_id: str,
    request_id: str,
    training_provider_service: ProviderService | None,
) -> AsyncIterator[str]:
    try:
        shared_payload: dict[str, object]
        if kind == "wait":
            assert shared_future is not None
            shared_payload = cast("dict[str, object]", await shared_future)
        else:
            assert cached_response is not None
            shared_payload = cached_response
        reliability = shared_payload.get("reliability")
        reliability_outcome = (
            str(reliability.get("outcome") or "") if isinstance(reliability, dict) else ""
        )
        yield sse_complete_frame(
            core.domain,
            tokens=0,
            response_data=shared_payload,
            stream_id=stream_id,
            request_id=request_id or None,
            provider_live_usable=reliability_outcome != "failure",
            provider_failure_detected=reliability_outcome == "failure",
        )
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("Training route failed (request_id=%s): %s", request_id, exc)
        failure_payload = attach_operation_reliability(
            {},
            phase="acked",
            outcome="failure",
            request_id=request_id or None,
        )
        yield stream_status_event("failed", stream_id)
        yield stream_status_event("acked", stream_id)
        redacted_err = redact_provider_error(
            exc,
            api_key=getattr(training_provider_service, "_api_key", None),
        )
        yield (
            "event: error\n"
            f"data: {json.dumps({'error': redacted_err, 'stream_id': stream_id, 'terminal': True})}\n\n"
        )
        yield sse_complete_frame(
            core.domain,
            tokens=0,
            response_data=failure_payload,
            stream_id=stream_id,
            outcome="failure",
            request_id=request_id or None,
            provider_failure_detected=True,
        )


async def _run_training_card_owner_stream(
    core: CoreRouteDeps,
    *,
    request: CardGenerationRequest,
    training_provider_service: ProviderService | None,
    stream_id: str,
    stream_id_payload: dict[str, str],
    request_id: str,
    request_key: tuple[str, str, str] | None,
    publish_fn: Callable[[dict[str, object]], dict[str, object]],
    fail_fn: Callable[[BaseException], None],
    cancel_event: asyncio.Event | None = None,
) -> AsyncIterator[str]:
    token_count = 0
    generated_card: TrainingCardCandidateSnapshot | None = None
    stream_singleflight_published = False

    def _is_cancelled() -> bool:
        return core.domain.stream_cancellation_requested(stream_id, cancel_event)

    async def _abort_fail_closed(*, error_detail: object | None = None) -> AsyncIterator[str]:
        nonlocal stream_singleflight_published
        failure_payload: dict[str, object] = attach_operation_reliability(
            {},
            phase="acked",
            outcome="failure",
            request_id=request_id or None,
        )
        if request_key is not None and not stream_singleflight_published:
            failure_payload = publish_fn(failure_payload)
            stream_singleflight_published = True
        yield stream_status_event("failed", stream_id)
        if error_detail is not None:
            yield (
                "event: error\n"
                f"data: {json.dumps({'error': error_detail, 'stream_id': stream_id, 'terminal': True, **stream_id_payload})}\n\n"
            )
        yield stream_status_event("acked", stream_id)
        yield sse_complete_frame(
            core.domain,
            tokens=token_count,
            response_data=failure_payload,
            stream_id=stream_id,
            outcome="failure",
            request_id=request_id or None,
            provider_failure_detected=True,
        )

    try:
        if _is_cancelled():
            async for abort_frame in _abort_fail_closed():
                yield abort_frame
            return
        generator = card_generation_service_for(
            core.domain.runtime, training_provider_service
        )
        trusted_request = trusted_training_card_request_from_api(
            core.domain.runtime, request
        )
        request_payload = prepare_training_card_request(
            core.domain.runtime, trusted_request
        )
        existing_card = (
            existing_open_resource_training_card(core.domain.runtime, request_payload)
            if request_payload.source == "resource_knowledge" and request_payload.resource_id
            else None
        )
        if existing_card is not None:
            if _is_cancelled():
                async for abort_frame in _abort_fail_closed():
                    yield abort_frame
                return
            response = await asyncio.to_thread(
                training_generate_candidate,
                core.domain,
                trusted_request,
                provider_service_override=training_provider_service,
            )
            response_data = response.model_dump(mode="json")
            response_data = attach_operation_reliability(
                response_data,
                phase="acked",
                outcome="success",
                request_id=request_id or None,
            )
            if request_key is not None:
                response_data = publish_fn(response_data)
                stream_singleflight_published = True
            yield sse_complete_frame(
                core.domain,
                tokens=0,
                response_data=response_data,
                stream_id=stream_id,
                request_id=request_id or None,
            )
            return

        async for event in generator.generate_card_stream(
            request_payload.source,
            request_payload,
            cancel_event=(
                cancel_event
                if cancel_event is not None
                else core.domain.stream_cancellation_events.get(stream_id)
            ),
        ):
            if _is_cancelled():
                async for abort_frame in _abort_fail_closed():
                    yield abort_frame
                return
            if event.chunk:
                token_count += 1
                yield f"data: {json.dumps({'chunk': event.chunk, **stream_id_payload})}\n\n"
            if event.card is not None:
                generated_card = event.card

        if _is_cancelled():
            async for abort_frame in _abort_fail_closed():
                yield abort_frame
            return
        if generated_card is None:
            raise RuntimeError("Card generation stream ended without a card.")
        response = training_generate_candidate(
            core.domain,
            trusted_request,
            generated_card=generated_card,
            provider_service_override=training_provider_service,
        )
        response_data = response.model_dump(mode="json")
        response_data = attach_operation_reliability(
            response_data,
            phase="acked",
            outcome="success",
            request_id=request_id or None,
        )
        if request_key is not None:
            response_data = publish_fn(response_data)
            stream_singleflight_published = True
        yield sse_complete_frame(
            core.domain,
            tokens=token_count,
            response_data=response_data,
            stream_id=stream_id,
            request_id=request_id or None,
        )
    except asyncio.CancelledError:
        logger.info("trainer_training_card_stream_cancelled", extra={"stream_id": stream_id})
        task = asyncio.current_task()
        if (task is not None and task.cancelling() > 0) or not _is_cancelled():
            raise
        async for abort_frame in _abort_fail_closed():
            yield abort_frame
        return
    except Exception as exc:
        error = exc.detail if isinstance(exc, HTTPException) else exc
        redacted_error = redact_provider_error(
            error,
            api_key=getattr(training_provider_service, "_api_key", None),
        )
        logger.warning("Training card stream failed (stream_id=%s): %s", stream_id, redacted_error)
        async for abort_frame in _abort_fail_closed(
            error_detail=redacted_error,
        ):
            yield abort_frame
    finally:
        try:
            if request_key is not None and not stream_singleflight_published:
                fail_fn(RuntimeError("training generate-card stream completed without publishing"))
        finally:
            core.domain.unregister_stream_cancellation(stream_id, cancel_event)


def _register_training_card_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> None:
    """Register training card status, metadata, generation, and active-card routes."""

    @router.post("/training/card-status", response_model=CardStatusTransitionResponse)
    def training_card_status(request: CardStatusTransitionRequest) -> CardStatusTransitionResponse:
        if request.new_status in {"implemented", "completed"}:
            raise HTTPException(
                status_code=422,
                detail="Use current-file verification before marking a training card implemented or completed.",
            )
        reliability = runtime.memory_service.latest_training_reliability(request.workspace_id)
        status_replay = bool(
            isinstance(reliability, dict)
            and should_replay(reliability, request.request_id, request.idempotency_key)
            and str(reliability.get("command_id") or "") == "trainer.training.cardStatusTransition"
            and str(reliability.get("card_id") or "") == request.card_id
        )
        if not status_replay:
            require_live_selected_card_for_status(runtime, request.workspace_id, request.card_id)
        if request.cancel:
            try:
                runtime.memory_service.cancel_training_reliability(
                    request.workspace_id,
                    request_id=request.request_id,
                    command_id="trainer.training.cardStatusTransition",
                    card_id=request.card_id,
                )
            except LookupError as exc:
                raise HTTPException(status_code=404, detail=str(exc)) from exc
            card = runtime.memory_service.get_card(request.workspace_id, request.card_id)
            if card is None:
                raise HTTPException(status_code=404, detail="Training card not found.")
            refresh_workspace_sessions(runtime, request.workspace_id)
            return CardStatusTransitionResponse(card=card)

        captured: list[CardStatusTransitionResponse] = []

        def work() -> dict[str, object]:
            captured.append(
                runtime.memory_service.transition_card_status(
                    request.workspace_id,
                    request.card_id,
                    request.new_status,
                    reason=request.reason,
                )
            )
            structured = runtime.memory_service._structured_for(request.workspace_id)
            return dict(structured._workspace)

        try:
            reliability_workspace = runtime.memory_service.run_training_reliability(
                request.workspace_id,
                request_id=request.request_id,
                command_id="trainer.training.cardStatusTransition",
                card_id=request.card_id,
                idempotency_key=request.idempotency_key,
                revision=request.revision,
                timeout_ms=request.timeout_ms,
                cancel=False,
                work=work,
            )
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        refresh_workspace_sessions(runtime, request.workspace_id)
        busy = busy_marker(reliability_workspace)
        if busy is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "training_reliability_busy",
                    "message": (
                        "Another training save is still running in this workspace. "
                        "The card was not changed; retry once it finishes."
                    ),
                    **busy,
                },
            )
        if not captured:
            card = runtime.memory_service.get_card(request.workspace_id, request.card_id)
            if card is None:
                raise HTTPException(status_code=404, detail="Training card not found.")
            return CardStatusTransitionResponse(card=card)
        return captured[0]

    def _run_card_mutation(
        workspace_id: str,
        fn: Callable[[], CardStatusTransitionResponse],
    ) -> CardStatusTransitionResponse:
        try:
            with core.domain.training_card_lock(workspace_id):
                card = fn()
        except ValueError as exc:
            message = str(exc)
            status_code = 404 if "not found" in message else 422
            raise HTTPException(status_code=status_code, detail=message) from exc
        refresh_workspace_sessions(runtime, workspace_id)
        return card

    @router.post("/training/card/importance", response_model=CardStatusTransitionResponse)
    def training_card_importance(request: CardImportanceRequest) -> CardStatusTransitionResponse:
        return _run_card_mutation(
            request.workspace_id,
            lambda: runtime.memory_service.set_card_importance(
                request.workspace_id, request.card_id, request.important
            ),
        )

    @router.post("/training/card/priority", response_model=CardStatusTransitionResponse)
    def training_card_priority(request: CardPriorityRequest) -> CardStatusTransitionResponse:
        return _run_card_mutation(
            request.workspace_id,
            lambda: runtime.memory_service.set_card_priority(
                request.workspace_id, request.card_id, request.priority
            ),
        )

    @router.post("/training/cards/merge", response_model=CardStatusTransitionResponse)
    def training_cards_merge(request: CardMergeRequest) -> CardStatusTransitionResponse:
        return _run_card_mutation(
            request.workspace_id,
            lambda: runtime.memory_service.merge_training_cards(
                request.workspace_id, request.keep_card_id, request.duplicate_card_ids
            ),
        )

    @router.post("/training/card/library", response_model=CardStatusTransitionResponse)
    def training_card_library(request: CardLibraryActionRequest) -> CardStatusTransitionResponse:
        try:
            return training_card_library_action(core.domain, request)
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.post("/training/generate-card", response_model=CardGenerationResponse)
    def training_generate_card(request: CardGenerationRequest) -> CardGenerationResponse:
        generate_payload: dict[str, object] = {
            "workspace_id": request.workspace_id,
        }
        if isinstance(request.provider, dict) and request.provider:
            generate_payload["provider"] = request.provider
        if request.api_key:
            generate_payload["api_key"] = request.api_key
        if request.last_test_result:
            generate_payload["lastTestResult"] = request.last_test_result
        coaching_service = build_coaching_service(runtime, generate_payload)
        last_test = request.last_test_result
        if isinstance(last_test, dict) and last_test.get("ok") is True:
            config = getattr(coaching_service, "_config", None)
            if config is not None and not _provider_test_record_matches(last_test, config):
                raise HTTPException(
                    status_code=400,
                    detail=localized_text(
                        "This connection is not ready. Test it in Settings, then resend this turn.",
                        "当前连接还不能用。请先在设置里测试，再重发这一轮。",
                        getattr(request, "response_language", None),
                    ),
                )
        ensure_coach_provider_ready(
            coaching_service,
            response_language=getattr(request, "response_language", None),
        )
        reject_if_provider_not_live_usable(
            runtime,
            coaching_service,
            generate_payload,
            getattr(request, "response_language", None),
        )
        try:
            return training_generate_candidate(
                core.domain,
                trusted_training_card_request_from_api(runtime, request),
                provider_service_override=coaching_service,
            )
        except CardGenerationProviderFailure as exc:
            raise _card_generation_failure_response(exc) from exc

    @router.post("/training/generate-card/stream")
    async def training_generate_card_stream(
        request: CardGenerationRequest,
        http_request: Request,
    ) -> StreamingResponse:
        try:
            raw_payload = await http_request.json()
        except Exception as exc:
            logger.debug("Suppressed exception in core_training: %s", exc)
            raw_payload = {}
        stream_payload = raw_payload if isinstance(raw_payload, dict) else {}
        training_provider_service = runtime.overlay_last_test_on_service(
            build_coaching_service(runtime, stream_payload)
        )
        if training_provider_service is not None:
            runtime.adopt_request_provider_evidence(request, training_provider_service)
            last_test = request.last_test_result
            if isinstance(last_test, dict) and last_test.get("ok") is True:
                config = getattr(training_provider_service, "_config", None)
                if config is not None and not _provider_test_record_matches(last_test, config):
                    raise HTTPException(
                        status_code=400,
                        detail=localized_text(
                            "This connection is not ready. Test it in Settings, then resend this turn.",
                            "当前连接还不能用。请先在设置里测试，再重发这一轮。",
                            getattr(request, "response_language", None),
                        ),
                    )
        ensure_coach_provider_ready(
            training_provider_service,
            response_language=getattr(request, "response_language", None),
        )
        reject_if_provider_not_live_usable(
            runtime,
            training_provider_service,
            stream_payload,
            getattr(request, "response_language", None),
        )
        ensure_streaming_ready(
            runtime,
            training_provider_service,
            getattr(request, "response_language", None),
        )
        stream_id = resolve_stream_id(raw_payload)
        stream_id_payload = (
            {"stream_id": stream_id}
            if isinstance(raw_payload, dict)
            and str(raw_payload.get("stream_id") or raw_payload.get("streamId") or "").strip()
            else {}
        )
        request_id = str(getattr(request, "request_id", "") or "").strip()
        if not request_id and isinstance(raw_payload, dict):
            request_id = str(
                raw_payload.get("request_id") or raw_payload.get("requestId") or ""
            ).strip()
        workspace_id = str(getattr(request, "workspace_id", "") or "").strip()
        request_key = (workspace_id, "generate-card", request_id) if request_id else None

        singleflight_settled = False

        def _publish_training_card_stream_response(payload: dict[str, object]) -> dict[str, object]:
            nonlocal singleflight_settled
            if request_key is None:
                return payload
            result = publish_session_request_singleflight(
                request_key,
                payload,
                completed=core.domain.completed_training_card_requests,
                inflight=core.domain.inflight_training_card_requests,
                guard=core.domain.completed_training_card_requests_guard,
                durable_store=runtime.repository,
            )
            singleflight_settled = True
            return result

        def _fail_training_card_stream_singleflight(error: BaseException) -> None:
            nonlocal singleflight_settled
            if singleflight_settled:
                return
            singleflight_settled = True
            if request_key is None:
                return
            fail_session_request_singleflight(
                request_key,
                error,
                inflight=core.domain.inflight_training_card_requests,
                guard=core.domain.completed_training_card_requests_guard,
            )

        if request_key is not None:
            kind, cached_response, shared_future = claim_session_request_singleflight(
                request_key,
                completed=core.domain.completed_training_card_requests,
                inflight=core.domain.inflight_training_card_requests,
                guard=core.domain.completed_training_card_requests_guard,
                durable_store=runtime.repository,
            )
            if kind in ("wait", "cached"):
                return ManagedStreamingResponse(
                    _waiter_training_card_stream(
                        core,
                        kind=kind,
                        cached_response=cached_response,
                        shared_future=shared_future,
                        stream_id=stream_id,
                        request_id=request_id,
                        training_provider_service=training_provider_service,
                    ),
                    media_type="text/event-stream",
                )

        cancel_event: asyncio.Event | None = None
        try:
            cancel_event = core.domain.register_stream_cancellation(stream_id)
        except BaseException as exc:
            _fail_training_card_stream_singleflight(exc)
            raise

        registered_cancel_event = cancel_event

        def _cleanup_training_card_stream() -> None:
            try:
                if request_key is not None and not singleflight_settled:
                    _fail_training_card_stream_singleflight(
                        RuntimeError("training generate-card stream closed before completion")
                    )
            finally:
                core.domain.unregister_stream_cancellation(stream_id, registered_cancel_event)

        return ManagedStreamingResponse(
            _run_training_card_owner_stream(
                core,
                request=request,
                training_provider_service=training_provider_service,
                stream_id=stream_id,
                stream_id_payload=stream_id_payload,
                request_id=request_id,
                request_key=request_key,
                publish_fn=_publish_training_card_stream_response,
                fail_fn=_fail_training_card_stream_singleflight,
                cancel_event=registered_cancel_event,
            ),
            media_type="text/event-stream",
            on_close=_cleanup_training_card_stream,
        )

    @router.get("/training/active-card", response_model=ActiveCardSelectionResult)
    def training_active_card(
        workspace_id: str,
        session_id: str | None = None,
    ) -> ActiveCardSelectionResult:
        with scoped_turn_memory_cache():
            resolved_workspace_id = current_workspace_id(
                runtime,
                session_id=session_id,
                workspace_id=workspace_id,
            )
            selection = select_active_training_card(runtime, resolved_workspace_id)
            snapshot = turn_memory_snapshot(runtime, resolved_workspace_id)
            existing = snapshot.active_training_card_routing
            if routing_changed(existing, selection):
                runtime.memory_service.persist_active_card_selection(
                    resolved_workspace_id, selection
                )
                refresh_workspace_sessions(runtime, resolved_workspace_id)
            return (
                turn_memory_snapshot(runtime, resolved_workspace_id).active_training_card_routing
                or selection
            )


def _register_training_drill_and_artifact_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> None:
    """Register flashcard, theory drill, practice return, review, lab, and skill-map routes."""

    @router.post("/training/flashcard/answer")
    def training_flashcard_answer(request: FlashcardAnswerRequest) -> dict[str, object]:
        attempt = runtime.memory_service.submit_flashcard_answer(
            request.workspace_id,
            request.card_id,
            learner_answer=request.learner_answer,
            selected_option_index=request.selected_option_index,
            selected_option_indices=request.selected_option_indices,
            fill_blank_answers=request.fill_blank_answers,
            sort_order=request.sort_order,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        card = runtime.memory_service.get_card(request.workspace_id, request.card_id)
        if attempt.correct and attempt.keyword_fallback:
            # Naming the dependency is not recall of this open question: keep the
            # pass out of the evidence store and bring the card back for a real answer.
            schedule_recall_reinforcement(
                runtime, workspace_id=request.workspace_id, card_id=request.card_id
            )
            recall_evidence = None
        else:
            recall_evidence = record_recall_evidence(
                runtime,
                workspace_id=request.workspace_id,
                card_id=request.card_id,
                correct=attempt.correct,
                source="flashcard",
                answer_mode=attempt.answer_mode,
                detail=attempt.detail,
                assistance_level=resolve_recall_assistance_level(
                    runtime, request.workspace_id, request.card_id, request.assistance_level
                ),
                immediate_dimension="delayed_recall",
            )
        return {
            "correct": attempt.correct,
            "score": attempt.score,
            "detail": attempt.detail,
            "feedback": attempt.feedback,
            "card_status": card.status if card is not None else None,
            "retry_required": not attempt.correct,
            "attempt": attempt.model_dump(mode="json"),
            "recall_evidence": recall_evidence,
        }

    @router.post("/training/theory-drill/answer")
    def training_theory_drill_answer(request: TheoryDrillAnswerRequest) -> dict[str, object]:
        snapshot = turn_memory_snapshot(runtime, request.workspace_id)
        theory_drill = snapshot.theory_drill
        if theory_drill is None:
            raise HTTPException(
                status_code=404,
                detail="No current theory drill was found. Refresh Training and start a new drill.",
            )
        if theory_drill.id != request.theory_drill_id:
            raise HTTPException(
                status_code=409,
                detail="This theory drill is no longer current. Refresh Training to load the latest drill.",
            )
        question = next(
            (item for item in theory_drill.questions if item.id == request.question_id),
            None,
        )
        if question is None:
            raise HTTPException(
                status_code=409,
                detail="This theory question is no longer current. Refresh Training to load the latest question.",
            )
        language = effective_response_language(runtime, request.workspace_id)
        if question.grading_mode == "coach_review":
            if not request.learner_answer.strip():
                raise HTTPException(status_code=422, detail="Enter an explanation before requesting feedback.")
            return {
                "ok": True, "grading_mode": "coach_review", "correct": None, "recall_evidence": None,
                "detail": localized_text("This explanation is open for feedback.", "这是一道开放题，可以结合你的解释继续讨论。", language),
            }
        if not question.answer.strip():
            raise HTTPException(
                status_code=409,
                detail="This theory question has no answer key yet. Refresh Training to load a gradeable question.",
            )
        correct = theory_answer_matches(question, request.learner_answer)
        detail = (
            localized_text("Your answer matches the reference for this question.", "你的回答和这道题的参考答案相符。", language)
            if correct
            else localized_text("Your answer did not match this question's reference.", "你的回答与这道题的参考答案暂未匹配。", language)
        )
        if correct:
            updated, _ = runtime.memory_service.apply_theory_drill_action(
                request.workspace_id,
                theory_drill_id=request.theory_drill_id,
                action="reopen",
                note="Theory drill answer recorded.",
            )
            if updated is None:
                raise HTTPException(
                    status_code=409,
                    detail="This theory drill changed before the answer could be saved. Refresh Training and try again.",
                )
        recall_evidence = record_recall_evidence(
            runtime,
            workspace_id=request.workspace_id,
            card_id=theory_drill.id,
            correct=correct,
            source="theory_drill",
            answer_mode="text",
            detail=detail,
            assistance_level=resolve_recall_assistance_level(
                runtime, request.workspace_id, theory_drill.id, request.assistance_level
            ),
            immediate_dimension="comprehension",
            allow_missing_card=True,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": True,
            "detail": detail,
            "correct": correct,
            "recall_evidence": recall_evidence,
        }

    @router.post("/training/practice-return")
    def training_practice_return(request: PracticeReturnRequest) -> dict[str, object]:
        card = runtime.memory_service.get_card(request.workspace_id, request.card_id)
        if card is None:
            raise HTTPException(status_code=404, detail="Training card not found.")
        manual_verification = (
            str(getattr(card, "learning_subtype", "") or "").strip().lower()
            in {"reading", "writing", "derivation", "memorization", "orientation", "project_orientation"}
            or str(getattr(card, "verification_method", "") or "").strip().lower() == "manual"
        )
        updated = runtime.memory_service.record_training_practice_evaluation_result(
            workspace_id=request.workspace_id,
            card_id=request.card_id,
            passed=request.passed,
            summary=request.summary,
            next_step=request.next_step,
            focus_area=request.focus_area,
            failed_checks=request.failed_checks,
            missing_requirements=request.missing_requirements,
            evidence_source=request.evidence_source,
            verified_by_evaluator=False,
            manual_verification=manual_verification,
            assistance_level=request.assistance_level or "independent",
            request_id=request.request_id,
            idempotency_key=request.idempotency_key,
            revision=request.revision,
            timeout_ms=request.timeout_ms,
            cancel=request.cancel,
        )
        busy = busy_marker(updated)
        if busy is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "training_reliability_busy",
                    "message": (
                        "Another training save is still running in this workspace. "
                        "The practice result was not recorded; retry once it finishes."
                    ),
                    **busy,
                },
            )
        refresh_workspace_sessions(runtime, request.workspace_id)
        trigger_memory_distillation(
            runtime,
            messages=session_messages_for_workspace(
                runtime,
                request.workspace_id,
                milestone_note=str(request.summary or "").strip(),
            ),
            workspace_id=request.workspace_id,
            reason="milestone:practice_return",
        )
        return {"ok": True, "workspace": updated}

    @router.post("/training/review-queue/action")
    def training_review_queue_action(request: ReviewQueueActionRequest) -> dict[str, object]:
        actions = runtime.memory_service.apply_review_queue_action(
            request.workspace_id,
            concept=request.concept,
            action=request.action,
            scope=request.scope,
            focus_area=request.focus_area,
            task_hint=request.task_hint,
            note=request.note,
            batch_limit=request.batch_limit,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": True,
            "detail": f"Applied review queue action '{request.action}'.",
            "actions": [item.model_dump(mode="json") for item in actions],
        }

    @router.post("/training/review-artifact/action")
    def training_review_artifact_action(request: ReviewArtifactActionRequest) -> dict[str, object]:
        artifact, history = runtime.memory_service.apply_review_artifact_action(
            request.workspace_id,
            review_artifact_id=request.review_artifact_id,
            action=request.action,
            note=request.note,
            edit_patch=request.edit_patch,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": artifact is not None,
            "detail": "Review result saved." if artifact is not None else "Review item was not found.",
            "review_artifact": artifact.model_dump(mode="json") if artifact is not None else None,
            "history": [item.model_dump(mode="json") for item in history],
        }

    @router.post("/training/scenario-lab/action")
    def training_scenario_lab_action(request: ScenarioLabActionRequest) -> dict[str, object]:
        try:
            scenario_lab, history = runtime.memory_service.apply_scenario_lab_action(
                request.workspace_id,
                scenario_lab_id=request.scenario_lab_id,
                action=request.action,
                note=request.note,
                review_outcome=request.review_outcome,
            )
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if scenario_lab is None:
            raise HTTPException(
                status_code=409,
                detail="This scenario lab is no longer current. Refresh Training to load the current lab.",
            )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": True,
            "detail": "Scenario lab updated.",
            "scenario_lab": scenario_lab.model_dump(mode="json"),
            "history": [item.model_dump(mode="json") for item in history],
        }

    @router.post("/training/scenario-lab/restore")
    def training_scenario_lab_restore(request: ScenarioLabRestoreRequest) -> dict[str, object]:
        scenario_lab, history = runtime.memory_service.restore_scenario_lab_history(
            request.workspace_id,
            scenario_lab_id=request.scenario_lab_id,
            history_entry_id=request.history_entry_id,
            history_version=request.history_version,
            note=request.note,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": scenario_lab is not None,
            "scenario_lab": scenario_lab.model_dump(mode="json") if scenario_lab is not None else None,
            "history": [item.model_dump(mode="json") for item in history],
        }

    @router.post("/training/theory-drill/restore")
    def training_theory_drill_restore(request: TheoryDrillRestoreRequest) -> dict[str, object]:
        theory_drill, history = runtime.memory_service.restore_theory_drill_history(
            request.workspace_id,
            theory_drill_id=request.theory_drill_id,
            history_entry_id=request.history_entry_id,
            history_version=request.history_version,
            note=request.note,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": theory_drill is not None,
            "theory_drill": theory_drill.model_dump(mode="json") if theory_drill is not None else None,
            "history": [item.model_dump(mode="json") for item in history],
        }

    @router.post("/training/review-artifact/restore")
    def training_review_artifact_restore(request: ReviewArtifactRestoreRequest) -> dict[str, object]:
        artifact, history = runtime.memory_service.restore_review_artifact_history(
            request.workspace_id,
            review_artifact_id=request.review_artifact_id,
            history_entry_id=request.history_entry_id,
            history_version=request.history_version,
            note=request.note,
        )
        refresh_workspace_sessions(runtime, request.workspace_id)
        return {
            "ok": artifact is not None,
            "review_artifact": artifact.model_dump(mode="json") if artifact is not None else None,
            "history": [item.model_dump(mode="json") for item in history],
        }

    @router.post("/training/dependency-skill-map/action")
    def training_dependency_skill_map_action(
        request: DependencySkillMapActionRequest,
    ) -> dict[str, object]:
        workspace_id = current_workspace_id(runtime, workspace_id=request.workspace_id)
        action = request.action.strip()
        if action in {"mark_practiced", "mark_applied", "mark_transferable"}:
            raise HTTPException(
                status_code=409,
                detail=(
                    "Run Verify current file before Trainer updates dependency mastery. "
                    "Your current stage has not changed."
                ),
            )
        try:
            maps, history, scenario_lab = runtime.memory_service.apply_dependency_skill_map_action(
                workspace_id,
                dependency_key=request.dependency_key,
                action=action,
                note=request.note,
                focus_item_key=request.focus_item_key,
                related_api=request.related_api,
                scenario=request.scenario,
            )
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        if not maps or not history:
            raise HTTPException(
                status_code=409,
                detail="Dependency skill map changed before the action could be saved. Refresh Training and try again.",
            )
        refresh_workspace_sessions(runtime, workspace_id)
        return {
            "ok": True,
            "detail": (
                "Trainer is waiting for current-file verification before changing dependency mastery."
                if action == "request_verification"
                else "Dependency training action recorded."
            ),
            "maps": [item.model_dump(mode="json") for item in maps],
            "history": [item.model_dump(mode="json") for item in history],
            "scenario_lab": scenario_lab.model_dump(mode="json") if scenario_lab is not None else None,
        }

    @router.post("/training/dependency-skill-map/restore")
    def training_dependency_skill_map_restore(
        request: DependencySkillMapRestoreRequest,
    ) -> dict[str, object]:
        workspace_id = current_workspace_id(runtime, workspace_id=request.workspace_id)
        maps, history = runtime.memory_service.restore_dependency_skill_map_history(
            workspace_id,
            dependency_key=request.dependency_key,
            history_entry_id=request.history_entry_id,
            note=request.note,
        )
        refresh_workspace_sessions(runtime, workspace_id)
        return {
            "ok": bool(maps),
            "maps": [item.model_dump(mode="json") for item in maps],
            "history": [item.model_dump(mode="json") for item in history],
        }


def register_core_training_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> None:
    """Register training card, streaming card generation, drill, and review routes."""
    _register_training_card_routes(router, runtime, core)
    _register_training_drill_and_artifact_routes(router, runtime, core)


def build_training_handoff_router(
    runtime: TrainerRuntime,
    refresh_workspace_sessions: Callable[[str], None] | None = None,
) -> APIRouter:
    router = APIRouter(tags=["training"])

    def reject_busy(workspace: dict) -> dict:
        """Another request held the workspace's training slot: nothing ran here."""
        marker = busy_marker(workspace)
        if marker is not None:
            raise HTTPException(
                status_code=409,
                detail={
                    "code": "training_reliability_busy",
                    "message": (
                        "Another training save is still running in this workspace. "
                        "Nothing was recorded by this request; retry once it finishes."
                    ),
                    **marker,
                },
            )
        return workspace

    def refresh(workspace_id: str) -> None:
        if refresh_workspace_sessions is not None:
            refresh_workspace_sessions(workspace_id)
            return
        for state in runtime.sessions.values():
            if state.workspace_id != workspace_id:
                continue
            state.snapshot.memory = runtime.memory_service.snapshot(workspace_id)
            state.snapshot.profile = runtime.memory_service.effective_profile(workspace_id)
            runtime.hydrate_plan_context(state.snapshot, workspace_id)
            runtime.save_session_state(state.session_id)

    @router.post("/training/reflect", response_model=TrainingHandoffActionResponse)
    def reflect_training_handoff(
        request: TrainingHandoffReflectionRequest,
    ) -> TrainingHandoffActionResponse:
        require_live_selected_card_for_status(runtime, request.workspace_id, request.card_id)
        if runtime.memory_service.get_card(request.workspace_id, request.card_id) is None:
            raise HTTPException(status_code=404, detail="Training card not found.")
        try:
            workspace = runtime.memory_service.record_training_handoff_reflection(
                workspace_id=request.workspace_id,
                card_id=request.card_id,
                handoff_id=request.handoff_id,
                reflection=request.reflection,
                request_id=request.request_id,
                idempotency_key=request.idempotency_key,
                revision=request.revision,
                timeout_ms=request.timeout_ms,
                cancel=request.cancel,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        reject_busy(workspace)
        refresh(request.workspace_id)
        if not request.cancel:
            trigger_memory_distillation(
                runtime,
                messages=session_messages_for_workspace(
                    runtime,
                    request.workspace_id,
                    milestone_note=str(request.reflection or "").strip(),
                ),
                workspace_id=request.workspace_id,
                reason="milestone:handoff_reflect",
            )
        return TrainingHandoffActionResponse(workspace=workspace)

    @router.post("/training/return", response_model=TrainingHandoffActionResponse)
    def return_training_handoff(
        request: TrainingHandoffReturnRequest,
    ) -> TrainingHandoffActionResponse:
        require_live_selected_card_for_status(runtime, request.workspace_id, request.card_id)
        if runtime.memory_service.get_card(request.workspace_id, request.card_id) is None:
            raise HTTPException(status_code=404, detail="Training card not found.")
        try:
            workspace = runtime.memory_service.return_training_handoff(
                workspace_id=request.workspace_id,
                card_id=request.card_id,
                handoff_id=request.handoff_id,
                request_id=request.request_id,
                idempotency_key=request.idempotency_key,
                revision=request.revision,
                timeout_ms=request.timeout_ms,
                cancel=request.cancel,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        reject_busy(workspace)
        handoff = workspace.get("latest_training_handoff")
        if (
            not request.cancel
            and isinstance(handoff, dict)
            and handoff.get("status") == "completed"
            and runtime.attempt_store is not None
        ):
            attempt = runtime.attempt_store.find_active_attempt(request.workspace_id, request.card_id)
            if attempt is not None:
                runtime.attempt_store.close_attempt(attempt["attempt_id"], workspace_id=request.workspace_id)
        refresh(request.workspace_id)
        if not request.cancel:
            trigger_memory_distillation(
                runtime,
                messages=session_messages_for_workspace(runtime, request.workspace_id),
                workspace_id=request.workspace_id,
                reason="milestone:handoff_return",
            )
        return TrainingHandoffActionResponse(workspace=workspace)

    @router.post("/training/reliability/control", response_model=TrainingHandoffActionResponse)
    def control_training_reliability(
        request: TrainingReliabilityControlRequest,
    ) -> TrainingHandoffActionResponse:
        try:
            if request.action == "cancel":
                workspace = runtime.memory_service.cancel_training_reliability(
                    request.workspace_id,
                    request_id=request.request_id,
                    command_id=request.command_id,
                    card_id=request.card_id,
                )
            elif request.action == "recover":
                workspace = runtime.memory_service.recover_training_reliability(
                    request.workspace_id,
                    request_id=request.request_id,
                    revision=request.revision,
                    timeout_ms=request.timeout_ms,
                )
            else:
                workspace = runtime.memory_service.expire_training_reliability(request.workspace_id)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        refresh(request.workspace_id)
        return TrainingHandoffActionResponse(workspace=workspace)

    return router
