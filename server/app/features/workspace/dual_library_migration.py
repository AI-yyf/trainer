"""Safe, idempotent, reversible merge of legacy ``~/.trainer/browser/study`` into ``<LibraryRoot>``."""

from __future__ import annotations

import json
import shutil
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ...core.identity import DEFAULT_LOCAL_OWNER_ID
from ...platform.compression import decode_text_envelope, encode_text_envelope
from ...platform.db import cjk_index_terms, open_sqlite_connection
from ...platform.locking import advisory_file_lock
from .dual_library_migration_io import (
    ARCHIVE_MARKER as ARCHIVE_MARKER,
)
from .dual_library_migration_io import (
    DB_NAME as DB_NAME,
)
from .dual_library_migration_io import (
    MIGRATION_ID as MIGRATION_ID,
)
from .dual_library_migration_io import (
    RUNTIME_REL as RUNTIME_REL,
)
from .dual_library_migration_io import (
    STATE_FILENAME as STATE_FILENAME,
)
from .dual_library_migration_io import (
    copy_non_runtime_assets,
    create_backup_bundle,
    merge_browser_bridge_revocations,
    quick_check,
    sha256_file,
)
from .dual_library_migration_io import (
    rollback_browser_study_merge as rollback_browser_study_merge,
)
from .repo.identity import DEFAULT_LOCAL_OWNER_NAME

_PROVENANCE_RANK = {"model_inferred": 1, "verified_outcome": 2, "explicit_user": 3}
_DIRECT_COPY_TABLES = (
    "trainer_roots", "trainer_projects", "project_contexts",
    "workspace_context_aliases", "project_provisionings", "workspace_admission_modes",
    "memory_share_grants", "turn_blobs", "sessions", "turn_blob_refs",
    "session_nodes", "session_heads", "agent_turn_checkpoints",
    "resource_versions", "resource_citations", "background_references",
    "library_assets", "asset_revisions", "asset_links", "teaching_assets",
    "user_profile", "learning_plan", "subplans", "goal_sessions", "plan_revisions",
    "global_plans", "global_plan_project_links", "project_profile_override",
    "structured_memory", "training_attempts", "training_evidence",
)


def _table_exists(conn: sqlite3.Connection, schema: str, table: str) -> bool:
    return conn.execute(
        f"SELECT 1 FROM {schema}.sqlite_master WHERE type='table' AND name=? LIMIT 1", (table,)
    ).fetchone() is not None


def _table_cols(conn: sqlite3.Connection, schema: str, table: str) -> list[str]:
    return [str(r[1]) for r in conn.execute(f"PRAGMA {schema}.table_info({table})").fetchall()]


def _owner_info(db_path: Path) -> tuple[str, str]:
    if not db_path.is_file():
        return DEFAULT_LOCAL_OWNER_ID, DEFAULT_LOCAL_OWNER_NAME
    conn = open_sqlite_connection(db_path)
    try:
        if not _table_exists(conn, "main", "local_owners"):
            return DEFAULT_LOCAL_OWNER_ID, DEFAULT_LOCAL_OWNER_NAME
        row = conn.execute("SELECT owner_id, payload FROM local_owners ORDER BY rowid ASC LIMIT 1").fetchone()
        if row is None:
            return DEFAULT_LOCAL_OWNER_ID, DEFAULT_LOCAL_OWNER_NAME
        payload = json.loads(row["payload"]) if row["payload"] else {}
        name = str(payload.get("displayName") or payload.get("display_name") or "").strip()
        return str(row["owner_id"]), name
    finally:
        conn.close()


def _owners_conflict(src_owner: tuple[str, str], dst_owner: tuple[str, str]) -> bool:
    src_id, src_name = src_owner
    dst_id, dst_name = dst_owner
    if src_id == dst_id:
        return False
    default_names = {"", DEFAULT_LOCAL_OWNER_NAME.casefold()}
    s_custom = src_name.casefold() not in default_names
    d_custom = dst_name.casefold() not in default_names
    return s_custom and d_custom and src_name.casefold() != dst_name.casefold()


