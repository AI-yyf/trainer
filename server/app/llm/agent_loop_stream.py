"""Cancellation, idle stall, and first-output watchdogs for CoachAgentLoop streams."""

from __future__ import annotations

import asyncio
import inspect
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any, Literal, NoReturn

from .tools import ToolContext


class ProviderStreamStalledError(asyncio.TimeoutError):
    """No provider event arrived for the idle budget: the stream is dead, not slow.

    A timeout (it is handled like a step timeout), but distinct so the turn can say "stalled"
    instead of "exceeded its budget".
    """

    def __init__(self, idle_seconds: float | None) -> None:
        super().__init__(f"no provider event for {idle_seconds:g}s" if idle_seconds else "stalled")
        self.idle_seconds = idle_seconds


class FirstOutputBudgetExceeded(Exception):
    """A step produced nothing within the first-output budget while the learner had seen no text.

    Reasoning-first models stream hidden reasoning for as long as they like: one measured turn
    spent 65 s on 1,317 reasoning tokens before its first tool call, another 18.5 s before the
    answer that followed its tool calls (2026-11-28). A step's wall clock allows that; the learner,
    who is still waiting for a first word, should not have to.
    """

    def __init__(self, budget_seconds: float) -> None:
        super().__init__(f"no learner-visible output for {budget_seconds:g}s")
        self.budget_seconds = budget_seconds


# Appended to the last system message of the retried first step only (never stored in the history
# the later steps or the session see).
FIRST_OUTPUT_RESTART_HINT = (
    "The previous attempt for this turn was stopped because it produced nothing for the learner "
    "within {budget:g} seconds. Do not deliberate further: give your reply now, or make the tool "
    "call you need now, and keep the reply short."
)


def _messages_with_restart_hint(
    messages: list[dict[str, Any]], budget_seconds: float
) -> list[dict[str, Any]]:
    """A copy of ``messages`` whose last system message carries the restart hint."""

    hinted = [dict(message) for message in messages]
    for index in range(len(hinted) - 1, -1, -1):
        message = hinted[index]
        if str(message.get("role") or "") not in {"system", "control"}:
            continue
        content = message.get("content")
        text = content if isinstance(content, str) else ""
        hint = FIRST_OUTPUT_RESTART_HINT.format(budget=budget_seconds)
        hinted[index] = {**message, "content": f"{text}\n\n{hint}" if text.strip() else hint}
        return hinted
    return [{"role": "system", "content": FIRST_OUTPUT_RESTART_HINT.format(budget=budget_seconds)}, *hinted]


# -- The provider hook signature --------------------------------------------
#
# The loop only needs three concrete capabilities from the provider:
#
# 1. ``call_with_tools(messages, tools)`` -> (assistant_text, tool_calls)
#    A non-streaming completion that may include tool calls.
# 2. ``call_with_tools_stream(messages, tools)`` -> async generator yielding
#    ``{"type": "delta", "delta": str}`` and finally
#    ``{"type": "final", "content": str, "tool_calls": list, "stop_reason": str}``.
# 3. ``protocol_name`` (string) for tool-schema formatting.
#
# We accept a duck-typed object so unit tests can pass a tiny stub.

ProviderHookCall = Callable[
    [list[dict[str, Any]], list[dict[str, Any]] | None],
    Awaitable[dict[str, Any]],
]
ProviderHookStream = Callable[
    [list[dict[str, Any]], list[dict[str, Any]] | None],
    AsyncIterator[dict[str, Any]],
]


def _stream_cancel_event(context: ToolContext) -> asyncio.Event | None:
    value = context.extra.get("stream_cancel_event") if isinstance(context.extra, dict) else None
    return value if isinstance(value, asyncio.Event) else None


async def _await_with_stream_cancellation(
    awaitable: Awaitable[Any],
    cancel_event: asyncio.Event | None,
) -> Any:
    """Cancel an upstream await as soon as the active SSE turn is cancelled."""

    if cancel_event is None:
        return await awaitable
    if cancel_event.is_set():
        if inspect.iscoroutine(awaitable):
            awaitable.close()
        raise asyncio.CancelledError

    operation = asyncio.ensure_future(awaitable)
    cancellation = asyncio.create_task(cancel_event.wait())
    try:
        done, _ = await asyncio.wait(
            {operation, cancellation},
            return_when=asyncio.FIRST_COMPLETED,
        )
        if cancellation in done and cancel_event.is_set():
            operation.cancel()
            await asyncio.gather(operation, return_exceptions=True)
            raise asyncio.CancelledError
        return operation.result()
    finally:
        if not operation.done():
            operation.cancel()
            await asyncio.gather(operation, return_exceptions=True)
        if not cancellation.done():
            cancellation.cancel()
        await asyncio.gather(cancellation, return_exceptions=True)


