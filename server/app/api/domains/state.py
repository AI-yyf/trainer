"""Per-router mutable coordination state, turn snapshot cache, and shared types."""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
from collections.abc import Iterator
from dataclasses import dataclass, field
from threading import Lock
from typing import TYPE_CHECKING, Any, NotRequired, TypedDict

from ...core.models import CoachTurnSummary, MemorySnapshot
from ...llm.turn_grounding import GroundingDecision
from ...platform.db_version import sqlite_state_token

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime


class CoachTurnPayload(TypedDict):
    """Stable data returned by ``resolve_coach_turn`` to every reply path."""

    scenario: str
    learner_signal: str
    coach_context: dict[str, object]
    suggested_actions: list[dict[str, object]]
    artifacts: dict[str, object]
    coach_turn: CoachTurnSummary
    stream: bool
    requires_confirmation: NotRequired[bool]
    _grounding_decision: NotRequired[GroundingDecision]
    _grounding_memory_provenance: NotRequired[dict[str, str]]
    _grounding_evaluated_next_step: NotRequired[str]


_TurnSnapshotEntry = tuple[tuple[tuple[int, int, int], int] | None, MemorySnapshot]

_TURN_MEMORY_CACHE_VAR: contextvars.ContextVar[dict[str, _TurnSnapshotEntry] | None] = (
    contextvars.ContextVar("trainer_turn_memory_cache", default=None)
)


def _turn_memory_signature(runtime: TrainerRuntime) -> tuple[tuple[int, int, int], int]:
    return (
        sqlite_state_token(runtime.repository),
        int(getattr(runtime.memory_service, "_persist_generation", 0) or 0),
    )


@contextlib.contextmanager
def scoped_turn_memory_cache() -> Iterator[dict[str, _TurnSnapshotEntry]]:
    """Bind a per-turn MemorySnapshot cache so one turn avoids rebuilding snapshots."""
    existing = _TURN_MEMORY_CACHE_VAR.get()
    if existing is not None:
        yield existing
        return
    cache: dict[str, _TurnSnapshotEntry] = {}
    token = _TURN_MEMORY_CACHE_VAR.set(cache)
    try:
        yield cache
    finally:
        _TURN_MEMORY_CACHE_VAR.reset(token)


def turn_memory_snapshot(
    runtime: TrainerRuntime,
    workspace_id: str,
    *,
    refresh: bool = False,
) -> MemorySnapshot:
    """Return the workspace MemorySnapshot, auto-refreshing if SQLite or memory mutated."""
    cache = _TURN_MEMORY_CACHE_VAR.get()
    signature = _turn_memory_signature(runtime) if cache is not None else None
    if cache is not None and not refresh and workspace_id in cache:
        cached_sig, cached_snapshot = cache[workspace_id]
        if cached_sig is None or cached_sig == signature:
            return cached_snapshot
    snapshot = runtime.memory_service.snapshot(workspace_id)
    if cache is not None:
        cache[workspace_id] = (_turn_memory_signature(runtime), snapshot)
    return snapshot


def seed_turn_memory_snapshot(
    workspace_id: str,
    snapshot: MemorySnapshot,
    *,
    runtime: TrainerRuntime | None = None,
) -> None:
    """Store an already-loaded MemorySnapshot into the active turn cache if one exists."""
    cache = _TURN_MEMORY_CACHE_VAR.get()
    if cache is not None:
        signature = _turn_memory_signature(runtime) if runtime is not None else None
        cache[workspace_id] = (signature, snapshot)


def invalidate_turn_memory_snapshot(workspace_id: str | None = None) -> None:
    """Invalidate cached per-turn snapshots after an in-turn persistence write."""
    cache = _TURN_MEMORY_CACHE_VAR.get()
    if cache is None:
        return
    if workspace_id is None:
        cache.clear()
    else:
        cache.pop(workspace_id, None)


@dataclass
class DomainState:
    """Mutable per-app runtime coordination state (locks, singleflight, cancellation)."""

    runtime: TrainerRuntime
    action_id_counter: int = 0
    action_id_guard: Lock = field(default_factory=Lock)
    training_card_locks: dict[str, Lock] = field(default_factory=dict)
    training_card_locks_guard: Lock = field(default_factory=Lock)
    stream_cancellation_events: dict[str, asyncio.Event] = field(default_factory=dict)
    _stream_cancellation_stacks: dict[str, list[asyncio.Event]] = field(default_factory=dict)
    stream_cancellation_guard: Lock = field(default_factory=Lock)
    completed_session_requests: dict[tuple[str, str, str], dict[str, object]] = field(
        default_factory=dict
    )
    completed_session_requests_guard: Lock = field(default_factory=Lock)
    inflight_session_requests: dict[tuple[str, str, str], asyncio.Future[Any]] = field(
        default_factory=dict
    )
    completed_training_card_requests: dict[tuple[str, str, str], dict[str, object]] = field(
        default_factory=dict
    )
    completed_training_card_requests_guard: Lock = field(default_factory=Lock)
    inflight_training_card_requests: dict[tuple[str, str, str], asyncio.Future[Any]] = field(
        default_factory=dict
    )
    stream_snapshot_fields: contextvars.ContextVar[str] = field(init=False)

    def __post_init__(self) -> None:
        self.stream_snapshot_fields = contextvars.ContextVar(
            f"trainer_stream_snapshot_fields_{id(self.runtime)}",
            default="full",
        )

    def next_action_id(self) -> int:
        with self.action_id_guard:
            self.action_id_counter += 1
            return self.action_id_counter

    def training_card_lock(self, workspace_id: str) -> Lock:
        """Serialize changes to a workspace's card library."""
        with self.training_card_locks_guard:
            return self.training_card_locks.setdefault(workspace_id, Lock())

    def register_stream_cancellation(self, stream_id: str) -> asyncio.Event:
        event = asyncio.Event()
        with self.stream_cancellation_guard:
            stack = self._stream_cancellation_stacks.setdefault(stream_id, [])
            stack.append(event)
            self.stream_cancellation_events[stream_id] = event
        return event

    def unregister_stream_cancellation(
        self,
        stream_id: str,
        event: asyncio.Event | None = None,
    ) -> None:
        with self.stream_cancellation_guard:
            stack = self._stream_cancellation_stacks.get(stream_id)
            if not stack:
                if event is None or self.stream_cancellation_events.get(stream_id) is event:
                    self.stream_cancellation_events.pop(stream_id, None)
                return
            if event is None:
                self._stream_cancellation_stacks.pop(stream_id, None)
                self.stream_cancellation_events.pop(stream_id, None)
                return
            remaining = [entry for entry in stack if entry is not event]
            if remaining:
                self._stream_cancellation_stacks[stream_id] = remaining
                self.stream_cancellation_events[stream_id] = remaining[-1]
            else:
                self._stream_cancellation_stacks.pop(stream_id, None)
                if self.stream_cancellation_events.get(stream_id) is event:
                    self.stream_cancellation_events.pop(stream_id, None)

    def request_stream_cancellation(self, stream_id: str) -> bool:
        with self.stream_cancellation_guard:
            stack = self._stream_cancellation_stacks.get(stream_id)
            if stack:
                for entry in stack:
                    entry.set()
                return True
            event = self.stream_cancellation_events.get(stream_id)
            if event is None:
                return False
            event.set()
            return True

    def stream_cancellation_requested(
        self,
        stream_id: str,
        event: asyncio.Event | None = None,
    ) -> bool:
        if event is not None:
            return event.is_set()
        with self.stream_cancellation_guard:
            registered = self.stream_cancellation_events.get(stream_id)
            return bool(registered and registered.is_set())
