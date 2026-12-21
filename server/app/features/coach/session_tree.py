"""Pi-style append-only session branching tree and idempotency pruning helpers."""

from __future__ import annotations

import hashlib
import json
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from ...core.models import utc_now_iso
from ...platform.compression import COMPRESSION_THRESHOLD_BYTES

VALID_NODE_KINDS = frozenset({"message", "compaction", "branch_summary", "checkpoint"})

SESSION_TREE_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS session_nodes (
        node_id TEXT PRIMARY KEY,
        parent_id TEXT,
        session_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        blob_ref TEXT,
        inline_json TEXT,
        seq INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_session_nodes_session_seq
    ON session_nodes(session_id, seq);
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_session_nodes_workspace_session
    ON session_nodes(workspace_id, session_id);
    """,
    """
    CREATE TABLE IF NOT EXISTS session_heads (
        session_id TEXT PRIMARY KEY,
        active_leaf_id TEXT,
        updated_at TEXT NOT NULL
    );
    """,
)


def _canonical_message_key(msg: dict[str, Any]) -> tuple[str, str]:
    msg_id = str(msg.get("id") or msg.get("message_id") or "").strip()
    canonical = json.dumps(msg, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    return msg_id, digest


def _decode_node_row(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    from .storage_engine import get_turn_blob

    data: Any = None
    if row["blob_ref"]:
        blob = get_turn_blob(conn, str(row["blob_ref"]))
        if blob is not None:
            data = json.loads(blob)
    elif row["inline_json"]:
        data = json.loads(str(row["inline_json"]))
    return {
        "node_id": str(row["node_id"]),
        "parent_id": row["parent_id"],
        "session_id": str(row["session_id"]),
        "workspace_id": str(row["workspace_id"]),
        "kind": str(row["kind"]),
        "seq": int(row["seq"]),
        "created_at": str(row["created_at"]),
        "payload": data,
    }


def append_session_node(
    conn: sqlite3.Connection,
    *,
    session_id: str,
    workspace_id: str,
    kind: str,
    payload: dict[str, Any],
    parent_id: str | None = None,
    explicit_root: bool = False,
    node_id: str | None = None,
) -> str:
    """Append one immutable node to the session branching tree."""
    from .storage_engine import put_turn_blob

    safe_kind = kind if kind in VALID_NODE_KINDS else "message"
    nid = str(node_id or f"node-{uuid4().hex[:16]}")
    if parent_id is None and not explicit_root:
        head = conn.execute(
            "SELECT active_leaf_id FROM session_heads WHERE session_id = ? LIMIT 1",
            (session_id,),
        ).fetchone()
        if head is not None and head["active_leaf_id"]:
            parent_id = str(head["active_leaf_id"])
            row = conn.execute("SELECT COALESCE(MAX(seq), -1) AS max_seq FROM session_nodes WHERE session_id = ?", (session_id,)).fetchone()
            seq = int(row["max_seq"]) + 1 if row is not None else 0
        else:
            row = conn.execute("SELECT node_id, seq FROM session_nodes WHERE session_id = ? ORDER BY seq DESC LIMIT 1", (session_id,)).fetchone()
            parent_id = str(row["node_id"]) if row is not None else None
            seq = (int(row["seq"]) + 1) if row is not None else 0
    else:
        row = conn.execute("SELECT COALESCE(MAX(seq), -1) AS max_seq FROM session_nodes WHERE session_id = ?", (session_id,)).fetchone()
        seq = int(row["max_seq"]) + 1 if row is not None else 0
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(serialized.encode("utf-8")) >= COMPRESSION_THRESHOLD_BYTES:
        blob_ref: str | None = put_turn_blob(conn, serialized, workspace_id=workspace_id, session_id=session_id)
        inline_json: str | None = None
    else:
        blob_ref = None
        inline_json = serialized
    conn.execute(
        """
        INSERT OR IGNORE INTO session_nodes (
            node_id, parent_id, session_id, workspace_id, kind, blob_ref, inline_json, seq, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (nid, parent_id, session_id, workspace_id, safe_kind, blob_ref, inline_json, seq, utc_now_iso()),
    )
    return nid


def _set_active_head(conn: sqlite3.Connection, session_id: str, active_leaf_id: str | None) -> None:
    conn.execute(
        """
        INSERT INTO session_heads (session_id, active_leaf_id, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
            active_leaf_id = excluded.active_leaf_id,
            updated_at = excluded.updated_at
        """,
        (session_id, active_leaf_id, utc_now_iso()),
    )


def list_session_nodes(conn: sqlite3.Connection, session_id: str) -> list[dict[str, Any]]:
    """Return all nodes belonging to ``session_id`` in append order."""
    rows = conn.execute(
        """
        SELECT node_id, parent_id, session_id, workspace_id, kind, blob_ref, inline_json, seq, created_at
        FROM session_nodes WHERE session_id = ? ORDER BY seq ASC
        """,
        (session_id,),
    ).fetchall()
    return [_decode_node_row(conn, row) for row in rows]


def list_active_session_messages(conn: sqlite3.Connection, session_id: str) -> list[dict[str, Any]]:
    """Walk the active branch from ``session_heads`` back to root and return message nodes in order."""
    head = conn.execute(
        "SELECT active_leaf_id FROM session_heads WHERE session_id = ? LIMIT 1",
        (session_id,),
    ).fetchone()
    if head is None:
        rows = conn.execute(
            """
            SELECT node_id, parent_id, session_id, workspace_id, kind, blob_ref, inline_json, seq, created_at
            FROM session_nodes WHERE session_id = ? AND kind = 'message' ORDER BY seq ASC
            """,
            (session_id,),
        ).fetchall()
        return [_decode_node_row(conn, row) for row in rows]
    leaf_id = head["active_leaf_id"]
    if not leaf_id:
        return []
    chain: list[dict[str, Any]] = []
    seen: set[str] = set()
    cursor: str | None = str(leaf_id)
    while cursor and cursor not in seen:
        seen.add(cursor)
        row = conn.execute(
            """
            SELECT node_id, parent_id, session_id, workspace_id, kind, blob_ref, inline_json, seq, created_at
            FROM session_nodes WHERE node_id = ? LIMIT 1
            """,
            (cursor,),
        ).fetchone()
        if row is None:
            break
        if str(row["kind"]) == "message":
            chain.append(_decode_node_row(conn, row))
        cursor = str(row["parent_id"]) if row["parent_id"] else None
    chain.reverse()
    return chain


def fork_session_tree(
    conn: sqlite3.Connection,
    *,
    source_session_id: str,
    target_session_id: str,
    workspace_id: str,
    leaf_node_id: str | None = None,
) -> str | None:
    """Create an O(1) zero-copy branch summary pointer into ``source_session_id``."""
    target_parent = leaf_node_id
    if target_parent is None:
        head = conn.execute("SELECT active_leaf_id FROM session_heads WHERE session_id = ? LIMIT 1", (source_session_id,)).fetchone()
        if head is not None and head["active_leaf_id"]:
            target_parent = str(head["active_leaf_id"])
        else:
            row = conn.execute("SELECT node_id FROM session_nodes WHERE session_id = ? ORDER BY seq DESC LIMIT 1", (source_session_id,)).fetchone()
            target_parent = str(row["node_id"]) if row is not None else None
    if target_parent is None:
        return None
    nid = append_session_node(
        conn,
        session_id=target_session_id,
        workspace_id=workspace_id,
        kind="branch_summary",
        parent_id=target_parent,
        payload={"forked_from_session": source_session_id, "forked_from_node": target_parent},
    )
    _set_active_head(conn, target_session_id, nid)
    return nid


def record_compaction_node(
    conn: sqlite3.Connection,
    *,
    session_id: str,
    workspace_id: str,
    summary_text: str,
    covered_count: int,
    parent_id: str | None = None,
) -> str:
    """Append a Pi-style ``CompactionEntry`` node onto ``session_nodes``."""
    return append_session_node(
        conn,
        session_id=session_id,
        workspace_id=workspace_id,
        kind="compaction",
        parent_id=parent_id,
        payload={"summary": summary_text, "covered_count": int(covered_count)},
    )


def find_session_message_node_id(
    conn: sqlite3.Connection,
    session_id: str,
    message_id: str,
) -> str | None:
    """Return the node_id on ``session_id``'s active branch matching ``message_id``."""
    target = str(message_id or "").strip()
    if not target:
        return None
    for node in reversed(list_active_session_messages(conn, session_id)):
        payload = node.get("payload")
        if not isinstance(payload, dict):
            continue
        mid = str(payload.get("id") or payload.get("message_id") or "").strip()
        if mid == target:
            return str(node["node_id"])
    return None


def sync_session_nodes_from_payload(
    conn: sqlite3.Connection,
    *,
    session_id: str,
    workspace_id: str,
    payload: dict[str, Any],
) -> None:
    """Reconcile ``session_nodes`` with ``payload`` by common prefix (append, edit, truncate)."""
    raw_messages = payload.get("messages")
    if not isinstance(raw_messages, list):
        snap = payload.get("snapshot")
        raw_messages = snap.get("messages") if isinstance(snap, dict) else None
    if not isinstance(raw_messages, list):
        return
    messages = [m for m in raw_messages if isinstance(m, dict)]
    existing_nodes = list_active_session_messages(conn, session_id)
    common = 0
    limit = min(len(existing_nodes), len(messages))
    while common < limit:
        old_payload = existing_nodes[common].get("payload")
        if not isinstance(old_payload, dict) or _canonical_message_key(old_payload) != _canonical_message_key(messages[common]):
            break
        common += 1
    if common == len(existing_nodes) == len(messages):
        if conn.execute("SELECT 1 FROM session_heads WHERE session_id = ? LIMIT 1", (session_id,)).fetchone() is None and existing_nodes:
            _set_active_head(conn, session_id, str(existing_nodes[-1]["node_id"]))
        return
    parent_id: str | None = str(existing_nodes[common - 1]["node_id"]) if common > 0 else None
    is_root = common == 0
    if common == len(existing_nodes) and len(messages) > common:
        head_row = conn.execute(
            "SELECT active_leaf_id FROM session_heads WHERE session_id = ? LIMIT 1",
            (session_id,),
        ).fetchone()
        if head_row is not None and head_row["active_leaf_id"]:
            parent_id = str(head_row["active_leaf_id"])
            is_root = False
    for msg in messages[common:]:
        parent_id = append_session_node(
            conn,
            session_id=session_id,
            workspace_id=workspace_id,
            kind="message",
            payload=msg,
            parent_id=parent_id,
            explicit_root=is_root,
        )
        is_root = False
    _set_active_head(conn, session_id, parent_id)


def prune_idempotency_cache(
    conn: sqlite3.Connection,
    *,
    workspace_id: str,
    max_per_workspace: int = 64,
    max_bytes_per_workspace: int = 2 * 1024 * 1024,
    ttl_days: int = 7,
) -> int:
    """Enforce count, workspace byte budget, and TTL bounds on ``request_idempotency_cache``."""
    cutoff = (datetime.now(UTC) - timedelta(days=max(1, int(ttl_days)))).isoformat()
    deleted = max(
        0,
        int(
            conn.execute(
                "DELETE FROM request_idempotency_cache WHERE workspace_id = ? AND created_at < ?",
                (workspace_id, cutoff),
            ).rowcount
            or 0
        ),
    )
    keep = max(1, int(max_per_workspace))
    deleted += max(
        0,
        int(
            conn.execute(
                """
                DELETE FROM request_idempotency_cache
                WHERE workspace_id = ? AND rowid NOT IN (
                    SELECT rowid FROM request_idempotency_cache
                    WHERE workspace_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ?
                )
                """,
                (workspace_id, workspace_id, keep),
            ).rowcount
            or 0
        ),
    )
    budget = max(4096, int(max_bytes_per_workspace))
    rows = conn.execute(
        "SELECT rowid, LENGTH(response_json) AS sz FROM request_idempotency_cache WHERE workspace_id = ? ORDER BY created_at DESC, rowid DESC",
        (workspace_id,),
    ).fetchall()
    used, drop_ids = 0, []
    for idx, row in enumerate(rows):
        size = int(row["sz"] or 0)
        if idx > 0 and used + size > budget:
            drop_ids.append(int(row["rowid"]))
        else:
            used += size
    if drop_ids:
        placeholders = ",".join("?" for _ in drop_ids)
        deleted += max(
            0,
            int(
                conn.execute(
                    f"DELETE FROM request_idempotency_cache WHERE rowid IN ({placeholders})",
                    drop_ids,
                ).rowcount
                or 0
            ),
        )
    return deleted
