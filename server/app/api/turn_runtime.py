"""Unified coaching TurnRuntime shared by synchronous and SSE streaming routes.

Consolidates provider resolution, SQLite-backed singleflight idempotency,
cost ledger recording, event ledger turn journaling, and SSE terminal/abort
frame orchestration across /session/message, /turn, /session/message/stream,
and /turn/stream without changing HTTP or SSE wire schemas.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, cast

from ..llm.harness import estimate_tokens
from ..llm.provider_service import ProviderService, redact_provider_error
from ..platform.singleflight import (
    claim_session_request_singleflight,
    fail_session_request_singleflight,
    publish_session_request_singleflight,
)
from .domains.provider_recovery import (
    build_coaching_service,
    ensure_coach_provider_ready,
)
from .domains.stream_ops import (
    attach_operation_reliability,
    completion_stream_delta,
    sse_complete_frame,
    stream_status_event,
)
from .provider_payload import (
    provider_api_key_from_payload,
    provider_config_from_payload,
)
from .router_support import _attach_requested_workspace_files
from .routes.core_shared import (
    _build_stream_timings,
    _record_coach_turn_event,
    overlay_completed_session_or_turn_response,
)
from .runtime import SessionState, TrainerRuntime

if TYPE_CHECKING:
    from .routes.core import CoreRouteDeps

logger = logging.getLogger(__name__)

StreamCancelChecker = Callable[[], Awaitable[bool]]
StreamPublishFn = Callable[[dict[str, object]], dict[str, object]]


@dataclass(slots=True)
class StreamExecutionState:
    """Mutable state for a single SSE coaching or turn stream execution."""

    stream_started_at: float
    model_requested_at: float | None = None
    provider_first_event_at: float | None = None
    visible_first_at: float | None = None
    token_count: int = 0
    streamed_reply_content: str = ""
    pending_streamed_reply_content: str = ""
    full_content: str = ""
    agent_summary: str | None = None
    agent_next_step: str | None = None
    agent_stop_reason: str | None = None
    agent_truncated: bool = False
    agent_decision: str | None = None
    agent_blocker: str | None = None
    agent_teaching_note: str | None = None
    agent_resume_thread: str | None = None
    agent_confidence: str | None = None
    agent_evidence: list[object] | None = None
    # Wall-clock of the agent turn in milliseconds, from the host's acceptance
    # of the request to the loop's final event.
    agent_duration_ms: int | None = None
    agent_tool_events: list[dict[str, object]] = field(default_factory=list)
    agent_steps: list[dict[str, object]] = field(default_factory=list)
    final_agent_meta: dict[str, object] = field(default_factory=dict)
    reply_finalized: bool = False
    agent_token_usage: dict[str, object] | None = None
    latest_token_usage: dict[str, object] | None = None
    reasoning_chunks: list[str] = field(default_factory=list)
    reasoning_chars: int = 0
    reasoning_started_at: float | None = None
    reasoning_ended_at: float | None = None
    reasoning_text: str = ""
    reasoning_duration_ms: int | None = None
    reasoning_by_step: dict[int, list[str]] = field(default_factory=dict)
    reasoning_step_started_at: dict[int, float] = field(default_factory=dict)
    reasoning_step_ended_at: dict[int, float] = field(default_factory=dict)
    process_notes: list[dict[str, object]] = field(default_factory=list)
    memory_updates: list[dict[str, str]] = field(default_factory=list)
    provider_failure_detected: bool = False
    stream_user_message: Any | None = None
    stream_assistant_message_ids: set[str] = field(default_factory=set)
    preexisting_assistant_ids: set[str] = field(default_factory=set)
    stream_committed: bool = False
    stream_failed: bool = False
    stream_singleflight_published: bool = False
    aborted: bool = False


class TurnRuntime:
    """Shared orchestration runtime for sync and SSE coaching/turn handlers."""

    def __init__(self, runtime: TrainerRuntime, core: CoreRouteDeps) -> None:
        self.runtime = runtime
        self.core = core

    def resolve_coaching_service(
        self,
        payload: dict[str, Any],
        *,
        workspace_id: str,
        request: Any,
        prefer_session_provider: bool = False,
        ensure_ready: bool = True,
    ) -> ProviderService:
        """Resolve the ProviderService for this request consistently."""
        coaching_service: ProviderService | None
        if prefer_session_provider:
            coaching_service = self.runtime.provider_service
            override_config = provider_config_from_payload(payload)
            api_key_override = provider_api_key_from_payload(payload)
            if override_config is not None or api_key_override is not None:
                coaching_service = self.runtime.provider_service_for(
                    override_config,
                    api_key_override,
                )
            elif (
                workspace_service := self.runtime.workspace_provider_service(workspace_id)
            ) is not None:
                coaching_service = workspace_service
        else:
            coaching_service = build_coaching_service(self.runtime, payload)
        if coaching_service is not None:
            self.runtime.adopt_request_provider_evidence(request, coaching_service)
        if ensure_ready:
            ensure_coach_provider_ready(
                coaching_service,
                response_language=getattr(request, "response_language", None),
            )
        return cast(ProviderService, coaching_service)

    def claim_singleflight(
        self,
        request_key: tuple[str, str, str],
    ) -> tuple[
        Literal["owner", "wait", "cached"],
        dict[str, object] | None,
        asyncio.Future[dict[str, object]] | None,
    ]:
        """Claim or join a durable singleflight slot backed by SQLite."""
        return claim_session_request_singleflight(
            request_key,
            completed=self.core.domain.completed_session_requests,
            inflight=self.core.domain.inflight_session_requests,
            guard=self.core.domain.completed_session_requests_guard,
            durable_store=self.runtime.repository,
        )

    def publish_singleflight(
        self,
        request_key: tuple[str, str, str],
        payload_map: dict[str, object],
        *,
        workspace_id: str,
        session_id: str,
        request_id: str,
        message: str,
        record_event: bool = True,
        skip_publish: bool = False,
        attach_files: bool = False,
    ) -> dict[str, object]:
        """Publish a completed payload into singleflight + optionally record turn event."""
        result = (
            _attach_requested_workspace_files(payload_map, self.runtime, workspace_id)
            if attach_files
            else payload_map
        )
        if record_event:
            _record_coach_turn_event(
                self.runtime,
                workspace_id=workspace_id,
                session_id=session_id,
                request_id=request_id,
                message=message,
            )
        if not request_id or skip_publish:
            return result
        return publish_session_request_singleflight(
            request_key,
            result,
            completed=self.core.domain.completed_session_requests,
            inflight=self.core.domain.inflight_session_requests,
            guard=self.core.domain.completed_session_requests_guard,
            durable_store=self.runtime.repository,
        )

    def fail_singleflight(
        self,
        request_key: tuple[str, str, str],
        error: BaseException,
        *,
        default_message: str = "request failed",
    ) -> None:
        wrapped = (
            error
            if isinstance(error, Exception)
            else RuntimeError(str(error) or default_message)
        )
        fail_session_request_singleflight(
            request_key,
            wrapped,
            inflight=self.core.domain.inflight_session_requests,
            guard=self.core.domain.completed_session_requests_guard,
        )

    def record_turn_cost(
        self,
        *,
        workspace_id: str,
        session_id: str | None,
        outcome: dict[str, Any] | None = None,
        token_usage: dict[str, object] | None = None,
        stop_reason: str | None = None,
        prompt_text: str = "",
        reply_text: str = "",
        tool_call_count: int = 0,
        model: str | None = None,
    ) -> None:
        """Record one estimated cost entry for either sync or streaming turns."""
        resolved_outcome: dict[str, Any]
        if isinstance(outcome, dict) and isinstance(outcome.get("token_usage"), dict):
            resolved_outcome = outcome
        else:
            usage = dict(token_usage) if isinstance(token_usage, dict) else None
            if usage is None:
                if not str(reply_text or "").strip():
                    return
                usage = {
                    "estimate": "chars/4",
                    "prompt_tokens_estimate": estimate_tokens(
                        [{"role": "user", "content": str(prompt_text or "")}]
                    ),
                    "reply_tokens_estimate": estimate_tokens(
                        [{"role": "assistant", "content": str(reply_text or "")}]
                    ),
                    "tool_call_count": int(tool_call_count or 0),
                }
            resolved_outcome = {
                "token_usage": usage,
                "stop_reason": stop_reason or "completed",
            }
        self.runtime.record_agentic_cost_entry(
            workspace_id=workspace_id,
            session_id=str(session_id or "") or None,
            outcome=resolved_outcome,
            model=model,
        )

    @staticmethod
    async def emit_abort_fail_closed(
        core: CoreRouteDeps,
        st: StreamExecutionState,
        *,
        stream_id: str,
        request_id: str,
        publish_fn: StreamPublishFn,
        error_detail: object | None = None,
    ) -> AsyncIterator[str]:
        """Emit failed -> acked and publish failure complete so request_id cannot remint."""
        st.stream_failed = True
        st.aborted = True
        failure_payload: dict[str, object] = attach_operation_reliability(
            {},
            phase="acked",
            outcome="failure",
            request_id=request_id or None,
        )
        if request_id and not st.stream_singleflight_published:
            failure_payload = publish_fn(failure_payload)
            st.stream_singleflight_published = True
        yield stream_status_event("failed", stream_id)
        if error_detail is not None:
            yield (
                "event: error\n"
                f"data: {json.dumps({'error': error_detail, 'stream_id': stream_id, 'terminal': True})}\n\n"
            )
        yield stream_status_event("acked", stream_id)
        yield sse_complete_frame(
            core.domain,
            tokens=st.token_count,
            response_data=failure_payload,
            stream_id=stream_id,
            outcome="failure",
            request_id=request_id or None,
            provider_failure_detected=True,
            repository=getattr(getattr(core.domain, "runtime", None), "repository", None),
            workspace_id=str(failure_payload.get("workspace_id") or ""),
            session_id=str(failure_payload.get("session_id") or ""),
        )

    @staticmethod
    async def emit_abort_for_cancellation(
        core: CoreRouteDeps,
        st: StreamExecutionState,
        *,
        stream_id: str,
        request_id: str,
        publish_fn: StreamPublishFn,
        cancel_event: asyncio.Event | None = None,
    ) -> AsyncIterator[str]:
        """Explicit /stream/cancel stays fail-closed; a client disconnect only interrupts."""
        st.aborted = True
        if core.domain.stream_cancellation_requested(stream_id, cancel_event):
            async for closed_frame in TurnRuntime.emit_abort_fail_closed(
                core,
                st,
                stream_id=stream_id,
                request_id=request_id,
                publish_fn=publish_fn,
            ):
                yield closed_frame
            return
        yield stream_status_event("cancelled", stream_id)

    async def build_singleflight_waiter_stream(
        self,
        *,
        kind: Literal["wait", "cached"],
        cached_response: dict[str, object] | None,
        shared_future: asyncio.Future[dict[str, object]] | None,
        stream_id: str,
        request_id: str,
        workspace_id: str,
        session_id: str | None,
        message: str,
        request_key: tuple[str, str, str],
        coaching_service: ProviderService | None,
    ) -> AsyncIterator[str]:
        try:
            shared_payload: dict[str, object]
            if kind == "wait":
                assert shared_future is not None
                shared_payload = cast("dict[str, object]", await asyncio.shield(shared_future))
            else:
                assert cached_response is not None
                shared_payload = cached_response
            stamped = overlay_completed_session_or_turn_response(
                self.runtime,
                self.core,
                workspace_id=workspace_id,
                session_id=session_id,
                message=message,
                request_key=request_key,
                cached_response=shared_payload,
            )
            yield sse_complete_frame(
                self.core.domain, tokens=0, response_data=stamped,
                stream_id=stream_id, request_id=request_id,
                repository=self.runtime.repository, workspace_id=workspace_id, session_id=session_id or "",
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("Suppressed exception in turn_runtime: %s", exc)
            failure_payload = attach_operation_reliability(
                {},
                phase="acked",
                outcome="failure",
                request_id=request_id or None,
            )
            stamped = overlay_completed_session_or_turn_response(
                self.runtime,
                self.core,
                workspace_id=workspace_id,
                session_id=session_id,
                message=message,
                request_key=request_key,
                cached_response=failure_payload,
            )
            yield stream_status_event("failed", stream_id)
            yield stream_status_event("acked", stream_id)
            redacted = redact_provider_error(
                exc,
                api_key=getattr(coaching_service, "_api_key", None),
            )
            yield (
                "event: error\n"
                f"data: {json.dumps({'error': redacted, 'stream_id': stream_id, 'terminal': True})}\n\n"
            )
            yield sse_complete_frame(
                self.core.domain, tokens=0, response_data=stamped,
                stream_id=stream_id, outcome="failure", request_id=request_id,
                provider_failure_detected=True,
                repository=self.runtime.repository, workspace_id=workspace_id, session_id=session_id or "",
            )

    async def commit_and_emit_complete_frame(
        self,
        st: StreamExecutionState,
        *,
        state: SessionState,
        workspace_id: str,
        response_data: dict[str, object],
        coaching_service: ProviderService | None,
        stream_id: str,
        request_id: str,
        stream_cancelled: StreamCancelChecker,
        publish_fn: StreamPublishFn,
        post_save_hook: Callable[[dict[str, object]], Awaitable[None]] | None = None,
        user_message: str = "",
        cancel_event: asyncio.Event | None = None,
    ) -> AsyncIterator[str]:
        st.stream_assistant_message_ids.update(
            message.id
            for message in state.snapshot.messages
            if message.role == "assistant" and message.id not in st.preexisting_assistant_ids
        )
        reply_record = response_data.get("reply")
        visible_content = (
            str(reply_record.get("content") or "").strip()
            if isinstance(reply_record, dict)
            else ""
        )
        visible_delta = completion_stream_delta(
            st.streamed_reply_content,
            visible_content,
        )
        if visible_delta:
            if st.visible_first_at is None:
                st.visible_first_at = time.perf_counter()
            st.token_count += 1
            yield f"data: {json.dumps({'chunk': visible_delta})}\n\n"

        timings_payload = _build_stream_timings(
            stream_started_at=st.stream_started_at,
            model_requested_at=st.model_requested_at,
            provider_first_event_at=st.provider_first_event_at,
            visible_first_at=st.visible_first_at,
            finished_at=time.perf_counter(),
        )
        st.final_agent_meta["timings"] = timings_payload
        response_data["timings"] = timings_payload
        if st.final_agent_meta:
            response_data["agent"] = st.final_agent_meta

        if await stream_cancelled():
            if not self.core.domain.stream_cancellation_requested(stream_id, cancel_event):
                yield stream_status_event("cancelled", stream_id)
                return
            st.stream_failed = True
            response_data = attach_operation_reliability(
                response_data,
                phase="acked",
                outcome="failure",
                request_id=request_id or None,
            )
            response_data = publish_fn(response_data)
            st.stream_singleflight_published = True
            yield stream_status_event("failed", stream_id)
            yield stream_status_event("acked", stream_id)
            yield sse_complete_frame(
                self.core.domain, tokens=st.token_count, response_data=response_data,
                stream_id=stream_id, outcome="failure", request_id=request_id or None,
                provider_failure_detected=True,
                repository=self.runtime.repository, workspace_id=workspace_id, session_id=state.session_id,
            )
            return

        executed_tool_calls = any(
            str(ev.get("type") or "") == "tool_call"
            for ev in st.agent_tool_events
            if isinstance(ev, dict)
        )
        if (
            coaching_service is not None
            and not st.provider_failure_detected
            and (st.final_agent_meta or {}).get("fell_back") is not True
            and st.token_count > 0
        ):
            self.runtime.mark_provider_live_turn_succeeded(
                coaching_service,
                tools_verified=executed_tool_calls,
            )
        if not st.provider_failure_detected:
            cfg = getattr(coaching_service, "_config", None) if coaching_service else None
            self.record_turn_cost(
                workspace_id=workspace_id,
                session_id=state.session_id,
                token_usage=st.agent_token_usage,
                stop_reason=str((st.final_agent_meta or {}).get("stop_reason") or "completed"),
                prompt_text=user_message,
                reply_text=visible_content or st.full_content,
                tool_call_count=len(
                    [
                        ev
                        for ev in st.agent_tool_events
                        if str(ev.get("type") or "") == "tool_call"
                    ]
                ),
                model=getattr(cfg, "model", None) if cfg is not None else None,
            )
        await asyncio.to_thread(self.runtime.save_session_state, state.session_id)
        _record_coach_turn_event(
            self.runtime,
            workspace_id=workspace_id,
            session_id=state.session_id,
            request_id=request_id,
            message=user_message,
        )
        st.stream_committed = True
        if post_save_hook is not None:
            await post_save_hook(response_data)
        response_data = await asyncio.to_thread(
            _attach_requested_workspace_files,
            response_data,
            self.runtime,
            workspace_id,
        )
        response_data = publish_fn(response_data)
        st.stream_singleflight_published = True
        yield sse_complete_frame(self.core.domain, tokens=st.token_count, response_data=response_data, stream_id=stream_id, provider_failure_detected=st.provider_failure_detected, repository=self.runtime.repository, workspace_id=workspace_id, session_id=state.session_id)
