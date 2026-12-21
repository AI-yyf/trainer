"""Phase 0 concurrency invariants: one cancellation must not cascade.

Two guarantees a single cancelled waiter or client must not break:

1. ``claim_session_request_singleflight`` shares one in-flight future per
   (workspace, session, request). A waiter that cancels must neither cancel the
   shared future nor let a later caller become a duplicate owner.
2. ``agent_loop_stream`` cancellation is transitive: cancelling the outer await
   or iteration must cancel the upstream LLM operation or generator instead of
   leaving it running and unobserved.
"""

from __future__ import annotations

import asyncio
from threading import Lock

import pytest

from app.llm.agent_loop_stream import (
    _await_with_stream_cancellation,
    _iterate_with_stream_cancellation,
)
from app.platform.singleflight import claim_session_request_singleflight


@pytest.mark.asyncio
async def test_singleflight_shield_prevents_waiter_cancellation_cascade() -> None:
    loop = asyncio.get_running_loop()
    shared_future: asyncio.Future[dict[str, object]] = loop.create_future()
    completed: dict[tuple[str, str, str], dict[str, object]] = {}
    inflight: dict[tuple[str, str, str], asyncio.Future[dict[str, object]]] = {
        ("ws-1", "sess-1", "req-1"): shared_future
    }
    guard = Lock()

    kind_b, _, fut_b = claim_session_request_singleflight(
        ("ws-1", "sess-1", "req-1"),
        completed=completed,
        inflight=inflight,
        guard=guard,
    )
    kind_c, _, fut_c = claim_session_request_singleflight(
        ("ws-1", "sess-1", "req-1"),
        completed=completed,
        inflight=inflight,
        guard=guard,
    )
    assert kind_b == "wait" and fut_b is shared_future
    assert kind_c == "wait" and fut_c is shared_future

    entered = asyncio.Event()

    async def waiter(fut: asyncio.Future[dict[str, object]]) -> dict[str, object]:
        entered.set()
        return await asyncio.shield(fut)

    task_b = asyncio.create_task(waiter(shared_future))
    task_c = asyncio.create_task(waiter(shared_future))
    await entered.wait()
    await asyncio.sleep(0)

    task_b.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task_b

    # Cancelling waiter B must neither cancel shared_future nor allow duplicate owner D.
    assert not shared_future.cancelled()
    kind_d, _, _ = claim_session_request_singleflight(
        ("ws-1", "sess-1", "req-1"),
        completed=completed,
        inflight=inflight,
        guard=guard,
    )
    assert kind_d == "wait"

    shared_future.set_result({"reply": "ok"})
    assert await task_c == {"reply": "ok"}


@pytest.mark.asyncio
async def test_agent_loop_stream_outer_cancel_cancels_upstream_operation_and_generator() -> None:
    op_cancelled = False
    op_started = asyncio.Event()

    async def slow_op() -> str:
        nonlocal op_cancelled
        op_started.set()
        try:
            await asyncio.sleep(10)
            return "done"
        except asyncio.CancelledError:
            op_cancelled = True
            raise

    cancel_event = asyncio.Event()
    outer_op = asyncio.create_task(
        _await_with_stream_cancellation(slow_op(), cancel_event)
    )
    await op_started.wait()
    outer_op.cancel()
    with pytest.raises(asyncio.CancelledError):
        await outer_op
    assert op_cancelled is True

    gen_cancelled = False
    gen_closed = False
    gen_started = asyncio.Event()

    async def slow_stream():
        nonlocal gen_cancelled, gen_closed
        gen_started.set()
        try:
            await asyncio.sleep(10)
            yield {"type": "delta", "text": "hi"}
        except asyncio.CancelledError:
            gen_cancelled = True
            raise
        finally:
            gen_closed = True

    async def consume() -> None:
        async for _ in _iterate_with_stream_cancellation(slow_stream(), cancel_event):
            pass

    outer_stream = asyncio.create_task(consume())
    await gen_started.wait()
    outer_stream.cancel()
    with pytest.raises(asyncio.CancelledError):
        await outer_stream
    assert gen_cancelled is True
    assert gen_closed is True
