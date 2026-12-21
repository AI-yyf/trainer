"""Compressed atomic rolling backups and incremental vacuum helpers for SQLite."""

from __future__ import annotations

import gzip
import os
import re
import shutil
import sqlite3
import tempfile
from collections.abc import Callable
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path


def run_incremental_vacuum(connection: sqlite3.Connection, *, pages: int = 64) -> None:
    """Reclaim up to ``pages`` freelist pages when incremental auto_vacuum is enabled."""
    with suppress(sqlite3.OperationalError):
        row = connection.execute("PRAGMA auto_vacuum").fetchone()
        if row is not None and int(row[0]) == 2:
            connection.execute(f"PRAGMA incremental_vacuum({max(1, int(pages))})")


def backup_sqlite_database_gz(
    database_path: str | Path,
    *,
    reason: str = "migration",
    keep: int = 3,
    open_conn_fn: Callable[..., sqlite3.Connection],
) -> Path | None:
    """Create a rolling gzip-compressed atomic SQLite backup (``.sqlite3.gz``)."""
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
    dst_path = backup_dir / f"{src_path.stem}-{safe_reason}-{stamp}.sqlite3.gz"
    raw_tmp_fd, raw_tmp_name = tempfile.mkstemp(prefix=".backup-", suffix=".sqlite3", dir=backup_dir)
    os.close(raw_tmp_fd)
    gz_tmp_name = f"{dst_path}.tmp"
    src_conn = open_conn_fn(src_path, wal_mode=False)
    dst_conn = sqlite3.connect(raw_tmp_name)
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()
    try:
        with open(raw_tmp_name, "rb") as src_f, gzip.open(gz_tmp_name, "wb", compresslevel=6) as gz_f:
            shutil.copyfileobj(src_f, gz_f)
        os.replace(gz_tmp_name, dst_path)
    finally:
        with suppress(OSError):
            os.unlink(raw_tmp_name)
        with suppress(OSError):
            if os.path.exists(gz_tmp_name):
                os.unlink(gz_tmp_name)

    existing = sorted(
        (
            p
            for p in backup_dir.iterdir()
            if p.is_file()
            and p.name.startswith(f"{src_path.stem}-{safe_reason}-")
            and (p.name.endswith(".sqlite3.gz") or p.name.endswith(".sqlite3"))
        ),
        key=lambda p: p.name,
    )
    for stale in existing[: -max(1, int(keep))]:
        with suppress(OSError):
            stale.unlink()
    return dst_path
