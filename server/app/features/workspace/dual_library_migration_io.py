"""Filesystem backup, integrity check, asset copy, and rollback helpers for dual-library merge."""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ...platform.db import open_sqlite_connection

MIGRATION_ID = "dual-library-browser-study-merge-v1"
RUNTIME_REL = Path(".trainer") / "runtime"
DB_NAME = "trainer.sqlite3"
STATE_FILENAME = "dual-library-merge-state.json"
ARCHIVE_MARKER = "MIGRATED_TO_LIBRARY_ROOT.json"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def quick_check(db_path: Path) -> bool:
    conn = open_sqlite_connection(db_path)
    try:
        row = conn.execute("PRAGMA quick_check").fetchone()
        return row is not None and str(row[0]).lower() == "ok"
    finally:
        conn.close()


def backup_sqlite(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    src_conn = open_sqlite_connection(src)
    dst_conn = sqlite3.connect(str(dst))
    try:
        src_conn.backup(dst_conn)
    finally:
        dst_conn.close()
        src_conn.close()


def create_backup_bundle(src_root: Path, dst_root: Path, backup_dir: Path) -> dict[str, Any]:
    backup_dir.mkdir(parents=True, exist_ok=True)
    src_db = src_root / RUNTIME_REL / DB_NAME
    dst_db = dst_root / RUNTIME_REL / DB_NAME
    backup_sqlite(src_db, backup_dir / "src-trainer.sqlite3")
    if dst_db.is_file():
        backup_sqlite(dst_db, backup_dir / "dst-trainer.sqlite3")
    copied: list[str] = []
    for base in (dst_root / RUNTIME_REL, dst_root / ".trainer" / "identity"):
        if not base.is_dir():
            continue
        for fname in ("SOUL.md", "USER.md", "MEMORY.md", "TEACHING.md", "browser_bridge.json"):
            candidate = base / fname
            if candidate.is_file():
                target = backup_dir / f"{base.name}-{fname}"
                shutil.copy2(candidate, target)
                copied.append(target.name)
    manifest = {
        "migration_id": MIGRATION_ID,
        "created_at": datetime.now(UTC).isoformat(),
        "src_root": str(src_root),
        "dst_root": str(dst_root),
        "has_dst_db": dst_db.is_file(),
        "files": copied,
    }
    (backup_dir / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


def copy_non_runtime_assets(src_root: Path, dst_root: Path) -> dict[str, str]:
    """Copy library carrier files non-destructively; return old->new path remaps on conflict."""
    remaps: dict[str, str] = {}
    for folder_name in ("Knowledge", "Assets", "study-materials", ".assets"):
        src_dir = src_root / folder_name
        if not src_dir.is_dir():
            continue
        for src_file in src_dir.rglob("*"):
            if not src_file.is_file():
                continue
            rel = src_file.relative_to(src_root)
            dst_file = dst_root / rel
            dst_file.parent.mkdir(parents=True, exist_ok=True)
            if not dst_file.exists():
                shutil.copy2(src_file, dst_file)
                continue
            src_hash = sha256_file(src_file)
            if src_hash == sha256_file(dst_file):
                continue
            renamed = dst_file.with_name(f"{dst_file.stem}-browser-{src_hash[:8]}{dst_file.suffix}")
            shutil.copy2(src_file, renamed)
            remaps[str(src_file)] = str(renamed)
            remaps[str(rel)] = str(renamed.relative_to(dst_root))
    return remaps


def merge_browser_bridge_revocations(src_data_dir: Path, dst_data_dir: Path) -> None:
    src_file, dst_file = src_data_dir / "browser_bridge.json", dst_data_dir / "browser_bridge.json"
    if not src_file.is_file():
        return
    try:
        src_data = json.loads(src_file.read_text(encoding="utf-8"))
        dst_data = json.loads(dst_file.read_text(encoding="utf-8")) if dst_file.is_file() else {}
    except (OSError, ValueError):
        return
    if not isinstance(src_data, dict) or not isinstance(dst_data, dict):
        return
    revoked_hashes = list(
        dict.fromkeys([*(dst_data.get("revoked_token_hashes") or []), *(src_data.get("revoked_token_hashes") or [])])
    )
    revoked_origins = list(
        dict.fromkeys(
            [*(dst_data.get("revoked_extension_origins") or []), *(src_data.get("revoked_extension_origins") or [])]
        )
    )
    dst_data["revoked_token_hashes"] = revoked_hashes
    dst_data["revoked_extension_origins"] = revoked_origins
    creds = dst_data.get("credentials")
    if isinstance(creds, dict):
        revoked_set = set(revoked_hashes)
        dst_data["credentials"] = {k: v for k, v in creds.items() if k not in revoked_set}
    dst_file.parent.mkdir(parents=True, exist_ok=True)
    dst_file.write_text(json.dumps(dst_data, indent=2, ensure_ascii=False), encoding="utf-8")


def rollback_browser_study_merge(dst_root: Path, backup_dir: Path) -> dict[str, Any]:
    """Restore destination SQLite database and bridge files from a merge backup bundle."""
    dst_data = dst_root.expanduser().resolve(strict=False) / RUNTIME_REL
    dst_backup = backup_dir / "dst-trainer.sqlite3"
    if not dst_backup.is_file():
        return {"status": "no_dst_backup"}
    backup_sqlite(dst_backup, dst_data / DB_NAME)
    for fname in ("runtime-browser_bridge.json",):
        candidate = backup_dir / fname
        if candidate.is_file():
            shutil.copy2(candidate, dst_data / "browser_bridge.json")
    (dst_data / STATE_FILENAME).unlink(missing_ok=True)
    return {"status": "rolled_back", "backup_dir": str(backup_dir)}
