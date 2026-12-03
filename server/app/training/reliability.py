"""Authoritative training/handoff reliability transitions.

The webview host ack is not current truth. Persist this record on the workspace
and advance it through:

    intent → pending → executing → succeeded|failed → acked
                                          ↘ cancelled
    failed|cancelled → pending (recover)

Honesty rule: once ``work()`` has persisted, the outcome is success. A cancel
request or a passed ``timeout_at`` that raced the completed work must never
rewrite it as failed/cancelled (that would lure the client into re-running the
same work); the race is annotated truthfully as ``cancel_after`` /
``timeout_after`` on the succeeded record instead.
"""

from __future__ import annotations

import threading
from datetime import datetime, timedelta, timezone
from typing import TYPE_CHECKING, Any, Callable, Literal

from ..core.models import utc_now

if TYPE_CHECKING:
    from ..memory.service import MemoryService
    from ..memory.structured_memory_service import StructuredMemoryService

ReliabilityPhase = Literal[
    "intent",
    "pending",
    "executing",
    "succeeded",
    "failed",
    "acked",
    "cancelled",
]
ReliabilityOutcome = Literal["success", "failure", "cancelled", "timeout", ""]

RELIABILITY_PHASES: frozenset[str] = frozenset(
    {"intent", "pending", "executing", "succeeded", "failed", "acked", "cancelled"}
)
ALLOWED_TRANSITIONS: dict[str, frozenset[str]] = {
    "intent": frozenset({"pending", "cancelled"}),
    "pending": frozenset({"executing", "cancelled", "failed"}),
    "executing": frozenset({"succeeded", "failed", "cancelled"}),
    "succeeded": frozenset({"acked"}),
    "failed": frozenset({"pending"}),
    "cancelled": frozenset({"pending"}),
    "acked": frozenset({"pending"}),
}
IN_FLIGHT_PHASES: frozenset[str] = frozenset({"intent", "pending", "executing"})
SUCCESS_PHASES: frozenset[str] = frozenset({"succeeded", "acked"})
RECOVERABLE_PHASES: frozenset[str] = frozenset({"failed", "cancelled"})

DEFAULT_TIMEOUT_MS = 30_000
WORKSPACE_RELIABILITY_KEY = "latest_training_reliability"
WORKSPACE_SNAPSHOT_REVISION_KEY = "training_snapshot_revision"
# Body-level idempotency history (2026-10-14): the single-slot replay window
# ends the moment a neighbouring training save replaces the slot, so a resend
# of an already-executed idempotency key used to re-run the body (the recorded
# duplicate host-evidence defect). This bounded per-workspace ledger remembers
# which keys already ran and with which outcome.
TRAINING_RELIABILITY_DEDUPE_KEY = "training_reliability_dedupe"
TRAINING_RELIABILITY_DEDUPE_LIMIT = 32
# Lock-timeout marker: another request held this workspace's reliability slot
# for the whole bounded wait, so work() never ran. It is returned on the
# workspace view (never persisted) so routes can answer "busy" instead of
# reporting an unperformed mutation as success.
TRAINING_RELIABILITY_BUSY_KEY = "training_reliability_busy"


def busy_marker(workspace: dict[str, Any] | None) -> dict[str, Any] | None:
    """The busy marker on a returned workspace view, or ``None``."""
    if not isinstance(workspace, dict):
        return None
    marker = workspace.get(TRAINING_RELIABILITY_BUSY_KEY)
    if isinstance(marker, dict) and marker.get("busy") is True:
        return dict(marker)
    return None


def can_transition(current: str, nxt: str) -> bool:
    return nxt in ALLOWED_TRANSITIONS.get(current, frozenset())


def is_in_flight(phase: str | None) -> bool:
    return (phase or "") in IN_FLIGHT_PHASES


def is_authoritative_success(phase: str | None) -> bool:
    return (phase or "") in SUCCESS_PHASES


def parse_iso(value: str | None) -> datetime | None:
    raw = (value or "").strip()
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def is_expired(record: dict[str, Any], now: datetime | None = None) -> bool:
    if not is_in_flight(str(record.get("phase") or "")):
        return False
    timeout_at = parse_iso(str(record.get("timeout_at") or record.get("timeoutAt") or ""))
    if timeout_at is None:
        return False
    current = now or utc_now()
    if timeout_at.tzinfo is None:
        timeout_at = timeout_at.replace(tzinfo=timezone.utc)
    if current.tzinfo is None:
        current = current.replace(tzinfo=timezone.utc)
    return current >= timeout_at