async def _iterate_with_stream_cancellation(
    stream: AsyncIterator[dict[str, Any]],
    cancel_event: asyncio.Event | None,
    *,
    step_timeout: float | None = None,
    idle_timeout: float | None = None,
    first_output_budget: float | None = None,
    has_output: Callable[[], bool] | None = None,
    suspend_step_timeout: Callable[[], bool] | None = None,
    active_stream_ceiling: float | None = None,
    wait_for_fn: Callable[..., Awaitable[Any]] | None = None,
) -> AsyncIterator[dict[str, Any]]:
    """Yield provider events while cancellation, step timeouts, stalls and the first-output
    budget close the upstream iterator.

    ``step_timeout`` bounds the whole step. ``idle_timeout`` bounds the gap between two provider
    events: a stream silent for that long is dead, not slow, and is reported as a stall even when
    the step's own budget would still allow it. ``first_output_budget`` bounds the time before
    ``has_output()`` first turns true (learner-visible text or a finished model message); after
    that the step is bound only by its own timeouts. When ``suspend_step_timeout`` returns True
    (an actively streaming reply or reasoning turn without an explicit tight caller wall-clock),
    ``active_stream_ceiling`` replaces the short step wall-clock while ``idle_timeout`` still
    catches dead connections.
    """

    iterator = stream.__aiter__()
    iterator_closed = False
    iterator_exhausted = False
    loop = asyncio.get_running_loop()
    started = loop.time()
    deadline = (
        started + step_timeout
        if step_timeout is not None and step_timeout > 0
        else None
    )
    ceiling_deadline = (
        started + active_stream_ceiling
        if active_stream_ceiling is not None and active_stream_ceiling > 0
        else None
    )
    idle_seconds = float(idle_timeout) if idle_timeout is not None and idle_timeout > 0 else None
    idle_deadline = started + idle_seconds if idle_seconds is not None else None
    output_deadline = (
        started + first_output_budget
        if first_output_budget is not None and first_output_budget > 0 and has_output is not None
        else None
    )

    async def close_iterator() -> None:
        nonlocal iterator_closed
        if iterator_closed or iterator_exhausted:
            return
        iterator_closed = True
        close = getattr(iterator, "aclose", None)
        if close is not None:
            try:
                await close()
            except RuntimeError as exc:
                if "asynchronous generator is already running" not in str(exc):
                    raise

    def waiting_for_output() -> bool:
        assert has_output is not None and output_deadline is not None
        return not has_output()

    def remaining() -> tuple[float | None, Literal["first_output", "idle", "step"] | None]:
        now = loop.time()
        candidates: list[tuple[float, Literal["first_output", "idle", "step"]]] = []
        if output_deadline is not None and waiting_for_output():
            candidates.append((output_deadline - now, "first_output"))
        if idle_deadline is not None:
            candidates.append((idle_deadline - now, "idle"))
        step_suspended = suspend_step_timeout is not None and suspend_step_timeout()
        if deadline is not None and not step_suspended:
            candidates.append((deadline - now, "step"))
        elif step_suspended and ceiling_deadline is not None:
            candidates.append((ceiling_deadline - now, "step"))
        if not candidates:
            return None, None
        # Priority on exact ties preserves first_output > idle > step.
        best_left, best_owner = min(candidates, key=lambda item: item[0])
        return best_left, best_owner

    async def fail_closed(owner: Literal["first_output", "idle", "step"] | None) -> NoReturn:
        # Close the upstream stream first, then say which budget ended the step.
        await close_iterator()
        now = loop.time()
        if (
            output_deadline is not None
            and first_output_budget is not None
            and waiting_for_output()
            and (now >= output_deadline or owner == "first_output")
        ):
            raise FirstOutputBudgetExceeded(float(first_output_budget))
        if idle_deadline is not None and (now >= idle_deadline or owner == "idle"):
            raise ProviderStreamStalledError(idle_seconds)
        raise asyncio.TimeoutError

    try:
        while True:
            left, owner = remaining()
            if left is not None and left <= 0:
                await fail_closed(owner)
            if cancel_event is None:
                try:
                    if left is None:
                        item = await iterator.__anext__()
                    else:
                        _wait_for = wait_for_fn or asyncio.wait_for
                        item = await _wait_for(iterator.__anext__(), timeout=left)
                except StopAsyncIteration:
                    iterator_exhausted = True
                    return
                except asyncio.TimeoutError:
                    await fail_closed(owner)
                if idle_deadline is not None:
                    assert idle_seconds is not None
                    idle_deadline = loop.time() + idle_seconds
                yield item
                continue
            if cancel_event.is_set():
                await close_iterator()
                raise asyncio.CancelledError
            next_event = asyncio.ensure_future(iterator.__anext__())
            cancellation = asyncio.create_task(cancel_event.wait())
            try:
                done, _ = await asyncio.wait(
                    {next_event, cancellation},
                    timeout=left,
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if not done:
                    next_event.cancel()
                    await asyncio.gather(next_event, return_exceptions=True)
                    await fail_closed(owner)
                if cancellation in done and cancel_event.is_set():
                    next_event.cancel()
                    await asyncio.gather(next_event, return_exceptions=True)
                    await close_iterator()
                    raise asyncio.CancelledError
                try:
                    item = next_event.result()
                except StopAsyncIteration:
                    iterator_exhausted = True
                    return
                if idle_deadline is not None:
                    assert idle_seconds is not None
                    idle_deadline = loop.time() + idle_seconds
                yield item
            finally:
                if not next_event.done():
                    next_event.cancel()
                    await asyncio.gather(next_event, return_exceptions=True)
                if not cancellation.done():
                    cancellation.cancel()
                await asyncio.gather(cancellation, return_exceptions=True)
    finally:
        await close_iterator()

