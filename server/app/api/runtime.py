from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import re
import threading
from contextlib import asynccontextmanager
from contextvars import ContextVar
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import TYPE_CHECKING, Any, Callable, Iterable, TypedDict, cast
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

from ..affect.service import AffectService
from ..core.event_ledger import EVENT_AGENT_TURN_CHECKPOINTED, EventLedgerService
from ..core.models import (
    ChatMessage,
    ProjectProvisioning,
    ProviderConfig,
    ResourceIndexRequest,
    ResourceRecord,
    TeachingAssetKind,
    TeachingKnowledgeAsset,
    TrainerRoot,
    TurnRequest,
    WorkbenchSnapshot,
    utc_now_iso,
)
from ..core.workspace_live_identity import (
    is_formal_plan_live_for_fill as leftover_formal_plan_is_live_for_fill,
)
from ..core.workspace_scope_runtime import (
    PROVIDER_CAPABILITY_KEY,
    stamp_produced_workspace_record,
)
from ..db.repository import TrainerRepository
from ..evaluator.service import EvaluatorService
from ..goal.service import GoalService
from ..learner_state import LearnerStateService
from ..llm.provider_protocols import normalize_provider_protocol
from ..llm.provider_service import ProviderService
from ..llm.vision_challenge import VISION_PROBE_VERSION
from ..memory.service import MemoryService
from ..pedagogy.service import PedagogyService
from ..planner.service import PlannerService
from ..research.service import ResearchOrchestratorService
from ..resources.service import ResourceService
from ..resources.versioning import ResourceVersionStore
from ..specs.service import SpecService
from ..telemetry.service import TelemetryService
from ..training.attempt_store import AttemptStore
from ..training.card_generator import CardGenerationService
from ..training.card_router import CardRouterService
from ..training.plan_revision import PlanRevisionStore
from ..workspace.adoption_index import ProjectAdoptionIndexService, ProjectAdoptionJobRecord
from ..workspace.authority import PermissionLevel, WorkspaceAuthority
from ..workspace.provisioning import ProjectProvisioningService
from ..workspace.remote_identity import RemoteProjectIdentity

if TYPE_CHECKING:
    from ..browser_bridge import BrowserBridgeService
    from ..db.research_repository import ResearchRepository
    from ..sandbox.service import SandboxService

logger = logging.getLogger("trainer.runtime")
_HELD_SESSION_LOCKS: ContextVar[frozenset[str]] = ContextVar(
    "_held_session_locks", default=frozenset()
)

#: Background library organizer: one startup sweep, then purely event-driven.
#: Arrival bursts coalesce into one debounced, single-flight pass. No recurring
#: timer exists — an idle Trainer schedules nothing at all.
BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS = 20.0
BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS = 15.0
BACKGROUND_ORGANIZER_BATCH = 5

#: Teaching digestion: material window per LLM call (keeps the single digest
#: call cheap) and the strict-JSON output parser used by the prompt contract.
RESOURCE_DIGEST_MAX_CHARS = 6000


class _TeachingDigest(TypedDict):
    """Strict shape of the digest JSON contract (see system prompt)."""

    summary: str
    practice_questions: list[str]
    intuitive_examples: list[str]
    common_pitfalls: list[str]


def _parse_teaching_digest(raw: str) -> _TeachingDigest | None:
    import json as _json

    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lstrip().startswith("json"):
            text = text.lstrip()[4:]
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = _json.loads(text[start : end + 1])
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None

    def as_text(value: object) -> str:
        return str(value or "").strip()

    def as_list(value: object) -> list[str]:
        if isinstance(value, list):
            return [as_text(item) for item in value if as_text(item)]
        return []

    return {
        "summary": as_text(parsed.get("summary")),
        "practice_questions": as_list(parsed.get("practice_questions")),
        "intuitive_examples": as_list(parsed.get("intuitive_examples")),
        "common_pitfalls": as_list(parsed.get("common_pitfalls")),
    }


DEFAULT_WORKSPACE_ID = "workspace-default"
DEFAULT_WORKSPACE_NAME = "Trainer"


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


def _provider_service_cache_key(
    provider_config: ProviderConfig | None,
    api_key: str | None,
) -> str:
    api_key_fingerprint = hashlib.sha256((api_key or "").strip().encode("utf-8")).hexdigest()
    if provider_config is None:
        return f"__default__::{api_key_fingerprint}"
    try:
        provider_payload = provider_config.model_dump(mode="json", by_alias=True, exclude_none=True)
        # Route payloads materialize the default protocol while persisted
        # provider configs may leave it implicit. Both describe the same
        # transport and must share capability/test cache truth.
        provider_payload["protocol"] = normalize_provider_protocol(
            getattr(provider_config, "protocol", None)
        )
        serialized = json.dumps(
            provider_payload,
            ensure_ascii=True,
            sort_keys=True,
        )
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        serialized = repr(provider_config)
    return "::".join([serialized, api_key_fingerprint])


def _provider_test_record_matches(record: dict[str, Any], config: Any) -> bool:
    def normalized_endpoint(value: object) -> str:
        text = str(value or "").strip().rstrip("/")
        try:
            parsed = urlsplit(text)
            credentials, separator, authority = parsed.netloc.rpartition("@")
            netloc = f"{credentials}{separator}{authority.lower()}"
            return urlunsplit(parsed._replace(scheme=parsed.scheme.lower(), netloc=netloc))
        except ValueError:
            return text

    record_base_url = normalized_endpoint(record.get("baseUrl") or record.get("base_url"))
    config_base_url = normalized_endpoint(getattr(config, "base_url", None))
    if not record_base_url or record_base_url != config_base_url:
        return False
    record_model = str(record.get("model") or "").strip()
    config_model = str(getattr(config, "model", None) or "").strip()
    if not record_model or record_model != config_model:
        return False
    record_protocol = str(record.get("protocol") or "").strip()
    config_protocol = str(getattr(config, "protocol", None) or "").strip()
    if record_protocol and config_protocol:
        if record_protocol != config_protocol:
            return False
    return True


