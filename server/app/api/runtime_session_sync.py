"""Cross-process session reload and locking helpers for shared ``LibraryRoot`` runtimes."""

from __future__ import annotations

import hashlib
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from ..platform.db_version import sqlite_state_token
from ..platform.locking import advisory_file_lock


def session_file_lock_path(data_dir: Path | None, session_id: str) -> Path | None:
    if data_dir is None or not session_id:
        return None
    digest = hashlib.sha256(session_id.encode("utf-8")).hexdigest()[:16]
    return Path(data_dir) / "locks" / f"session-{digest}.lock"


@contextmanager
def session_write_lock(runtime: Any, session_id: str, *, timeout: float = 15.0) -> Iterator[None]:
    """Serialize cross-process writes to one session when sharing a ``LibraryRoot``."""
    settings = getattr(runtime, "settings", None)
    data_dir = getattr(settings, "data_dir", None)
    lock_path = session_file_lock_path(data_dir, session_id)
    if lock_path is None:
        yield
        return
    with advisory_file_lock(lock_path, timeout=timeout):
        yield


def record_session_db_stamp(runtime: Any, session_id: str, updated_at: str = "") -> None:
    """Remember the SQLite token and ``updated_at`` observed for an in-RAM session."""
    stamps: dict[str, tuple[tuple[int, int, int], str]] = getattr(runtime, "_session_db_stamps", None) or {}
    runtime._session_db_stamps = stamps
    stamps[session_id] = (sqlite_state_token(runtime.repository), str(updated_at or ""))


def session_needs_db_reload(runtime: Any, state: Any) -> bool:
    """Return True when SQLite advanced past the session's last observed stamp and DB is newer."""
    session_id = str(getattr(state, "session_id", "") or "")
    if not session_id:
        return False
    token = sqlite_state_token(runtime.repository)
    stamps = getattr(runtime, "_session_db_stamps", None) or {}
    prev = stamps.get(session_id)
    if prev is not None and prev[0] == token:
        return False
    get_updated = getattr(runtime.repository, "get_session_updated_at", None)
    if callable(get_updated):
        db_updated = str(get_updated(session_id) or "")
    else:
        payload = runtime.repository.load_session(session_id)
        db_updated = str((payload or {}).get("updated_at") or "") if isinstance(payload, dict) else ""
    if not db_updated:
        record_session_db_stamp(runtime, session_id, prev[1] if prev else "")
        return False
    ram_updated = str(getattr(state, "updated_at", "") or (prev[1] if prev else ""))
    if ram_updated and db_updated <= ram_updated:
        record_session_db_stamp(runtime, session_id, ram_updated)
        return False
    return True


def reload_session_if_stale(runtime: Any, state: Any) -> Any:
    """Reload ``SessionState`` from SQLite if another sidecar process wrote a newer revision."""
    if not session_needs_db_reload(runtime, state):
        return state
    session_id = str(getattr(state, "session_id", "") or "")
    restored_payload = runtime.repository.load_session(session_id)
    if not restored_payload:
        return state
    restored = runtime._restore_session(restored_payload)
    if restored is None:
        return state
    runtime.sessions[session_id] = restored
    record_session_db_stamp(runtime, session_id, str(restored_payload.get("updated_at") or ""))
    return restored


def persist_session_synced(runtime: Any, state: Any, payload: dict[str, Any]) -> None:
    """Persist one session under its cross-process lock and advance its observed DB stamp."""
    with session_write_lock(runtime, state.session_id):
        updated_at = runtime.repository.save_session(state.session_id, state.workspace_id, payload)
        stamp = updated_at if isinstance(updated_at, str) else runtime.repository.get_session_updated_at(state.session_id)
        record_session_db_stamp(runtime, state.session_id, stamp)


def restore_and_stamp_session(runtime: Any, session_id: str, restored_payload: dict[str, Any]) -> Any:
    """Restore a session payload from SQLite and record its DB stamp for cross-process staleness checks."""
    restored = runtime._restore_session(restored_payload)
    if restored is not None:
        stamp = str(restored_payload.get("updated_at") or "")
        if not stamp and callable(getattr(runtime.repository, "get_session_updated_at", None)):
            stamp = str(runtime.repository.get_session_updated_at(session_id) or "")
        record_session_db_stamp(runtime, session_id, stamp)
    return restored


@contextmanager
def organizer_sweep_lock(runtime: Any) -> Iterator[bool]:
    """Acquire non-blocking cross-process ``organizer.lock``; yields True iff acquired."""
    from filelock import FileLock, Timeout

    data_dir = getattr(getattr(runtime, "settings", None), "data_dir", None)
    if data_dir is None:
        yield True
        return
    lock = FileLock(str(Path(data_dir) / "organizer.lock"), timeout=0)
    acquired = False
    try:
        try:
            lock.acquire(timeout=0)
            acquired = True
        except Timeout:
            acquired = False
        yield acquired
    finally:
        if acquired and lock.is_locked:
            lock.release()
