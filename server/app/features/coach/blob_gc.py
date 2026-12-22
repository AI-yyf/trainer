"""Workspace ownership refs and orphan garbage collection for ``turn_blobs``."""

from __future__ import annotations

import json
import sqlite3
from typing import Any

from ...platform.compression import decode_json_payload, decompress_bytes
from ...platform.db import run_incremental_vacuum

BLOB_REF_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS turn_blob_refs (
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL DEFAULT '',
        sha256 TEXT NOT NULL,
        PRIMARY KEY (workspace_id, session_id, sha256)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_turn_blob_refs_sha256
    ON turn_blob_refs(sha256);
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_turn_blob_refs_workspace_sha
    ON turn_blob_refs(workspace_id, sha256);
    """,
)


def record_turn_blob_ref(
    conn: sqlite3.Connection,
    *,
    workspace_id: str,
    session_id: str = "",
    sha256: str,
) -> None:
    ws = str(workspace_id or "").strip()
    sid = str(session_id or "").strip()
    digest = str(sha256 or "").strip().lower()
    if not ws or not sid or len(digest) != 64:
        return
    conn.execute(
        """
        INSERT OR IGNORE INTO turn_blob_refs (workspace_id, session_id, sha256)
        VALUES (?, ?, ?)
        """,
        (ws, sid, digest),
    )


def collect_blob_refs(value: Any, out: set[str]) -> None:
    """Recursively collect every referenced SHA-256 hex digest inside a JSON structure."""
    if isinstance(value, dict):
        blob_id = value.get("__trainer_blob__")
        if isinstance(blob_id, str) and len(blob_id) == 64:
            out.add(blob_id.lower())
        if value.get("lazy") is True:
            lazy_id = value.get("blob_id")
            if isinstance(lazy_id, str) and len(lazy_id) == 64:
                out.add(lazy_id.lower())
        for k, v in value.items():
            if k.endswith("_blob_ref") and isinstance(v, str) and len(v) == 64:
                out.add(v.lower())
            else:
                collect_blob_refs(v, out)
    elif isinstance(value, list):
        for item in value:
            collect_blob_refs(item, out)


def _collect_session_node_refs(
    conn: sqlite3.Connection,
    where_sql: str,
    params: tuple[Any, ...],
    out: set[str],
) -> None:
    seen_node_blobs: set[str] = set()
    rows = conn.execute(
        f"SELECT blob_ref, inline_json FROM session_nodes {where_sql}",
        params,
    )
    for row in rows:
        blob_ref = row["blob_ref"]
        if isinstance(blob_ref, str) and len(blob_ref) == 64:
            digest = blob_ref.lower()
            out.add(digest)
            if digest not in seen_node_blobs:
                seen_node_blobs.add(digest)
                blob_row = conn.execute(
                    "SELECT codec, data FROM turn_blobs WHERE sha256 = ? LIMIT 1",
                    (digest,),
                ).fetchone()
                if blob_row is not None:
                    try:
                        parsed_blob = json.loads(
                            decompress_bytes(str(blob_row["codec"]), blob_row["data"]).decode("utf-8")
                        )
                    except Exception:
                        parsed_blob = None
                    if parsed_blob is not None:
                        collect_blob_refs(parsed_blob, out)
        inline = row["inline_json"]
        if isinstance(inline, str) and (
            "__trainer_blob__" in inline or "_blob_ref" in inline or '"lazy"' in inline
        ):
            try:
                parsed_inline = json.loads(inline)
            except Exception:
                continue
            collect_blob_refs(parsed_inline, out)


def register_payload_blob_refs(
    conn: sqlite3.Connection,
    payload: Any,
    *,
    workspace_id: str,
    session_id: str = "",
) -> None:
    ws = str(workspace_id or "").strip()
    if not ws:
        return
    refs: set[str] = set()
    collect_blob_refs(payload, refs)
    for digest in refs:
        record_turn_blob_ref(conn, workspace_id=ws, session_id=session_id, sha256=digest)


def _legacy_workspace_owns_blob(conn: sqlite3.Connection, sha256: str, workspace_id: str) -> bool:
    for table, col in (
        ("sessions", "payload"),
        ("agent_turn_checkpoints", "payload"),
        ("request_idempotency_cache", "response_json"),
    ):
        for row in conn.execute(f"SELECT {col} AS val FROM {table} WHERE workspace_id = ?", (workspace_id,)):
            try:
                parsed = decode_json_payload(row["val"])
            except Exception:
                continue
            refs: set[str] = set()
            collect_blob_refs(parsed, refs)
            if sha256 in refs:
                return True
    node_hit = conn.execute(
        "SELECT 1 FROM session_nodes WHERE workspace_id = ? AND blob_ref = ? LIMIT 1",
        (workspace_id, sha256),
    ).fetchone()
    if node_hit is not None:
        return True
    return False


def sync_session_blob_refs(
    conn: sqlite3.Connection,
    payload: Any,
    *,
    workspace_id: str,
    session_id: str,
) -> None:
    """Replace ``turn_blob_refs`` for one session with refs still live in its payload, nodes, and checkpoints."""
    ws = str(workspace_id or "").strip()
    sid = str(session_id or "").strip()
    if not ws or not sid:
        return
    conn.execute(
        "DELETE FROM turn_blob_refs WHERE workspace_id = ? AND session_id = ?",
        (ws, sid),
    )
    refs: set[str] = set()
    collect_blob_refs(payload, refs)
    _collect_session_node_refs(conn, "WHERE workspace_id = ? AND session_id = ?", (ws, sid), refs)
    for row in conn.execute(
        "SELECT payload FROM agent_turn_checkpoints WHERE workspace_id = ? AND session_id = ?",
        (ws, sid),
    ):
        try:
            parsed = decode_json_payload(row["payload"])
        except Exception:
            continue
        collect_blob_refs(parsed, refs)
    for digest in refs:
        record_turn_blob_ref(conn, workspace_id=ws, session_id=sid, sha256=digest)


def blob_owned_by_workspace(conn: sqlite3.Connection, sha256: str, workspace_id: str) -> bool:
    ws = str(workspace_id or "").strip()
    digest = str(sha256 or "").strip().lower()
    if not ws or len(digest) != 64:
        return False
    row = conn.execute(
        "SELECT 1 FROM turn_blob_refs WHERE workspace_id = ? AND sha256 = ? LIMIT 1",
        (ws, digest),
    ).fetchone()
    if row is not None:
        return True
    return _legacy_workspace_owns_blob(conn, digest, ws)


def delete_session_blob_refs(
    conn: sqlite3.Connection,
    *,
    session_id: str,
    workspace_id: str | None = None,
) -> None:
    sid = str(session_id or "").strip()
    if not sid:
        return
    ws = str(workspace_id or "").strip()
    if ws:
        conn.execute(
            "DELETE FROM turn_blob_refs WHERE session_id = ? AND workspace_id = ?",
            (sid, ws),
        )
    else:
        conn.execute("DELETE FROM turn_blob_refs WHERE session_id = ?", (sid,))


def _collect_all_live_blob_refs(conn: sqlite3.Connection) -> set[str]:
    live: set[str] = set()
    for row in conn.execute("SELECT DISTINCT sha256 FROM turn_blob_refs"):
        live.add(str(row["sha256"]).lower())
    _collect_session_node_refs(conn, "", (), live)
    for table, col in (
        ("sessions", "payload"),
        ("agent_turn_checkpoints", "payload"),
        ("request_idempotency_cache", "response_json"),
    ):
        for row in conn.execute(f"SELECT {col} AS val FROM {table}"):
            try:
                parsed = decode_json_payload(row["val"])
            except Exception:
                continue
            collect_blob_refs(parsed, live)
    return live


def gc_orphan_turn_blobs(conn: sqlite3.Connection, *, vacuum_pages: int = 64) -> int:
    """Delete ``turn_blobs`` not referenced by any surviving ref, node, session, checkpoint, or cache."""
    live = _collect_all_live_blob_refs(conn)
    all_rows = conn.execute("SELECT sha256 FROM turn_blobs").fetchall()
    orphans = [str(r["sha256"]) for r in all_rows if str(r["sha256"]).lower() not in live]
    if not orphans:
        return 0
    deleted = 0
    for idx in range(0, len(orphans), 200):
        chunk = orphans[idx : idx + 200]
        placeholders = ",".join("?" for _ in chunk)
        cur = conn.execute(f"DELETE FROM turn_blobs WHERE sha256 IN ({placeholders})", chunk)
        deleted += max(0, int(cur.rowcount or 0))
    if deleted > 0:
        run_incremental_vacuum(conn, pages=vacuum_pages)
    return deleted
