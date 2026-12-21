from __future__ import annotations

import asyncio
import logging
import re
import threading
from collections.abc import Iterator
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING, Any, Callable, Iterable, cast
from uuid import uuid4
from weakref import WeakKeyDictionary

from ..core.event_ledger import EVENT_AGENT_TURN_CHECKPOINTED, EventLedgerService
from ..core.models import (
    ChatMessage,
    ProjectProvisioning,
    ProviderConfig,
    TrainerRoot,
    WorkbenchSnapshot,
    utc_now_iso,
)
from ..core.telemetry import TelemetryService
from ..core.workspace_live_identity import (
    is_formal_plan_live_for_fill as leftover_formal_plan_is_live_for_fill,
)
from ..core.workspace_scope_runtime import (
    stamp_produced_workspace_record,
)
from ..features.learning.goal.service import GoalService
from ..features.learning.memory.service import MemoryService
from ..features.learning.pedagogy.service import PedagogyService
from ..features.learning.plan.service import PlannerService
from ..features.learning.training.attempt_store import AttemptStore
from ..features.learning.training.card_generator import CardGenerationService
from ..features.learning.training.card_router import CardRouterService
from ..features.learning.training.plan_revision import PlanRevisionStore
from ..features.learning.training.specs import SpecService
from ..features.library.resources.service import ResourceService
from ..features.library.resources.versioning import ResourceVersionStore
from ..features.library.resources.web_research import WebResearchService
from ..features.repository import TrainerRepository
from ..features.verify.service import EvaluatorService
from ..features.workspace import ProjectAdoptionIndexService, ProjectAdoptionJobRecord
from ..features.workspace.authority import PermissionLevel, WorkspaceAuthority
from ..features.workspace.provisioning import ProjectProvisioningService
from ..features.workspace.remote_identity import RemoteProjectIdentity
from ..learner_state import LearnerStateService
from ..llm.provider_service import ProviderService
from ..platform.db_version import sqlite_state_token
from . import runtime_provider_cache as _provider_cache
from . import runtime_resource_organizer as _resource_organizer
from .domains.state import turn_memory_snapshot
from .runtime_provider_cache import (
    _capability_cache_key_matches_transport as _capability_cache_key_matches_transport,
)
from .runtime_provider_cache import (
    _provider_capability_cache_key as _provider_capability_cache_key,
)
from .runtime_provider_cache import (
    _provider_capability_transport_markers as _provider_capability_transport_markers,
)
from .runtime_provider_cache import (
    _provider_service_cache_key as _provider_service_cache_key,
)
from .runtime_provider_cache import (
    _provider_test_record_matches as _provider_test_record_matches,
)
from .runtime_resource_organizer import (
    BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS as BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS,
)

if TYPE_CHECKING:
    from ..features.browser_bridge import BrowserBridgeService
    from ..features.library.sandbox.service import SandboxService

logger = logging.getLogger("trainer.runtime")


class _NoTask:
    """Stands in for the caller when no task is running (the lock is always
    taken inside one in practice; this only keeps the bookkeeping total)."""


_NO_TASK = _NoTask()
DEFAULT_WORKSPACE_ID = "workspace-default"
DEFAULT_WORKSPACE_NAME = "Trainer"

#: Upper bound on memoized workspace admission lookups. Workspace ids arrive from a
#: request header, so the cache must not grow one entry per request.
_ADMISSION_MODE_CACHE_MAX_ENTRIES = 256


