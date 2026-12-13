"""Cross-process SQLite change detection for pooled connections.

``PRAGMA data_version`` in SQLite is per-connection: it increments on an open
connection whenever *any other* connection (another thread or another sidecar
process sharing the same ``trainer.sqlite3``) commits a write. Reading it from
arbitrary thread-local connections in ``SqliteConnectionPool`` would reset back
to ``1`` on newly spawned worker threads.

To keep change detection monotonic across threads and processes without ever
blocking WAL checkpoints, each ``SqliteConnectionPool`` gets at most one
dedicated autocommit (``isolation_level=None``) read-only probe connection
guarded by a lock and closed deterministically by ``pool.close()`` (and on GC).
"""

from __future__ import annotations

import sqlite3
import threading
from contextlib import suppress
from pathlib import Path
from typing import Any
from weakref import WeakKeyDictionary

_PROBE_BUSY_TIMEOUT_MS = 5000
_EPOCH_LOCK = threading.Lock()
_NEXT_PROBE_EPOCH = 0


def _next_probe_epoch() -> int:
    global _NEXT_PROBE_EPOCH
    with _EPOCH_LOCK:
        _NEXT_PROBE_EPOCH += 1
        return _NEXT_PROBE_EPOCH


class _PoolVersionProbe:
    """Single locked autocommit probe connection for one ``SqliteConnectionPool``."""

    __slots__ = ("_database_path", "_lock", "_conn", "_reopen_generation")

    def __init__(self, database_path: Path) -> None:
        self._database_path = database_path
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None
        self._reopen_generation = _next_probe_epoch()

    def _open_locked(self) -> sqlite3.Connection | None:
        path_str = str(self._database_path)
        if not path_str or path_str == ":memory:" or path_str.startswith("file:"):
            return None
        if not self._database_path.is_file():
            return None
        conn = sqlite3.connect(
            self._database_path,
            timeout=5.0,
            check_same_thread=False,
            isolation_level=None,
        )
        try:
            conn.execute(f"PRAGMA busy_timeout = {_PROBE_BUSY_TIMEOUT_MS}")
        except sqlite3.Error:
            with suppress(sqlite3.Error):
                conn.close()
            raise
        self._conn = conn
        self._reopen_generation = _next_probe_epoch()
        return conn

    def data_version(self) -> tuple[int, int]:
        """Return ``(reopen_generation, data_version)`` for this database file."""
        with self._lock:
            conn = self._conn
            if conn is None:
                try:
                    conn = self._open_locked()
                except sqlite3.Error:
                    return (self._reopen_generation, 0)
                if conn is None:
                    return (self._reopen_generation, 0)
            try:
                row = conn.execute("PRAGMA data_version").fetchone()
                version = int(row[0]) if row is not None else 0
                return (self._reopen_generation, version)
            except sqlite3.Error:
                self._close_locked()
                try:
                    conn = self._open_locked()
                    if conn is None:
                        return (self._reopen_generation, 0)
                    row = conn.execute("PRAGMA data_version").fetchone()
                    version = int(row[0]) if row is not None else 0
                    return (self._reopen_generation, version)
                except sqlite3.Error:
                    return (self._reopen_generation, 0)

    def _close_locked(self) -> None:
        conn = self._conn
        self._conn = None
        if conn is not None:
            with suppress(sqlite3.Error):
                conn.close()

    def close(self) -> None:
        with self._lock:
            self._close_locked()

    def __del__(self) -> None:
        with suppress(Exception):
            self.close()


_PROBES_LOCK = threading.Lock()
_POOL_PROBES: WeakKeyDictionary[Any, _PoolVersionProbe] = WeakKeyDictionary()


def _probe_for_pool(pool: Any) -> _PoolVersionProbe | None:
    db_path = getattr(pool, "database_path", None)
    if not isinstance(db_path, (str, Path)):
        return None
    path = Path(db_path)
    path_str = str(path)
    if not path_str or path_str == ":memory:" or path_str.startswith("file:"):
        return None
    with _PROBES_LOCK:
        probe = _POOL_PROBES.get(pool)
        if probe is None:
            try:
                probe = _PoolVersionProbe(path)
                _POOL_PROBES[pool] = probe
            except TypeError:
                return None
        return probe


def sqlite_state_token(repository: Any) -> tuple[int, int, int]:
    """Return ``(write_generation, reopen_generation, data_version)`` for a repository.

    Monotonically changes on every in-process write (``write_generation``) AND on
    every cross-connection / cross-process WAL commit (``data_version``). Safe on
    in-memory test doubles without a real SQLite file.
    """
    write_gen = int(getattr(repository, "write_generation", 0) or 0)
    probe = _probe_for_pool(repository)
    if probe is None:
        return (write_gen, 0, 0)
    reopen_gen, data_ver = probe.data_version()
    return (write_gen, reopen_gen, data_ver)


def close_pool_version_probe(pool: Any) -> None:
    """Close and detach the version probe connection for ``pool`` on shutdown."""
    with _PROBES_LOCK:
        probe = _POOL_PROBES.pop(pool, None)
    if probe is not None:
        probe.close()
