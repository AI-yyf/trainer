"""Single authoritative SQLite connection, WAL, and immediate-transaction lifecycle."""

from __future__ import annotations

import re
import sqlite3
import threading
from collections.abc import Iterator, Sequence
from contextlib import contextmanager, suppress
from datetime import datetime, timezone
from pathlib import Path
from threading import RLock
from typing import Literal

from .db_version import close_pool_version_probe

DEFAULT_SQLITE_TIMEOUT_SECONDS = 5.0
DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000
_RUNTIME_DIR_LOCK = RLock()
_ACTIVE_RUNTIME_DATA_DIR: Path | None = None


def set_active_runtime_data_dir(data_dir: str | Path | None) -> None:
    """Record the sidecar runtime data dir so indexing & exec sandboxes exclude it."""
    global _ACTIVE_RUNTIME_DATA_DIR
    with _RUNTIME_DIR_LOCK:
        _ACTIVE_RUNTIME_DATA_DIR = (
            Path(data_dir).expanduser().resolve(strict=False)
            if data_dir is not None and str(data_dir).strip()
            else None
        )


def active_runtime_data_dir() -> Path | None:
    with _RUNTIME_DIR_LOCK:
        return _ACTIVE_RUNTIME_DATA_DIR


def configure_sqlite_connection(
    connection: sqlite3.Connection,
    *,
    busy_timeout_ms: int = DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    wal_mode: bool = True,
    foreign_keys: bool = True,
) -> sqlite3.Connection:
    """Apply standard row_factory, busy_timeout, WAL, and FK pragmas to a SQLite connection."""
    connection.row_factory = sqlite3.Row
    connection.execute(f"PRAGMA busy_timeout = {max(0, int(busy_timeout_ms))}")
    if wal_mode:
        try:
            mode_row = connection.execute("PRAGMA journal_mode").fetchone()
            current_mode = str(mode_row[0]).strip().lower() if mode_row else ""
            if current_mode not in {"wal", "memory"}:
                connection.execute("PRAGMA journal_mode = WAL")
            if current_mode != "memory":
                connection.execute("PRAGMA synchronous = NORMAL")
        except sqlite3.OperationalError:
            pass
    if foreign_keys:
        connection.execute("PRAGMA foreign_keys = ON")
    return connection


def open_sqlite_connection(
    database_path: str | Path,
    *,
    timeout: float = DEFAULT_SQLITE_TIMEOUT_SECONDS,
    busy_timeout_ms: int = DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    wal_mode: bool = True,
    foreign_keys: bool = True,
    check_same_thread: bool = True,
    isolation_level: Literal["DEFERRED", "EXCLUSIVE", "IMMEDIATE"] | None = "DEFERRED",
) -> sqlite3.Connection:
    """Open and configure a SQLite connection using the repository's unified WAL settings."""
    path_str = str(database_path)
    if path_str != ":memory:" and not path_str.startswith("file:"):
        Path(database_path).parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(
        database_path,
        timeout=timeout,
        check_same_thread=check_same_thread,
        isolation_level=isolation_level,
    )
    try:
        return configure_sqlite_connection(
            connection,
            busy_timeout_ms=busy_timeout_ms,
            wal_mode=wal_mode,
            foreign_keys=foreign_keys,
        )
    except Exception:
        connection.close()
        raise


def backup_sqlite_database(
    database_path: str | Path,
    *,
    reason: str = "migration",
    keep: int = 3,
) -> Path | None:
    """Create a rolling atomic SQLite backup before schema or path migrations."""
    path_str = str(database_path)
    if path_str == ":memory:" or path_str.startswith("file:"):
        return None
    src_path = Path(database_path)
    if not src_path.is_file():
        return None
    with suppress(OSError):
        if src_path.stat().st_size == 0:
            return None
    safe_reason = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(reason or "migration")).strip("-") or "migration"
    backup_dir = src_path.parent / ".sqlite-backups"
    backup_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    dst_path = backup_dir / f"{src_path.stem}-{safe_reason}-{stamp}.sqlite3"
    src_conn = open_sqlite_connection(src_path, wal_mode=False)
    dst_conn = sqlite3.connect(dst_path)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()
    existing = sorted(
        (p for p in backup_dir.glob(f"{src_path.stem}-{safe_reason}-*.sqlite3") if p.is_file()),
        key=lambda p: p.name,
    )
    for stale in existing[: -max(1, int(keep))]:
        with suppress(OSError):
            stale.unlink()
    return dst_path


@contextmanager
def managed_sqlite_connection(
    database_path: str | Path,
    *,
    timeout: float = DEFAULT_SQLITE_TIMEOUT_SECONDS,
    busy_timeout_ms: int = DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    wal_mode: bool = True,
    foreign_keys: bool = True,
    check_same_thread: bool = True,
) -> Iterator[sqlite3.Connection]:
    """Yield a configured SQLite connection, commit on success, rollback on error, and close."""
    connection = open_sqlite_connection(
        database_path, timeout=timeout, busy_timeout_ms=busy_timeout_ms,
        wal_mode=wal_mode, foreign_keys=foreign_keys, check_same_thread=check_same_thread,
    )
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()

