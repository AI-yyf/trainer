"""Coach slice persistence: sessions, turn checkpoints, idempotent request cache."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ...core.models import utc_now_iso
from ...platform.db import ensure_column, run_incremental_vacuum
from .storage_engine import (
    COACH_STORAGE_ENGINE_SCHEMA,
    compact_idempotency_payload,
    decode_stored_row,
    delete_session_blob_refs,
    encode_stored_row,
    externalize_heavy_fields,
    find_session_message_node_id,
    fork_session_tree,
    gc_orphan_turn_blobs,
    get_turn_blob,
    hydrate_heavy_fields,
    list_active_session_messages,
    list_session_nodes,
    prune_idempotency_cache,
    put_turn_blob,
    reconstruct_idempotency_payload,
    record_compaction_node,
    sync_session_blob_refs,
    sync_session_nodes_from_payload,
)

COACH_SCHEMA: tuple[str, ...] = (
    *COACH_STORAGE_ENGINE_SCHEMA,
    """
    CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT ''
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS agent_turn_checkpoints (
        checkpoint_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        context_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_agent_turn_checkpoints_workspace_session
    ON agent_turn_checkpoints(workspace_id, session_id, created_at DESC);
    """,
    """
    CREATE TABLE IF NOT EXISTS request_idempotency_cache (
        workspace_id TEXT NOT NULL,
        route_key TEXT NOT NULL,
        request_id TEXT NOT NULL,
        response_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, route_key, request_id)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_request_idempotency_workspace_created
    ON request_idempotency_cache(workspace_id, created_at DESC);
    """,
)


class CoachRepository:
    """Conversation sessions, agent turn checkpoints, and request idempotency."""
    if TYPE_CHECKING:
        _connect: Any

    def load_completed_request(self, workspace_id: str, route_key: str, request_id: str) -> dict[str, Any] | None:
        ws, rk, rid = str(workspace_id or "").strip(), str(route_key or "").strip(), str(request_id or "").strip()
        if not ws or not rid:
            return None
        with self._connect() as connection:
            row = connection.execute(
                "SELECT response_json FROM request_idempotency_cache WHERE workspace_id = ? AND route_key = ? AND request_id = ? LIMIT 1",
                (ws, rk, rid),
            ).fetchone()
            if row is None:
                return None
            parsed = decode_stored_row(row["response_json"])
            return reconstruct_idempotency_payload(connection, parsed) if isinstance(parsed, dict) else None

    def save_completed_request(
        self,
        workspace_id: str,
        route_key: str,
        request_id: str,
        payload: dict[str, Any],
        *,
        max_per_workspace: int = 64,
        max_bytes_per_workspace: int = 2 * 1024 * 1024,
        ttl_days: int = 7,
    ) -> None:
        ws, rk, rid = str(workspace_id or "").strip(), str(route_key or "").strip(), str(request_id or "").strip()
        if not ws or not rid:
            return
        with self._connect(immediate=True) as connection:
            slim = compact_idempotency_payload(connection, payload, workspace_id=ws)
            connection.execute(
                """
                INSERT INTO request_idempotency_cache (workspace_id, route_key, request_id, response_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(workspace_id, route_key, request_id) DO UPDATE SET
                    response_json = excluded.response_json,
                    created_at = excluded.created_at
                """,
                (ws, rk, rid, encode_stored_row(slim), utc_now_iso()),
            )
            if prune_idempotency_cache(connection, workspace_id=ws, max_per_workspace=max_per_workspace, max_bytes_per_workspace=max_bytes_per_workspace, ttl_days=ttl_days) > 0:
                gc_orphan_turn_blobs(connection, vacuum_pages=16)

    def save_session(self, session_id: str, workspace_id: str, payload: dict[str, Any]) -> str:
        updated_at = utc_now_iso()
        with self._connect(immediate=True) as connection:
            ext_payload = externalize_heavy_fields(connection, payload, workspace_id=workspace_id, session_id=session_id)
            sync_session_nodes_from_payload(connection, session_id=session_id, workspace_id=workspace_id, payload=ext_payload)
            sync_session_blob_refs(connection, ext_payload, workspace_id=workspace_id, session_id=session_id)
            connection.execute(
                """
                INSERT INTO sessions (session_id, workspace_id, payload, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
                """,
                (session_id, workspace_id, encode_stored_row(ext_payload), updated_at),
            )
            saves = int(getattr(self, "_saves_since_gc", 0)) + 1
            if saves >= 25:
                self._saves_since_gc = 0
                gc_orphan_turn_blobs(connection, vacuum_pages=16)
            else:
                self._saves_since_gc = saves
        return updated_at

    def get_session_updated_at(self, session_id: str) -> str:
        with self._connect() as connection:
            row = connection.execute("SELECT updated_at FROM sessions WHERE session_id = ? LIMIT 1", (session_id,)).fetchone()
        return str(row["updated_at"] or "") if row is not None else ""

    def load_session(self, session_id: str) -> dict[str, Any] | None:
        with self._connect() as connection:
            row = connection.execute("SELECT payload FROM sessions WHERE session_id = ?", (session_id,)).fetchone()
            return hydrate_heavy_fields(connection, decode_stored_row(row["payload"])) if row else None

    def load_latest_session_for_workspace(self, workspace_id: str) -> dict[str, Any] | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM sessions WHERE workspace_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 1",
                (workspace_id,),
            ).fetchone()
            return hydrate_heavy_fields(connection, decode_stored_row(row["payload"])) if row else None

    def load_latest_session(self) -> dict[str, Any] | None:
        """Return the newest stored session payload across every workspace."""
        with self._connect() as connection:
            row = connection.execute("SELECT payload FROM sessions ORDER BY updated_at DESC, rowid DESC LIMIT 1").fetchone()
            return hydrate_heavy_fields(connection, decode_stored_row(row["payload"])) if row else None

    def load_latest_session_by_ids(self, workspace_id: str, session_ids: list[str]) -> dict[str, Any] | None:
        cleaned_ids = [item.strip() for item in session_ids if item and item.strip()]
        if not cleaned_ids:
            return None
        placeholders = ",".join("?" for _ in cleaned_ids)
        with self._connect() as connection:
            row = connection.execute(
                f"SELECT payload FROM sessions WHERE workspace_id = ? AND session_id IN ({placeholders}) ORDER BY updated_at DESC, rowid DESC LIMIT 1",
                [workspace_id, *cleaned_ids],
            ).fetchone()
            return hydrate_heavy_fields(connection, decode_stored_row(row["payload"])) if row else None

    def list_sessions_for_workspace(
        self,
        workspace_id: str,
        *,
        limit: int = 50,
        hydrate: bool = False,
    ) -> list[dict[str, Any]]:
        """Return stored session payloads for a workspace, newest first (lazy by default)."""
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT session_id, payload FROM sessions WHERE workspace_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?",
                (workspace_id, limit),
            ).fetchall()
            sessions: list[dict[str, Any]] = []
            for row in rows:
                try:
                    decoded = decode_stored_row(row["payload"])
                    payload = hydrate_heavy_fields(connection, decoded) if hydrate else decoded
                except (TypeError, ValueError):
                    continue
                if isinstance(payload, dict):
                    payload.setdefault("session_id", row["session_id"])
                    sessions.append(payload)
        return sessions

    def delete_session(self, session_id: str, *, workspace_id: str | None = None) -> bool:
        """Delete a persisted session, its nodes, checkpoints, refs, and orphan blobs."""
        sid = str(session_id or "").strip()
        if not sid:
            return False
        ws = str(workspace_id or "").strip()
        where, params = ("session_id = ? AND workspace_id = ?", (sid, ws)) if ws else ("session_id = ?", (sid,))
        with self._connect(immediate=True) as connection:
            deleted = connection.execute(f"DELETE FROM sessions WHERE {where}", params).rowcount > 0
            if deleted:
                connection.execute(f"DELETE FROM agent_turn_checkpoints WHERE {where}", params)
                protected: set[str] = set()
                frontier = [
                    str(r["active_leaf_id"])
                    for r in connection.execute("SELECT active_leaf_id FROM session_heads WHERE session_id != ? AND active_leaf_id IS NOT NULL", (sid,))
                ]
                while frontier:
                    cur = frontier.pop()
                    if not cur or cur in protected:
                        continue
                    protected.add(cur)
                    p_row = connection.execute("SELECT parent_id FROM session_nodes WHERE node_id = ? LIMIT 1", (cur,)).fetchone()
                    if p_row is not None and p_row["parent_id"]:
                        frontier.append(str(p_row["parent_id"]))
                if protected:
                    ph = ",".join("?" for _ in protected)
                    connection.execute(f"DELETE FROM session_nodes WHERE {where} AND node_id NOT IN ({ph})", (*params, *sorted(protected)))
                else:
                    connection.execute(f"DELETE FROM session_nodes WHERE {where}", params)
                connection.execute("DELETE FROM session_heads WHERE session_id = ?", (sid,))
                delete_session_blob_refs(connection, session_id=sid, workspace_id=ws or None)
                if gc_orphan_turn_blobs(connection, vacuum_pages=32) == 0:
                    run_incremental_vacuum(connection, pages=32)
        return deleted

    def save_agent_turn_checkpoint(
        self,
        *,
        checkpoint_id: str,
        workspace_id: str,
        session_id: str,
        context_id: str,
        created_at: str,
        payload: dict[str, Any],
        on_commit_in_tx: Callable[[sqlite3.Connection], None] | None = None,
    ) -> None:
        """Append a durable agent trace. Checkpoints are intentionally immutable."""
        with self._connect(immediate=True) as connection:
            ext_payload = externalize_heavy_fields(connection, payload, workspace_id=workspace_id, session_id=session_id)
            connection.execute(
                """
                INSERT INTO agent_turn_checkpoints (checkpoint_id, workspace_id, session_id, context_id, created_at, payload)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (checkpoint_id, workspace_id, session_id, context_id, created_at, encode_stored_row(ext_payload)),
            )
            if on_commit_in_tx is not None:
                on_commit_in_tx(connection)

    def load_agent_turn_checkpoint(self, checkpoint_id: str, workspace_id: str) -> dict[str, Any] | None:
        """Load one checkpoint only when it belongs to the requesting workspace."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM agent_turn_checkpoints WHERE checkpoint_id = ? AND workspace_id = ? LIMIT 1",
                (checkpoint_id, workspace_id),
            ).fetchone()
            return hydrate_heavy_fields(connection, decode_stored_row(row["payload"])) if row else None

    def list_agent_turn_checkpoints(self, workspace_id: str, *, session_id: str | None = None, limit: int = 20) -> list[dict[str, Any]]:
        """Return durable checkpoints in newest-first order for one workspace."""
        query = "SELECT payload FROM agent_turn_checkpoints WHERE workspace_id = ?"
        params: list[Any] = [workspace_id]
        if session_id:
            query += " AND session_id = ?"
            params.append(session_id)
        query += " ORDER BY created_at DESC LIMIT ?"
        params.append(max(1, min(int(limit), 100)))
        with self._connect() as connection:
            rows = connection.execute(query, params).fetchall()
            return [hydrate_heavy_fields(connection, decode_stored_row(row["payload"])) for row in rows]

    def store_turn_blob(self, raw_text: str, *, workspace_id: str = "", session_id: str = "") -> str:
        with self._connect(immediate=True) as connection:
            return put_turn_blob(connection, raw_text, workspace_id=workspace_id, session_id=session_id)

    def load_turn_blob(self, sha256: str, *, workspace_id: str | None = None) -> str | None:
        with self._connect() as connection:
            return get_turn_blob(connection, sha256, workspace_id=workspace_id)

    def gc_orphan_blobs(self, *, vacuum_pages: int = 64) -> int:
        with self._connect(immediate=True) as connection:
            return gc_orphan_turn_blobs(connection, vacuum_pages=vacuum_pages)

    def find_message_node_id(self, session_id: str, message_id: str) -> str | None:
        with self._connect() as connection:
            return find_session_message_node_id(connection, session_id, message_id)

    def fork_session_branch(self, *, source_session_id: str, target_session_id: str, workspace_id: str, leaf_node_id: str | None = None) -> str | None:
        with self._connect(immediate=True) as connection:
            return fork_session_tree(connection, source_session_id=source_session_id, target_session_id=target_session_id, workspace_id=workspace_id, leaf_node_id=leaf_node_id)

    def append_compaction_entry(self, *, session_id: str, workspace_id: str, summary_text: str, covered_count: int) -> str:
        with self._connect(immediate=True) as connection:
            return record_compaction_node(connection, session_id=session_id, workspace_id=workspace_id, summary_text=summary_text, covered_count=covered_count)

    def list_session_tree_nodes(self, session_id: str) -> list[dict[str, Any]]:
        with self._connect() as connection:
            return list_session_nodes(connection, session_id)

    def get_session_active_leaf_id(self, session_id: str) -> str | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT active_leaf_id FROM session_heads WHERE session_id = ? LIMIT 1",
                (session_id,),
            ).fetchone()
            return str(row["active_leaf_id"]) if row is not None and row["active_leaf_id"] else None

    def list_active_branch_messages(self, session_id: str) -> list[dict[str, Any]]:
        with self._connect() as connection:
            return list_active_session_messages(connection, session_id)

    def _backfill_session_columns(self, connection: sqlite3.Connection) -> None:
        ensure_column(connection, "sessions", "updated_at", "TEXT NOT NULL DEFAULT ''")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_sessions_workspace_updated_at ON sessions(workspace_id, updated_at DESC)"
        )