class WorkspaceBindingError(ValueError):
    """A trust-sensitive write could not be bound to a workspace truthfully."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code
        self.detail = detail


AGENT_CHECKPOINT_ID_PATTERN = re.compile(r"agent-turn-[0-9a-f]{32}")
_CHECKPOINT_REDACTED_VALUE = "[redacted]"
_CHECKPOINT_SECRET_KEY_PARTS = ("api_key", "apikey", "authorization", "password", "secret", "token")


def _checkpoint_safe_value(value: Any, *, depth: int = 0) -> Any:
    """Keep durable replay useful while excluding credentials and oversized blobs."""
    if depth > 12:
        return "[depth-limited]"
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for raw_key, raw_value in value.items():
            key = str(raw_key)
            lowered = key.lower().replace("-", "_")
            if lowered == "data_base64" or any(
                part in lowered for part in _CHECKPOINT_SECRET_KEY_PARTS
            ):
                result[key] = _CHECKPOINT_REDACTED_VALUE
            else:
                result[key] = _checkpoint_safe_value(raw_value, depth=depth + 1)
        return result
    if isinstance(value, (list, tuple)):
        return [_checkpoint_safe_value(item, depth=depth + 1) for item in value[:200]]
    if isinstance(value, str):
        return value if len(value) <= 32_000 else f"{value[:32_000]}\n[truncated]"
    if value is None or isinstance(value, (bool, int, float)):
        return value
    if hasattr(value, "model_dump"):
        return _checkpoint_safe_value(value.model_dump(mode="json"), depth=depth + 1)
    return str(value)


def _checkpoint_current_file_context(request: Any) -> dict[str, Any] | None:
    current_file = getattr(request, "current_file", None)
    if current_file is None:
        return None
    return {
        "path": str(getattr(current_file, "path", "") or ""),
        "language_id": str(getattr(current_file, "language_id", "") or ""),
        "selection_range": str(getattr(current_file, "selection_range", "") or ""),
        "diagnostics": _checkpoint_safe_value(getattr(current_file, "diagnostics", []) or []),
    }


MAX_RESIDENT_SESSIONS = 64


@dataclass
class SessionState:
    session_id: str
    workspace_id: str
    workspace_name: str
    snapshot: WorkbenchSnapshot
    title: str = ""
    summary: str = ""


class BoundedSessionDict(dict[str, SessionState]):
    """Thread-safe bounded LRU session dictionary preventing unbounded RAM growth."""

    def __init__(
        self,
        initial: dict[str, SessionState] | None = None,
        *,
        max_entries: int = MAX_RESIDENT_SESSIONS,
        on_evict: Callable[[SessionState], None] | None = None,
        is_locked: Callable[[str], bool] | None = None,
    ) -> None:
        super().__init__()
        self._lock = threading.RLock()
        self.max_entries = max(4, int(max_entries))
        self._on_evict = on_evict
        self._is_locked = is_locked
        if initial:
            for key, value in initial.items():
                super().__setitem__(key, value)
            self._evict_overflow(protected_key=None)

    def _touch(self, key: str) -> SessionState:
        with self._lock:
            value = super().pop(key)
            super().__setitem__(key, value)
            return value

    def get(self, key: str, default: Any = None) -> Any:
        with self._lock:
            if super().__contains__(key):
                return self._touch(key)
            return default

    def __getitem__(self, key: str) -> SessionState:
        with self._lock:
            if super().__contains__(key):
                return self._touch(key)
            return super().__getitem__(key)

    def __setitem__(self, key: str, value: SessionState) -> None:
        with self._lock:
            if super().__contains__(key):
                super().pop(key)
            super().__setitem__(key, value)
            self._evict_overflow(protected_key=key)

    def __delitem__(self, key: str) -> None:
        with self._lock:
            super().__delitem__(key)

    def __contains__(self, key: object) -> bool:
        with self._lock:
            return super().__contains__(key)

    def __len__(self) -> int:
        with self._lock:
            return super().__len__()

    def pop(self, key: str, *args: Any) -> Any:
        with self._lock:
            return super().pop(key, *args)

    def setdefault(self, key: str, default: Any = None) -> Any:
        with self._lock:
            if super().__contains__(key):
                return self._touch(key)
            super().__setitem__(key, default)
            self._evict_overflow(protected_key=key)
            return default

    def clear(self) -> None:
        with self._lock:
            super().clear()

    def peek(self, key: str, default: Any = None) -> Any:
        """Thread-safe lookup that does not mutate LRU ordering."""
        with self._lock:
            return super().get(key, default)

    def latest(self) -> SessionState | None:
        """Atomically return the most recently touched session."""
        with self._lock:
            keys = list(super().keys())
            if not keys:
                return None
            return super().get(keys[-1])

    def keys(self):
        with self._lock:
            return dict(super().items()).keys()

    def values(self):
        with self._lock:
            return dict(super().items()).values()

    def items(self):
        with self._lock:
            return dict(super().items()).items()

    def __iter__(self) -> Iterator[str]:
        with self._lock:
            snapshot = list(super().keys())
        return iter(snapshot)

    def __reversed__(self) -> Iterator[str]:
        with self._lock:
            snapshot = list(super().keys())
        return reversed(snapshot)

    def copy(self) -> dict[str, SessionState]:
        with self._lock:
            return dict(super().items())

    def popitem(self) -> tuple[str, SessionState]:
        with self._lock:
            return super().popitem()

    def update(self, *args: Any, **kwargs: Any) -> None:
        with self._lock:
            staged: dict[str, SessionState] = {}
            staged.update(*args, **kwargs)
            last_key: str | None = None
            for key, value in staged.items():
                if super().__contains__(key):
                    super().pop(key)
                super().__setitem__(key, value)
                last_key = key
            self._evict_overflow(protected_key=last_key)

    def _evict_overflow(self, *, protected_key: str | None) -> None:
        with self._lock:
            if super().__len__() <= self.max_entries:
                return
            for candidate_key in list(super().keys()):
                if super().__len__() <= self.max_entries:
                    break
                if candidate_key == protected_key:
                    continue
                if self._is_locked is not None and self._is_locked(candidate_key):
                    continue
                victim = super().pop(candidate_key, None)
                if victim is not None and self._on_evict is not None:
                    self._on_evict(victim)

@dataclass
class TrainerRuntime:
    repository: TrainerRepository
    provider_service: ProviderService
    planner_service: PlannerService
    memory_service: MemoryService
    resource_service: ResourceService
    spec_service: SpecService
    evaluator_service: EvaluatorService
    pedagogy_service: PedagogyService = field(default_factory=PedagogyService)
    goal_service: GoalService | None = None
    learner_state_service: LearnerStateService | None = None
    attempt_store: AttemptStore | None = None
    plan_revision_store: PlanRevisionStore | None = None
    resource_version_store: ResourceVersionStore | None = None
    research_database_path: Path | None = None
    research_service: WebResearchService = field(default_factory=WebResearchService)
    research_network_fetch_enabled: bool = False
    sessions: dict[str, SessionState] = field(default_factory=dict)
    #: The provider the UI host last used for each workspace, in memory only.
    #: The sidecar has no provider of its own: the host names one per request.
    #: A lane that by design cannot carry it (the browser side panel, which must
    #: never see a provider key) resolves the workspace's provider from here.
    workspace_provider_services: dict[str, ProviderService] = field(default_factory=dict)
    provider_config: ProviderConfig | None = None
    provider_api_key: str | None = None
    provider_service_cache: dict[str, ProviderService] = field(default_factory=dict)
    # Event-driven library organizer state (see request_organizer_sweep).
    _organizer_loop: asyncio.AbstractEventLoop | None = field(
        default=None, init=False, repr=False, compare=False
    )
    _organizer_sweep_task: asyncio.Task | None = field(
        default=None, init=False, repr=False, compare=False
    )
    _organizer_sweep_pending: bool = field(
        default=False, init=False, repr=False, compare=False
    )
    # Workspaces whose pending resources an event sweep still owes a pass.
    # "" means "resolve the runtime workspace at pass time" (legacy callers).
    _organizer_sweep_workspaces: set[str] = field(
        default_factory=set, init=False, repr=False, compare=False
    )
    # Just-in-time teaching digestion: one queued/in-flight resource set.
    _digest_queued: set[str] = field(default_factory=set, init=False, repr=False, compare=False)
    # Capability observations are request-gating truth, not provider declarations.
    # Keys include only a serialized provider config and a one-way API-key digest.
    provider_capability_cache: dict[str, dict[str, str]] = field(default_factory=dict)
    workspace_paths: dict[str, str] = field(default_factory=dict)
    workspace_authorities: dict[str, "WorkspaceAuthority"] = field(default_factory=dict)
    library_authorities: dict[str, "WorkspaceAuthority"] = field(default_factory=dict)
    # Workspace → monotonically increasing snapshot revision for slim payloads.
    snapshot_revisions: dict[str, int] = field(default_factory=dict)
    sandbox_root_overrides: dict[str, str] = field(default_factory=dict)
    resource_organization_history: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Workspace → pending organize_resources proposal (proposal-first gate).
    # Direct API resourceOrganizationConfirmed without a prior proposal must not commit.
    resource_organization_pending: dict[str, dict[str, Any]] = field(default_factory=dict)
    sandbox_service: SandboxService | None = None
    card_generation_service: CardGenerationService | None = None
    card_router_service: CardRouterService | None = None
    project_provisioning_service: ProjectProvisioningService | None = None
    project_adoption_index_service: ProjectAdoptionIndexService | None = None
    # Opt-in anonymous telemetry (P2 #18): consent + coarse ledger aggregates.
    telemetry_service: TelemetryService | None = None
    event_ledger: EventLedgerService | None = None
    # Browser capture lane (pairing credentials + pending coach drafts). Wired
    # by ``create_app`` from the sidecar data directory; None in test doubles.
    browser_bridge: "BrowserBridgeService | None" = None
    steer_queues: dict[str, list[str]] = field(default_factory=dict)
    # Sessions whose running agent loop will read the queue before its next
    # model call: the only window in which an interjection is accepted, so a
    # queued one is always read by the turn that accepted it.
    steerable_sessions: set[str] = field(default_factory=set)
    # The stream an accepted interjection was typed against, for its record.
    steer_stream_ids: dict[str, str] = field(default_factory=dict)
    sandbox_operation_log: dict[str, dict[str, Any]] = field(default_factory=dict)
    requested_workspace_files: dict[str, list[str]] = field(default_factory=dict)
    generated_images: dict[str, dict[str, Any]] = field(default_factory=dict)
    _steer_guard: Lock = field(default_factory=Lock, repr=False, compare=False)
    _session_locks: dict[str, asyncio.Lock] = field(
        default_factory=dict, init=False, repr=False, compare=False
    )
    _session_locks_guard: Lock = field(
        default_factory=Lock, init=False, repr=False, compare=False
    )
    # Sessions whose lock each running task already holds, so a turn that
    # takes its own session's lock again stays re-entrant. Keyed by task and
    # not by a ContextVar: a stream the client abandons is closed from
    # another task, and a ContextVar token may only be reset in the context
    # that issued it. That reset was refused there; it raised through the
    # cleanup, and the value it meant to undo stayed behind in the request's
    # context, where the next acquisition would have read the lock as held.
    _held_session_locks: WeakKeyDictionary[asyncio.Task[Any] | _NoTask, set[str]] = field(
        default_factory=WeakKeyDictionary, init=False, repr=False, compare=False
    )
    _held_session_locks_guard: Lock = field(
        default_factory=Lock, init=False, repr=False, compare=False
    )
    _workspace_admission_modes: dict[str, str | None] = field(default_factory=dict, init=False, repr=False, compare=False)
    _workspace_admission_state: tuple[int, tuple[int, int, int] | None] = field(default=(0, None), init=False, repr=False, compare=False)
    _workspace_admission_lock: Lock = field(default_factory=Lock, init=False, repr=False, compare=False)

    def set_workspace_admission_mode(self, workspace_id: str, mode: str) -> None:
        normalized_ws, normalized_mode = str(workspace_id or "").strip(), str(mode or "").strip().lower()
        if not normalized_ws or normalized_mode not in {"managed", "browse", "ignored"}:
            return
        canonical = self.repository.resolve_context_id(normalized_ws) or normalized_ws
        # Persist to SQLite first, then invalidate under lock so concurrent writes stay linearizable.
        self.repository.save_workspace_admission_mode(normalized_ws, normalized_mode)
        if canonical != normalized_ws:
            self.repository.save_workspace_admission_mode(canonical, normalized_mode)
        with self._workspace_admission_lock:
            epoch, _ = self._workspace_admission_state
            self._workspace_admission_modes.clear()
            self._workspace_admission_state = (epoch + 1, sqlite_state_token(self.repository))

    def get_workspace_admission_mode(self, workspace_id: str) -> str | None:
        normalized_ws = str(workspace_id or "").strip()
        if not normalized_ws:
            return None
        with self._workspace_admission_lock:
            epoch, cached_token = self._workspace_admission_state
            db_token = sqlite_state_token(self.repository)
            if cached_token != db_token:
                self._workspace_admission_modes.clear()
                self._workspace_admission_state = (epoch, db_token)
            if normalized_ws in self._workspace_admission_modes:
                return self._workspace_admission_modes[normalized_ws]
            state_snapshot = (epoch, db_token)
        canonical = self.repository.resolve_context_id(normalized_ws) or normalized_ws
        stored, matched = None, normalized_ws
        for candidate in dict.fromkeys((normalized_ws, canonical)):
            value = self.repository.load_workspace_admission_mode(candidate)
            if value is not None:
                stored, matched = value, candidate
                break
        with self._workspace_admission_lock:
            if self._workspace_admission_state == state_snapshot and sqlite_state_token(self.repository) == db_token:
                self._cache_workspace_admission_mode(normalized_ws, stored)
                if stored is not None and matched != normalized_ws:
                    self._cache_workspace_admission_mode(matched, stored)
        return stored

    def _cache_workspace_admission_mode(self, workspace_id: str, mode: str | None) -> None:
        """Memoize one bounded lookup; SQLite remains the authoritative source."""
        if len(self._workspace_admission_modes) >= _ADMISSION_MODE_CACHE_MAX_ENTRIES:
            self._workspace_admission_modes.clear()
        self._workspace_admission_modes[workspace_id] = mode

    def _session_locks_held_here(self) -> set[str]:
        """The sessions whose lock the current task holds, created on first use."""

        task: asyncio.Task[Any] | _NoTask = asyncio.current_task() or _NO_TASK
        with self._held_session_locks_guard:
            held = self._held_session_locks.get(task)
            if held is None:
                held = set()
                self._held_session_locks[task] = held
            return held

    @asynccontextmanager
    async def acquire_session_lock(self, session_id: str | None):
        """Serialize concurrent turns on the same session while staying task-reentrant."""
        key = str(session_id or "").strip()
        held = self._session_locks_held_here()
        if not key or key in held:
            yield
            return
        with self._session_locks_guard:
            lock = self._session_locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._session_locks[key] = lock
        async with lock:
            with self._held_session_locks_guard:
                held.add(key)
            try:
                yield
            finally:
                with self._held_session_locks_guard:
                    held.discard(key)
                # A turn that never reached a loop boundary — the plain lane
                # has none — or one that broke off, must not hand an unread
                # interjection to the next turn of this session behind the
                # learner's back. It stays in the transcript, marked unread, so
                # nothing typed is lost and the order is the truth. Done under
                # the lock, before another turn can take it over.
                with self._steer_guard:
                    self.steerable_sessions.discard(key)
                unread = self.drain_steer_messages(key)
                self.record_steered_messages(key, unread, consumed=False)

    def is_turn_in_flight(self, session_id: str | None) -> bool:
        """Whether a turn currently holds this session's lock."""
        key = str(session_id or "").strip()
        return bool(key) and self._is_session_locked(key)

    def enqueue_steer_message(self, session_id: str, text: str) -> bool:
        key = str(session_id or "").strip()
        cleaned = str(text or "").strip()
        if not key or not cleaned:
            return False
        with self._steer_guard:
            self.steer_queues.setdefault(key, []).append(cleaned)
        return True

    def set_steerable(self, session_id: str, steerable: bool) -> None:
        """The agent loop's running tool batch will read the queue before its
        next model call; only then is an interjection accepted."""
        key = str(session_id or "").strip()
        if not key:
            return
        with self._steer_guard:
            if steerable:
                self.steerable_sessions.add(key)
            else:
                self.steerable_sessions.discard(key)

    def accepts_steer(self, session_id: str | None) -> bool:
        """Whether a turn holds this session and is inside a window that reads the queue."""
        key = str(session_id or "").strip()
        if not key:
            return False
        with self._steer_guard:
            steerable = key in self.steerable_sessions
        return steerable and self._is_session_locked(key)

    def note_steer_stream(self, session_id: str, stream_id: str) -> None:
        key = str(session_id or "").strip()
        stream = str(stream_id or "").strip()
        if not key or not stream:
            return
        with self._steer_guard:
            self.steer_stream_ids[key] = stream

    def _peek_session(self, session_id: str) -> SessionState | None:
        if isinstance(self.sessions, BoundedSessionDict):
            return self.sessions.peek(session_id)
        return dict.get(self.sessions, session_id)

    def record_steered_messages(self, session_id: str, texts: list[str], *, consumed: bool) -> None:
        """Write interjections into the transcript, in order, from the loop's own thread.

        A consumed one was read before the reply continued; an unread one was
        accepted but the turn ended first, and says so instead of pretending
        the reply saw it.
        """
        key = str(session_id or "").strip()
        state = self._peek_session(key)
        if state is None:
            return
        with self._steer_guard:
            stream_id = self.steer_stream_ids.pop(key, "")
        written = False
        for text in texts:
            cleaned = str(text or "").strip()
            if not cleaned:
                continue
            state.snapshot.messages.append(
                ChatMessage(
                    id=f"message-{uuid4().hex[:10]}",
                    role="user",
                    content=cleaned,
                    timestamp=datetime.now(UTC),
                    metadata={"steer": True, "consumed": consumed, "stream_id": stream_id or None},
                )
            )
            written = True
        if written:
            self.save_session_state(key)

    def mark_steered_unread(self, session_id: str, texts: list[str]) -> None:
        """Interjections the turn read, but that no reply followed.

        The reply ended on the answer that came before them, so they must not
        read as addressed. They stay in the transcript, in order, as written.
        """
        key = str(session_id or "").strip()
        state = self._peek_session(key)
        if state is None:
            return
        pending = {str(text or "").strip() for text in texts if str(text or "").strip()}
        flipped = False
        for message in reversed(state.snapshot.messages):
            if not pending:
                break
            content = str(message.content or "").strip()
            if (
                message.role == "user"
                and message.metadata.get("steer") is True
                and message.metadata.get("consumed") is True
                and content in pending
            ):
                message.metadata["consumed"] = False
                pending.discard(content)
                flipped = True
        if flipped:
            self.save_session_state(key)

    def remember_requested_workspace_file(self, workspace_id: str | None, path: str) -> None:
        key = str(workspace_id or "").strip()
        relative = str(path or "").replace("\\", "/").lstrip("./").strip()
        if not key or not relative:
            return
        current = self.requested_workspace_files.setdefault(key, [])
        if relative not in current:
            current.append(relative)

    def requested_workspace_file_paths(self, workspace_id: str | None) -> list[str]:
        key = str(workspace_id or "").strip()
        if not key:
            return []
        return list(self.requested_workspace_files.get(key) or [])

    def fulfill_requested_workspace_files(
        self, workspace_id: str | None, present: object = None
    ) -> None:
        key = str(workspace_id or "").strip()
        if not key:
            return
        pending = self.requested_workspace_files.get(key) or []
        if not pending:
            return
        present_paths = {
            str(item or "").replace("\\", "/").lstrip("./").strip()
            for item in cast("Iterable[object]", present or [])
            if str(item or "").strip()
        }
        remaining = [path for path in pending if path not in present_paths]
        if remaining:
            self.requested_workspace_files[key] = remaining
        else:
            self.requested_workspace_files.pop(key, None)

    def drain_steer_messages(self, session_id: str) -> list[str]:
        key = str(session_id or "").strip()
        if not key:
            return []
        with self._steer_guard:
            queued = self.steer_queues.pop(key, None) or []
        return [str(item).strip() for item in queued if str(item).strip()]

    def _is_session_locked(self, session_id: str) -> bool:
        with self._session_locks_guard:
            lock = self._session_locks.get(session_id)
        return bool(lock is not None and lock.locked())

    def _persist_evicted_session(self, state: SessionState) -> None:
        try:
            self._persist_session(state)
        except Exception:
            logger.warning("[runtime] cold session persist on eviction failed", exc_info=True)

    def __post_init__(self) -> None:
        if self.event_ledger is not None and getattr(self.memory_service, "_event_ledger", None) is None:
            self.memory_service._event_ledger = self.event_ledger
        if self.attempt_store is not None and getattr(self.memory_service, "_attempt_store", None) is None:
            self.memory_service._attempt_store = self.attempt_store
        self.memory_service.set_library_root_resolver(self.resolve_library_carrier_root)
        if not isinstance(self.sessions, BoundedSessionDict):
            self.sessions = BoundedSessionDict(
                self.sessions,
                max_entries=MAX_RESIDENT_SESSIONS,
                on_evict=self._persist_evicted_session,
                is_locked=self._is_session_locked,
            )
        if self.goal_service is None:
            self.goal_service = GoalService(self.repository, event_ledger=self.event_ledger)
        if self.learner_state_service is None:
            self.learner_state_service = LearnerStateService(
                self.repository,
                self.memory_service,
                self.goal_service,
                self.attempt_store,
            )
        if self.provider_config is not None or self.provider_api_key is not None:
            self.provider_service = ProviderService(
                config=self.provider_config,
                api_key=self.provider_api_key,
            )
        if self.research_database_path is not None:
            self.research_service = WebResearchService(
                database_path=self.research_database_path,
                network_enabled=self.research_network_fetch_enabled,
            )
        elif self.research_network_fetch_enabled and not self.research_service.network_enabled:
            self.research_service = WebResearchService(
                database_path=getattr(self.research_service, "database_path", None),
                network_enabled=True,
            )
        if self.project_provisioning_service is None:
            self.project_provisioning_service = ProjectProvisioningService(
                repository=self.repository,
                memory_service=self.memory_service,
                planner_service=self.planner_service,
            )
        if self.project_adoption_index_service is None:
            self.project_adoption_index_service = ProjectAdoptionIndexService()

    def goals(self) -> GoalService:
        """GoalService is always available after construction."""
        if self.goal_service is None:
            self.goal_service = GoalService(self.repository, event_ledger=self.event_ledger)
        if self.learner_state_service is None:
            self.learner_state_service = LearnerStateService(
                self.repository,
                self.memory_service,
                self.goal_service,
                self.attempt_store,
            )
        return self.goal_service

    def publish_goal(self, workspace_id: str) -> None:
        """Push the workspace's current goal into every live session snapshot."""
        goal = self.goals().current(workspace_id)
        for state in self.sessions.values():
            if state.workspace_id != workspace_id:
                continue
            state.snapshot.goal = deepcopy(goal)
            self.save_session_state(state.session_id)

    def _persist_session(self, state: SessionState) -> None:
        payload: dict[str, Any] = {
            "session_id": state.session_id,
            "workspace_id": state.workspace_id,
            "workspace_name": state.workspace_name,
            "snapshot": state.snapshot.model_dump(mode="json"),
        }
        if state.title.strip():
            payload["title"] = state.title.strip()
        if state.summary.strip():
            payload["summary"] = state.summary.strip()
        self.repository.save_session(
            state.session_id,
            state.workspace_id,
            payload,
        )

    def _restore_session(self, payload: dict[str, Any]) -> SessionState | None:
        session_id = str(payload.get("session_id") or "").strip()
        workspace_id = (
            self.repository.resolve_context_id(payload.get("workspace_id"))
            or str(payload.get("workspace_id") or "").strip()
        )
        workspace_name = (
            str(payload.get("workspace_name") or DEFAULT_WORKSPACE_NAME).strip()
            or DEFAULT_WORKSPACE_NAME
        )
        snapshot_payload = payload.get("snapshot")
        if not session_id or not workspace_id or not isinstance(snapshot_payload, dict):
            return None
        snapshot = WorkbenchSnapshot.model_validate(snapshot_payload)
        snapshot.context_id = workspace_id
        snapshot.memory = self.memory_service.snapshot(workspace_id)
        snapshot.profile = self.memory_service.effective_profile(workspace_id)
        self.hydrate_plan_context(snapshot, workspace_id)
        snapshot.goal = self.goals().current(workspace_id)
        provisioning = self.repository.get_project_provisioning(workspace_id)
        if provisioning is not None and provisioning.agent_session_id == session_id:
            self.register_workspace_path(workspace_id, provisioning.project_path)
        return SessionState(
            session_id=session_id,
            workspace_id=workspace_id,
            workspace_name=workspace_name,
            snapshot=snapshot,
            title=str(payload.get("title") or "").strip(),
            summary=str(payload.get("summary") or "").strip(),
        )

    def rename_session(
        self,
        session_id: str,
        *,
        workspace_id: str | None = None,
        title: str | None = None,
        summary: str | None = None,
    ) -> SessionState | None:
        """Persist an explicit custom title/summary for an existing session."""
        cleaned_session_id = str(session_id or "").strip()
        if not cleaned_session_id:
            return None
        resolved_workspace = (
            self.repository.resolve_context_id(workspace_id) or str(workspace_id).strip()
            if workspace_id
            else None
        )
        state = self.sessions.get(cleaned_session_id)
        if state is None:
            stored = self.repository.load_session(cleaned_session_id)
            if stored is None:
                return None
            state = self._restore_session(stored)
            if state is None:
                return None
            self.sessions[state.session_id] = state
        if resolved_workspace and state.workspace_id != resolved_workspace:
            return None
        cleaned_title = str(title or "").strip()[:240]
        cleaned_summary = str(summary or "").strip()[:240]
        resolved_label = cleaned_title or cleaned_summary
        if not resolved_label:
            raise ValueError("A non-empty title or summary is required.")
        state.title = cleaned_title or resolved_label
        state.summary = cleaned_summary or resolved_label
        self._persist_session(state)
        return state

    def delete_session(
        self,
        session_id: str,
        *,
        workspace_id: str | None = None,
        active_session_id: str | None = None,
        lock_held: bool = False,
    ) -> tuple[bool, str | None, str | None]:
        """Delete a session + its messages/checkpoints and pick the next active session."""
        cleaned_session_id = str(session_id or "").strip()
        if not cleaned_session_id:
            return False, None, None
        resolved_workspace = (
            self.repository.resolve_context_id(workspace_id) or str(workspace_id).strip()
            if workspace_id
            else None
        )
        state = self.sessions.get(cleaned_session_id)
        stored_ws: str | None = state.workspace_id if state is not None else None
        if stored_ws is None:
            stored = self.repository.load_session(cleaned_session_id)
            if stored is None:
                return False, None, None
            raw_ws = str(stored.get("workspace_id") or "").strip()
            stored_ws = self.repository.resolve_context_id(raw_ws) or raw_ws
        if not stored_ws:
            return False, None, None
        if resolved_workspace and stored_ws != resolved_workspace:
            return False, None, None
        if not lock_held and self.is_turn_in_flight(cleaned_session_id):
            raise RuntimeError("session_in_flight")

        deleted_from_db = self.repository.delete_session(
            cleaned_session_id,
            workspace_id=stored_ws,
        )
        existed_in_ram = self.sessions.pop(cleaned_session_id, None) is not None
        if not deleted_from_db and not existed_in_ram:
            return False, None, None
        with self._steer_guard:
            self.steer_queues.pop(cleaned_session_id, None)
            self.steerable_sessions.discard(cleaned_session_id)
        # Clean any session-scoped transcript mirror in structured memory.
        try:
            structured = self.memory_service._structured_for(stored_ws)  # noqa: SLF001
            if cleaned_session_id in getattr(structured, "_sessions", {}):
                structured._sessions.pop(cleaned_session_id, None)  # noqa: SLF001
                self.memory_service._persist_structured(stored_ws)  # noqa: SLF001
        except Exception:  # noqa: BLE001
            logger.debug("Optional structured session cleanup skipped for %s", cleaned_session_id)

        cleaned_active = str(active_session_id or "").strip()
        next_active_session_id: str | None = None
        if cleaned_active and cleaned_active != cleaned_session_id:
            candidate_state = self.sessions.get(cleaned_active)
            if candidate_state is not None and candidate_state.workspace_id == stored_ws:
                next_active_session_id = cleaned_active
            else:
                stored_active = self.repository.load_session(cleaned_active)
                if stored_active is not None:
                    active_ws = (
                        self.repository.resolve_context_id(stored_active.get("workspace_id"))
                        or str(stored_active.get("workspace_id") or "").strip()
                    )
                    if active_ws == stored_ws:
                        next_active_session_id = cleaned_active

        if next_active_session_id is None:
            latest_payload = self.repository.load_latest_session_for_workspace(stored_ws)
            if isinstance(latest_payload, dict):
                restored = self._restore_session(latest_payload)
                if restored is not None:
                    self.sessions[restored.session_id] = restored
                    next_active_session_id = restored.session_id
            if next_active_session_id is None:
                for candidate in reversed(list(self.sessions.values())):
                    if candidate.workspace_id == stored_ws:
                        next_active_session_id = candidate.session_id
                        break

        return True, stored_ws, next_active_session_id

    def start_session(self, workspace_id: str, workspace_name: str) -> SessionState:
        workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        session_id = f"session-{uuid4().hex[:10]}"
        snapshot = WorkbenchSnapshot(
            contextId=workspace_id,
            memory=self.memory_service.snapshot(workspace_id),
            goal=self.goals().current(workspace_id),
        )
        self.hydrate_plan_context(snapshot, workspace_id)
        state = SessionState(
            session_id=session_id,
            workspace_id=workspace_id,
            workspace_name=workspace_name,
            snapshot=snapshot,
        )
        self.sessions[session_id] = state
        self._persist_session(state)
        return state

    def get_session(self, session_id: str) -> SessionState | None:
        return self.sessions.get(session_id)

    def latest_session(self) -> SessionState | None:
        if isinstance(self.sessions, BoundedSessionDict):
            return self.sessions.latest()
        latest_session_id = next(reversed(self.sessions), None)
        if latest_session_id is None:
            return None
        return self.sessions.get(latest_session_id)

    def save_session_state(self, session_id: str) -> None:
        state = self._peek_session(session_id)
        if state is None:
            return
        self._persist_session(state)

    def refresh_workspace_sessions(self, workspace_id: str) -> int:
        """Refresh active session snapshots after a resource or memory mutation."""

        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        matching_states = [
            state for state in self.sessions.values() if state.workspace_id == resolved_workspace_id
        ]
        if not matching_states:
            return 0

        # Read workspace-level state once; each session receives independent copies so
        # later session-local mutations cannot alter another session's snapshot.
        memory = self.memory_service.snapshot(resolved_workspace_id)
        profile = self.memory_service.effective_profile(resolved_workspace_id)
        workspace_snapshot = WorkbenchSnapshot(
            contextId=resolved_workspace_id,
            memory=memory,
            profile=profile,
            goal=self.goals().current(resolved_workspace_id),
        )
        self.hydrate_plan_context(workspace_snapshot, resolved_workspace_id)

        for state in matching_states:
            state.snapshot.context_id = resolved_workspace_id
            state.snapshot.memory = deepcopy(workspace_snapshot.memory)
            state.snapshot.profile = deepcopy(workspace_snapshot.profile)
            state.snapshot.plan = deepcopy(workspace_snapshot.plan)
            state.snapshot.goal = deepcopy(workspace_snapshot.goal)
            state.snapshot.global_plan = deepcopy(workspace_snapshot.global_plan)
            state.snapshot.project_plan_link = deepcopy(workspace_snapshot.project_plan_link)
            self.save_session_state(state.session_id)
        return len(matching_states)

    @staticmethod
    def _validate_agent_checkpoint_id(checkpoint_id: str) -> str:
        normalized = checkpoint_id.strip()
        if not AGENT_CHECKPOINT_ID_PATTERN.fullmatch(normalized):
            raise ValueError("Checkpoint id is invalid.")
        return normalized

    @staticmethod
    def _validate_checkpoint_workspace_id(workspace_id: str) -> str:
        normalized = workspace_id.strip()
        if not normalized or len(normalized) > 256 or "\x00" in normalized:
            raise ValueError("Workspace id is invalid.")
        return normalized

    def record_agent_turn_checkpoint(
        self,
        *,
        state: SessionState,
        request: Any,
        assistant_reply: Any,
        agent_meta: dict[str, Any],
        coach_turn_data: dict[str, Any] | None,
    ) -> dict[str, Any]:
        """Persist the completed turn after all visible-response repairs have run."""
        checkpoint_id = f"agent-turn-{uuid4().hex}"
        created_at = utc_now_iso()
        context_id = str(getattr(state.snapshot, "context_id", "") or state.workspace_id).strip()
        current_task = getattr(state.snapshot, "current_task", None)
        plan = getattr(state.snapshot, "plan", None)
        raw_turn_summary = (coach_turn_data or {}).get("coach_turn")
        model_dump = getattr(raw_turn_summary, "model_dump", None)
        if callable(model_dump):
            turn_summary = model_dump(mode="json")
        elif isinstance(raw_turn_summary, dict):
            turn_summary = dict(raw_turn_summary)
        else:
            turn_summary = {}
        steps = agent_meta.get("steps") if isinstance(agent_meta.get("steps"), list) else []
        tool_events = (
            agent_meta.get("tool_events") if isinstance(agent_meta.get("tool_events"), list) else []
        )
        stop_reason = str(agent_meta.get("stop_reason") or "").strip()
        from ..features.coach.telemetry import derive_fresh_resume_thread
        fresh_resume = derive_fresh_resume_thread(existing_resume_thread=str(agent_meta.get("resume_thread") or "").strip(), request_message=str(getattr(request, "message", "") or ""), messages=list(getattr(state.snapshot, "messages", []) or []), summary=str(agent_meta.get("summary") or ""), next_step=str(agent_meta.get("next_step") or ""))
        next_step_text = str(agent_meta.get("next_step") or "").strip()
        recovery = {"stop_reason": stop_reason, "recovered_stop_reason": str(agent_meta.get("recovered_stop_reason") or "").strip(), "fell_back": bool(agent_meta.get("fell_back")), "local_sequence_fallback": bool(agent_meta.get("local_sequence_fallback")), "resume_thread": fresh_resume, "next_step": next_step_text, "recovery_available": bool(fresh_resume or next_step_text)}
        checkpoint = {
            "checkpoint_id": checkpoint_id,
            "version": 1,
            "created_at": created_at,
            "workspace_id": state.workspace_id,
            "session_id": state.session_id,
            "context_id": context_id,
            "session": {
                "session_id": state.session_id,
                "workspace_name": state.workspace_name,
            },
            "context": {
                "active_view": str(getattr(request, "active_view", "") or ""),
                "active_panel": str(getattr(state.snapshot, "active_panel", "") or ""),
                "plan_id": str(getattr(plan, "id", "") or ""),
                "current_task": {
                    "id": str(getattr(current_task, "id", "") or ""),
                    "title": str(getattr(current_task, "title", "") or ""),
                },
                "current_file": _checkpoint_current_file_context(request),
            },
            "request": {
                "message": str(getattr(request, "message", "") or ""),
                "response_language": str(getattr(request, "response_language", "") or ""),
                "answer_mode": str(getattr(request, "answer_mode", "") or ""),
                "resource_ids": _checkpoint_safe_value(getattr(request, "resource_ids", []) or []),
                "attachments": [
                    {
                        "id": str(getattr(item, "id", "") or ""),
                        "kind": str(getattr(item, "kind", "") or ""),
                        "name": str(getattr(item, "name", "") or ""),
                    }
                    for item in list(getattr(request, "attachments", []) or [])[:20]
                ],
            },
            "trace": {
                "steps": _checkpoint_safe_value(steps),
                "tool_events": _checkpoint_safe_value(tool_events),
            },
            "final": {
                "message_id": str(getattr(assistant_reply, "id", "") or ""),
                "content": str(getattr(assistant_reply, "content", "") or ""),
                "created_at": str(getattr(assistant_reply, "created_at", "") or ""),
                "coach_turn": _checkpoint_safe_value(turn_summary),
                "agent_meta": _checkpoint_safe_value(agent_meta),
            },
            "recovery": recovery,
        }
        safe_checkpoint = _checkpoint_safe_value(checkpoint)

        def _record_checkpoint_event(tx: Any = None) -> None:
            if self.event_ledger is None:
                return
            self.event_ledger.record_event(
                EVENT_AGENT_TURN_CHECKPOINTED,
                actor="trainer",
                scope="agent_checkpoint",
                project_id=state.workspace_id,
                workspace_id=state.workspace_id,
                payload_ref={
                    "checkpoint_id": checkpoint_id,
                    "session_id": state.session_id,
                    "stop_reason": stop_reason,
                },
                after_state_ref={"recovery_available": recovery["recovery_available"]},
                reversibility="append_only",
                audit_note="Persisted a replay-only agent turn checkpoint.",
                transaction=tx,
            )

        persistent_ledger = (
            self.event_ledger is not None and self.event_ledger.has_persistent_store
        )
        self.repository.save_agent_turn_checkpoint(
            checkpoint_id=checkpoint_id,
            workspace_id=state.workspace_id,
            session_id=state.session_id,
            context_id=context_id,
            created_at=created_at,
            payload=safe_checkpoint,
            on_commit_in_tx=_record_checkpoint_event if persistent_ledger else None,
        )
        if self.event_ledger is not None and not persistent_ledger:
            _record_checkpoint_event(None)
        return safe_checkpoint

    def list_agent_turn_checkpoints(
        self,
        *,
        workspace_id: str,
        session_id: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        requested_workspace_id = self._validate_checkpoint_workspace_id(workspace_id)
        resolved_workspace_id = (
            self.repository.resolve_context_id(requested_workspace_id) or requested_workspace_id
        )
        if session_id and "\x00" in session_id:
            raise ValueError("Session id is invalid.")
        records = self.repository.list_agent_turn_checkpoints(
            resolved_workspace_id,
            session_id=session_id.strip() if session_id else None,
            limit=limit,
        )
        return [
            {
                "checkpoint_id": str(record.get("checkpoint_id") or ""),
                "created_at": str(record.get("created_at") or ""),
                "session_id": str(record.get("session_id") or ""),
                "context_id": str(record.get("context_id") or ""),
                "stop_reason": str(
                    (record.get("recovery") or {}).get("stop_reason")
                    if isinstance(record.get("recovery"), dict)
                    else ""
                ),
                "next_step": str(
                    (record.get("recovery") or {}).get("next_step")
                    if isinstance(record.get("recovery"), dict)
                    else ""
                ),
                "recovery_available": bool(
                    (record.get("recovery") or {}).get("recovery_available")
                    if isinstance(record.get("recovery"), dict)
                    else False
                ),
            }
            for record in records
        ]

    def read_agent_turn_checkpoint(
        self,
        *,
        checkpoint_id: str,
        workspace_id: str,
        session_id: str | None = None,
    ) -> dict[str, Any] | None:
        normalized_id = self._validate_agent_checkpoint_id(checkpoint_id)
        requested_workspace_id = self._validate_checkpoint_workspace_id(workspace_id)
        resolved_workspace_id = (
            self.repository.resolve_context_id(requested_workspace_id) or requested_workspace_id
        )
        checkpoint = self.repository.load_agent_turn_checkpoint(
            normalized_id, resolved_workspace_id
        )
        if checkpoint is None:
            return None
        if (
            str(checkpoint.get("checkpoint_id") or "") != normalized_id
            or str(checkpoint.get("workspace_id") or "") != resolved_workspace_id
        ):
            raise ValueError("Checkpoint data is invalid.")
        if session_id and str(checkpoint.get("session_id") or "") != session_id.strip():
            raise PermissionError("Checkpoint does not belong to this session.")
        return checkpoint

    def replay_agent_turn_checkpoint(
        self,
        *,
        checkpoint_id: str,
        workspace_id: str,
        session_id: str | None = None,
    ) -> dict[str, Any] | None:
        """Return a stored trace only. This method never invokes providers or tools."""
        checkpoint = self.read_agent_turn_checkpoint(
            checkpoint_id=checkpoint_id,
            workspace_id=workspace_id,
            session_id=session_id,
        )
        if checkpoint is None:
            return None
        return {
            "mode": "stored_trace",
            "replayed": True,
            "executed": False,
            "checkpoint": checkpoint,
        }

    def prepare_agent_turn_resume(
        self,
        *,
        checkpoint_id: str,
        workspace_id: str,
        session_id: str | None = None,
    ) -> dict[str, Any] | None:
        """Restore local session availability and return the saved next step, without execution."""
        checkpoint = self.read_agent_turn_checkpoint(
            checkpoint_id=checkpoint_id,
            workspace_id=workspace_id,
            session_id=session_id,
        )
        if checkpoint is None:
            return None
        checkpoint_session_id = str(checkpoint.get("session_id") or "").strip()
        persisted_session = self.repository.load_session(checkpoint_session_id)
        if persisted_session is None:
            raise ValueError("The checkpoint session is no longer available.")
        restored = self._restore_session(persisted_session)
        if restored is None or restored.workspace_id != str(checkpoint.get("workspace_id") or ""):
            raise ValueError("The checkpoint session cannot be restored safely.")
        self.sessions[restored.session_id] = restored
        raw_recovery = checkpoint.get("recovery")
        recovery: dict[str, Any] = raw_recovery if isinstance(raw_recovery, dict) else {}
        return {
            "checkpoint_id": str(checkpoint.get("checkpoint_id") or ""),
            "session_id": restored.session_id,
            "workspace_id": restored.workspace_id,
            "context_id": str(checkpoint.get("context_id") or ""),
            "resume_thread": str(recovery.get("resume_thread") or ""),
            "next_step": str(recovery.get("next_step") or ""),
            "requires_new_turn": True,
            "executed": False,
        }

    def hydrate_plan_context(
        self, snapshot: WorkbenchSnapshot, workspace_id: str
    ) -> WorkbenchSnapshot:
        """Refresh the authoritative project plan, global plan, and their current link.

        Empty / recovered-without-plan restore must not resurrect leftover stored
        formal plan as live. Live only when recovered runtime already carries a
        matching plan_id (leftover stays stored either way).
        """
        latest = stamp_produced_workspace_record(
            self.repository.get_latest_plan(workspace_id),
            workspace_id,
        )
        leftover_plan, leftover_runtime, _leftover_task = (
            self.memory_service._leftover_persist_context(workspace_id)
        )
        # leftover_formal_plan_is_live_for_fill treats no-runtime as first-persist
        # live; hydrate/start must fail closed instead of auto-binding leftover.
        live_plan = bool(leftover_runtime) and leftover_formal_plan_is_live_for_fill(
            plan=leftover_plan or latest,
            runtime=leftover_runtime,
            existing=leftover_runtime,
        )
        snapshot.plan = latest if live_plan else None
        snapshot.global_plan = self.repository.get_default_global_plan()
        current_plan = snapshot.plan
        snapshot.project_plan_link = (
            self.repository.get_global_plan_project_link(
                snapshot.global_plan.id,
                workspace_id,
                current_plan.id,
            )
            if snapshot.global_plan is not None and current_plan is not None and current_plan.id
            else None
        )
        snapshot.global_user_profile = (
            snapshot.memory.global_user_profile
            or self.memory_service.global_user_profile()
        )
        snapshot.user_relationship_maturity = (
            snapshot.memory.user_relationship_maturity
            or self.memory_service.user_relationship_maturity()
        )
        effective_profile = self.memory_service.effective_profile(workspace_id)
        if effective_profile is not None:
            snapshot.profile = effective_profile
        return snapshot

    def resolve_workspace_id(
        self, session_id: str | None = None, workspace_id: str | None = None
    ) -> str:
        explicit_workspace_id = (workspace_id or "").strip()
        if explicit_workspace_id:
            return (
                self.repository.resolve_context_id(explicit_workspace_id) or explicit_workspace_id
            )
        if session_id:
            state = self.get_session(session_id)
            if state:
                return state.workspace_id
            restored_payload = self.repository.load_session(session_id)
            if restored_payload:
                restored = self._restore_session(restored_payload)
                if restored is not None:
                    self.sessions[session_id] = restored
                    return restored.workspace_id
        latest = self.latest_session()
        if latest:
            return latest.workspace_id
        return DEFAULT_WORKSPACE_ID

    def resolve_workspace_id_for_write(
        self, session_id: str | None = None, workspace_id: str | None = None
    ) -> str:
        """Resolve the workspace for a trust-sensitive write — no silent fallback.

        Unlike :meth:`resolve_workspace_id`, this never lands the write in the
        latest session's workspace or ``DEFAULT_WORKSPACE_ID``: when the binding
        cannot be established truthfully the caller must refuse the write
        instead of risking evidence mis-attribution. An explicit
        ``workspace_id`` must also agree with the session's workspace when that
        session is known.
        """
        explicit_workspace_id = (workspace_id or "").strip()
        session_workspace: str | None = None
        requested_session_id = (session_id or "").strip()
        if requested_session_id:
            state = self.get_session(requested_session_id)
            if state is None:
                restored_payload = self.repository.load_session(requested_session_id)
                if restored_payload:
                    restored = self._restore_session(restored_payload)
                    if restored is not None:
                        self.sessions[requested_session_id] = restored
                        state = restored
            if state is not None:
                session_workspace = state.workspace_id
        if explicit_workspace_id:
            resolved_explicit = (
                self.repository.resolve_context_id(explicit_workspace_id) or explicit_workspace_id
            )
            if session_workspace is not None and session_workspace != resolved_explicit:
                raise WorkspaceBindingError(
                    "workspace_session_mismatch",
                    "The explicit workspace_id does not match the session's workspace binding.",
                )
            return resolved_explicit
        if session_workspace is not None:
            return session_workspace
        raise WorkspaceBindingError(
            "workspace_binding_unavailable",
            "A trust-sensitive write requires a known session or an explicit workspace_id; "
            "refusing the silent fallback workspace.",
        )

    def restore_latest_session_for_workspace(self, workspace_id: str) -> SessionState | None:
        workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        preferred_session_id = self.memory_service.latest_session_id_for_workspace(workspace_id)
        if preferred_session_id:
            restored_payload = self.repository.load_session(preferred_session_id)
            if restored_payload:
                restored = self._restore_session(restored_payload)
                if restored is not None:
                    self.sessions[restored.session_id] = restored
                    return restored
        restored_payload = self.repository.load_latest_session_for_workspace(workspace_id)
        if not restored_payload:
            return None
        restored = self._restore_session(restored_payload)
        if restored is None:
            return None
        self.sessions[restored.session_id] = restored
        return restored

    def restore_session_for_workspace(
        self,
        workspace_id: str,
        session_id: str,
    ) -> SessionState | None:
        """Restore one named session of this workspace.

        A caller that names a session (the browser history does) gets that
        session back, not the workspace's most recent one. A session that
        belongs to another workspace is refused: the restore stays inside the
        workspace boundary.
        """
        requested = str(session_id or "").strip()
        if not requested:
            return None
        resolved_workspace = self.repository.resolve_context_id(workspace_id) or workspace_id
        payload = self.repository.load_session(requested)
        if not payload:
            return None
        payload_workspace = (
            self.repository.resolve_context_id(payload.get("workspace_id"))
            or str(payload.get("workspace_id") or "").strip()
        )
        if payload_workspace != resolved_workspace:
            return None
        restored = self._restore_session(payload)
        if restored is None:
            return None
        self.sessions[restored.session_id] = restored
        return restored

    def next_snapshot_revision(self, workspace_id: str) -> int:
        """Bump and return the workspace snapshot revision (slim-payload support)."""
        next_revision = self.snapshot_revisions.get(workspace_id, 0) + 1
        self.snapshot_revisions[workspace_id] = next_revision
        return next_revision

    def snapshot_revision(self, workspace_id: str) -> int:
        return self.snapshot_revisions.get(workspace_id, 0)

    def ensure_session(
        self,
        session_id: str | None,
        workspace_id: str | None = None,
        workspace_name: str = DEFAULT_WORKSPACE_NAME,
    ) -> SessionState:
        explicit_workspace_id = (
            self.repository.resolve_context_id(workspace_id) or (workspace_id or "").strip()
        )
        if session_id and session_id in self.sessions:
            state = self.sessions[session_id]
            if not explicit_workspace_id or state.workspace_id == explicit_workspace_id:
                return state
        if session_id:
            restored_payload = self.repository.load_session(session_id)
            if restored_payload:
                restored = self._restore_session(restored_payload)
                if restored is not None and (
                    not explicit_workspace_id or restored.workspace_id == explicit_workspace_id
                ):
                    self.sessions[session_id] = restored
                    return restored
        return self.start_session(explicit_workspace_id or DEFAULT_WORKSPACE_ID, workspace_name)

    def provision_project_adoption(
        self,
        *,
        workspace_id: str | None,
        project_path: str,
        project_name: str,
        context_id: str | None = None,
        root_id: str | None = None,
        root_path: str | None = None,
        remote_project: RemoteProjectIdentity | None = None,
        subject_family: str | None = None,
    ) -> ProjectProvisioning:
        """Create or restore the durable project lane behind an explicit adoption."""
        if self.project_provisioning_service is None:
            raise RuntimeError("Project provisioning service is unavailable.")
        provisioning = self.project_provisioning_service.provision(
            workspace_id=workspace_id,
            context_id=context_id,
            root_id=root_id,
            root_path=root_path,
            project_path=project_path,
            project_name=project_name,
            remote_project=remote_project,
            subject_family=subject_family,
        )
        self.register_workspace_path(provisioning.context_id, provisioning.project_path)
        state = self.ensure_session(
            provisioning.agent_session_id,
            workspace_id=provisioning.context_id,
            workspace_name=provisioning.project_name,
        )
        state.workspace_name = provisioning.project_name
        state.snapshot.profile = self.memory_service.effective_profile(provisioning.context_id)
        state.snapshot.memory = self.memory_service.snapshot(provisioning.context_id)
        self.hydrate_plan_context(state.snapshot, provisioning.context_id)
        self._persist_session(state)
        return provisioning

    def get_project_provisioning(self, workspace_id: str) -> ProjectProvisioning | None:
        if self.project_provisioning_service is None:
            return None
        return self.project_provisioning_service.get(workspace_id)

    def start_project_adoption_job(
        self,
        *,
        job_id: str | None = None,
        workspace_id: str,
        discovery_id: str,
        project_path: str,
        project_name: str,
        root_id: str | None,
        root_path: str,
        context_id: str | None,
        finalize: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
    ) -> ProjectAdoptionJobRecord:
        if self.project_adoption_index_service is None:
            raise RuntimeError("Project adoption index service is unavailable.")
        return self.project_adoption_index_service.start(
            job_id=job_id,
            workspace_id=workspace_id,
            discovery_id=discovery_id,
            project_path=project_path,
            project_name=project_name,
            root_id=root_id,
            root_path=root_path,
            context_id=context_id,
            finalize=finalize,
        )

    def get_project_adoption_job(
        self,
        *,
        root_path: str,
        job_id: str,
    ) -> ProjectAdoptionJobRecord | None:
        if self.project_adoption_index_service is None:
            return None
        return self.project_adoption_index_service.get(root_path=root_path, job_id=job_id)

    def project_identity_payload(
        self,
        provisioning: ProjectProvisioning,
        *,
        idempotency: str,
        pending: bool = False,
        reconcile_state: str = "current",
    ) -> dict[str, object]:
        return {
            "rootId": provisioning.root_id,
            "canonicalRootPath": provisioning.root_path,
            "projectId": provisioning.project_id,
            "contextId": provisioning.context_id,
            "canonicalProjectPath": provisioning.project_path,
            "legacyWorkspaceId": provisioning.legacy_workspace_id,
            "legacyAliases": self.repository.list_context_aliases(provisioning.context_id),
            "revisions": {
                "root": provisioning.root_revision,
                "project": provisioning.project_revision,
                "context": provisioning.revision,
            },
            "idempotency": {
                "state": idempotency,
                "contextId": provisioning.context_id,
            },
            "pending": pending,
            "reconcile": {
                "root": {"state": reconcile_state, "rootPath": provisioning.root_path},
                "project": {"state": reconcile_state, "projectPath": provisioning.project_path},
            },
        }

    def reconcile_trainer_root(self, root_id: str, root_path: str):
        normalized_path = str(Path(root_path).expanduser().resolve(strict=False))
        return self.repository.reconcile_trainer_root(root_id, normalized_path)

    def register_trainer_root(self, *, root_id: str | None, root_path: str):
        normalized_path = str(Path(root_path).expanduser().resolve(strict=False))
        if not Path(normalized_path).is_dir():
            raise ValueError("The selected Trainer workspace root must be an available directory.")
        normalized_id = str(root_id or "").strip() or f"root-{uuid4().hex}"
        return self.repository.register_trainer_root(
            TrainerRoot(
                rootId=normalized_id,
                rootPath=normalized_path,
                displayName=Path(normalized_path).name or "Trainer Workspace",
            )
        )

    def reconcile_project_location(
        self,
        *,
        root_id: str,
        project_id: str,
        project_path: str,
        project_name: str | None = None,
    ):
        normalized_path = str(Path(project_path).expanduser().resolve(strict=False))
        updated = self.repository.reconcile_project_location(
            root_id=root_id,
            project_id=project_id,
            project_path=normalized_path,
            project_name=project_name,
        )
        context = self.repository.get_project_context_for_project(updated.project_id)
        if context is not None:
            self.register_workspace_path(context.context_id, updated.project_path)
        return updated

    def record_agentic_cost_entry(
        self,
        *,
        workspace_id: str,
        session_id: str | None,
        outcome: dict[str, Any],
        model: str | None = None,
    ) -> None:
        """Append one estimated cost entry for an agentic turn (P1 cost ledger).

        Failure-tolerant by contract: the ledger must never break a turn.
        """

        ledger = self.cost_ledger
        if ledger is None:
            return
        usage = outcome.get("token_usage")
        if not isinstance(usage, dict):
            return
        try:
            ledger.record(
                workspace_id=workspace_id,
                session_id=session_id,
                kind="agentic_turn",
                model=model,
                prompt_tokens_estimate=int(usage.get("prompt_tokens_estimate") or 0),
                reply_tokens_estimate=int(usage.get("reply_tokens_estimate") or 0),
                tool_call_count=int(usage.get("tool_call_count") or 0),
                stop_reason=str(outcome.get("stop_reason") or "") or None,
            )
        except (OSError, TypeError, ValueError) as exc:
            logging.getLogger(__name__).warning(
                "Cost ledger recording failed for %s: %s", workspace_id, exc
            )

    def register_workspace_path(self, workspace_id: str, workspace_path: str | None) -> None:
        """Remember a workspace's filesystem root.

        Tools (e.g. ``read_workspace_file``, ``run_diagnostics``) need the
        workspace path so they can scope reads safely. The extension passes
        ``workspace_path`` on ``/session/start``; we store it here so any
        later turn for the same workspace can resolve it.
        """
        if not workspace_id:
            return
        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        if workspace_path and workspace_path.strip():
            self.workspace_paths[resolved_workspace_id] = workspace_path.strip()
        else:
            self.workspace_paths.pop(resolved_workspace_id, None)

    def resolve_workspace_path(self, workspace_id: str | None) -> str | None:
        if not workspace_id:
            return None
        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        path = self.workspace_paths.get(resolved_workspace_id)
        if path:
            return path
        provisioning = self.repository.get_project_provisioning(resolved_workspace_id)
        return provisioning.project_path if provisioning is not None else None

    @staticmethod
    def _local_filesystem_root(path: str | None) -> str | None:
        """Return a local directory path, or None for remote/missing project roots.

        Trainer storage stays on the sidecar machine. A Remote SSH project path
        is identity only and must not become a local sandbox/root.
        """
        raw = str(path or "").strip()
        if not raw or "://" in raw:
            return None
        try:
            candidate = Path(raw).expanduser()
            if candidate.exists() and candidate.is_dir():
                return str(candidate.resolve(strict=False))
        except (OSError, RuntimeError, ValueError):
            return None
        return None

    def workspace_authority(self, workspace_id: str | None) -> WorkspaceAuthority | None:
        """Return project authority for a workspace, never a sandbox fallback."""
        if not workspace_id:
            return None
        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        raw_root = self.resolve_workspace_path(resolved_workspace_id)
        root = self._local_filesystem_root(raw_root)
        workspace = turn_memory_snapshot(self, resolved_workspace_id).workspace
        remote_name = ""
        trusted_value = None
        if isinstance(workspace, dict):
            remote_name = str(workspace.get("remote_name") or "").strip()
            trusted_value = workspace.get("workspace_trusted")
        authority = self.workspace_authorities.get(resolved_workspace_id)
        if root:
            if authority is None or not authority.active_workspace_root:
                authority = WorkspaceAuthority(
                    root_path=root,
                    initial_permission=PermissionLevel.INSPECT,
                    read_only_enforced=True,
                )
                self.workspace_authorities[resolved_workspace_id] = authority
            elif authority.active_workspace_root != str(
                Path(root).expanduser().resolve(strict=False)
            ):
                authority.set_active_workspace(root)
        else:
            if not remote_name and not raw_root:
                return None
            if authority is None or authority.active_workspace_root:
                authority = WorkspaceAuthority(read_only_enforced=True)
                self.workspace_authorities[resolved_workspace_id] = authority
        authority.set_workspace_context(
            remote_name=remote_name,
            replace_remote=True,
            workspace_trusted=(bool(trusted_value) if trusted_value is not None else None),
        )
        return authority

    def resolve_library_carrier_root(self, workspace_id: str | None) -> Path | None:
        """Return the local library root (``<LibraryRoot>``) that owns all Trainer data.

        Resolution order keeps user code repositories untouched whenever a
        Trainer Library Root exists:
        1. Adopted project's registered ``provisioning.root_path`` (local dir).
        2. Runtime data dir parent when ``TRAINER_DATA_DIR`` sits at
           ``<LibraryRoot>/.trainer/runtime``.

        There is deliberately no fallback to the workspace folder. Before a library
        root is bound that folder is the learner's code project, and treating it as
        the library let one write create ``Trainer Library/`` inside their repository
        (contract §4: the code project stays untouched; the learner binds a root).
        """
        resolved_workspace_id = (
            (self.repository.resolve_context_id(workspace_id) or workspace_id)
            if workspace_id
            else ""
        )
        if resolved_workspace_id:
            provisioning = self.repository.get_project_provisioning(resolved_workspace_id)
            if provisioning is not None:
                local_root = self._local_filesystem_root(provisioning.root_path)
                if local_root:
                    return Path(local_root)

        data_dir = self.repository.database_path.parent.resolve(strict=False)
        if data_dir.name == "runtime" and data_dir.parent.name == ".trainer":
            candidate = data_dir.parent.parent
            if candidate.is_dir():
                return candidate
        return None

    def library_carrier_authority(self, workspace_id: str | None) -> WorkspaceAuthority | None:
        """Authority for the local ``Trainer Library/`` carrier root.

        Separate from ``workspace_authority`` (which stays scoped to the user's
        code project) so library captures, downloads, groups, and canonical
        Markdown write to ``<LibraryRoot>/Trainer Library`` instead of polluting
        the project directory — including for Remote SSH sessions whose
        ``provisioning.root_path`` lives on the local UI host.
        """
        if not workspace_id:
            return None
        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        provisioning = self.repository.get_project_provisioning(resolved_workspace_id)
        data_dir = self.repository.database_path.parent.resolve(strict=False)
        dedicated_library_root = bool(
            (provisioning is not None and self._local_filesystem_root(provisioning.root_path))
            or (
                data_dir.name == "runtime"
                and data_dir.parent.name == ".trainer"
                and data_dir.parent.parent.is_dir()
            )
        )
        carrier_root = self.resolve_library_carrier_root(resolved_workspace_id)
        raw_project_root = self.resolve_workspace_path(resolved_workspace_id)
        workspace = turn_memory_snapshot(self, resolved_workspace_id).workspace
        remote_name = ""
        trusted_value = None
        if isinstance(workspace, dict):
            remote_name = str(workspace.get("remote_name") or "").strip()
            if not remote_name and workspace.get("is_remote_workspace"):
                remote_name = "remote"
            trusted_value = workspace.get("workspace_trusted")

        # If we only fell back to a project path (no local library root) on a
        # remote workspace, fail closed as remote instead of treating any local
        # collision path as writable.
        effective_remote_name = "" if dedicated_library_root else remote_name
        if carrier_root is None or (effective_remote_name and not dedicated_library_root):
            if not remote_name and not raw_project_root:
                return None
            authority = self.library_authorities.get(resolved_workspace_id)
            if authority is None or authority.active_workspace_root:
                authority = WorkspaceAuthority()
                self.library_authorities[resolved_workspace_id] = authority
            authority.set_workspace_context(
                remote_name=remote_name,
                replace_remote=True,
                workspace_trusted=(bool(trusted_value) if trusted_value is not None else None),
            )
            return authority

        carrier_str = str(carrier_root)
        authority = self.library_authorities.get(resolved_workspace_id)
        if authority is None or not authority.active_workspace_root:
            authority = WorkspaceAuthority(
                root_path=carrier_str, initial_permission=PermissionLevel.INSPECT
            )
            self.library_authorities[resolved_workspace_id] = authority
        elif authority.active_workspace_root != carrier_str:
            authority.set_active_workspace(carrier_str)
        authority.set_workspace_context(
            remote_name=effective_remote_name,
            replace_remote=True,
            workspace_trusted=(bool(trusted_value) if trusted_value is not None else None),
        )
        return authority

    cost_ledger: Any | None = None
    # P3 Skill 生态: lazily created cross-workspace SkillRegistry
    # (routes/skills.py); persisted under data_root/skills.
    skill_registry: Any | None = None
    def register_workspace_sandbox_root(
        self, workspace_id: str, sandbox_root_path: str | None
    ) -> None:
        if not workspace_id:
            return
        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        if sandbox_root_path and sandbox_root_path.strip():
            self.sandbox_root_overrides[resolved_workspace_id] = sandbox_root_path.strip()
        else:
            self.sandbox_root_overrides.pop(resolved_workspace_id, None)

    def resolve_workspace_sandbox_root(self, workspace_id: str | None) -> str | None:
        if not workspace_id:
            return None
        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        configured = self.sandbox_root_overrides.get(resolved_workspace_id)
        if configured and configured.strip():
            return configured.strip()
        workspace = turn_memory_snapshot(self, resolved_workspace_id).workspace
        if isinstance(workspace, dict):
            candidate = str(workspace.get("sandbox_root_override") or "").strip()
            if candidate:
                return candidate
        return None

    # --- Provider cache & capability delegation (runtime_provider_cache.py) ---

    PROVIDER_TEST_EVIDENCE_MAX_AGE_SECONDS = _provider_cache.PROVIDER_TEST_EVIDENCE_MAX_AGE_SECONDS

    def overlay_last_test_on_service(self, provider_service: ProviderService) -> ProviderService:
        return _provider_cache.overlay_last_test_on_service(self, provider_service)

    def provider_service_for(
        self, provider_config: Any, api_key: str | None
    ) -> ProviderService:
        return _provider_cache.provider_service_for(self, provider_config, api_key)

    def remember_workspace_provider(
        self, workspace_id: str | None, provider_config: Any, api_key: str | None
    ) -> None:
        _provider_cache.remember_workspace_provider(self, workspace_id, provider_config, api_key)

    def workspace_provider_service(self, workspace_id: str | None) -> ProviderService | None:
        return _provider_cache.workspace_provider_service(self, workspace_id)

    def remember_provider_capability_test(
        self, provider_config: Any, api_key: str | None, result: Any
    ) -> None:
        _provider_cache.remember_provider_capability_test(self, provider_config, api_key, result)

    def mark_provider_live_turn_succeeded(
        self,
        provider_service: ProviderService,
        *,
        tools_verified: bool = False,
    ) -> None:
        _provider_cache.mark_provider_live_turn_succeeded(
            self, provider_service, tools_verified=tools_verified
        )

    def adopt_request_provider_evidence(
        self, request: Any, provider_service: ProviderService
    ) -> None:
        _provider_cache.adopt_request_provider_evidence(self, request, provider_service)

    def hydrate_provider_capability_cache(self) -> None:
        _provider_cache.hydrate_provider_capability_cache(self)

    def rehydrate_last_test(
        self,
        provider_config: Any,
        api_key: str | None,
        *,
        last_test: dict[str, Any] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        _provider_cache.rehydrate_last_test(
            self, provider_config, api_key, last_test=last_test, workspace_id=workspace_id
        )

    def provider_capability_state_for(self, provider_service: ProviderService, name: str) -> str:
        return _provider_cache.provider_capability_state_for(self, provider_service, name)

    def provider_connection_verified(self, provider_service: ProviderService) -> bool:
        return _provider_cache.provider_connection_verified(self, provider_service)

    # --- Background resource organizer delegation (runtime_resource_organizer.py) ---

    def index_and_postprocess_resource(
        self,
        workspace_id: str,
        request: Any,
        *,
        only_if_pending: bool = False,
    ) -> Any:
        return _resource_organizer.index_and_postprocess_resource(
            self,
            workspace_id,
            request,
            only_if_pending=only_if_pending,
        )

    def postprocess_indexed_resource(
        self, workspace_id: str, indexed: Any, *, refresh_sessions: bool = True
    ) -> tuple[Any, dict[str, Any]]:
        return _resource_organizer.postprocess_indexed_resource(
            self, workspace_id, indexed, refresh_sessions=refresh_sessions
        )

    async def run_background_resource_organizer(self) -> None:
        await _resource_organizer.run_background_resource_organizer(self)

    async def organize_pending_resources_once(self, workspace_id: str | None = None) -> int:
        return await _resource_organizer.organize_pending_resources_once(self, workspace_id)

    def bind_organizer_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        _resource_organizer.bind_organizer_loop(self, loop)

    def request_resource_digestion(self, workspace_id: str, resource_ids: list[str]) -> None:
        _resource_organizer.request_resource_digestion(self, workspace_id, resource_ids)

    async def digest_resource_for_teaching(
        self, workspace_id: str, resource_id: str
    ) -> dict[str, object] | None:
        return await _resource_organizer.digest_resource_for_teaching(
            self, workspace_id, resource_id
        )

    def request_organizer_sweep(self, workspace_id: str | None = None) -> None:
        _resource_organizer.request_organizer_sweep(self, workspace_id)