def _parse_utc_timestamp(raw: object) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        parsed = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _provider_test_checked_at(record: dict[str, Any]) -> datetime | None:
    return _parse_utc_timestamp(record.get("checkedAt") or record.get("checked_at"))


def _provider_capability_cache_key(
    provider_config: ProviderConfig | None,
    api_key: str | None,
) -> str:
    """Identify a tested transport while ignoring display-only provider metadata.

    Declared capability flags and requestDefaults must not segment the cache:
    a failed/unknown last-test has to invalidate the same transport that a
    prior success observed, or tools_ready can stick from a sibling key.
    """

    api_key_fingerprint = hashlib.sha256((api_key or "").strip().encode("utf-8")).hexdigest()
    if provider_config is None:
        return f"__default__::{api_key_fingerprint}"
    try:
        full_payload = provider_config.model_dump(mode="json", by_alias=True, exclude_none=True)
        payload = {
            "baseUrl": str(full_payload.get("baseUrl") or "").strip().rstrip("/"),
            "model": str(full_payload.get("model") or "").strip(),
            "protocol": normalize_provider_protocol(getattr(provider_config, "protocol", None)),
        }
        serialized = json.dumps(payload, ensure_ascii=True, sort_keys=True)
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        serialized = repr(provider_config)
    return "::".join([serialized, api_key_fingerprint])


def _provider_capability_transport_markers(
    provider_config: ProviderConfig | None,
    api_key: str | None,
) -> tuple[str, str, str]:
    """Return (baseUrl, model, api_key_fingerprint) used to invalidate sibling keys."""

    api_key_fingerprint = hashlib.sha256((api_key or "").strip().encode("utf-8")).hexdigest()
    if provider_config is None:
        return ("", "", api_key_fingerprint)
    try:
        full_payload = provider_config.model_dump(mode="json", by_alias=True, exclude_none=True)
        base_url = str(full_payload.get("baseUrl") or "").strip().rstrip("/")
        model = str(full_payload.get("model") or "").strip()
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        base_url = str(getattr(provider_config, "base_url", "") or "").strip().rstrip("/")
        model = str(getattr(provider_config, "model", "") or "").strip()
    return (base_url, model, api_key_fingerprint)


def _capability_cache_key_matches_transport(
    cache_key: str,
    *,
    base_url: str,
    model: str,
    api_key_fingerprint: str = "",
    protocol: str | None = None,
) -> bool:
    """Exact transport match against a serialized capability cache key.

    Avoids substring false positives such as ``gpt-4`` invalidating ``gpt-4o``
    or ``https://api.example.com`` invalidating ``https://api.example.com/v2``.
    """
    payload_part, sep, key_fp = cache_key.rpartition("::")
    if not sep:
        return False
    if api_key_fingerprint and key_fp != api_key_fingerprint:
        return False
    try:
        parsed = json.loads(payload_part)
    except Exception as exc:
        logger.debug("Suppressed exception in runtime: %s", exc)
        return False
    if not isinstance(parsed, dict):
        return False
    parsed_base = str(parsed.get("baseUrl") or parsed.get("base_url") or "").strip().rstrip("/")
    parsed_model = str(parsed.get("model") or "").strip()
    if base_url and parsed_base != base_url:
        return False
    if model and parsed_model != model:
        return False
    if protocol and parsed.get("protocol"):
        parsed_protocol = normalize_provider_protocol(parsed.get("protocol"))
        if parsed_protocol != normalize_provider_protocol(protocol):
            return False
    return True


MAX_RESIDENT_SESSIONS = 64


