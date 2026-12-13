"""Trainer coach agent loop.

A Pi-style until-done ReAct loop on top of
:class:`~app.llm.provider_service.ProviderService`. Given a list of canonical
OpenAI-format messages, a :class:`~app.llm.tools.ToolRegistry`, and a
:class:`~app.llm.tools.ToolContext`, it drives a tool-use conversation:

1. Call the model with the current message history and tool schema.
2. If the response declares ``tool_calls``: execute each via the registry,
   append the assistant's tool call message and a ``role=tool`` result for
   every call, prune older tool bodies, and loop.
3. If the response is plain text (no tool calls): yield it as the final
   assistant turn and stop. This is the operational bound, matching
   earendil-works/pi ``while (hasMoreToolCalls)``.
4. Stop early if the model calls the ``coach_finalize`` sentinel tool,
   abort/cancel fires, or an identical-tool / same-result circuit-breaker
   trips. A high safety ceiling exists only as a last-resort runaway guard.

The streaming variant ``run_stream`` yields a sequence of typed events:

* ``{"type": "text", "delta": str}`` for assistant text deltas.
* ``{"type": "tool_call", "id": str, "name": str, "arguments": str}`` once a
  tool call is decided.
* ``{"type": "tool_result", "id": str, "name": str, "ok": bool, "result": Any}``
  when a tool finishes.
* ``{"type": "step", "index": int, "stop_reason": str | None}`` between steps
  for UI progress.
* ``{"type": "final", "content": str, "summary": str | None, "next_step": str | None}``
  on a clean stop.
* ``{"type": "error", "detail": str, "category": str}`` on terminal failure.

Tool-capable turns preserve the provider's visible text deltas when the
provider marks them as safe. Tool-call argument deltas are still owned by the
provider binding and are never exposed as learner text. A final frame only
fills in text that was not already forwarded, so consumers can render a true
incremental stream without duplicating the completion envelope.
"""

from __future__ import annotations

import asyncio
import logging
import math
import time
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, cast

from .agent_loop_copy import (
    _BLOCKER_PREFIX_BY_LOCALE as _BLOCKER_PREFIX_BY_LOCALE,
)
from .agent_loop_copy import (
    _normalize_loop_locale as _normalize_loop_locale,
)
from .agent_loop_helpers import (
    _UNFULFILLED_TOOL_PROMISE_RE as _UNFULFILLED_TOOL_PROMISE_RE,
)
from .agent_loop_helpers import (
    DEFAULT_MAX_TURN_HISTORY_CHARS,
)
from .agent_loop_helpers import (
    _assistant_message as _assistant_message,
)
from .agent_loop_helpers import (
    _clean_process_narration as _clean_process_narration,
)
from .agent_loop_helpers import (
    _ensure_string_args as _ensure_string_args,
)
from .agent_loop_helpers import (
    _identity as _identity,
)
from .agent_loop_helpers import (
    _looks_like_unfulfilled_tool_promise as _looks_like_unfulfilled_tool_promise,
)
from .agent_loop_helpers import (
    _merge_coach_finalize_payload as _merge_coach_finalize_payload,
)
from .agent_loop_helpers import (
    _normalize_coach_finalize_payload as _normalize_coach_finalize_payload,
)
from .agent_loop_helpers import (
    _shrink_older_tool_history as _shrink_older_tool_history,
)
from .agent_loop_helpers import (
    _tool_calls_signature as _tool_calls_signature,
)
from .agent_loop_helpers import (
    _tool_message as _tool_message,
)
from .agent_loop_helpers import (
    _tool_results_signature as _tool_results_signature,
)
from .agent_loop_helpers import (
    _visible_after_interjections as _visible_after_interjections,
)
from .agent_loop_helpers import (
    _visible_coach_finalize_reply as _visible_coach_finalize_reply,
)
from .agent_loop_helpers import (
    _visible_text_from_steps as _visible_text_from_steps,
)
from .agent_loop_helpers import (
    merge_tool_arguments as merge_tool_arguments,
)
from .agent_loop_recovery import (
    _build_completion_continuity,
    _build_empty_response_recovery,
    _build_no_progress_recovery,
    _build_runtime_failure_recovery,
    _build_step_limit_recovery,
)
from .agent_loop_replies import (
    TRUNCATION_CONTINUATION_PROMPT,
    ReopenedAnswer,
    dedup_continuation_overlap,
    joined_reply,
    stitch_continuation,
    suffix_text_events,
    unstreamed_suffix,
)
from .agent_loop_stream import (
    FIRST_OUTPUT_RESTART_HINT as FIRST_OUTPUT_RESTART_HINT,
)
from .agent_loop_stream import (
    FirstOutputBudgetExceeded as FirstOutputBudgetExceeded,
)
from .agent_loop_stream import (
    ProviderHookCall as ProviderHookCall,
)
from .agent_loop_stream import (
    ProviderHookStream as ProviderHookStream,
)
from .agent_loop_stream import (
    ProviderStreamStalledError as ProviderStreamStalledError,
)
from .agent_loop_stream import (
    _await_with_stream_cancellation as _await_with_stream_cancellation,
)
from .agent_loop_stream import (
    _iterate_with_stream_cancellation as _iterate_with_stream_cancellation,
)
from .agent_loop_stream import (
    _messages_with_restart_hint as _messages_with_restart_hint,
)
from .agent_loop_stream import (
    _stream_cancel_event as _stream_cancel_event,
)
from .agent_loop_tool_batch import stream_tool_batch as _run_stream_tool_batch
from .harness import (
    DEFAULT_TOOL_OUTPUT_LIMIT,
    OVERFLOW_KEEP_RECENT_TOKENS,
    append_steering_messages,
    compact_history,
    drain_steering_messages,
    is_prompt_too_long_error,
    is_truncated_stop,
    mark_steerable,
    mark_steering_unread,
    prepare_next_turn,
    prune_older_tool_results,
    schedule_memory_extraction_hook,
)
from .harness import (
    MAX_KEPT_TOOL_RESULT_CHARS as HARNESS_KEPT_TOOL_CHARS,
)
from .harness import (
    PRUNED_TOOL_RESULT_MARK as HARNESS_PRUNED_MARK,
)
from .harness import (
    RECENT_TOOL_KEEP as HARNESS_RECENT_TOOL_KEEP,
)
from .learner_code_guard import is_closed_book_turn
from .provider_service import redact_provider_error
from .tools import ToolContext, ToolRegistry

logger = logging.getLogger("trainer.llm.agent_loop")

@dataclass
class AgentStep:
    """One iteration of the loop, kept for tracing/debug."""

    index: int
    assistant_content: str = ""
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    tool_results: list[dict[str, Any]] = field(default_factory=list)
    stop_reason: str | None = None
    usage: dict[str, Any] | None = None


@dataclass
class AgentRunResult:
    """Final outcome of a non-streaming run."""

    final_content: str
    steps: list[AgentStep] = field(default_factory=list)
    summary: str | None = None
    next_step: str | None = None
    stop_reason: str = "completed"
    error: str | None = None
    decision: str | None = None
    blocker: str | None = None
    teaching_note: str | None = None
    resume_thread: str | None = None
    confidence: str | None = None
    evidence: list[str] | None = None
    usage: dict[str, Any] | None = None
    latest_step_usage: dict[str, Any] | None = None
    reasoning_text: str | None = None
    reasoning_duration_ms: int | None = None