def same_identity(record: dict[str, Any], request_id: str, idempotency_key: str) -> bool:
    normalized_request = request_id.strip()
    normalized_key = idempotency_key.strip() or normalized_request
    record_request = str(record.get("request_id") or record.get("requestId") or "").strip()
    record_key = str(record.get("idempotency_key") or record.get("idempotencyKey") or "").strip()
    if normalized_request and record_request == normalized_request:
        return True
    return bool(normalized_key and record_key == normalized_key)


def should_replay(record: dict[str, Any] | None, request_id: str, idempotency_key: str) -> bool:
    if not record:
        return False
    if not same_identity(record, request_id, idempotency_key):
        return False
    return is_authoritative_success(str(record.get("phase") or ""))


def should_coalesce(
    record: dict[str, Any] | None,
    *,
    request_id: str,
    command_id: str,
    card_id: str,
    now: datetime | None = None,
) -> bool:
    if not record or not is_in_flight(str(record.get("phase") or "")) or is_expired(record, now):
        return False
    # Only a true duplicate coalesces. Matching on command + card alone used to
    # swallow a DIFFERENT practice result or attestation for the same card while
    # another save was in flight, and the caller then reported success for work
    # that never ran.
    return same_identity(record, request_id, request_id)


def begin_record(
    *,
    request_id: str,
    command_id: str,
    card_id: str = "",
    handoff_id: str = "",
    idempotency_key: str = "",
    revision: int = 1,
    timeout_ms: int = DEFAULT_TIMEOUT_MS,
    learning_phase: str = "",
    now: datetime | None = None,
) -> dict[str, Any]:
    current = now or utc_now()
    bounded_timeout = max(1_000, min(int(timeout_ms or DEFAULT_TIMEOUT_MS), 120_000))
    normalized_request = request_id.strip()
    if not normalized_request:
        normalized_request = f"training-reliability-{command_id}-{int(current.timestamp() * 1000)}"
    normalized_key = idempotency_key.strip() or normalized_request
    return {
        "request_id": normalized_request,
        "idempotency_key": normalized_key,
        "command_id": command_id,
        "card_id": card_id.strip(),
        "handoff_id": handoff_id.strip(),
        "phase": "intent",
        "revision": max(1, int(revision or 1)),
        "snapshot_revision": 0,
        "created_at": current.isoformat(),
        "updated_at": current.isoformat(),
        "acked_at": "",
        "timeout_at": (current + timedelta(milliseconds=bounded_timeout)).isoformat(),
        "cancel_requested": False,
        "cancel_after": False,
        "timeout_after": False,
        "outcome": "",
        "error": "",
        "recoverable": False,
        "recovery_action": "",
        "learning_phase": learning_phase.strip(),
    }


def transition(
    record: dict[str, Any],
    nxt: ReliabilityPhase,
    *,
    now: datetime | None = None,
    **patch: Any,
) -> dict[str, Any]:
    current = str(record.get("phase") or "")
    if not can_transition(current, nxt):
        raise ValueError(f"Training reliability cannot move from {current} to {nxt}.")
    updated = dict(record)
    updated.update({key: value for key, value in patch.items() if value is not None})
    updated["phase"] = nxt
    updated["updated_at"] = (now or utc_now()).isoformat()
    return updated


def expire_if_needed(record: dict[str, Any] | None, now: datetime | None = None) -> dict[str, Any] | None:
    if not record or not is_expired(record, now):
        return record
    return transition(
        record,
        "failed",
        now=now,
        outcome="timeout",
        error="Training persistence timed out.",
        recoverable=True,
        recovery_action="retry",
    )