@contextmanager
def immediate_transaction(
    database_path: str | Path,
    *,
    timeout: float = DEFAULT_SQLITE_TIMEOUT_SECONDS,
    busy_timeout_ms: int = DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    wal_mode: bool = True,
    foreign_keys: bool = True,
    check_same_thread: bool = True,
) -> Iterator[sqlite3.Connection]:
    """Open a write-locked ``BEGIN IMMEDIATE`` transaction and deterministically close."""
    with managed_sqlite_connection(
        database_path, timeout=timeout, busy_timeout_ms=busy_timeout_ms,
        wal_mode=wal_mode, foreign_keys=foreign_keys, check_same_thread=check_same_thread,
    ) as connection:
        if not connection.in_transaction:
            connection.execute("BEGIN IMMEDIATE")
        yield connection

def ensure_column(
    connection: sqlite3.Connection,
    table: str,
    column: str,
    declaration: str,
) -> None:
    """Add a column to a pre-existing table when older databases lack it."""
    existing = {
        str(row["name"])
        for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
    }
    if column not in existing:
        connection.execute(f"ALTER TABLE {table} ADD COLUMN {column} {declaration}")
def apply_schema(connection: sqlite3.Connection, *schema_chunks: Sequence[str]) -> None:
    """Apply every slice's DDL as one idempotent script (tables before their indexes)."""
    connection.executescript(
        "".join(statement for chunk in schema_chunks for statement in chunk)
    )
_CJK_RUN_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+")
_ASCII_TOKEN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_+-]*")
_EN_FTS_STOPWORDS = frozenset({
    "am", "an", "and", "are", "as", "at", "be", "but", "by", "can", "do", "does",
    "for", "from", "had", "has", "have", "how", "if", "in", "into", "is", "it",
    "its", "me", "my", "no", "not", "of", "on", "or", "our", "so", "that", "the",
    "their", "them", "then", "there", "these", "they", "this", "to", "us", "was",
    "we", "were", "what", "when", "where", "which", "who", "why", "will", "with",
    "would", "you", "your",
})
_ZH_FTS_STOPWORDS = frozenset({
    "一下", "一个", "一些", "什么", "怎么", "怎样", "如何", "为什么", "可以", "能够",
    "这个", "那个", "这些", "那些", "我们", "你们", "他们", "自己", "因为", "所以",
    "如果", "但是", "还是", "或者", "已经", "正在", "就是", "不是", "没有", "需要",
    "帮我", "请问", "告诉", "的", "了", "吗", "呢", "啊", "吧", "是", "在",
})
def _quote_fts_term(term: str) -> str:
    escaped = term.replace('"', '""')
    return f'"{escaped}"'
def cjk_index_terms(text: str) -> str:
    """Extract normalized CJK bigrams/unigrams and alphanumeric tokens for FTS5 unicode61."""
    if not text:
        return ""
    tokens: list[str] = []
    for run in _CJK_RUN_RE.findall(text):
        if len(run) == 1:
            tokens.append(run)
        else:
            tokens.extend(run[idx : idx + 2] for idx in range(len(run) - 1))
    for ascii_token in _ASCII_TOKEN_RE.findall(text):
        lowered = ascii_token.lower()
        if len(lowered) >= 2:
            tokens.append(lowered)
    return " ".join(tokens)
def extract_bilingual_query_terms(query: str) -> tuple[list[str], list[str]]:
    """Split a natural-language query into deduplicated Latin terms and CJK bigram terms."""
    raw_latin: list[str] = []
    seen_latin: set[str] = set()
    for token in _ASCII_TOKEN_RE.findall(query):
        lowered = token.lower()
        if len(lowered) >= 2 and lowered not in seen_latin:
            seen_latin.add(lowered)
            raw_latin.append(lowered)
    latin_terms = [t for t in raw_latin if t not in _EN_FTS_STOPWORDS]

    raw_cjk: list[str] = []
    seen_cjk: set[str] = set()
    for run in _CJK_RUN_RE.findall(query):
        grams = [run] if len(run) == 1 else [run[idx : idx + 2] for idx in range(len(run) - 1)]
        for gram in grams:
            if gram not in seen_cjk:
                seen_cjk.add(gram)
                raw_cjk.append(gram)
    cjk_terms = [g for g in raw_cjk if g not in _ZH_FTS_STOPWORDS]
    if not latin_terms and not cjk_terms:
        return raw_latin, raw_cjk
    return latin_terms, cjk_terms
def build_bilingual_fts5_queries(query: str, *, require_all: bool = False) -> tuple[str | None, str | None]:
    """Build safe FTS5 MATCH clauses for `(porter_latin, cjk_unicode61)` paths."""
    latin_terms, cjk_terms = extract_bilingual_query_terms(query)
    joiner = " AND " if require_all else " OR "
    latin_match = joiner.join(_quote_fts_term(term) for term in latin_terms[:24]) if latin_terms else None
    cjk_match = joiner.join(_quote_fts_term(term) for term in cjk_terms[:32]) if cjk_terms else None
    return latin_match, cjk_match