class AgentLoopError(RuntimeError):
    """Raised when the agent loop cannot make any progress."""


@dataclass
class AgentProvider:
    protocol: str
    call: ProviderHookCall
    call_stream: ProviderHookStream | None = None
    # The loop awaits provider calls in child tasks. Keep safe transport facts
    # on this per-turn provider, because ContextVar writes do not return to the
    # caller across that task boundary.
    last_failure: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Core driver
# ---------------------------------------------------------------------------

# Last-resort runaway guard. Pi core has no default cap; pi-agents uses
# maxTurns=250; loop-guard defaults to unbounded. Kept as a module-level
# constant so callers can read it even when tests replace CoachAgentLoop.
SAFETY_MAX_STEPS = 250


class CoachAgentLoop:
    """Drives multi-step tool-use coaching turns.

    Inner-loop contract (Pi agent-loop.ts): keep calling the model while the
    latest assistant message still contains tool calls. Context window +
    within-turn prune + abort + circuit-breakers are the real bounds. Lane
    budgets of 8/16/20 steps are the wrong bound and are not used.

    Heavy lifting (formatting tool schemas per protocol, parsing tool calls
    from native responses) lives in :mod:`app.llm.provider_service`.
    """

    SAFETY_MAX_STEPS = SAFETY_MAX_STEPS
    DEFAULT_MAX_STEPS = 24
    LIBRARY_MAX_STEPS = 32
    PLAN_MAX_STEPS = 24
    MAX_TOOL_RESULT_CHARS = DEFAULT_TOOL_OUTPUT_LIMIT
    MAX_KEPT_TOOL_RESULT_CHARS = HARNESS_KEPT_TOOL_CHARS
    RECENT_TOOL_KEEP = HARNESS_RECENT_TOOL_KEEP
    MAX_TURN_HISTORY_CHARS = DEFAULT_MAX_TURN_HISTORY_CHARS
    PRUNED_TOOL_RESULT_MARK = HARNESS_PRUNED_MARK
    MAX_IDENTICAL_TOOL_STREAK = 2
    # Post-tool answer steps routinely emit long derivations and explanations
    # (30-120s even on non-reasoning models); a 24s wall-clock truncated real
    # replies mid-sentence. Active streaming steps also suspend the short step
    # wall-clock up to MAX_ACTIVE_STREAM_SECONDS while idle_timeout catches stalls.
    DEFAULT_STEP_TIMEOUT_SECONDS = 120.0
    DEFAULT_FIRST_STEP_TIMEOUT_SECONDS = 120.0
    MIN_STEP_TIMEOUT_SECONDS = 1.0
    MAX_ACTIVE_STREAM_SECONDS = 900.0
    MAX_TRUNCATION_CONTINUATIONS = 3
    CONTINUATION_SEAM_BUFFER_CHARS = 48
    # A stream silent this long between two events is dead. Generous, because a reasoning-first
    # model may legitimately send nothing while it thinks; it only shortens how long a truly dead
    # first step takes to be noticed (the step's own budget is 90 s).
    DEFAULT_STREAM_IDLE_TIMEOUT_SECONDS = 60.0
    # Until the learner has seen the first visible text of a turn, every step must produce something
    # (text or a tool call) within this time. A reasoning model that is still deliberating gets one
    # fresh attempt per turn with an explicit instruction to stop deliberating. 0 disables the
    # restart. The second attempt is not unbounded: on a reasoning-first gateway steps carry no wall
    # clock at all, so the restarted step is capped here.
    DEFAULT_FIRST_OUTPUT_RESTART_SECONDS = 20.0
    SECOND_ATTEMPT_MAX_SECONDS = 120.0
    MIN_AUX_TIMEOUT_SECONDS = 5.0
    # Reasoning-first gateways can spend several minutes on a single step
    # before the first visible token, so the clamp must sit above the
    # generous kimi-like tier rather than below it.
    MAX_STEP_TIMEOUT_SECONDS = 300.0

    def __init__(
        self,
        *,
        provider: AgentProvider,
        registry: ToolRegistry,
        context: ToolContext,
        max_steps: int | None = None,
        step_timeout: float | None = None,
        first_step_timeout: float | None = None,
        stream_idle_timeout: float | None = None,
        first_output_restart_seconds: float | None = None,
    ) -> None:
        self.provider = provider
        self.stream_idle_timeout = self._bounded_aux_timeout(
            self.DEFAULT_STREAM_IDLE_TIMEOUT_SECONDS
            if stream_idle_timeout is None
            else stream_idle_timeout
        )
        self.first_output_restart_seconds = self._bounded_aux_timeout(
            self.DEFAULT_FIRST_OUTPUT_RESTART_SECONDS
            if first_output_restart_seconds is None
            else first_output_restart_seconds
        )
        self.registry = registry
        self.context = context
        resolved_max_steps = self.DEFAULT_MAX_STEPS if max_steps is None else max_steps
        self.max_steps = max(1, int(resolved_max_steps))
        has_explicit_step_timeout = step_timeout is not None
        self._has_explicit_step_timeout = has_explicit_step_timeout
        self.step_timeout = self._bounded_step_timeout(
            self.DEFAULT_STEP_TIMEOUT_SECONDS if step_timeout is None else step_timeout
        )
        resolved_first_step_timeout = first_step_timeout
        if resolved_first_step_timeout is None:
            resolved_first_step_timeout = (
                self.step_timeout
                if has_explicit_step_timeout
                else self.DEFAULT_FIRST_STEP_TIMEOUT_SECONDS
            )
        self.first_step_timeout = self._bounded_step_timeout(resolved_first_step_timeout)
        self._formal_plan_commit_retries = 0
        self._last_provider_input_tokens: int | None = None
        self._accumulated_usage: dict[str, Any] = {}
        self._latest_step_usage: dict[str, Any] = {}

    # ---- unified execution state machine (streaming & non-streaming) -------

    async def run(self, messages: list[dict[str, Any]]) -> AgentRunResult:
        """Consume the unified turn event state machine into an AgentRunResult."""
        try:
            return await self._run_impl(messages)
        finally:
            mark_steerable(self.context, False)

    async def _run_impl(self, messages: list[dict[str, Any]]) -> AgentRunResult:
        steps: list[AgentStep] = []
        final_event: dict[str, Any] = {}
        async for event in self._execute_turn_events(
            messages,
            require_native_stream=False,
            recorded_steps=steps,
        ):
            if event.get("type") == "final":
                final_event = event
        raw_reasoning_text = final_event.get("reasoning_text")
        raw_reasoning_ms = final_event.get("reasoning_duration_ms")
        return AgentRunResult(
            final_content=str(final_event.get("content") or ""),
            steps=steps,
            summary=final_event.get("summary"),
            next_step=final_event.get("next_step"),
            stop_reason=str(final_event.get("stop_reason") or "completed"),
            error=final_event.get("error"),
            decision=final_event.get("decision"),
            blocker=final_event.get("blocker"),
            teaching_note=final_event.get("teaching_note"),
            resume_thread=final_event.get("resume_thread"),
            confidence=final_event.get("confidence"),
            evidence=final_event.get("evidence"),
            usage=dict(self._accumulated_usage) if self._accumulated_usage else None,
            latest_step_usage=dict(self._latest_step_usage) if self._latest_step_usage else None,
            reasoning_text=str(raw_reasoning_text).strip() if isinstance(raw_reasoning_text, str) and raw_reasoning_text.strip() else None,
            reasoning_duration_ms=int(raw_reasoning_ms) if isinstance(raw_reasoning_ms, int) and raw_reasoning_ms >= 0 else None,
        )

    async def run_stream(self, messages: list[dict[str, Any]]) -> AsyncIterator[dict[str, Any]]:
        try:
            async for event in self._run_stream_impl(messages):
                yield event
        finally:
            mark_steerable(self.context, False)

    async def _run_stream_impl(
        self, messages: list[dict[str, Any]]
    ) -> AsyncIterator[dict[str, Any]]:
        async for event in self._execute_turn_events(
            messages,
            require_native_stream=True,
        ):
            yield event

    async def _single_call_stream(
        self,
        step_messages: list[dict[str, Any]],
        tools_schema: list[dict[str, Any]],
        timeout: float,
    ) -> AsyncIterator[dict[str, Any]]:
        """Adapt non-streaming provider.call into the canonical step event contract."""
        wait_timeout = None if timeout == math.inf else timeout
        response = await asyncio.wait_for(
            self.provider.call(step_messages, tools_schema),
            timeout=wait_timeout,
        )
        yield {
            "type": "final",
            "content": str(response.get("content") or ""),
            "tool_calls": list(response.get("tool_calls") or []),
            "usage": response.get("usage"),
            "stop_reason": response.get("stop_reason") or response.get("finish_reason"),
            "provider_reasoning": response.get("provider_reasoning"),
            "reasoning_text": response.get("reasoning_text"),
            "reasoning_duration_ms": response.get("reasoning_duration_ms"),
        }

    async def _execute_turn_events(
        self,
        messages: list[dict[str, Any]],
        *,
        require_native_stream: bool,
        recorded_steps: list[AgentStep] | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        """Single Pi/Codex-style agent execution state machine.

        Both ``run()`` and ``run_stream()`` consume this exact event stream,
        guaranteeing identical behavior for steering, cancellation, compaction,
        overflow retry, tool batching, circuit-breakers, and cost accounting.
        """
        history: list[dict[str, Any]] = list(messages)
        cancel_event = _stream_cancel_event(self.context)
        last_tool_calls_signature: tuple[tuple[str, str], ...] | None = None
        last_tool_results_signature: tuple[tuple[str, str], ...] | None = None
        identical_call_streak = 0
        overflow_retries = 0
        promised_tool_nudge_used = False
        previous_step: AgentStep | None = None
        steps = recorded_steps if recorded_steps is not None else []
        index = 0
        restart_step: int | None = None
        restart_hint_budget = 0.0
        turn_showed_text = False
        turn_observed_reasoning = False
        reopened: ReopenedAnswer | None = None
        steered_prefix = ""
        continuation_prefix = ""
        continuation_step_active = False
        truncation_continuations = 0
        stall_continuations = 0
        turn_reasoning_chunks: list[str] = []
        turn_reasoning_chars = 0
        turn_reasoning_started_at: float | None = None
        turn_reasoning_ended_at: float | None = None
        turn_reasoning_duration_ms_accum = 0
        max_turn_reasoning_chars = 96_000
        max_step_reasoning_chars = 32_000
        step_reasoning_chars = 0

        def _append_turn_reasoning(piece: str, *, separate: bool = False) -> str:
            nonlocal turn_reasoning_chars, step_reasoning_chars
            if (
                not piece
                or turn_reasoning_chars >= max_turn_reasoning_chars
                or step_reasoning_chars >= max_step_reasoning_chars
            ):
                return ""
            prefix = ""
            if separate and turn_reasoning_chunks:
                tail = turn_reasoning_chunks[-1]
                if not (tail.endswith("\n\n") or piece.startswith("\n\n")):
                    prefix = "\n" if (tail.endswith("\n") or piece.startswith("\n")) else "\n\n"
            available = min(
                max_turn_reasoning_chars - turn_reasoning_chars,
                max_step_reasoning_chars - step_reasoning_chars,
            )
            clipped = f"{prefix}{piece}"[:available]
            if clipped:
                turn_reasoning_chunks.append(clipped)
                turn_reasoning_chars += len(clipped)
                step_reasoning_chars += len(clipped)
            return clipped

        def _with_turn_telemetry(final_payload: dict[str, Any]) -> dict[str, Any]:
            enriched = dict(final_payload)
            if self._accumulated_usage and "usage" not in enriched:
                enriched["usage"] = dict(self._accumulated_usage)
            if self._latest_step_usage and "latest_step_usage" not in enriched:
                enriched["latest_step_usage"] = dict(self._latest_step_usage)
            combined_reasoning = "".join(turn_reasoning_chunks).strip()
            if combined_reasoning:
                enriched["reasoning_text"] = combined_reasoning[:max_turn_reasoning_chars]
                wall_ms = (
                    max(0, int((turn_reasoning_ended_at - turn_reasoning_started_at) * 1000))
                    if turn_reasoning_started_at is not None and turn_reasoning_ended_at is not None
                    else 0
                )
                enriched["reasoning_duration_ms"] = max(wall_ms, turn_reasoning_duration_ms_accum)
            return enriched

        def _has_output() -> bool:
            return provider_final_received or bool(streamed_text) or step_saw_reasoning_delta

        def _should_suspend_step_timeout() -> bool:
            return (
                turn_observed_reasoning
                or step_saw_reasoning_delta
                or bool(streamed_text)
                or bool(continuation_seam_buffer)
            )

        def _emit_visible_piece(piece: str, *, safe_flag: bool) -> dict[str, Any] | None:
            nonlocal assistant_text, streamed_text, streamed_text_safe
            if not piece:
                return None
            assistant_text += piece
            if stream_direct_text:
                streamed_text += piece
                return {"type": "text", "delta": piece}
            if safe_flag:
                streamed_text += piece
                streamed_text_safe = True
                return {"type": "text", "delta": piece, "safe_to_stream": True}
            return None

        def _flush_continuation_seam() -> dict[str, Any] | None:
            nonlocal continuation_seam_buffer, continuation_seam_flushed
            if continuation_seam_flushed:
                return None
            continuation_seam_flushed = True
            if not continuation_seam_buffer:
                return None
            deduped = dedup_continuation_overlap(continuation_prefix, continuation_seam_buffer)
            continuation_seam_buffer = ""
            return _emit_visible_piece(deduped, safe_flag=continuation_seam_safe)

        self._prepare_next_turn(history)
        while True:
            if index >= self.max_steps:
                if reopened is not None:
                    yield _with_turn_telemetry(self._reopened_answer_final(reopened))
                    self._schedule_memory_hook(history, reason="milestone")
                    return
                summary, next_step = _build_step_limit_recovery(
                    previous_step,
                    context=self.context,
                    response_language=self.context.response_language,
                )
                yield _with_turn_telemetry({
                    "type": "final",
                    "content": _visible_after_interjections(
                        steered_prefix, steps, summary, next_step
                    ),
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "max_steps",
                })
                self._schedule_memory_hook(history, reason="max_steps")
                return
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError
            tools_schema = self._tools_schema()
            mark_steerable(
                self.context,
                bool(tools_schema) and not is_closed_book_turn(self.context.extra),
            )
            stream_direct_text = not tools_schema
            assistant_text = ""
            streamed_text = ""
            streamed_text_safe = False
            continuation_seam_buffer = ""
            continuation_seam_flushed = not (continuation_step_active and bool(continuation_prefix))
            continuation_seam_safe = False
            tool_calls: list[dict[str, Any]] = []
            step_usage: dict[str, Any] | None = None
            stream_stop_reason: str | None = None
            stream_provider_reasoning: dict[str, Any] | None = None
            step_saw_reasoning_delta = False
            step_emitted_reasoning_activity = False
            step_reasoning_chars = 0
            provider_final_received = False
            step_timeout = self._step_timeout_for(index)
            if restart_step == index:
                step_timeout = min(step_timeout, self.SECOND_ATTEMPT_MAX_SECONDS)
            yield (
                {"type": "step", "index": index, "stop_reason": None, "continuation": True}
                if continuation_step_active
                else {"type": "step", "index": index, "stop_reason": None}
            )

            stream_fn = self.provider.call_stream if require_native_stream else None
            if require_native_stream and stream_fn is None:
                summary, next_step = _build_runtime_failure_recovery(
                    "streaming_unavailable",
                    context=self.context,
                    response_language=self.context.response_language,
                    previous_step=previous_step,
                )
                yield {
                    "type": "error",
                    "detail": "The configured provider does not expose native streaming.",
                    "category": "streaming_unavailable",
                    "recoverable": True,
                    "terminal": True,
                    "degraded": False,
                }
                yield {
                    "type": "final",
                    "content": "",
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "streaming_unavailable",
                    "recoverable": True,
                    "degraded": False,
                }
                return

            step_messages = (
                _messages_with_restart_hint(history, restart_hint_budget)
                if restart_step == index
                else history
            )
            first_output_budget = (
                self.first_output_restart_seconds
                if require_native_stream and restart_step is None and not turn_showed_text
                else None
            )
            active_stream = (
                stream_fn(step_messages, tools_schema)
                if stream_fn is not None
                else self._single_call_stream(step_messages, tools_schema, step_timeout)
            )
            effective_step_timeout = (
                None if (step_timeout == math.inf or stream_fn is None) else step_timeout
            )
            effective_idle_timeout = (
                self.stream_idle_timeout if require_native_stream else None
            )
            can_suspend_step_timeout = (
                require_native_stream
                and not self._has_explicit_step_timeout
                and restart_step != index
            )

            try:
                async for event in _iterate_with_stream_cancellation(
                    active_stream,
                    cancel_event,
                    step_timeout=effective_step_timeout,
                    idle_timeout=effective_idle_timeout,
                    first_output_budget=first_output_budget,
                    has_output=_has_output if first_output_budget is not None else None,
                    suspend_step_timeout=(
                        _should_suspend_step_timeout if can_suspend_step_timeout else None
                    ),
                    active_stream_ceiling=(
                        self.MAX_ACTIVE_STREAM_SECONDS if can_suspend_step_timeout else None
                    ),
                    wait_for_fn=asyncio.wait_for,
                ):
                    if provider_final_received:
                        continue
                    event_type = event.get("type")
                    if event_type == "delta":
                        delta = str(event.get("delta") or "")
                        if delta:
                            safe_flag = event.get("safe_to_stream") is True
                            if not continuation_seam_flushed:
                                continuation_seam_buffer += delta
                                continuation_seam_safe = continuation_seam_safe or safe_flag
                                if len(continuation_seam_buffer) >= self.CONTINUATION_SEAM_BUFFER_CHARS:
                                    if flushed_ev := _flush_continuation_seam():
                                        yield flushed_ev
                            else:
                                if emitted_ev := _emit_visible_piece(delta, safe_flag=safe_flag):
                                    yield emitted_ev
                    elif event_type == "provider_activity":
                        if event.get("phase") == "model_reasoning":
                            step_emitted_reasoning_activity = True
                            turn_observed_reasoning = True
                        yield (event if "step" in event else {**event, "step": index})
                    elif event_type == "reasoning_delta":
                        r_delta = str(event.get("delta") or "")
                        if r_delta:
                            turn_observed_reasoning = True
                            now_ts = time.perf_counter()
                            if turn_reasoning_started_at is None:
                                turn_reasoning_started_at = now_ts
                            turn_reasoning_ended_at = now_ts
                            if not step_emitted_reasoning_activity:
                                step_emitted_reasoning_activity = True
                                yield {
                                    "type": "provider_activity",
                                    "phase": "model_reasoning",
                                    "step": index,
                                }
                            emitted_delta = _append_turn_reasoning(
                                r_delta,
                                separate=(not step_saw_reasoning_delta and bool(turn_reasoning_chunks)),
                            )
                            step_saw_reasoning_delta = True
                            running_ms = max(
                                0,
                                int((turn_reasoning_ended_at - turn_reasoning_started_at) * 1000),
                            )
                            if emitted_delta:
                                yield {
                                    "type": "reasoning_delta",
                                    "delta": emitted_delta,
                                    "duration_ms": running_ms,
                                    "step": index,
                                }
                    elif event_type == "final":
                        if flushed_ev := _flush_continuation_seam():
                            yield flushed_ev
                        raw_final_content = str(event.get("content") or "")
                        if continuation_step_active and continuation_prefix and raw_final_content:
                            assistant_text = dedup_continuation_overlap(
                                continuation_prefix, raw_final_content
                            )
                        else:
                            assistant_text = raw_final_content or assistant_text
                        tool_calls = list(
                            cast("list[dict[str, Any]]", event.get("tool_calls") or [])
                        )
                        step_usage = self._record_step_usage(event.get("usage"))
                        raw_stop = event.get("stop_reason") or event.get("finish_reason")
                        stream_stop_reason = str(raw_stop) if raw_stop else None
                        raw_reasoning = event.get("provider_reasoning")
                        if isinstance(raw_reasoning, dict):
                            stream_provider_reasoning = {
                                str(k): v for k, v in raw_reasoning.items()
                            }
                        step_r_ms = event.get("reasoning_duration_ms")
                        if isinstance(step_r_ms, int) and not isinstance(step_r_ms, bool) and step_r_ms >= 0:
                            turn_reasoning_duration_ms_accum += step_r_ms
                        if not step_saw_reasoning_delta:
                            step_r_text = event.get("reasoning_text")
                            if isinstance(step_r_text, str) and step_r_text.strip():
                                now_ts = time.perf_counter()
                                if turn_reasoning_started_at is None:
                                    turn_reasoning_started_at = now_ts
                                turn_reasoning_ended_at = now_ts
                                emitted_delta = _append_turn_reasoning(
                                    step_r_text.strip(),
                                    separate=bool(turn_reasoning_chunks),
                                )
                                step_saw_reasoning_delta = True
                                if emitted_delta:
                                    if not step_emitted_reasoning_activity:
                                        step_emitted_reasoning_activity = True
                                        yield {
                                            "type": "provider_activity",
                                            "phase": "model_reasoning",
                                            "step": index,
                                        }
                                    wall_ms = max(
                                        0,
                                        int((turn_reasoning_ended_at - turn_reasoning_started_at) * 1000),
                                    )
                                    yield {
                                        "type": "reasoning_delta",
                                        "delta": emitted_delta,
                                        "duration_ms": max(wall_ms, turn_reasoning_duration_ms_accum),
                                        "step": index,
                                    }
                        provider_final_received = True
                    else:
                        yield event
            except FirstOutputBudgetExceeded as exc:
                restart_step = index
                restart_hint_budget = exc.budget_seconds
                turn_reasoning_chunks.clear()
                turn_reasoning_chars = 0
                step_reasoning_chars = 0
                turn_reasoning_started_at = None
                turn_reasoning_ended_at = None
                logger.info(
                    "agent_stream_first_output_restart",
                    extra={"step": index, "budget_seconds": exc.budget_seconds},
                )
                yield {
                    "type": "stream_restart",
                    "reason": "first_output_budget",
                    "after_seconds": exc.budget_seconds,
                }
                continue
            except asyncio.TimeoutError as exc:
                if flushed_ev := _flush_continuation_seam():
                    yield flushed_ev
                stalled = isinstance(exc, ProviderStreamStalledError)
                # If a live reply stalled mid-sentence after emitting visible text,
                # attempt one seamless continuation before giving up.
                if (
                    stalled
                    and assistant_text.strip()
                    and not self._has_explicit_step_timeout
                    and stall_continuations < 1
                    and truncation_continuations < self.MAX_TRUNCATION_CONTINUATIONS
                ):
                    for ev in (
                        suffix_text_events(
                            unstreamed_suffix(assistant_text, streamed_text),
                            direct=stream_direct_text,
                            safe=streamed_text_safe or bool(tools_schema),
                        )
                        if require_native_stream
                        else []
                    ):
                        yield ev
                    turn_showed_text = turn_showed_text or bool(streamed_text) or bool(assistant_text.strip())
                    continuation_prefix, _ = stitch_continuation(continuation_prefix, assistant_text)
                    partial_step = AgentStep(
                        index=index,
                        assistant_content=assistant_text,
                        tool_calls=[],
                        usage=step_usage,
                        stop_reason="stalled_continuation",
                    )
                    steps.append(partial_step)
                    history.append(
                        _assistant_message(
                            assistant_text,
                            [],
                            provider_reasoning=stream_provider_reasoning,
                        )
                    )
                    history.append(
                        {
                            "role": "user",
                            "_truncation_continuation": True,
                            "content": TRUNCATION_CONTINUATION_PROMPT,
                        }
                    )
                    stall_continuations += 1
                    truncation_continuations += 1
                    continuation_step_active = True
                    previous_step = partial_step
                    self._prepare_next_turn(history)
                    index += 1
                    continue
                if reopened is not None and not assistant_text.strip() and not continuation_prefix.strip():
                    yield _with_turn_telemetry(self._reopened_answer_final(reopened))
                    return
                accumulated_partial, _ = stitch_continuation(continuation_prefix, assistant_text)
                summary, next_step = _build_runtime_failure_recovery(
                    "timeout",
                    context=self.context,
                    response_language=self.context.response_language,
                    previous_step=previous_step,
                )
                visible = (
                    joined_reply(steered_prefix, accumulated_partial)
                    if accumulated_partial.strip()
                    else _visible_after_interjections(steered_prefix, steps, summary, next_step)
                )
                yield _with_turn_telemetry({
                    "type": "final",
                    "content": visible,
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "timeout",
                    "error": (
                        f"agent step {index} stalled: {exc}"
                        if stalled
                        else f"agent step {index} exceeded {step_timeout}s"
                    ),
                    "stalled": stalled,
                })
                return
            except Exception as exc:
                if flushed_ev := _flush_continuation_seam():
                    yield flushed_ev
                is_truncated_err = getattr(exc, "provider_error_category", None) == "truncated_or_empty"
                partial_from_exc = str(getattr(exc, "partial_content", "") or "")
                if (
                    is_truncated_err
                    and not assistant_text.strip()
                    and partial_from_exc.strip()
                ):
                    assistant_text = (
                        dedup_continuation_overlap(continuation_prefix, partial_from_exc)
                        if (continuation_step_active and continuation_prefix)
                        else partial_from_exc
                    )
                if is_truncated_err and assistant_text.strip():
                    for ev in (
                        suffix_text_events(
                            unstreamed_suffix(assistant_text, streamed_text),
                            direct=stream_direct_text,
                            safe=streamed_text_safe or bool(tools_schema),
                        )
                        if require_native_stream
                        else []
                    ):
                        yield ev
                    turn_showed_text = turn_showed_text or bool(streamed_text) or bool(assistant_text.strip())
                    continuation_prefix, _ = stitch_continuation(continuation_prefix, assistant_text)
                    partial_step = AgentStep(
                        index=index,
                        assistant_content=assistant_text,
                        tool_calls=[],
                        usage=step_usage,
                        stop_reason="length",
                    )
                    steps.append(partial_step)
                    history.append(
                        _assistant_message(
                            assistant_text,
                            [],
                            provider_reasoning=stream_provider_reasoning,
                        )
                    )
                    if truncation_continuations < self.MAX_TRUNCATION_CONTINUATIONS:
                        history.append(
                            {
                                "role": "user",
                                "_truncation_continuation": True,
                                "content": TRUNCATION_CONTINUATION_PROMPT,
                            }
                        )
                        truncation_continuations += 1
                        continuation_step_active = True
                        previous_step = partial_step
                        self._prepare_next_turn(history)
                        index += 1
                        continue
                    reply = joined_reply(steered_prefix, continuation_prefix)
                    summary, next_step = _build_completion_continuity(
                        reply,
                        context=self.context,
                        response_language=self.context.response_language,
                        previous_step=partial_step,
                    )
                    yield _with_turn_telemetry({
                        "type": "final",
                        "content": reply,
                        "summary": summary,
                        "next_step": next_step,
                        "stop_reason": "completed",
                        "truncated": True,
                    })
                    return
                if is_prompt_too_long_error(exc) and overflow_retries < 2:
                    overflow_retries += 1
                    keep_budget = (
                        OVERFLOW_KEEP_RECENT_TOKENS
                        if overflow_retries == 1
                        else max(1_024, OVERFLOW_KEEP_RECENT_TOKENS // 4)
                    )
                    compact_record = compact_history(
                        history,
                        extra=self._extra(),
                        keep_recent_tokens=keep_budget,
                        reason="overflow",
                        force=True,
                        last_provider_input_tokens=self._last_provider_input_tokens,
                    )
                    prune_older_tool_results(
                        history,
                        recent_keep=1 if overflow_retries > 1 else 3,
                        history_char_budget=40_000 if overflow_retries == 1 else 16_000,
                    )
                    self._last_provider_input_tokens = (
                        compact_record.tokens_after if compact_record is not None else None
                    )
                    continue
                logger.exception(
                    "agent_stream_failed" if require_native_stream else "agent_step_failed",
                    extra={"step": index},
                )
                accumulated_partial = ""
                is_truncated = False
                if continuation_prefix.strip():
                    accumulated_partial, _ = stitch_continuation(continuation_prefix, assistant_text)
                    is_truncated = True
                if reopened is not None and not assistant_text.strip() and not accumulated_partial:
                    yield _with_turn_telemetry(self._reopened_answer_final(reopened))
                    return
                redacted = redact_provider_error(exc)
                partial_reply = (
                    joined_reply(steered_prefix, accumulated_partial)
                    if accumulated_partial
                    else ""
                )
                if require_native_stream:
                    error_event: dict[str, Any] = {
                        "type": "error",
                        "detail": redacted,
                        "category": "provider_error",
                    }
                    if partial_reply:
                        error_event["partial_content"] = partial_reply
                    yield error_event
                summary, next_step = _build_runtime_failure_recovery(
                    "provider_error",
                    context=self.context,
                    response_language=self.context.response_language,
                    previous_step=previous_step,
                )
                visible = partial_reply or (
                    joined_reply(steered_prefix, assistant_text)
                    if require_native_stream
                    else (
                        joined_reply(steered_prefix, assistant_text)
                        if assistant_text
                        else _visible_after_interjections(steered_prefix, steps, summary, next_step)
                    )
                )
                final_payload: dict[str, Any] = {
                    "type": "final",
                    "content": visible,
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "provider_error",
                    "error": redacted,
                }
                if is_truncated:
                    final_payload["truncated"] = True
                yield _with_turn_telemetry(final_payload)
                return

            if flushed_ev := _flush_continuation_seam():
                yield flushed_ev
            turn_showed_text = turn_showed_text or bool(streamed_text)
            step = AgentStep(
                index=index,
                assistant_content=assistant_text,
                tool_calls=tool_calls,
                usage=step_usage,
            )
            steps.append(step)
            history.append(
                _assistant_message(
                    assistant_text,
                    tool_calls,
                    provider_reasoning=stream_provider_reasoning,
                )
            )

            if assistant_text.strip() or tool_calls:
                reopened = None

            if not tool_calls:
                suffix_events = (
                    suffix_text_events(
                        unstreamed_suffix(assistant_text, streamed_text),
                        direct=stream_direct_text,
                        safe=streamed_text_safe,
                    )
                    if require_native_stream
                    else []
                )
                if (
                    assistant_text.strip()
                    and is_truncated_stop(stream_stop_reason)
                    and truncation_continuations < self.MAX_TRUNCATION_CONTINUATIONS
                ):
                    for event in suffix_events:
                        yield event
                    continuation_prefix, _ = stitch_continuation(continuation_prefix, assistant_text)
                    history.append(
                        {
                            "role": "user",
                            "_truncation_continuation": True,
                            "content": TRUNCATION_CONTINUATION_PROMPT,
                        }
                    )
                    truncation_continuations += 1
                    continuation_step_active = True
                    step.stop_reason = "length"
                    previous_step = step
                    self._prepare_next_turn(history)
                    index += 1
                    continue
                stitched_step_reply, _ = stitch_continuation(continuation_prefix, assistant_text)
                steered = drain_steering_messages(self.context)
                if steered:
                    for event in suffix_events:
                        yield event
                    append_steering_messages(history, steered)
                    steered_prefix = joined_reply(steered_prefix, stitched_step_reply)
                    continuation_prefix = ""
                    continuation_step_active = False
                    step.stop_reason = "steered"
                    reopened = ReopenedAnswer(
                        text=steered_prefix,
                        interjections=steered,
                        previous_step=previous_step,
                    )
                    index += 1
                    continue
                if assistant_text.strip() and self._continue_required_plan_save(history, steps):
                    step.stop_reason = "formal_plan_save_pending"
                    continuation_prefix = ""
                    continuation_step_active = False
                    previous_step = step
                    self._prepare_next_turn(history)
                    index += 1
                    continue
                if (
                    not promised_tool_nudge_used
                    and tools_schema
                    and not any(s.tool_calls for s in steps)
                    and not continuation_prefix
                    and assistant_text.strip()
                    and _looks_like_unfulfilled_tool_promise(assistant_text)
                ):
                    promised_tool_nudge_used = True
                    promoted_note = _clean_process_narration(assistant_text)
                    if promoted_note:
                        yield {
                            "type": "process_note",
                            "step": index,
                            "text": promoted_note,
                            "promoted_from_text": True,
                        }
                    history.append(
                        {
                            "role": "control",
                            "content": (
                                "You announced an inspection or tool action without emitting any tool call. "
                                "Invoke the appropriate tool now in this step (do not repeat the announcement), "
                                "or provide the complete grounded answer directly."
                            ),
                        }
                    )
                    step.stop_reason = "tool_promise_nudge"
                    previous_step = step
                    self._prepare_next_turn(history)
                    index += 1
                    continue
                if not stitched_step_reply.strip():
                    step.stop_reason = "empty_response"
                    if reopened is not None:
                        yield _with_turn_telemetry(self._reopened_answer_final(reopened))
                        return
                    summary, next_step = _build_empty_response_recovery(
                        context=self.context,
                        response_language=self.context.response_language,
                        executed_steps=steps[:-1],
                    )
                    yield _with_turn_telemetry({
                        "type": "final",
                        "content": assistant_text if require_native_stream else "",
                        "summary": summary,
                        "next_step": next_step,
                        "stop_reason": "empty_response",
                    })
                    return
                step.stop_reason = "final"
                for event in suffix_events:
                    yield event
                reply = joined_reply(steered_prefix, stitched_step_reply)
                summary, next_step = _build_completion_continuity(
                    reply,
                    context=self.context,
                    response_language=self.context.response_language,
                    previous_step=previous_step,
                )
                yield _with_turn_telemetry({
                    "type": "final",
                    "content": reply,
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "completed",
                    **({"truncated": True} if is_truncated_stop(stream_stop_reason) else {}),
                })
                self._schedule_memory_hook(history, reason="milestone")
                return

            continuation_prefix = ""
            continuation_step_active = False

            tool_calls_signature = _tool_calls_signature(tool_calls)
            if last_tool_calls_signature == tool_calls_signature:
                identical_call_streak += 1
            else:
                identical_call_streak = 0
            if identical_call_streak >= self.MAX_IDENTICAL_TOOL_STREAK:
                step.stop_reason = "no_progress"
                summary, next_step = _build_no_progress_recovery(
                    tool_calls,
                    previous_step=previous_step,
                    context=self.context,
                    response_language=self.context.response_language,
                )
                yield _with_turn_telemetry({
                    "type": "final",
                    "content": _visible_after_interjections(
                        steered_prefix, steps[:-1], summary, next_step
                    )
                    if require_native_stream
                    else _visible_after_interjections(
                        steered_prefix, steps, summary, next_step
                    ),
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "no_progress",
                })
                self._schedule_memory_hook(history, reason="no_progress")
                return
            last_tool_calls_signature = tool_calls_signature

            batch_outcome: dict[str, Any] = {"finalize_payload": None, "finalize_arguments": None}
            non_finalize_calls = [
                c for c in tool_calls if str(c.get("name") or "").strip() != "coach_finalize"
            ]
            raw_step_prose = assistant_text.strip()
            if non_finalize_calls and raw_step_prose:
                cleaned_note = _clean_process_narration(raw_step_prose)
                if cleaned_note:
                    promoted_from_text = bool(streamed_text) and len(raw_step_prose) <= 320
                    yield {
                        "type": "process_note",
                        "step": index,
                        "text": cleaned_note,
                        "promoted_from_text": promoted_from_text,
                    }
            async for tool_event in self._stream_tool_batch(
                tool_calls,
                history,
                step,
                truncated=is_truncated_stop(stream_stop_reason),
                cancel_event=cancel_event,
                outcome=batch_outcome,
            ):
                yield tool_event
            finalize_payload = cast("dict[str, Any] | None", batch_outcome["finalize_payload"])
            finalize_arguments = batch_outcome["finalize_arguments"]

            if finalize_payload is not None:
                finalize_data = _normalize_coach_finalize_payload(
                    _merge_coach_finalize_payload(
                        arguments=merge_tool_arguments(finalize_arguments),
                        tool_result=finalize_payload,
                    )
                )
                if self._continue_required_plan_save(history, steps, finalize_data):
                    step.stop_reason = "formal_plan_save_pending"
                    previous_step = step
                    self._prepare_next_turn(history)
                    index += 1
                    continue
                visible_reply = _visible_coach_finalize_reply(
                    finalize_data,
                    response_language=self.context.response_language,
                )
                step.stop_reason = "coach_finalize"
                if require_native_stream and visible_reply:
                    yield {"type": "text", "delta": visible_reply}
                yield _with_turn_telemetry({
                    "type": "final",
                    "content": joined_reply(steered_prefix, visible_reply),
                    "summary": finalize_data["summary"],
                    "next_step": finalize_data["next_step"],
                    "stop_reason": "coach_finalize",
                    "decision": finalize_data["decision"],
                    "blocker": finalize_data["blocker"],
                    "teaching_note": finalize_data["teaching_note"],
                    "resume_thread": finalize_data["resume_thread"],
                    "confidence": finalize_data["confidence"],
                    "evidence": finalize_data["evidence"],
                })
                self._schedule_memory_hook(history, reason="milestone")
                return

            current_tool_results_signature = _tool_results_signature(step.tool_results, tool_calls)
            if (
                current_tool_results_signature
                and last_tool_results_signature == current_tool_results_signature
            ):
                step.stop_reason = "no_progress"
                summary, next_step = _build_no_progress_recovery(
                    tool_calls,
                    previous_step=previous_step,
                    context=self.context,
                    response_language=self.context.response_language,
                )
                yield _with_turn_telemetry({
                    "type": "final",
                    "content": _visible_after_interjections(
                        steered_prefix, steps, summary, next_step
                    ),
                    "summary": summary,
                    "next_step": next_step,
                    "stop_reason": "no_progress",
                })
                self._schedule_memory_hook(history, reason="no_progress")
                return
            if current_tool_results_signature:
                last_tool_results_signature = current_tool_results_signature
            self._prepare_next_turn(history)

            previous_step = step
            index += 1

    # ---- helpers -----------------------------------------------------------

    def _schedule_memory_hook(
        self, history: list[dict[str, Any]], *, reason: str = "milestone"
    ) -> None:
        schedule_memory_extraction_hook(
            messages=history,
            extra=self._extra(),
            runtime=self.context.runtime,
            workspace_id=self.context.workspace_id,
            session_id=self.context.session_id or "",
            reason=reason,
        )

    def _continue_required_plan_save(
        self,
        history: list[dict[str, Any]],
        steps: list[AgentStep],
        finalize: dict[str, Any] | None = None,
    ) -> bool:
        """Give an authorized, incomplete save one bounded model repair turn."""
        if self._extra().get("formal_plan_mutation") is not True or self._formal_plan_commit_retries:
            return False
        exposed_schemas = self._tools_schema()
        save_plan_tool = self.registry.get("save_formal_plan")
        learning_action_tool = self.registry.get("learning_action")
        uses_focused = (
            save_plan_tool is not None
            and save_plan_tool.schema_for(self.provider.protocol) in exposed_schemas
        )
        uses_legacy_envelope = (
            not uses_focused
            and learning_action_tool is not None
            and learning_action_tool.schema_for(self.provider.protocol) in exposed_schemas
        )
        if not uses_focused and not uses_legacy_envelope:
            return False
        if finalize and (finalize.get("blocker") or finalize.get("decision") == "blocked"):
            return False
        for step in steps:
            for event in step.tool_results:
                result = event.get("result")
                event_name = str(event.get("name") or "").strip()
                if (
                    event_name in {"learning_action", "save_formal_plan"}
                    and isinstance(result, dict)
                    and result.get("ok") is True
                    and result.get("committed") is True
                    and (
                        event_name == "save_formal_plan"
                        or str(result.get("action") or "save_formal_plan").strip().lower()
                        == "save_formal_plan"
                    )
                ):
                    return False
        self._formal_plan_commit_retries += 1
        commit_call_text = (
            "save_formal_plan(...)"
            if uses_focused
            else "learning_action(action='save_formal_plan', ...)"
        )
        history.append({
            "role": "control",
            "_harness_control": True,
            "content": (
                "<system-reminder>\n"
                "The explicitly requested formal plan save is still pending. A text draft "
                "does not commit this turn. Re-read the latest learner request; "
                "its corrections take priority over older plan, memory and verification summaries. "
                "Preserve its plan identity, stage count, stage statuses and unexecuted work. "
                f"Call {commit_call_text} with the plan you shaped, then inspect its result. "
                "Do not invent test counts or claim a save before ok=true and committed=true. "
                "If a concrete requirement prevents saving, state the exact blocker clearly "
                "and ask one concise question without claiming the plan was saved. "
                "Do not retry indefinitely.\n"
                "</system-reminder>"
            ),
        })
        return True

    def _tools_schema(self) -> list[dict[str, Any]]:
        extra = self.context.extra if isinstance(self.context.extra, dict) else {}
        return self.registry.as_protocol_schemas(
            self.provider.protocol,
            allow_coach_only=extra.get("allow_coach_only_tools") is True,
            allowed_tool_names=extra.get("allowed_tool_names"),
            denied_tool_names=extra.get("denied_tool_names"),
            explicit_training_card_request=extra.get("explicit_training_card_request") is True,
            formal_plan_mutation=extra.get("formal_plan_mutation") is True,
            explicit_learning_note_request=extra.get("explicit_learning_note_request") is True,
            explicit_lecture_note_save_request=extra.get("explicit_lecture_note_save_request") is True,
            explicit_resource_import=extra.get("explicit_resource_import") is True,
            explicit_resource_organize=extra.get("explicit_resource_organize") is True,
            live_formal_plan_for_task_mint=extra.get("live_formal_plan_for_task_mint") is True,
            stabilize_orthogonal_schema=extra.get("stabilize_orthogonal_schema", True) is not False,
            closed_book_assessment=extra.get("closed_book_assessment") is True
            and extra.get("assessment_revealed_answer") is not True,
        )

    @classmethod
    def _bounded_step_timeout(cls, timeout: float) -> float:
        # math.inf is the explicit "no designed wall-clock for reasoning"
        # marker: reasoning-first gateways think for as long as the task
        # needs, and every fixed tier measured as a false timeout.
        if timeout == math.inf:
            return math.inf
        return min(
            cls.MAX_STEP_TIMEOUT_SECONDS,
            max(cls.MIN_STEP_TIMEOUT_SECONDS, float(timeout)),
        )

    def _step_timeout_for(self, index: int) -> float:
        return self.first_step_timeout if index == 0 else self.step_timeout

    @classmethod
    def _bounded_aux_timeout(cls, timeout: float) -> float:
        # 0 switches the guard off; anything else stays within [5 s, 5 min].
        if timeout <= 0:
            return 0.0
        return min(cls.MAX_STEP_TIMEOUT_SECONDS, max(cls.MIN_AUX_TIMEOUT_SECONDS, float(timeout)))

    def _extra(self) -> dict[str, Any]:
        extra = self.context.extra if isinstance(self.context.extra, dict) else {}
        return extra

    def _record_step_usage(self, raw_usage: object) -> dict[str, Any] | None:
        if not isinstance(raw_usage, dict):
            return None
        in_tok = raw_usage.get("input_tokens")
        if isinstance(in_tok, int) and in_tok > 0:
            self._last_provider_input_tokens = in_tok
        step_snapshot: dict[str, Any] = {}
        for key in (
            "input_tokens",
            "output_tokens",
            "reasoning_tokens",
            "cache_read_tokens",
            "cache_write_tokens",
            "total_tokens",
        ):
            val = raw_usage.get(key)
            if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
                self._accumulated_usage[key] = int(self._accumulated_usage.get(key) or 0) + val
                step_snapshot[key] = val
        cost = raw_usage.get("total_cost")
        if isinstance(cost, (int, float)) and not isinstance(cost, bool) and cost >= 0:
            self._accumulated_usage["total_cost"] = float(self._accumulated_usage.get("total_cost") or 0.0) + float(cost)
            step_snapshot["total_cost"] = float(cost)
        if any(
            int(step_snapshot.get(k) or 0) > 0
            for k in ("input_tokens", "output_tokens", "total_tokens")
        ):
            self._latest_step_usage = step_snapshot
        extra = self.context.extra
        if isinstance(extra, dict):
            if self._accumulated_usage:
                extra["_last_provider_usage"] = dict(self._accumulated_usage)
            if self._latest_step_usage:
                extra["_latest_step_provider_usage"] = dict(self._latest_step_usage)
        return dict(raw_usage)

    def _prepare_next_turn(self, history: list[dict[str, Any]]) -> None:
        steered = drain_steering_messages(self.context)
        append_steering_messages(history, steered)
        compaction = prepare_next_turn(
            history,
            extra=self._extra(),
            history_char_budget=self.MAX_TURN_HISTORY_CHARS,
            last_provider_input_tokens=self._last_provider_input_tokens,
        )
        if compaction is not None:
            self._last_provider_input_tokens = compaction.tokens_after

    # A closed-book turn takes no interjection: whether an answer may be shown
    # is decided per turn (``decide_turn``), so a reveal phrase typed into one
    # is refused and goes out as the next turn, where that decision is made.

    def _reopened_answer_final(self, reopened: ReopenedAnswer) -> dict[str, Any]:
        """The stream's last frame for a turn that ends on a reopened answer."""

        mark_steering_unread(self.context, reopened.interjections)
        summary, next_step = _build_completion_continuity(
            reopened.text,
            context=self.context,
            response_language=self.context.response_language,
            previous_step=reopened.previous_step,
        )
        return {
            "type": "final",
            "content": reopened.text,
            "summary": summary,
            "next_step": next_step,
            "stop_reason": "completed",
        }

    async def _invoke_one_tool(
        self,
        call: dict[str, Any],
        cancel_event: asyncio.Event | None,
    ) -> tuple[str, str, Any, dict[str, Any], int]:
        tool_name = str(call.get("name") or "")
        tool_id = str(call.get("id") or tool_name)
        arguments = call.get("arguments")
        started_at = time.perf_counter()
        if cancel_event is None:
            tool_result = await self.registry.invoke(self.context, tool_name, arguments)
        else:
            tool_result = await _await_with_stream_cancellation(
                self.registry.invoke(self.context, tool_name, arguments),
                cancel_event,
            )
        duration_ms = max(0, int((time.perf_counter() - started_at) * 1000))
        return tool_id, tool_name, arguments, tool_result, duration_ms

    async def _stream_tool_batch(
        self,
        tool_calls: list[dict[str, Any]],
        history: list[dict[str, Any]],
        step: AgentStep,
        *,
        truncated: bool,
        cancel_event: asyncio.Event | None = None,
        outcome: dict[str, Any] | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        async for event in _run_stream_tool_batch(
            self.context,
            self._invoke_one_tool,
            tool_calls,
            history,
            step,
            truncated=truncated,
            cancel_event=cancel_event,
            outcome=outcome,
        ):
            yield event


# Smoke-test entry-point used by automated tests to drive the loop with a
# scripted provider that returns precomputed responses.
async def run_with_scripted_responses(
    *,
    registry: ToolRegistry,
    context: ToolContext,
    scripted_responses: list[dict[str, Any]],
    initial_messages: list[dict[str, Any]],
    max_steps: int = 4,
) -> AgentRunResult:
    """Drive ``CoachAgentLoop`` using a list of precomputed provider responses.

    Each response is a dict with ``content`` and ``tool_calls`` keys.
    """
    iterator = iter(scripted_responses)

    async def _call(
        _messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None
    ) -> dict[str, Any]:
        try:
            return next(iterator)
        except StopIteration as exc:  # pragma: no cover - defensive
            raise AgentLoopError("Scripted responses exhausted") from exc

    provider = AgentProvider(protocol="openai_chat_completions", call=_call)
    loop = CoachAgentLoop(
        provider=provider,
        registry=registry,
        context=context,
        max_steps=max_steps,
    )
    return await loop.run(initial_messages)


__all__ = [
    "AgentProvider",
    "AgentRunResult",
    "AgentStep",
    "AgentLoopError",
    "CoachAgentLoop",
]