def _sync_memory_fts(conn: sqlite3.Connection, row: dict[str, Any]) -> None:
    mid = str(row["id"])
    conn.execute("DELETE FROM personal_memory_fts WHERE memory_id = ?", (mid,))
    conn.execute("DELETE FROM personal_memory_fts_cjk WHERE memory_id = ?", (mid,))
    if row.get("status") != "active":
        return
    title, content, ev = str(row.get("title") or ""), str(row.get("content") or ""), str(row.get("evidence_summary") or "")
    conn.execute(
        "INSERT INTO personal_memory_fts (memory_id, owner_id, title, content, evidence_summary) VALUES (?, ?, ?, ?, ?)",
        (mid, str(row["owner_id"]), title, content, ev),
    )
    cjk = cjk_index_terms("\n".join(p for p in (title, content, ev) if p))
    if cjk:
        conn.execute("INSERT INTO personal_memory_fts_cjk (memory_id, owner_id, cjk_text) VALUES (?, ?, ?)", (mid, str(row["owner_id"]), cjk))


def _norm_text(value: object) -> str:
    return " ".join(str(value or "").casefold().split())


def _merge_personal_memories(conn: sqlite3.Connection, dst_owner_id: str) -> int:
    if not (_table_exists(conn, "src_mig", "personal_memory_items") and _table_exists(conn, "main", "personal_memory_items")):
        return 0
    existing_by_id = {
        str(r["id"]): dict(r) for r in conn.execute("SELECT * FROM main.personal_memory_items").fetchall()
    }
    active_by_scope_content: set[tuple[str, str, str]] = {
        (str(r["scope"]), str(r["kind"]), _norm_text(r["content"]))
        for r in existing_by_id.values() if r["status"] == "active"
    }
    merged = 0
    for srow in conn.execute("SELECT * FROM src_mig.personal_memory_items ORDER BY updated_at ASC").fetchall():
        src = dict(srow)
        src["owner_id"] = dst_owner_id
        mid = str(src["id"])
        # Preserve exact scope; never promote project:* entries to global during merge.
        scope, kind, norm_c = str(src["scope"]), str(src["kind"]), _norm_text(src["content"])
        if mid in existing_by_id:
            dst = existing_by_id[mid]
            if dst["status"] == "deleted":
                continue
            if src["status"] == "deleted" and str(src["updated_at"]) >= str(dst["updated_at"]):
                conn.execute("UPDATE main.personal_memory_items SET status='deleted', updated_at=? WHERE id=?", (src["updated_at"], mid))
                _sync_memory_fts(conn, {**src, "status": "deleted"})
                merged += 1
            elif str(src["updated_at"]) > str(dst["updated_at"]) and _PROVENANCE_RANK.get(str(src["provenance"]), 1) >= _PROVENANCE_RANK.get(str(dst["provenance"]), 1):
                conn.execute(
                    "UPDATE main.personal_memory_items SET kind=?, scope=?, title=?, content=?, evidence_summary=?, provenance=?, confidence=?, status=?, superseded_by_id=?, updated_at=? WHERE id=?",
                    (kind, scope, src["title"], src["content"], src["evidence_summary"], src["provenance"], src["confidence"], src["status"], src["superseded_by_id"], src["updated_at"], mid),
                )
                _sync_memory_fts(conn, src)
                merged += 1
            continue
        if src["status"] == "active" and (scope, kind, norm_c) in active_by_scope_content:
            continue
        conn.execute(
            """INSERT INTO main.personal_memory_items (
                id, owner_id, kind, scope, title, content, evidence_summary, provenance, confidence,
                status, superseded_by_id, source_workspace_id, source_session_id, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                mid, dst_owner_id, kind, scope, src["title"], src["content"], src["evidence_summary"],
                src["provenance"], src["confidence"], src["status"], src["superseded_by_id"],
                src["source_workspace_id"], src["source_session_id"], src["created_at"], src["updated_at"],
            ),
        )
        _sync_memory_fts(conn, src)
        if src["status"] == "active":
            active_by_scope_content.add((scope, kind, norm_c))
        merged += 1
    return merged


def _merge_resources_with_tombstones(conn: sqlite3.Connection, path_remaps: dict[str, str]) -> int:
    if not (_table_exists(conn, "src_mig", "resources") and _table_exists(conn, "main", "resources")):
        return 0
    if _table_exists(conn, "src_mig", "resource_tombstones") and _table_exists(conn, "main", "resource_tombstones"):
        conn.execute(
            """INSERT OR IGNORE INTO main.resource_tombstones (workspace_id, resource_id, payload, deletion_payload, deleted_at)
               SELECT workspace_id, resource_id, payload, deletion_payload, deleted_at FROM src_mig.resource_tombstones"""
        )
    tombstoned: set[tuple[str, str]] = {
        (str(r[0]), str(r[1]))
        for r in conn.execute("SELECT workspace_id, resource_id FROM main.resource_tombstones").fetchall()
    }
    for ws_id, res_id in tombstoned:
        conn.execute("DELETE FROM main.resources WHERE workspace_id = ? AND resource_id = ?", (ws_id, res_id))
    copied = 0
    for row in conn.execute("SELECT resource_id, workspace_id, payload FROM src_mig.resources").fetchall():
        rid, wid = str(row["resource_id"]), str(row["workspace_id"])
        if (wid, rid) in tombstoned:
            continue
        if conn.execute("SELECT 1 FROM main.resources WHERE resource_id = ? LIMIT 1", (rid,)).fetchone() is not None:
            continue
        decoded = decode_text_envelope(row["payload"])
        for old_p, new_p in path_remaps.items():
            if old_p in decoded:
                decoded = decoded.replace(old_p, new_p)
        conn.execute(
            "INSERT INTO main.resources (resource_id, workspace_id, payload) VALUES (?, ?, ?)",
            (rid, wid, encode_text_envelope(decoded)),
        )
        copied += 1
    return copied


def _merge_event_ledger(conn: sqlite3.Connection) -> int:
    if not (_table_exists(conn, "src_mig", "event_ledger") and _table_exists(conn, "main", "event_ledger")):
        return 0
    existing_ids = {str(r[0]) for r in conn.execute("SELECT event_id FROM main.event_ledger").fetchall()}
    existing_idem = {
        (str(r[0]), str(r[1])) for r in conn.execute("SELECT workspace_id, idempotency_key FROM main.event_ledger WHERE idempotency_key <> ''").fetchall()
    }
    max_seq = {
        str(r[0]): int(r[1]) for r in conn.execute("SELECT workspace_id, COALESCE(MAX(seq), 0) FROM main.event_ledger GROUP BY workspace_id").fetchall()
    }
    cols = [c for c in _table_cols(conn, "src_mig", "event_ledger") if c in set(_table_cols(conn, "main", "event_ledger"))]
    placeholders = ", ".join("?" for _ in cols)
    copied = 0
    for row in conn.execute(f"SELECT {', '.join(cols)} FROM src_mig.event_ledger ORDER BY occurred_at ASC, rowid ASC").fetchall():
        data = dict(zip(cols, row, strict=True))
        eid, ws, idem = str(data["event_id"]), str(data["workspace_id"]), str(data.get("idempotency_key") or "")
        if eid in existing_ids or (idem and (ws, idem) in existing_idem):
            continue
        next_s = max_seq.get(ws, 0) + 1
        max_seq[ws] = next_s
        if "seq" in data:
            data["seq"] = next_s
        conn.execute(f"INSERT INTO main.event_ledger ({', '.join(cols)}) VALUES ({placeholders})", [data[c] for c in cols])
        existing_ids.add(eid)
        if idem:
            existing_idem.add((ws, idem))
        copied += 1
    return copied


def merge_browser_study_into_library_root(src_root: Path, dst_root: Path) -> dict[str, Any]:
    """Idempotently merge legacy browser study library into authoritative ``dst_root``."""
    src_resolved, dst_resolved = src_root.expanduser().resolve(strict=False), dst_root.expanduser().resolve(strict=False)
    if src_resolved == dst_resolved:
        return {"status": "noop_same_root"}
    src_data, dst_data = src_resolved / RUNTIME_REL, dst_resolved / RUNTIME_REL
    src_db, dst_db = src_data / DB_NAME, dst_data / DB_NAME
    if not src_db.is_file():
        return {"status": "noop_no_source_db"}
    dst_data.mkdir(parents=True, exist_ok=True)
    with advisory_file_lock(dst_data / "dual-library-migration.lock", timeout=30.0):
        src_digest = sha256_file(src_db)
        state_path = dst_data / STATE_FILENAME
        if state_path.is_file():
            try:
                prev = json.loads(state_path.read_text(encoding="utf-8"))
                if prev.get("src_root") == str(src_resolved) and prev.get("src_digest") == src_digest:
                    return {"status": "already_migrated", "backup_dir": prev.get("backup_dir")}
            except (OSError, ValueError):
                pass
        if not quick_check(src_db) or (dst_db.is_file() and not quick_check(dst_db)):
            return {"status": "integrity_error"}
        if dst_db.is_file() and _owners_conflict(_owner_info(src_db), _owner_info(dst_db)):
            return {"status": "identity_conflict", "src_root": str(src_resolved), "dst_root": str(dst_resolved)}
        dst_owner_id = _owner_info(dst_db)[0] if dst_db.is_file() else DEFAULT_LOCAL_OWNER_ID
        ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        backup_dir = dst_data / "backups" / f"dual-library-merge-{ts}"
        create_backup_bundle(src_resolved, dst_resolved, backup_dir)
        path_remaps = copy_non_runtime_assets(src_resolved, dst_resolved)
        if not dst_db.is_file():
            shutil.copy2(src_db, dst_db)
            counts: dict[str, Any] = {"mode": "copied_initial_db"}
        else:
            conn = open_sqlite_connection(dst_db, isolation_level=None)
            try:
                conn.execute("ATTACH DATABASE ? AS src_mig", (str(src_db),))
                conn.execute("BEGIN IMMEDIATE")
                try:
                    # Copy local_owners first (only when absent) so FK references stay valid.
                    if _table_exists(conn, "src_mig", "local_owners") and _table_exists(conn, "main", "local_owners"):
                        conn.execute("INSERT OR IGNORE INTO main.local_owners (owner_id, payload) SELECT owner_id, payload FROM src_mig.local_owners")
                    if _table_exists(conn, "src_mig", "global_memory") and _table_exists(conn, "main", "global_memory"):
                        if conn.execute("SELECT 1 FROM main.global_memory WHERE owner_id = ? LIMIT 1", (dst_owner_id,)).fetchone() is None:
                            gm_row = conn.execute("SELECT payload FROM src_mig.global_memory ORDER BY rowid ASC LIMIT 1").fetchone()
                            if gm_row is not None:
                                conn.execute("INSERT OR IGNORE INTO main.global_memory (owner_id, payload) VALUES (?, ?)", (dst_owner_id, gm_row[0]))
                    if _table_exists(conn, "src_mig", "global_user_profile") and _table_exists(conn, "main", "global_user_profile"):
                        if conn.execute("SELECT 1 FROM main.global_user_profile LIMIT 1").fetchone() is None:
                            g_cols = [c for c in _table_cols(conn, "src_mig", "global_user_profile") if c in set(_table_cols(conn, "main", "global_user_profile"))]
                            if g_cols:
                                gc_list = ", ".join(g_cols)
                                conn.execute(f"INSERT OR IGNORE INTO main.global_user_profile ({gc_list}) SELECT {gc_list} FROM src_mig.global_user_profile")
                    table_counts = 0
                    for table in _DIRECT_COPY_TABLES:
                        if not (_table_exists(conn, "src_mig", table) and _table_exists(conn, "main", table)):
                            continue
                        common = [c for c in _table_cols(conn, "src_mig", table) if c in set(_table_cols(conn, "main", table))]
                        if common:
                            col_list = ", ".join(common)
                            cur = conn.execute(f"INSERT OR IGNORE INTO main.{table} ({col_list}) SELECT {col_list} FROM src_mig.{table}")
                            table_counts += max(0, cur.rowcount or 0)
                    mem_count = _merge_personal_memories(conn, dst_owner_id)
                    res_count = _merge_resources_with_tombstones(conn, path_remaps)
                    evt_count = _merge_event_ledger(conn)
                    if _table_exists(conn, "main", "identity_schema_migrations"):
                        conn.execute(
                            "INSERT OR REPLACE INTO main.identity_schema_migrations (migration_id, applied_at) VALUES (?, ?)",
                            (f"{MIGRATION_ID}:{src_digest[:12]}", datetime.now(UTC).isoformat()),
                        )
                    conn.execute("COMMIT")
                    counts = {"personal_memories": mem_count, "resources": res_count, "events": evt_count, "other_rows": table_counts}
                except Exception:
                    conn.execute("ROLLBACK")
                    raise
                finally:
                    conn.execute("DETACH DATABASE src_mig")
            finally:
                conn.close()
        if not quick_check(dst_db):
            rollback_browser_study_merge(dst_resolved, backup_dir)
            return {"status": "post_merge_integrity_failed_rolled_back", "backup_dir": str(backup_dir)}
        merge_browser_bridge_revocations(src_data, dst_data)
        record = {"migration_id": MIGRATION_ID, "src_root": str(src_resolved), "dst_root": str(dst_resolved), "src_digest": src_digest, "backup_dir": str(backup_dir), "counts": counts, "migrated_at": datetime.now(UTC).isoformat()}
        state_path.write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")
        (src_data / ARCHIVE_MARKER).write_text(json.dumps({"migratedTo": str(dst_resolved), "migratedAt": record["migrated_at"], "backupDir": str(backup_dir)}, indent=2), encoding="utf-8")
        return {"status": "migrated", **record}