def normalize_fts5_bm25_score(raw_rank: float | int | None) -> float:
    """Convert SQLite FTS5 ``bm25()`` (more negative = stronger match) monotonically into ``[0.0, 1.0)``."""
    val = float(raw_rank or 0.0)
    strength = max(0.0, -val)
    return strength / (1.0 + strength)
class SqliteConnectionPool:
    """Thread-local SQLite connections with savepoint-aware transactions."""

    def __init__(self, database_path: Path) -> None:
        self.database_path = database_path
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        # Monotonic write-generation counter bumped when commits mutate rows.
        self.write_generation = 0
        self._write_generation_lock = threading.Lock()
        self._local = threading.local()
        self._connections_lock = threading.Lock()
        self._open_connections: list[tuple[int, sqlite3.Connection]] = []
        self.connection_open_count = 0

    def _reap_dead_thread_connections(self) -> None:
        alive_ids = {t.ident for t in threading.enumerate() if t.ident is not None}
        stale: list[sqlite3.Connection] = []
        with self._connections_lock:
            kept: list[tuple[int, sqlite3.Connection]] = []
            for tid, conn in self._open_connections:
                if tid in alive_ids:
                    kept.append((tid, conn))
                else:
                    stale.append(conn)
            self._open_connections = kept
        for conn in stale:
            with suppress(sqlite3.Error):
                conn.close()

    def _get_thread_connection(self) -> sqlite3.Connection:
        target_path = str(self.database_path)
        cached_conn: sqlite3.Connection | None = getattr(self._local, "connection", None)
        cached_path: str | None = getattr(self._local, "database_path", None)
        if cached_conn is not None and cached_path == target_path:
            try:
                _ = cached_conn.in_transaction
                return cached_conn
            except sqlite3.ProgrammingError:
                self._discard_thread_connection(cached_conn)
        elif cached_conn is not None:
            self._discard_thread_connection(cached_conn)

        self._reap_dead_thread_connections()
        # check_same_thread=False allows deterministic cross-thread close() on shutdown
        # while threading.local() strictly confines active query execution to one thread.
        connection = open_sqlite_connection(self.database_path, check_same_thread=False)
        self._local.connection = connection
        self._local.database_path = target_path
        self._local.depth = 0
        self._local.in_write_tx = False
        tid = threading.get_ident()
        with self._connections_lock:
            self._open_connections.append((tid, connection))
            self.connection_open_count += 1
        return connection

    def _discard_thread_connection(self, connection: sqlite3.Connection | None = None) -> None:
        conn = connection or getattr(self._local, "connection", None)
        if getattr(self._local, "connection", None) is conn:
            self._local.connection = self._local.database_path = None
            self._local.depth, self._local.in_write_tx = 0, False
        if conn is not None:
            with self._connections_lock:
                self._open_connections = [
                    (tid, item) for tid, item in self._open_connections if item is not conn
                ]
            with suppress(sqlite3.Error):
                conn.close()

    def close(self) -> None:
        """Close all pooled thread-local SQLite connections for clean shutdown."""
        close_pool_version_probe(self)
        self._local.connection = self._local.database_path = None
        self._local.depth, self._local.in_write_tx = 0, False
        with self._connections_lock:
            conns = [conn for _, conn in self._open_connections]
            self._open_connections.clear()
        for conn in conns:
            with suppress(sqlite3.Error):
                conn.close()

    def connect(self, *, immediate: bool = False):
        """Public alias of ``_connect`` so sibling stores share one pooled lifecycle."""
        return self._connect(immediate=immediate)

    @contextmanager
    def _connect(self, *, immediate: bool = False):
        connection = self._get_thread_connection()
        depth = int(getattr(self._local, "depth", 0))
        if depth > 0:
            if immediate and not getattr(self._local, "in_write_tx", False):
                if not connection.in_transaction:
                    connection.execute("BEGIN IMMEDIATE")
                    self._local.in_write_tx = True
            sp_name = f"sp_nested_{depth}"
            connection.execute(f"SAVEPOINT {sp_name}")
            self._local.depth = depth + 1
            try:
                yield connection
                connection.execute(f"RELEASE SAVEPOINT {sp_name}")
            except BaseException:
                with suppress(sqlite3.Error):
                    connection.execute(f"ROLLBACK TO SAVEPOINT {sp_name}")
                    connection.execute(f"RELEASE SAVEPOINT {sp_name}")
                raise
            finally:
                self._local.depth = depth
            return
        changes_before = connection.total_changes
        self._local.depth = 1
        self._local.in_write_tx = bool(immediate)
        committed = False
        broken = False
        try:
            if immediate:
                connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.commit()
            committed = True
        except sqlite3.DatabaseError:
            broken = True
            with suppress(sqlite3.Error):
                connection.rollback()
            raise
        except BaseException:
            with suppress(sqlite3.Error):
                connection.rollback()
            raise
        finally:
            self._local.depth = 0
            self._local.in_write_tx = False
            if committed and connection.total_changes > changes_before:
                with self._write_generation_lock:
                    self.write_generation += 1
            if broken:
                self._discard_thread_connection(connection)