@dataclass
class SessionState:
    session_id: str
    workspace_id: str
    workspace_name: str
    snapshot: WorkbenchSnapshot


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
    affect_service: AffectService = field(default_factory=AffectService)
    goal_service: GoalService | None = None
    learner_state_service: LearnerStateService | None = None
    attempt_store: AttemptStore | None = None
    plan_revision_store: PlanRevisionStore | None = None
    resource_version_store: ResourceVersionStore | None = None
    research_repository: ResearchRepository | None = None
    research_service: ResearchOrchestratorService = field(
        default_factory=ResearchOrchestratorService
    )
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

    @asynccontextmanager
    async def acquire_session_lock(self, session_id: str | None):
        """Serialize concurrent turns on the same session while staying task-reentrant."""
        key = str(session_id or "").strip()
        held = _HELD_SESSION_LOCKS.get()
        if not key or key in held:
            yield
            return
        with self._session_locks_guard:
            lock = self._session_locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._session_locks[key] = lock
        async with lock:
            token = _HELD_SESSION_LOCKS.set(held | {key})
            try:
                yield
            finally:
                _HELD_SESSION_LOCKS.reset(token)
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

    def record_steered_messages(self, session_id: str, texts: list[str], *, consumed: bool) -> None:
        """Write interjections into the transcript, in order, from the loop's own thread.

        A consumed one was read before the reply continued; an unread one was
        accepted but the turn ended first, and says so instead of pretending
        the reply saw it.
        """
        key = str(session_id or "").strip()
        state = dict.get(self.sessions, key)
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
        state = dict.get(self.sessions, key)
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
        if self.research_repository is not None:
            self.research_service = ResearchOrchestratorService(
                repository=self.research_repository,
                network_enabled=self.research_network_fetch_enabled,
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
        self.repository.save_session(
            state.session_id,
            state.workspace_id,
            {
                "session_id": state.session_id,
                "workspace_id": state.workspace_id,
                "workspace_name": state.workspace_name,
                "snapshot": state.snapshot.model_dump(mode="json"),
            },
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
        snapshot.profile = self.repository.get_profile(workspace_id)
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
        )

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
        latest_session_id = next(reversed(self.sessions), None)
        if latest_session_id is None:
            return None
        return self.sessions[latest_session_id]

    def save_session_state(self, session_id: str) -> None:
        state = dict.get(self.sessions, session_id)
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
        profile = self.repository.get_profile(resolved_workspace_id)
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

    def postprocess_indexed_resource(
        self,
        workspace_id: str,
        indexed: ResourceRecord,
        *,
        refresh_sessions: bool = True,
    ) -> tuple[ResourceRecord, dict[str, Any]]:
        """Run the canonical post-index resource closure.

        Resource ingestion is intentionally shared by the HTTP route and the
        Agent URL-import tool. Keeping this closure here prevents one path from
        silently skipping sandbox sync, teaching assets, workspace
        understanding, research references, or live session refresh.
        """

        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        summary: dict[str, Any] = {
            "sandbox_synced": False,
            "teaching_assets_created": 0,
            "workspace_understanding_refreshed": False,
            "research_references_recorded": 0,
            "sessions_refreshed": 0,
        }

        if self.sandbox_service is not None:
            set_resolver = getattr(
                self.sandbox_service, "set_workspace_sandbox_root_resolver", None
            )
            if callable(set_resolver):
                set_resolver(self.resolve_workspace_sandbox_root)
            before_path = str(indexed.sandbox_path or "")
            indexed = self.sandbox_service.sync_resource(resolved_workspace_id, indexed)
            self.repository.save_resource(resolved_workspace_id, indexed)
            summary["sandbox_synced"] = bool(
                indexed.sandbox_path
                and (str(indexed.sandbox_path) != before_path or not before_path)
            )
            if indexed.canonical_markdown_path and indexed.kind == "markdown":
                # md-only cleanup happens after the sandbox copy exists; the
                # sandbox keeps the project-readable artifact while the
                # library itself retains only Markdown. The service checks
                # that the canonical document is readable before it drops the
                # upload.
                self.resource_service._discard_managed_inline_source(
                    resolved_workspace_id, indexed
                )

        assets = self.memory_service.record_teaching_assets_from_resource(
            resolved_workspace_id,
            indexed,
        )
        summary["teaching_assets_created"] = len(assets or [])

        all_resource_ids = [
            item.id
            for item in self.repository.list_resources(resolved_workspace_id)
            if item.index_status == "indexed"
        ]
        if all_resource_ids:
            workspace_context = self.resource_service.build_workspace_understanding_context(
                resolved_workspace_id,
                all_resource_ids,
            )
            if workspace_context:
                workspace_understanding = self.pedagogy_service.build_workspace_understanding(
                    request=TurnRequest(
                        workspace_id=resolved_workspace_id,
                        message="Refresh workspace understanding from indexed resources.",
                        resource_ids=all_resource_ids,
                        intent="coach",
                    ),
                    memory_snapshot=self.memory_service.snapshot(resolved_workspace_id),
                    resource_context=workspace_context,
                )
                if workspace_understanding is not None:
                    self.memory_service.save_workspace_understanding(
                        resolved_workspace_id,
                        workspace_understanding,
                    )
                    summary["workspace_understanding_refreshed"] = True

        if indexed.knowledge_fragments and self.resource_service.is_curatable_resource(indexed):
            focus_area = indexed.name.strip() or indexed.kind
            for fragment in indexed.knowledge_fragments[:2]:
                if not isinstance(fragment, dict):
                    continue
                self.research_service.record_background_reference(
                    workspace_id=resolved_workspace_id,
                    focus_area=focus_area,
                    source=str(fragment.get("source", indexed.canonical_source or indexed.source)),
                    content=str(fragment.get("snippet", indexed.summary or indexed.name)),
                    trust_score=float(
                        fragment.get("trust_score", indexed.trust_score) or indexed.trust_score
                    ),
                    tags=[
                        "resource-index",
                        indexed.kind,
                        *[str(flag) for flag in indexed.quality_flags[:2]],
                    ],
                )
                summary["research_references_recorded"] += 1

        if refresh_sessions:
            summary["sessions_refreshed"] = self.refresh_workspace_sessions(resolved_workspace_id)
        self._invalidate_stale_resource_artifacts(resolved_workspace_id, indexed)
        return indexed, summary

    def _invalidate_stale_resource_artifacts(
        self,
        workspace_id: str,
        indexed: ResourceRecord,
    ) -> None:
        """Version change → stale citations and project skills.

        Shared by the HTTP index route and the agent/background organizer, so
        one path cannot keep old citations "current" after a resource changes.
        """
        version_store = self.resource_version_store
        if version_store is None:
            return
        content_hash = version_store.current_content_hash(workspace_id, indexed.id)
        if not content_hash:
            return
        attempt_store = getattr(self, "attempt_store", None)
        if attempt_store is not None:
            attempt_store.mark_evidence_resource_version_stale(
                workspace_id=workspace_id,
                resource_id=indexed.id,
                current_content_hash=content_hash,
            )
            if not indexed.quality_flags:
                attempt_store.clear_evidence_source_deleted(
                    workspace_id=workspace_id,
                    content_hash=content_hash,
                    resource_id=indexed.id,
                )
                attempt_store.clear_evidence_resource_version_stale(
                    workspace_id=workspace_id,
                    resource_id=indexed.id,
                    current_content_hash=content_hash,
                )
        from ..skills.runtime import runtime_skill_registry

        registry = runtime_skill_registry(self)
        if registry is not None:
            registry.mark_project_skill_stale_for_content(
                workspace_id=workspace_id,
                resource_id=indexed.id,
                current_content_hash=content_hash,
            )

    async def run_background_resource_organizer(self) -> None:
        """One bounded startup sweep, then the organizer goes quiet.

        Uploads and browser-capture downloads only *register* a resource
        (``index_status="pending"``); without a sweep it stays invisible to
        retrieval until the learner presses 索引 on each one. The sweep is
        event-driven, never periodic: this startup pass clears any backlog,
        and every later arrival calls :meth:`request_organizer_sweep` — one
        debounced, single-flight pass per burst of new resources. Purely
        local parsing: no LLM calls, no network, so it burns no tokens while
        idle.
        """
        logger.info("[resources] background organizer armed (startup sweep in %.0fs)",
                    BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS)
        await asyncio.sleep(BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS)
        try:
            organized = await self.organize_pending_resources_once()
            if organized:
                logger.info(
                    "[resources] startup organizer indexed %d pending resource(s)",
                    organized,
                )
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - a failed sweep must not kill shutdown
            logger.exception("[resources] startup organizer sweep failed")

    async def organize_pending_resources_once(self) -> int:
        workspace_id = self.resolve_workspace_id()
        if not workspace_id:
            return 0
        candidates = [
            record
            for record in self.repository.list_resources(workspace_id)
            if record.index_status == "pending" and record.parse_status != "failed"
        ]
        organized = 0
        for record in candidates[:BACKGROUND_ORGANIZER_BATCH]:
            try:
                indexed = await asyncio.to_thread(
                    self.resource_service.index,
                    workspace_id,
                    ResourceIndexRequest(resource_id=record.id, enable_network=False),
                )
                self.postprocess_indexed_resource(workspace_id, indexed)
                organized += 1
            except Exception:  # noqa: BLE001 - one bad resource must not stop the sweep
                logger.exception(
                    "[resources] background index failed for %s",
                    record.id,
                )
        return organized

    def bind_organizer_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        """Remember the serving loop so worker threads can request sweeps."""
        self._organizer_loop = loop

    def request_resource_digestion(self, workspace_id: str, resource_ids: list[str]) -> None:
        """Thread-safe, deduplicated teaching-digestion request.

        Called from the coaching-turn path after a turn actually *used* those
        resources. One in-flight digestion at a time, and each resource is
        digested once per content version (cache key below) — a library is
        never blanket-processed, so token spend stays proportional to what the
        learner is actually studying.
        """
        loop = self._organizer_loop
        if loop is None or loop.is_closed():
            return
        wanted = [
            resource_id.strip()
            for resource_id in resource_ids
            if resource_id and resource_id.strip()
        ]
        if not wanted:
            return
        try:
            loop.call_soon_threadsafe(self._schedule_resource_digestion, workspace_id, wanted)
        except RuntimeError:
            return

    def _schedule_resource_digestion(self, workspace_id: str, resource_ids: list[str]) -> None:
        queued = [rid for rid in resource_ids if rid not in self._digest_queued]
        self._digest_queued.update(queued)

        async def drain() -> None:
            # A quiet period after the requesting turn: the coach's own reply
            # is never delayed or interleaved with digestion traffic.
            await asyncio.sleep(BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS)
            for resource_id in queued:
                try:
                    await self.digest_resource_for_teaching(workspace_id, resource_id)
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - digestion is best-effort
                    logger.exception(
                        "[resources] teaching digestion failed for %s",
                        resource_id,
                    )
                finally:
                    self._digest_queued.discard(resource_id)

        bg_tasks = getattr(self, "_background_digest_tasks", None)
        if not isinstance(bg_tasks, set):
            bg_tasks = set()
            self._background_digest_tasks = bg_tasks
        task = asyncio.create_task(drain())
        bg_tasks.add(task)
        task.add_done_callback(bg_tasks.discard)

    async def digest_resource_for_teaching(
        self,
        workspace_id: str,
        resource_id: str,
    ) -> dict[str, object] | None:
        """Digest ONE resource into teaching materials — 总结、预备题目、直观案例.

        This is the *expensive* kind of organizing (one LLM call), so it runs
        only on demand: after a coaching turn used the resource, or via
        ``POST /resource/digest``. Results persist as teaching assets with a
        content-hash cache key, so the same version is never paid for twice.
        """
        record = next(
            (
                item
                for item in self.repository.list_resources(workspace_id)
                if item.id == resource_id
            ),
            None,
        )
        if record is None or record.index_status != "indexed":
            return None
        content_hash = ""
        version_store = self.resource_version_store
        if version_store is not None:
            content_hash = version_store.current_content_hash(workspace_id, resource_id) or ""
        content_language = (record.content_language or "").strip()
        lang_suffix = f"::{content_language}" if content_language else ""
        cache_prefix = f"resource-digest::{resource_id}::"
        cache_key = f"{cache_prefix}{content_hash or 'v0'}{lang_suffix}"
        current_version = [
            asset
            for asset in self.repository.list_teaching_assets(workspace_id=workspace_id)
            if asset.source_key == cache_key
        ]
        if current_version:
            return {"cached": True, "assets": current_version}

        chunks = self.resource_service.registry.list_chunks(resource_id)
        material = "\n\n".join(
            chunk.text for chunk in sorted(chunks, key=lambda item: item.order) if chunk.text
        )[:RESOURCE_DIGEST_MAX_CHARS]
        if not material.strip():
            material = (record.summary or "").strip()
        if not material:
            return None

        service = self.workspace_provider_service(workspace_id) or self.provider_service
        if service is None or not service.has_usable_credential():
            return None
        raw = await service.chat_completion(
            [
                {
                    "role": "system",
                    "content": (
                        "你是教练的教学准备助手。基于给定材料，输出严格的 JSON（不要代码围栏、"
                        "不要多余文字），字段："
                        '{"summary": string, "practice_questions": string[3], '
                        '"intuitive_examples": string[2], "common_pitfalls": string[2]}。'
                        "summary 用三句话讲清材料的核心机制；practice_questions 是学习者读完应能"
                        "回答的预备题；intuitive_examples 用贴近生活的类比解释；common_pitfalls "
                        "列出易误解点。全部使用简体中文。"
                    ),
                },
                {
                    "role": "user",
                    "content": f"材料标题：{record.name}\n\n材料内容：\n{material}",
                },
            ],
            temperature=0.2,
            max_tokens=900,
        )
        digest = _parse_teaching_digest(raw)
        if digest is None:
            logger.warning(
                "[resources] teaching digestion returned unparseable output for %s",
                resource_id,
            )
            return None

        saved: list[TeachingKnowledgeAsset] = []
        focus_area = record.name.strip() or record.kind
        retrieved_hints = [focus_area, record.kind, *record.tags[:2]]
        bundles: list[tuple[TeachingAssetKind, str, str]] = [
            ("concept_card", "核心总结", digest.get("summary", "")),
            ("exercise_set", "预备题目", "\n".join(digest.get("practice_questions", []))),
            ("code_examples", "直观案例", "\n".join(digest.get("intuitive_examples", []))),
            ("common_pitfall", "常见误区", "\n".join(digest.get("common_pitfalls", []))),
        ]
        for kind, label, body in bundles:
            body = str(body or "").strip()
            if not body:
                continue
            asset = TeachingKnowledgeAsset(
                # Deterministic id: re-digesting the same content version
                # upserts the same rows instead of accumulating duplicates.
                id=f"asset-{hashlib.sha1(cache_key.encode()).hexdigest()[:12]}-{kind}",
                kind=kind,
                scope="project",
                workspace_id=workspace_id,
                title=f"{focus_area} · {label}",
                summary=body[:400],
                concept_card=body if kind == "concept_card" else "",
                exercise_seed=body if kind == "exercise_set" else "",
                example=body if kind == "code_examples" else "",
                common_pitfall=body if kind == "common_pitfall" else "",
                origin="resource",
                source_key=cache_key,
                source_ids=[resource_id],
                source_fragments=[record.canonical_source or record.source],
                evidence_snippets=[body[:400]],
                retrieval_hints=retrieved_hints,
                source_summary=(record.summary or "")[:400],
                source_freshness=record.freshness,
                source_retrieved_at=record.fetched_at,
                tags=[record.kind, *record.tags[:2]],
                focus_area=focus_area,
                scenario="resource_digest",
                trust_score=record.trust_score,
            )
            saved.append(self.memory_service.record_teaching_asset(workspace_id, asset))
        return {"cached": False, "assets": saved}

    def request_organizer_sweep(self) -> None:
        """Thread-safe, debounced, single-flight sweep request.

        Called from sync routes (upload / capture) running in FastAPI's
        worker pool whenever a new pending resource exists. Bursts coalesce:
        one pass runs after the quiet period, and an arrival during a running
        pass carries over exactly once. No timers, no idle wakeups.
        """
        loop = self._organizer_loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._schedule_organizer_sweep)
        except RuntimeError:
            # Loop already torn down during shutdown.
            return

    def _schedule_organizer_sweep(self) -> None:
        if self._organizer_sweep_task is not None and not self._organizer_sweep_task.done():
            self._organizer_sweep_pending = True
            return

        async def sweep() -> None:
            await asyncio.sleep(BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS)
            while True:
                self._organizer_sweep_pending = False
                try:
                    organized = await self.organize_pending_resources_once()
                    if organized:
                        logger.info(
                            "[resources] event organizer indexed %d pending resource(s)",
                            organized,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - one bad pass must not strand the flag
                    logger.exception("[resources] event organizer sweep failed")
                if not self._organizer_sweep_pending:
                    return

        self._organizer_sweep_task = asyncio.create_task(sweep())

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
        recovery = {
            "stop_reason": stop_reason,
            "recovered_stop_reason": str(agent_meta.get("recovered_stop_reason") or "").strip(),
            "fell_back": bool(agent_meta.get("fell_back")),
            "local_sequence_fallback": bool(agent_meta.get("local_sequence_fallback")),
            "resume_thread": str(agent_meta.get("resume_thread") or "").strip(),
            "next_step": str(agent_meta.get("next_step") or "").strip(),
            "recovery_available": bool(
                str(agent_meta.get("resume_thread") or "").strip()
                or str(agent_meta.get("next_step") or "").strip()
            ),
        }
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
        state.snapshot.profile = self.repository.get_profile(provisioning.context_id)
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

    def overlay_last_test_on_service(self, provider_service: ProviderService) -> ProviderService:
        """Stamp last-test capability truth onto a live ProviderService.

        Default OpenAI-compatible templates pin ``tools`` false. A successful
        connection test must overlay that pin on the default runtime service
        used by coach send and generate-card, not only on a cache clone.
        """
        config = getattr(provider_service, "_config", None)
        api_key = getattr(provider_service, "_api_key", None)
        states = self.provider_capability_cache.get(
            _provider_capability_cache_key(config, api_key),
        )
        if not states:
            return provider_service
        replace_observed = getattr(provider_service, "replace_observed_capability_states", None)
        if callable(replace_observed):
            replace_observed(states)
            return provider_service
        apply_observed = getattr(provider_service, "apply_observed_capability_states", None)
        if callable(apply_observed):
            apply_observed(states)
        return provider_service

    def _overlay_last_test_on_matching_services(
        self,
        provider_config: ProviderConfig,
        api_key: str | None,
        states: dict[str, str],
    ) -> None:
        target_key = _provider_capability_cache_key(provider_config, api_key)
        seen: set[int] = set()
        for service in (
            self.provider_service,
            *self.provider_service_cache.values(),
            *self.workspace_provider_services.values(),
        ):
            marker = id(service)
            if marker in seen:
                continue
            seen.add(marker)
            config = getattr(service, "_config", None)
            service_key = getattr(service, "_api_key", None)
            if _provider_capability_cache_key(config, service_key) != target_key:
                continue
            replace_observed = getattr(service, "replace_observed_capability_states", None)
            if callable(replace_observed):
                replace_observed(states)
                continue
            apply_observed = getattr(service, "apply_observed_capability_states", None)
            if callable(apply_observed):
                apply_observed(states)

    def provider_service_for(
        self,
        provider_config: ProviderConfig | None,
        api_key: str | None,
    ) -> ProviderService:
        if provider_config is None and api_key is None:
            return self.overlay_last_test_on_service(self.provider_service)

        resolved_config = (
            provider_config
            if provider_config is not None
            else getattr(self.provider_service, "_config", None)
        )
        resolved_api_key = api_key
        if resolved_api_key is None and provider_config is not None:
            current_config = getattr(self.provider_service, "_config", None)
            if current_config is not None and (
                self._normalize_transport_marker(getattr(current_config, "base_url", ""))
                == self._normalize_transport_marker(getattr(provider_config, "base_url", ""))
                and str(getattr(current_config, "api_key_ref", "") or "")
                == str(getattr(provider_config, "api_key_ref", "") or "")
            ):
                resolved_api_key = getattr(self.provider_service, "_api_key", None)

        key = _provider_service_cache_key(resolved_config, resolved_api_key)
        cached = self.provider_service_cache.get(key)
        if cached is not None:
            return self.overlay_last_test_on_service(cached)

        created = ProviderService(config=resolved_config, api_key=resolved_api_key)
        self.provider_service_cache[key] = created
        if len(self.provider_service_cache) > 16:
            oldest_key = next(iter(self.provider_service_cache))
            if oldest_key != key:
                self.provider_service_cache.pop(oldest_key, None)
        return self.overlay_last_test_on_service(created)

    def remember_workspace_provider(
        self,
        workspace_id: str | None,
        provider_config: ProviderConfig | None,
        api_key: str | None,
    ) -> None:
        """Keep the provider the UI host just used for one workspace.

        Only a request that carries a provider is recorded, so the host stays
        the only party that chooses a provider. The stored object is the same
        cached ``ProviderService`` every request-scoped lane already uses; it
        lives in this process and is never written to disk.
        """
        raw = str(workspace_id or "").strip()
        if not raw or provider_config is None:
            return
        workspace = self.repository.resolve_context_id(raw) or raw
        self.workspace_provider_services[workspace] = self.provider_service_for(
            provider_config, api_key
        )
        while len(self.workspace_provider_services) > 32:
            oldest = next(iter(self.workspace_provider_services))
            if oldest == workspace:
                break
            self.workspace_provider_services.pop(oldest, None)

    def workspace_provider_service(self, workspace_id: str | None) -> ProviderService | None:
        """The provider the UI host last used for this workspace, if any."""
        raw = str(workspace_id or "").strip()
        if not raw:
            return None
        resolved = self.repository.resolve_context_id(raw) or raw
        return self.workspace_provider_services.get(resolved) or self.workspace_provider_services.get(raw)

    def remember_provider_capability_test(
        self,
        provider_config: ProviderConfig,
        api_key: str | None,
        result: Any,
    ) -> None:
        """Cache observed provider capabilities without retaining credentials."""

        key = _provider_capability_cache_key(provider_config, api_key)
        live_ok = bool(getattr(result, "ok", False))
        evidence = getattr(result, "capability_evidence", None) or []
        if isinstance(result, dict):
            live_ok = bool(result.get("ok"))
            evidence = result.get("capability_evidence") or result.get("capabilityEvidence") or []
        states: dict[str, str] = {
            "connection": "verified" if live_ok else "unverified",
        }
        checked_at_raw = (
            (result.get("checked_at") or result.get("checkedAt"))
            if isinstance(result, dict)
            else (getattr(result, "checked_at", None) or getattr(result, "checkedAt", None))
        )
        if isinstance(checked_at_raw, str) and checked_at_raw.strip():
            states["checked_at"] = checked_at_raw.strip()
        if live_ok:
            for item in evidence:
                if isinstance(item, dict):
                    name = str(item.get("name") or "").strip().lower()
                    state = str(item.get("state") or "").strip().lower()
                else:
                    name = str(getattr(item, "name", "") or "").strip().lower()
                    state = str(getattr(item, "state", "") or "").strip().lower()
                if name and state:
                    states[name] = state
            if states.get("vision") == "verified":
                states["vision_probe_version"] = VISION_PROBE_VERSION
            states["verified_at"] = datetime.now(UTC).isoformat()
        # Failed/unknown/never must not leave sibling transport keys marking tools ready.
        if not live_ok:
            base_url, model, api_key_fingerprint = _provider_capability_transport_markers(
                provider_config, api_key
            )
            for cache_key in list(self.provider_capability_cache):
                if not _capability_cache_key_matches_transport(
                    cache_key,
                    base_url=base_url,
                    model=model,
                    api_key_fingerprint=api_key_fingerprint,
                    protocol=getattr(provider_config, "protocol", None),
                ):
                    continue
                invalidated = {"connection": "unverified"}
                self.provider_capability_cache[cache_key] = invalidated
                try:
                    self.repository.save_provider_capability(cache_key, invalidated)
                except Exception:
                    logger.warning("[provider] sibling capability invalidation failed", exc_info=True)
        self.provider_capability_cache[key] = states
        # Pi-agent 式持久化:能力真值落盘,重启即加载,不再要求用户重测。
        try:
            self.repository.save_provider_capability(key, states)
        except Exception:
            # Capability truth is only a cache. Losing it must not fail the
            # probe, but a silent failure leaves the in-memory cache and the
            # disk disagreeing after a restart with nothing to diagnose.
            logger.warning("[provider] capability persistence failed", exc_info=True)
        if len(self.provider_capability_cache) > 16:
            oldest_key = next(iter(self.provider_capability_cache))
            if oldest_key != key:
                self.provider_capability_cache.pop(oldest_key, None)
        self._overlay_last_test_on_matching_services(provider_config, api_key, states)

    def mark_provider_live_turn_succeeded(self, provider_service: ProviderService) -> None:
        """Promote capability cache after a real turn succeeds so stale failed tests cannot linger."""
        config = getattr(provider_service, "_config", None)
        api_key = getattr(provider_service, "_api_key", None)
        if config is None:
            return
        key = _provider_capability_cache_key(config, api_key)
        existing = self.provider_capability_cache.get(key)
        states: dict[str, str] = dict(existing) if isinstance(existing, dict) else {}
        states["connection"] = "verified"
        states["streaming"] = "verified"
        states["verified_at"] = datetime.now(UTC).isoformat()
        self.provider_capability_cache[key] = states
        try:
            self.repository.save_provider_capability(key, states)
        except Exception:
            logger.warning("[provider] live turn capability persistence failed", exc_info=True)
        self._overlay_last_test_on_matching_services(config, api_key, states)

    PROVIDER_TEST_EVIDENCE_MAX_AGE_SECONDS = 30 * 60

    def adopt_request_provider_evidence(
        self,
        request: Any,
        provider_service: ProviderService,
    ) -> None:
        """Seed this runtime from a host-recorded, fresh connection test.

        A project admission can move the sidecar to a new data root, which
        starts a new process with an empty capability cache. The host keeps the
        passed test result and sends it with the next turn; adopting it here
        restores exactly that provider's observed capabilities instead of
        forcing the learner to re-test seconds later. Fail-closed: only an
        explicit ``ok`` record for the same base URL/model/protocol, checked
        within the same 30-minute freshness window the UI uses, is accepted.
        """

        record = getattr(request, "last_test_result", None)
        if not isinstance(record, dict) or record.get("ok") is not True:
            return
        config = getattr(provider_service, "_config", None)
        if config is None:
            return
        if not _provider_test_record_matches(record, config):
            return
        checked_at = _provider_test_checked_at(record)
        if checked_at is None:
            return
        age_seconds = (datetime.now(UTC) - checked_at).total_seconds()
        if age_seconds < -60 or age_seconds > self.PROVIDER_TEST_EVIDENCE_MAX_AGE_SECONDS:
            return
        api_key = getattr(provider_service, "_api_key", None)
        self.remember_provider_capability_test(config, api_key, record)

    def hydrate_provider_capability_cache(self) -> None:
        """Reload persisted capability truth into the process cache at boot."""
        try:
            rows = self.repository.list_provider_capabilities()
        except Exception as exc:
            logger.debug("Suppressed exception in runtime: %s", exc)
            return
        for cache_key, states in rows:
            # White-pixel marker probes proved image acceptance, not visual
            # understanding. Preserve all other cached capabilities on upgrade.
            if states.get("vision") == "verified" and states.get("vision_probe_version") != VISION_PROBE_VERSION:
                states = {**states, "vision": "unverified"}
            self.provider_capability_cache.setdefault(cache_key, states)

    @staticmethod
    def _normalize_transport_marker(value: object) -> str:
        return str(value or "").strip().rstrip("/").casefold()

    def _last_test_targets_provider(
        self,
        provider_config: ProviderConfig,
        last_test: dict[str, Any],
        api_key: str | None = None,
    ) -> bool:
        test_base = self._normalize_transport_marker(
            last_test.get("base_url") or last_test.get("baseUrl")
        )
        test_model = self._normalize_transport_marker(last_test.get("model"))
        config_base = self._normalize_transport_marker(getattr(provider_config, "base_url", ""))
        config_model = self._normalize_transport_marker(getattr(provider_config, "model", ""))
        if not test_base or not test_model or not config_base or not config_model:
            return False
        if test_base != config_base or test_model != config_model:
            return False
        test_protocol = self._normalize_transport_marker(last_test.get("protocol"))
        config_protocol = self._normalize_transport_marker(getattr(provider_config, "protocol", ""))
        if test_protocol and config_protocol and test_protocol != config_protocol:
            return False
        record_key_fp = str(
            last_test.get("api_key_fingerprint") or last_test.get("apiKeyFingerprint") or ""
        ).strip()
        if record_key_fp and api_key is not None:
            current_fp = hashlib.sha256(api_key.strip().encode("utf-8")).hexdigest()
            if record_key_fp != current_fp:
                return False
        return True

    def _should_apply_rehydrated_record(
        self,
        provider_config: ProviderConfig,
        api_key: str | None,
        record: dict[str, Any],
    ) -> bool:
        if record.get("ok") is True:
            return True
        cached = self.provider_capability_cache.get(
            _provider_capability_cache_key(provider_config, api_key)
        )
        if not isinstance(cached, dict) or cached.get("connection") != "verified":
            return True
        verified_at = _parse_utc_timestamp(cached.get("verified_at"))
        if verified_at is None:
            return True
        checked_at = _provider_test_checked_at(record)
        return checked_at is not None and checked_at > verified_at

    def rehydrate_last_test(
        self,
        provider_config: ProviderConfig | None,
        api_key: str | None,
        *,
        last_test: dict[str, Any] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        """Restore last-test capability truth after a sidecar restart.

        Host last-test and workspace recovery records are observations from a
        prior live /provider/test. They must match the current transport.
        """
        if provider_config is None:
            return
        if isinstance(last_test, dict) and self._last_test_targets_provider(
            provider_config, last_test, api_key
        ):
            if self._should_apply_rehydrated_record(provider_config, api_key, last_test):
                self.remember_provider_capability_test(provider_config, api_key, last_test)
            return
        workspace = str(workspace_id or "").strip()
        if not workspace:
            return
        try:
            snapshot = self.memory_service.snapshot(workspace)
        except Exception as exc:
            logger.debug("Suppressed exception in runtime: %s", exc)
            return
        record = None
        raw_workspace = getattr(snapshot, "workspace", None)
        if isinstance(raw_workspace, dict):
            record = raw_workspace.get(PROVIDER_CAPABILITY_KEY)
        if isinstance(record, dict) and self._last_test_targets_provider(
            provider_config, record, api_key
        ):
            if self._should_apply_rehydrated_record(provider_config, api_key, record):
                self.remember_provider_capability_test(provider_config, api_key, record)

    def provider_capability_state_for(self, provider_service: ProviderService, name: str) -> str:
        """Return the last observed state for a service, never a declared claim."""

        config = getattr(provider_service, "_config", None)
        api_key = getattr(provider_service, "_api_key", None)
        key = _provider_capability_cache_key(config, api_key)
        return self.provider_capability_cache.get(key, {}).get(
            str(name).strip().lower(),
            "unverified",
        )

    def provider_connection_verified(self, provider_service: ProviderService) -> bool:
        return self.provider_capability_state_for(provider_service, "connection") == "verified"

    def deduped_resources(self, workspace_id: str):
        return self.resource_service.dedupe_resources(self.repository.list_resources(workspace_id))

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
        workspace = self.memory_service.snapshot(resolved_workspace_id).workspace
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
        workspace = self.memory_service.snapshot(resolved_workspace_id).workspace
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

    def storage_truth_snapshot(self, workspace_id: str | None = None) -> dict[str, Any]:
        """Report where every Trainer data, resource, and memory store resides."""
        resolved_workspace_id = (
            (self.repository.resolve_context_id(workspace_id) or workspace_id)
            if workspace_id
            else ""
        )
        data_dir = self.repository.database_path.parent.resolve(strict=False)
        library_root = self.resolve_library_carrier_root(resolved_workspace_id or None)
        if library_root is None and data_dir.name == "runtime" and data_dir.parent.name == ".trainer":
            candidate = data_dir.parent.parent.resolve(strict=False)
            if candidate.is_dir():
                library_root = candidate

        semantic = getattr(self.resource_service, "semantic_memory", None)
        qdrant_path = getattr(semantic, "storage_path", None) or (data_dir / "qdrant")
        research_db_path = (
            getattr(self.research_repository, "database_path", None)
            or (data_dir / "research.db")
        )
        cost_ledger_dir = (
            getattr(self.cost_ledger, "_storage_dir", None)
            or (data_dir / "cost-ledger")
        )
        telemetry_path = getattr(self.telemetry_service, "_path", None)
        telemetry_dir = Path(telemetry_path).parent if telemetry_path else (data_dir / "telemetry")
        bridge_path = getattr(self.browser_bridge, "_state_path", None) or (
            data_dir / "browser_bridge.json"
        )
        skills_dir = data_dir / "skills"

        if resolved_workspace_id:
            search_index_path: Path | None = self.resource_service._search_index_path(
                resolved_workspace_id
            )
            inline_resources_dir: Path = self.resource_service._inline_resource_root(
                resolved_workspace_id
            )
            if self.sandbox_service is not None:
                sandbox_root: Path = (
                    self.sandbox_service.sandboxes_root
                    / self.sandbox_service._safe_workspace_slug(resolved_workspace_id)
                )
            else:
                sandbox_root = data_dir / "sandboxes"
        else:
            search_index_path = None
            inline_resources_dir = data_dir / "inline-resources"
            sandbox_root = (
                self.sandbox_service.sandboxes_root
                if self.sandbox_service is not None
                else (data_dir / "sandboxes")
            )

        library_folder_root = (library_root / "Trainer Library") if library_root else None
        canonical_markdown_root = (
            (library_root / "Trainer Library" / ".trainer-resources" / "markdown")
            if library_root
            else None
        )

        raw_stores: dict[str, Path | None] = {
            "runtime_data_dir": data_dir,
            "database_path": self.repository.database_path,
            "research_database_path": Path(research_db_path),
            "qdrant_path": Path(qdrant_path),
            "search_index_path": search_index_path,
            "canonical_markdown_root": canonical_markdown_root,
            "library_folder_root": library_folder_root,
            "inline_resources_dir": inline_resources_dir,
            "sandbox_root": sandbox_root,
            "cost_ledger_dir": Path(cost_ledger_dir),
            "telemetry_dir": telemetry_dir,
            "browser_bridge_path": Path(bridge_path),
            "skills_dir": skills_dir,
        }

        stores: dict[str, str | None] = {}
        outside: list[str] = []
        resolved_root = library_root.resolve(strict=False) if library_root else None
        for name, path in raw_stores.items():
            if path is None:
                stores[name] = None
                continue
            resolved_path = Path(path).resolve(strict=False)
            stores[name] = str(resolved_path)
            if resolved_root is not None:
                try:
                    resolved_path.relative_to(resolved_root)
                except ValueError:
                    outside.append(name)

        return {
            "workspace_id": resolved_workspace_id or None,
            "library_root": str(resolved_root) if resolved_root is not None else None,
            "runtime_data_dir": str(data_dir),
            "stores": stores,
            "all_under_library_root": bool(resolved_root is not None and not outside),
            "outside_library_root": outside,
            "secrets_in_keychain_only": True,
        }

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
        workspace = self.memory_service.snapshot(resolved_workspace_id).workspace
        if isinstance(workspace, dict):
            candidate = str(workspace.get("sandbox_root_override") or "").strip()
            if candidate:
                return candidate
        return None