def request_cancel(record: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    phase = str(record.get("phase") or "")
    if is_authoritative_success(phase):
        return dict(record)
    if phase in {"failed", "cancelled"}:
        updated = dict(record)
        updated["cancel_requested"] = True
        updated["updated_at"] = (now or utc_now()).isoformat()
        return updated
    cancelled = transition(
        record,
        "cancelled",
        now=now,
        cancel_requested=True,
        outcome="cancelled",
        error="Training persistence was cancelled.",
        recoverable=True,
        recovery_action="retry",
    )
    return cancelled


def recover_record(
    record: dict[str, Any],
    *,
    request_id: str,
    revision: int = 0,
    timeout_ms: int = DEFAULT_TIMEOUT_MS,
    now: datetime | None = None,
) -> dict[str, Any]:
    phase = str(record.get("phase") or "")
    if phase not in RECOVERABLE_PHASES:
        raise ValueError("Only a failed or cancelled training request can be recovered.")
    current = now or utc_now()
    next_revision = revision if revision > 0 else int(record.get("revision") or 1) + 1
    bounded_timeout = max(1_000, min(int(timeout_ms or DEFAULT_TIMEOUT_MS), 120_000))
    recovered = transition(
        record,
        "pending",
        now=current,
        request_id=request_id.strip() or str(record.get("request_id") or ""),
        revision=next_revision,
        timeout_at=(current + timedelta(milliseconds=bounded_timeout)).isoformat(),
        cancel_requested=False,
        outcome="",
        error="",
        recoverable=False,
        recovery_action="",
        acked_at="",
    )
    return recovered


def mark_executing(record: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    phase = str(record.get("phase") or "")
    current = record
    if phase == "intent":
        current = transition(current, "pending", now=now)
        phase = "pending"
    if phase == "pending":
        return transition(current, "executing", now=now)
    if phase == "executing":
        return dict(current)
    raise ValueError(f"Training reliability cannot start executing from {phase}.")


def mark_succeeded(
    record: dict[str, Any],
    *,
    snapshot_revision: int,
    learning_phase: str = "",
    now: datetime | None = None,
    cancel_after: bool | None = None,
    timeout_after: bool | None = None,
) -> dict[str, Any]:
    """Record persisted work as succeeded, annotating any cancel/timeout race.

    Called only after ``work()`` returned successfully, so the persisted state
    is the truth: a cancel request or an elapsed ``timeout_at`` recorded the
    race, it did not undo the write. Annotating beats rewriting the outcome as
    failed/cancelled, which would invite a retry that runs the work twice.
    ``cancel_after`` / ``timeout_after`` default to the race evidence carried
    by the record itself; the caller may pass the persisted evidence instead
    (a cancel can be persisted after this record snapshot was taken).
    """
    resolved_cancel_after = (
        bool(record.get("cancel_requested")) if cancel_after is None else bool(cancel_after)
    )
    resolved_timeout_after = is_expired(record, now) if timeout_after is None else bool(timeout_after)
    succeeded = transition(
        record,
        "succeeded",
        now=now,
        outcome="success",
        error="",
        recoverable=False,
        recovery_action="",
        snapshot_revision=snapshot_revision,
        learning_phase=learning_phase or record.get("learning_phase") or "",
        cancel_after=resolved_cancel_after,
        timeout_after=resolved_timeout_after,
    )
    return mark_acked(succeeded, now=now)


def mark_failed(
    record: dict[str, Any],
    error: str,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    if is_authoritative_success(str(record.get("phase") or "")):
        return dict(record)
    phase = str(record.get("phase") or "")
    current = record
    if phase == "intent":
        current = transition(current, "pending", now=now)
        current = transition(current, "executing", now=now)
    elif phase == "pending":
        current = transition(current, "executing", now=now)
    return transition(
        current,
        "failed",
        now=now,
        outcome="failure",
        error=error.strip() or "Training persistence failed.",
        recoverable=True,
        recovery_action="retry",
    )


def mark_acked(record: dict[str, Any], now: datetime | None = None) -> dict[str, Any]:
    current = now or utc_now()
    return transition(record, "acked", now=current, acked_at=current.isoformat())


def training_dedupe_key(request_id: str, idempotency_key: str) -> str:
    """Body-level idempotency identity: ONLY an explicit idempotency key.

    The R1 contract is "same key = same work, never re-run". Per-attempt
    request ids must NOT dedupe — recovery flows legitimately re-run a save
    under a reused request id, and doing so never double-records.
    """
    return idempotency_key.strip()


def dedupe_entry_for(ledger: dict[str, Any] | None, key: str) -> dict[str, Any] | None:
    entry = (ledger or {}).get(key)
    return dict(entry) if isinstance(entry, dict) else None


def record_dedupe_entry(
    ledger: dict[str, Any] | None,
    key: str,
    *,
    outcome: str,
    snapshot_revision: int = 0,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Record one executed body in the bounded per-workspace ledger."""
    updated = dict(ledger or {})
    if not key:
        return updated
    updated[key] = {
        "outcome": outcome,
        "snapshot_revision": max(0, int(snapshot_revision or 0)),
        "recorded_at": (now or utc_now()).isoformat(),
    }
    if len(updated) > TRAINING_RELIABILITY_DEDUPE_LIMIT:
        ranked = sorted(
            updated.items(),
            key=lambda item: str((item[1] or {}).get("recorded_at") or ""),
            reverse=True,
        )
        updated = dict(ranked[:TRAINING_RELIABILITY_DEDUPE_LIMIT])
    return updated


def as_workspace_record(record: dict[str, Any]) -> dict[str, Any]:
    return {
        "request_id": str(record.get("request_id") or ""),
        "idempotency_key": str(record.get("idempotency_key") or ""),
        "command_id": str(record.get("command_id") or ""),
        "card_id": str(record.get("card_id") or ""),
        "handoff_id": str(record.get("handoff_id") or ""),
        "phase": str(record.get("phase") or ""),
        "revision": int(record.get("revision") or 1),
        "snapshot_revision": int(record.get("snapshot_revision") or 0),
        "created_at": str(record.get("created_at") or ""),
        "updated_at": str(record.get("updated_at") or ""),
        "acked_at": str(record.get("acked_at") or ""),
        "timeout_at": str(record.get("timeout_at") or ""),
        "cancel_requested": bool(record.get("cancel_requested")),
        "cancel_after": bool(record.get("cancel_after")),
        "timeout_after": bool(record.get("timeout_after")),
        "outcome": str(record.get("outcome") or ""),
        "error": str(record.get("error") or ""),
        "recoverable": bool(record.get("recoverable")),
        "recovery_action": str(record.get("recovery_action") or ""),
        "learning_phase": str(record.get("learning_phase") or ""),
    }


class TrainingReliabilityCoordinator:
    """Hosts the training-reliability lifecycle for ``MemoryService``."""

    _RELIABILITY_LOCK_WAIT_SECONDS: float = 15.0

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory
        self._reliability_locks: dict[str, threading.Lock] = {}
        self._reliability_locks_guard = threading.Lock()

    def _load_training_reliability(self, structured: StructuredMemoryService) -> dict[str, Any] | None:
        payload = structured._workspace.get(WORKSPACE_RELIABILITY_KEY)
        return dict(payload) if isinstance(payload, dict) else None

    def _load_training_dedupe(self, structured: StructuredMemoryService) -> dict[str, Any]:
        payload = structured._workspace.get(TRAINING_RELIABILITY_DEDUPE_KEY)
        return dict(payload) if isinstance(payload, dict) else {}

    def _save_training_reliability(
        self,
        workspace_id: str,
        structured: StructuredMemoryService,
        record: dict[str, Any],
        dedupe: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        snapshot_revision = int(record.get("snapshot_revision") or 0)
        fields: dict[str, Any] = {
            WORKSPACE_RELIABILITY_KEY: as_workspace_record(record),
            WORKSPACE_SNAPSHOT_REVISION_KEY: snapshot_revision or None,
        }
        if dedupe is not None:
            fields[TRAINING_RELIABILITY_DEDUPE_KEY] = dedupe
        workspace = structured.update_workspace(workspace_id=workspace_id, **fields)
        self._memory._persist_structured(workspace_id)
        return dict(workspace)

    def _cancel_raced_work(
        self,
        record: dict[str, Any],
        structured: StructuredMemoryService,
    ) -> bool:
        """Return True if a cancel landed on this same work identity while executing."""
        persisted = self._load_training_reliability(structured)
        if not isinstance(persisted, dict):
            return False
        same_request = str(persisted.get("request_id") or "") == str(record.get("request_id") or "")
        same_key = str(persisted.get("idempotency_key") or "") == str(record.get("idempotency_key") or "")
        if not (same_request or same_key):
            return False
        return bool(persisted.get("cancel_requested")) or str(persisted.get("phase") or "") == "cancelled"

    def latest_training_reliability(self, workspace_id: str) -> dict[str, Any] | None:
        structured = self._memory._structured_for(self._memory._resolve_workspace_for_write(workspace_id))
        record = expire_if_needed(self._load_training_reliability(structured))
        if record is None:
            return None
        if record != self._load_training_reliability(structured):
            self._save_training_reliability(workspace_id, structured, record)
        return as_workspace_record(record)

    def cancel_training_reliability(
        self,
        workspace_id: str,
        *,
        request_id: str,
        command_id: str = "",
        card_id: str = "",
    ) -> dict[str, Any]:
        resolved = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved)
        record = expire_if_needed(self._load_training_reliability(structured))
        if record is None:
            raise LookupError("No training reliability request is available to cancel.")
        if request_id.strip() and str(record.get("request_id") or "") != request_id.strip():
            if command_id and str(record.get("command_id") or "") != command_id:
                raise LookupError("The cancel request does not match the current training save.")
            if card_id and str(record.get("card_id") or "") != card_id:
                raise LookupError("The cancel request does not match the current training card.")
        cancelled = request_cancel(record)
        return self._save_training_reliability(resolved, structured, cancelled)

    def recover_training_reliability(
        self,
        workspace_id: str,
        *,
        request_id: str,
        revision: int = 0,
        timeout_ms: int = 30_000,
    ) -> dict[str, Any]:
        resolved = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved)
        record = expire_if_needed(self._load_training_reliability(structured))
        if record is None:
            raise LookupError("No training reliability request is available to recover.")
        recovered = recover_record(
            record,
            request_id=request_id,
            revision=revision,
            timeout_ms=timeout_ms,
        )
        return self._save_training_reliability(resolved, structured, recovered)

    def expire_training_reliability(self, workspace_id: str) -> dict[str, Any]:
        resolved = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved)
        record = expire_if_needed(self._load_training_reliability(structured))
        if record is None:
            raise LookupError("No training reliability request is available to expire.")
        return self._save_training_reliability(resolved, structured, record)

    def expire_in_flight_training_reliability_at_startup(self) -> list[str]:
        """Expire in-flight training saves orphaned by a previous process."""
        expired: list[str] = []
        for workspace_id, structured in list(self._memory._iter_structured_workspaces()):
            record = self._load_training_reliability(structured)
            if record is None or not is_in_flight(str(record.get("phase") or "")):
                continue
            live_structured = self._memory._structured_for(workspace_id)
            live_record = self._load_training_reliability(live_structured) or record
            failed = mark_failed(
                live_record,
                "Training persistence was interrupted by a sidecar restart.",
            )
            self._save_training_reliability(workspace_id, live_structured, failed)
            expired.append(workspace_id)
        return expired

    def _reliability_lock_for(self, workspace_id: str) -> threading.Lock:
        canonical = self._memory._canonical_workspace_id(workspace_id)
        with self._reliability_locks_guard:
            lock = self._reliability_locks.get(canonical)
            if lock is None:
                lock = threading.Lock()
                self._reliability_locks[canonical] = lock
            return lock

    def run_training_reliability(
        self,
        workspace_id: str | None,
        *,
        request_id: str,
        command_id: str,
        card_id: str = "",
        handoff_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
        learning_phase: str = "",
        work: Callable[[], dict[str, Any]],
    ) -> dict[str, Any]:
        resolved = self._memory._canonical_workspace_id(
            self._memory._resolve_workspace_for_write(workspace_id)
        )
        lock = self._reliability_lock_for(resolved)
        if not lock.acquire(timeout=self._RELIABILITY_LOCK_WAIT_SECONDS):
            structured = self._memory._structured_for(resolved)
            workspace = dict(structured._workspace)
            running = self._load_training_reliability(structured)
            if not should_coalesce(running, request_id=request_id, command_id=command_id, card_id=card_id):
                workspace[TRAINING_RELIABILITY_BUSY_KEY] = {
                    "busy": True,
                    "command_id": str((running or {}).get("command_id") or ""),
                    "card_id": str((running or {}).get("card_id") or ""),
                    "phase": str((running or {}).get("phase") or ""),
                }
            return workspace
        try:
            structured = self._memory._structured_for(resolved)
            existing = expire_if_needed(self._load_training_reliability(structured))
            if existing is not None and existing != self._load_training_reliability(structured):
                self._save_training_reliability(resolved, structured, existing)
                structured = self._memory._structured_for(resolved)

            if cancel:
                if existing is None:
                    raise LookupError("No training reliability request is available to cancel.")
                cancelled = request_cancel(existing)
                return self._save_training_reliability(resolved, structured, cancelled)

            if should_replay(existing, request_id, idempotency_key):
                return dict(structured._workspace)
            if should_coalesce(existing, request_id=request_id, command_id=command_id, card_id=card_id):
                return dict(structured._workspace)

            dedupe_key = training_dedupe_key(request_id, idempotency_key)
            executed = dedupe_entry_for(self._load_training_dedupe(structured), dedupe_key)
            if executed is not None and str(executed.get("outcome") or "") == "success":
                return dict(structured._workspace)

            if (
                existing is not None
                and str(existing.get("phase") or "") in {"failed", "cancelled"}
                and str(existing.get("command_id") or "") == command_id
                and str(existing.get("card_id") or "") == card_id
            ):
                record = recover_record(
                    existing,
                    request_id=request_id or str(existing.get("request_id") or ""),
                    revision=revision,
                    timeout_ms=timeout_ms,
                )
            else:
                record = begin_record(
                    request_id=request_id,
                    command_id=command_id,
                    card_id=card_id,
                    handoff_id=handoff_id,
                    idempotency_key=idempotency_key,
                    revision=revision or 1,
                    timeout_ms=timeout_ms,
                    learning_phase=learning_phase,
                )

            record = mark_executing(record)
            self._save_training_reliability(resolved, structured, record)

            try:
                with self._memory.structured_write_batch(resolved):
                    result = work()
            except Exception as exc:
                structured = self._memory._structured_for(resolved)
                failed = mark_failed(record, str(exc))
                failed_dedupe = record_dedupe_entry(
                    self._load_training_dedupe(structured),
                    dedupe_key,
                    outcome="failure",
                )
                self._save_training_reliability(resolved, structured, failed, dedupe=failed_dedupe)
                raise

            structured = self._memory._structured_for(resolved)
            persisted_now = self._load_training_reliability(structured)
            control_moved = (
                persisted_now is not None
                and persisted_now != record
                and str(persisted_now.get("request_id") or "") == str(record.get("request_id") or "")
                and str(persisted_now.get("phase") or "") != "cancelled"
            )
            control_state = persisted_now if control_moved else None
            control_timed_out = bool(
                control_state is not None
                and str(control_state.get("phase") or "") == "failed"
                and str(control_state.get("outcome") or "") == "timeout"
            )
            next_snapshot = int(structured._workspace.get(WORKSPACE_SNAPSHOT_REVISION_KEY) or 0) + 1
            latest_handoff = structured._workspace.get("latest_training_handoff")
            persisted_phase = learning_phase
            if isinstance(latest_handoff, dict):
                persisted_phase = str(latest_handoff.get("learning_phase") or persisted_phase)
            finished = mark_succeeded(
                record,
                snapshot_revision=next_snapshot,
                learning_phase=persisted_phase,
                cancel_after=self._cancel_raced_work(record, structured),
                timeout_after=control_timed_out or None,
            )
            if control_state is not None:
                finished["revision"] = max(
                    int(finished.get("revision") or 1),
                    int(control_state.get("revision") or 1),
                )
            success_dedupe = record_dedupe_entry(
                self._load_training_dedupe(structured),
                dedupe_key,
                outcome="success",
                snapshot_revision=next_snapshot,
            )
            workspace = self._save_training_reliability(
                resolved,
                structured,
                finished,
                dedupe=success_dedupe,
            )
            if isinstance(result, dict):
                merged = dict(result)
                merged[WORKSPACE_RELIABILITY_KEY] = workspace.get(WORKSPACE_RELIABILITY_KEY)
                merged[WORKSPACE_SNAPSHOT_REVISION_KEY] = workspace.get(WORKSPACE_SNAPSHOT_REVISION_KEY)
                merged[TRAINING_RELIABILITY_DEDUPE_KEY] = workspace.get(TRAINING_RELIABILITY_DEDUPE_KEY)
                return merged
            return workspace
        finally:
            lock.release()
