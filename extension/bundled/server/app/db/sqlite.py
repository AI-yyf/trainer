from __future__ import annotations

import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Literal

DEFAULT_SQLITE_TIMEOUT_SECONDS = 5.0
DEFAULT_SQLITE_BUSY_TIMEOUT_MS = 5000

_CJK_RUN_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+")
_ASCII_TOKEN_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_+-]*")


def configure_sqlite_connection(
    connection: sqlite3.Connection,
    *,
    busy_timeout_ms: int = DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    wal_mode: bool = True,
    foreign_keys: bool = False,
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
    foreign_keys: bool = False,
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


@contextmanager
def managed_sqlite_connection(
    database_path: str | Path,
    *,
    timeout: float = DEFAULT_SQLITE_TIMEOUT_SECONDS,
    busy_timeout_ms: int = DEFAULT_SQLITE_BUSY_TIMEOUT_MS,
    wal_mode: bool = True,
    foreign_keys: bool = False,
    check_same_thread: bool = True,
) -> Iterator[sqlite3.Connection]:
    """Yield a configured SQLite connection, commit on success, rollback on error, and close."""
    connection = open_sqlite_connection(
        database_path,
        timeout=timeout,
        busy_timeout_ms=busy_timeout_ms,
        wal_mode=wal_mode,
        foreign_keys=foreign_keys,
        check_same_thread=check_same_thread,
    )
    try:
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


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
    latin_terms: list[str] = []
    seen_latin: set[str] = set()
    for token in _ASCII_TOKEN_RE.findall(query):
        lowered = token.lower()
        if len(lowered) >= 2 and lowered not in seen_latin:
            seen_latin.add(lowered)
            latin_terms.append(lowered)

    cjk_terms: list[str] = []
    seen_cjk: set[str] = set()
    for run in _CJK_RUN_RE.findall(query):
        grams = [run] if len(run) == 1 else [run[idx : idx + 2] for idx in range(len(run) - 1)]
        for gram in grams:
            if gram not in seen_cjk:
                seen_cjk.add(gram)
                cjk_terms.append(gram)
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
