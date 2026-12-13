"""Coach slice persistence: sessions, turn checkpoints, idempotent request cache."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ...core.models import utc_now_iso
from ...platform.db import ensure_column

COACH_SCHEMA: tuple[str, ...] = (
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

    def load_completed_request(
        self,
        workspace_id: str,
        route_key: str,
        request_id: str,
    ) -> dict[str, Any] | None:
        ws = str(workspace_id or "").strip()
        rk = str(route_key or "").strip()
        rid = str(request_id or "").strip()
        if not ws or not rid:
            return None
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT response_json FROM request_idempotency_cache
                WHERE workspace_id = ? AND route_key = ? AND request_id = ?
                LIMIT 1
                """,
                (ws, rk, rid),
            ).fetchone()
        if row is None:
            return None
        parsed = json.loads(row["response_json"])
        return parsed if isinstance(parsed, dict) else None

    def save_completed_request(
        self,
        workspace_id: str,
        route_key: str,
        request_id: str,
        payload: dict[str, Any],
        *,
        max_per_workspace: int = 128,
    ) -> None:
        ws = str(workspace_id or "").strip()
        rk = str(route_key or "").strip()
        rid = str(request_id or "").strip()
        if not ws or not rid:
            return
        serialized = json.dumps(payload, ensure_ascii=False, default=str)
        now = utc_now_iso()
        with self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                """
                INSERT INTO request_idempotency_cache (
                    workspace_id, route_key, request_id, response_json, created_at
                ) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(workspace_id, route_key, request_id) DO UPDATE SET
                    response_json = excluded.response_json,
                    created_at = excluded.created_at
                """,
                (ws, rk, rid, serialized, now),
            )
            keep = max(1, int(max_per_workspace))
            connection.execute(
                """
                DELETE FROM request_idempotency_cache
                WHERE workspace_id = ? AND rowid NOT IN (
                    SELECT rowid FROM request_idempotency_cache
                    WHERE workspace_id = ?
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ?
                )
                """,
                (ws, ws, keep),
            )
            connection.commit()

    def save_session(self, session_id: str, workspace_id: str, payload: dict[str, Any]) -> None:
        updated_at = utc_now_iso()
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO sessions (session_id, workspace_id, payload, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    payload = excluded.payload,
                    updated_at = excluded.updated_at
                """,
                (session_id, workspace_id, json.dumps(payload), updated_at),
            )

    def load_session(self, session_id: str) -> dict[str, Any] | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM sessions WHERE session_id = ?",
                (session_id,),
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    def load_latest_session_for_workspace(self, workspace_id: str) -> dict[str, Any] | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM sessions
                WHERE workspace_id = ?
                ORDER BY updated_at DESC, rowid DESC
                LIMIT 1
                """,
                (workspace_id,),
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    def load_latest_session(self) -> dict[str, Any] | None:
        """Return the newest stored session payload across every workspace.

        A restarted sidecar holds no resident session until the host reconnects,
        so callers that must answer "which workspace did this sidecar serve
        last?" read it from storage instead of refusing.
        """
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM sessions
                ORDER BY updated_at DESC, rowid DESC
                LIMIT 1
                """
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    def load_latest_session_by_ids(
        self,
        workspace_id: str,
        session_ids: list[str],
    ) -> dict[str, Any] | None:
        cleaned_ids = [item.strip() for item in session_ids if item and item.strip()]
        if not cleaned_ids:
            return None
        placeholders = ",".join("?" for _ in cleaned_ids)
        with self._connect() as connection:
            row = connection.execute(
                f"""
                SELECT payload FROM sessions
                WHERE workspace_id = ? AND session_id IN ({placeholders})
                ORDER BY updated_at DESC, rowid DESC
                LIMIT 1
                """,
                [workspace_id, *cleaned_ids],
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    def list_sessions_for_workspace(
        self,
        workspace_id: str,
        *,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Return stored session payloads for a workspace, newest first."""
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT session_id, payload FROM sessions
                WHERE workspace_id = ?
                ORDER BY updated_at DESC, rowid DESC
                LIMIT ?
                """,
                (workspace_id, limit),
            ).fetchall()
        sessions: list[dict[str, Any]] = []
        for row in rows:
            try:
                payload = json.loads(row["payload"])
            except (TypeError, ValueError):
                continue
            if isinstance(payload, dict):
                payload.setdefault("session_id", row["session_id"])
                sessions.append(payload)
        return sessions

    def delete_session(
        self,
        session_id: str,
        *,
        workspace_id: str | None = None,
    ) -> bool:
        """Delete a persisted session and its turn checkpoints from SQLite."""
        cleaned_session_id = str(session_id or "").strip()
        if not cleaned_session_id:
            return False
        cleaned_workspace_id = str(workspace_id or "").strip()
        with self._connect() as connection:
            if cleaned_workspace_id:
                cursor = connection.execute(
                    "DELETE FROM sessions WHERE session_id = ? AND workspace_id = ?",
                    (cleaned_session_id, cleaned_workspace_id),
                )
            else:
                cursor = connection.execute(
                    "DELETE FROM sessions WHERE session_id = ?",
                    (cleaned_session_id,),
                )
            deleted = cursor.rowcount > 0
            if deleted:
                if cleaned_workspace_id:
                    connection.execute(
                        "DELETE FROM agent_turn_checkpoints WHERE session_id = ? AND workspace_id = ?",
                        (cleaned_session_id, cleaned_workspace_id),
                    )
                else:
                    connection.execute(
                        "DELETE FROM agent_turn_checkpoints WHERE session_id = ?",
                        (cleaned_session_id,),
                    )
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
        with self._connect() as connection:
            if on_commit_in_tx is not None and not connection.in_transaction:
                connection.execute("BEGIN IMMEDIATE")
            connection.execute(
                """
                INSERT INTO agent_turn_checkpoints (
                    checkpoint_id, workspace_id, session_id, context_id, created_at, payload
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    checkpoint_id,
                    workspace_id,
                    session_id,
                    context_id,
                    created_at,
                    json.dumps(payload, ensure_ascii=False, default=str),
                ),
            )
            if on_commit_in_tx is not None:
                on_commit_in_tx(connection)

    def load_agent_turn_checkpoint(
        self,
        checkpoint_id: str,
        workspace_id: str,
    ) -> dict[str, Any] | None:
        """Load one checkpoint only when it belongs to the requesting workspace."""
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM agent_turn_checkpoints
                WHERE checkpoint_id = ? AND workspace_id = ?
                LIMIT 1
                """,
                (checkpoint_id, workspace_id),
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    def list_agent_turn_checkpoints(
        self,
        workspace_id: str,
        *,
        session_id: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        """Return durable checkpoints in newest-first order for one workspace."""
        normalized_limit = max(1, min(int(limit), 100))
        query = "SELECT payload FROM agent_turn_checkpoints WHERE workspace_id = ?"
        params: list[Any] = [workspace_id]
        if session_id:
            query += " AND session_id = ?"
            params.append(session_id)
        query += " ORDER BY created_at DESC LIMIT ?"
        params.append(normalized_limit)
        with self._connect() as connection:
            rows = connection.execute(query, params).fetchall()
        return [json.loads(row["payload"]) for row in rows]

    def _backfill_session_columns(self, connection: sqlite3.Connection) -> None:
        ensure_column(connection, "sessions", "updated_at", "TEXT NOT NULL DEFAULT ''")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_sessions_workspace_updated_at "
            "ON sessions(workspace_id, updated_at DESC)"
        )
