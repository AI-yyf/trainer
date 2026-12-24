"""reliability helpers: TrainingReliabilityCoordinator."""

from __future__ import annotations

import os
import threading
from typing import TYPE_CHECKING, Any, Callable

import psutil

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService
    from ....features.learning.memory.structured_memory_service import StructuredMemoryService
from .reliability_record_dedupe_entry import (
    as_workspace_record,
    record_dedupe_entry,
)
from .reliability_records import (
    TRAINING_RELIABILITY_BUSY_KEY,
    TRAINING_RELIABILITY_DEDUPE_KEY,
    WORKSPACE_RELIABILITY_KEY,
    WORKSPACE_SNAPSHOT_REVISION_KEY,
    dedupe_entry_for,
    is_in_flight,
    mark_failed,
    training_dedupe_key,
)
from .reliability_records import begin_record as begin_record
from .reliability_records import busy_marker as busy_marker
from .reliability_records import can_transition as can_transition
from .reliability_records import expire_if_needed as expire_if_needed
from .reliability_records import mark_executing as mark_executing
from .reliability_records import mark_succeeded as mark_succeeded
from .reliability_records import recover_record as recover_record
from .reliability_records import request_cancel as request_cancel
from .reliability_records import should_coalesce as should_coalesce
from .reliability_records import should_replay as should_replay
from .reliability_records import transition as transition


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
            raise LookupError("The cancel request does not match the current training save.")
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
        """Expire in-flight training saves orphaned by a dead process (keep live siblings)."""
        expired: list[str] = []
        current_pid = os.getpid()
        for workspace_id, structured in list(self._memory._iter_structured_workspaces()):
            record = self._load_training_reliability(structured)
            if record is None or not is_in_flight(str(record.get("phase") or "")):
                continue
            raw_pid = record.get("owner_pid")
            if isinstance(raw_pid, int) and not isinstance(raw_pid, bool) and raw_pid > 0 and raw_pid != current_pid:
                checked = expire_if_needed(record)
                if checked is not None and is_in_flight(str(checked.get("phase") or "")) and psutil.pid_exists(raw_pid):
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
            record["owner_pid"] = os.getpid()
            self._save_training_reliability(resolved, structured, record)

            try:
                with self._memory.structured_write_batch(resolved):
                    result = work()
            except Exception as exc:
                structured = self._memory._structured_for(resolved)
                persisted_now = self._load_training_reliability(structured)
                if (
                    persisted_now is not None
                    and str(persisted_now.get("request_id") or "") == str(record.get("request_id") or "")
                    and str(persisted_now.get("phase") or "") == "cancelled"
                ):
                    raise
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
