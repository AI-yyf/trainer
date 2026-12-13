"""Module-level singleflight helpers for coach session/turn request dedup.

Extracted verbatim from ``api/routers.py`` (pure code motion, zero behavior
change) so the streaming route clusters can consume them without pulling in
the whole ``build_router`` module.
"""

from __future__ import annotations

import asyncio
from threading import Lock
from typing import Any, Literal

# The replay window exists for a prompt client resend (transport timeout, lost
# response) and for restoring the last response after a reload. It used to be
# unbounded: every completed turn kept a full WorkbenchSnapshot — including the
# whole conversation — for the life of the sidecar, so memory grew with the
# square of a long session. Keys beyond the bound execute again on a resend,
# exactly as they already do after a sidecar restart.
from ..platform.singleflight import await_shared_future

COMPLETED_REQUEST_REPLAY_LIMIT = 64
__all__ = ["COMPLETED_REQUEST_REPLAY_LIMIT", "await_shared_future"]


def _durable_lookup(
    durable_store: Any | None,
    request_key: tuple[str, str, str],
) -> dict[str, object] | None:
    if durable_store is None:
        return None
    loader = getattr(durable_store, "load_completed_request", None)
    if not callable(loader):
        return None
    workspace_id, route_scope, request_id = request_key
    loaded = loader(workspace_id, route_scope, request_id)
    return loaded if isinstance(loaded, dict) else None


def _durable_save(
    durable_store: Any | None,
    request_key: tuple[str, str, str],
    payload: dict[str, object],
) -> None:
    if durable_store is None:
        return
    reliability = payload.get("reliability")
    reliability_outcome = (
        reliability.get("outcome") if isinstance(reliability, dict) else None
    )
    if (
        payload.get("outcome") == "failure"
        or reliability_outcome == "failure"
        or payload.get("aborted") is True
    ):
        return
    saver = getattr(durable_store, "save_completed_request", None)
    if not callable(saver):
        return
    workspace_id, route_scope, request_id = request_key
    saver(workspace_id, route_scope, request_id, payload)


def _touch_and_trim_lru(
    completed: dict[tuple[str, str, str], dict[str, object]],
    request_key: tuple[str, str, str],
    payload: dict[str, object],
    *,
    limit: int,
) -> None:
    effective_limit = max(1, int(limit))
    completed.pop(request_key, None)
    completed[request_key] = payload
    while len(completed) > effective_limit:
        completed.pop(next(iter(completed)), None)


def get_completed_request(
    completed: dict[tuple[str, str, str], dict[str, object]],
    request_key: tuple[str, str, str],
    *,
    guard: Lock,
    limit: int = COMPLETED_REQUEST_REPLAY_LIMIT,
    durable_store: Any | None = None,
) -> dict[str, object] | None:
    """Fetch a completed request payload with true LRU touch-on-hit ordering."""
    with guard:
        cached = completed.get(request_key)
        if cached is not None:
            _touch_and_trim_lru(completed, request_key, cached, limit=limit)
            return cached
    loaded = _durable_lookup(durable_store, request_key)
    if loaded is not None:
        with guard:
            _touch_and_trim_lru(completed, request_key, loaded, limit=limit)
    return loaded


def remember_completed_request(
    completed: dict[tuple[str, str, str], dict[str, object]],
    request_key: tuple[str, str, str],
    payload: dict[str, object],
    *,
    guard: Lock,
    limit: int = COMPLETED_REQUEST_REPLAY_LIMIT,
    durable_store: Any | None = None,
) -> None:
    """Store one completed response for replay, most-recently-used last, bounded."""
    with guard:
        _touch_and_trim_lru(completed, request_key, payload, limit=limit)
    _durable_save(durable_store, request_key, payload)


def claim_session_request_singleflight(
    request_key: tuple[str, str, str],
    *,
    completed: dict[tuple[str, str, str], dict[str, object]],
    inflight: dict[tuple[str, str, str], asyncio.Future],
    guard: Lock,
    limit: int = COMPLETED_REQUEST_REPLAY_LIMIT,
    durable_store: Any | None = None,
) -> tuple[Literal["cached", "owner", "wait"], dict[str, object] | None, asyncio.Future | None]:
    """Fail-closed: same request_id is single-flight — wait or own, never double-exec."""
    with guard:
        cached = completed.get(request_key)
        if cached is not None:
            _touch_and_trim_lru(completed, request_key, cached, limit=limit)
            return "cached", cached, None
        existing = inflight.get(request_key)
        if existing is not None and not existing.done():
            return "wait", None, existing
    loaded = _durable_lookup(durable_store, request_key)
    with guard:
        cached = completed.get(request_key)
        if cached is not None:
            _touch_and_trim_lru(completed, request_key, cached, limit=limit)
            return "cached", cached, None
        if loaded is not None:
            _touch_and_trim_lru(completed, request_key, loaded, limit=limit)
            return "cached", loaded, None
        existing = inflight.get(request_key)
        if existing is not None and not existing.done():
            return "wait", None, existing
        if existing is not None:
            inflight.pop(request_key, None)
        future: asyncio.Future = asyncio.get_running_loop().create_future()
        inflight[request_key] = future
        return "owner", None, future


def publish_session_request_singleflight(
    request_key: tuple[str, str, str],
    payload: dict[str, object],
    *,
    completed: dict[tuple[str, str, str], dict[str, object]],
    inflight: dict[tuple[str, str, str], asyncio.Future],
    guard: Lock,
    limit: int = COMPLETED_REQUEST_REPLAY_LIMIT,
    durable_store: Any | None = None,
) -> dict[str, object]:
    """Store completed payload (LRU-bounded) and release any same-request_id waiters."""
    _durable_save(durable_store, request_key, payload)
    with guard:
        _touch_and_trim_lru(completed, request_key, payload, limit=limit)
        future = inflight.pop(request_key, None)
    if future is not None and not future.done():
        future.set_result(payload)
    return payload


def fail_session_request_singleflight(
    request_key: tuple[str, str, str],
    error: BaseException,
    *,
    inflight: dict[tuple[str, str, str], asyncio.Future],
    guard: Lock,
) -> None:
    """Release waiters with the owner failure — do not leave them hung."""
    with guard:
        future = inflight.pop(request_key, None)
    if future is not None and not future.done():
        future.set_exception(error)
        # Prevent "Future exception was never retrieved" log noise when no waiter joined;
        # waiters awaiting ``future`` still receive the exact exception.
        _ = future.exception()
