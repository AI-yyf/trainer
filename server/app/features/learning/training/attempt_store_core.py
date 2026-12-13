"""AttemptStore part 1/4: __init__, _ensure_schema, _connect, start_recall_attempt, _active_payload, start_attempt, find_active_attempt, update_attempt."""

from __future__ import annotations

import json
import sqlite3
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ....platform.db import (
    SqliteConnectionPool,
    immediate_transaction,
    managed_sqlite_connection,
    open_sqlite_connection,
)
from .assistance import merge_assistance_level, normalize_assistance_level
from .attempt_store_schema import (
    _ACTIVE_STATUSES,
    _SCHEMA,
    utc_now,
)


class AttemptStoreCore:

    """SQLite-backed store for training attempts and their evidence records."""

    def __init__(
        self,
        database_path: str | Path,
        *,
        on_evidence_event: Callable[[str, dict[str, Any], sqlite3.Connection], None] | None = None,
        pool: SqliteConnectionPool | None = None,
    ) -> None:
        self._path = Path(database_path)
        self._on_evidence_event = on_evidence_event
        self._pool = pool
        self._ensure_schema()

    def _connection_scope(self, *, immediate: bool = False):
        if self._pool is not None:
            return self._pool.connect(immediate=immediate)
        return immediate_transaction(self._path) if immediate else managed_sqlite_connection(self._path)

    def _ensure_schema(self) -> None:
        with self._connection_scope() as connection:
            connection.executescript(_SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        return open_sqlite_connection(self._path)

    def start_recall_attempt(
        self,
        *,
        workspace_id: str,
        card_id: str,
        assistance_level: str = "independent",
    ) -> dict[str, Any]:
        """Create a one-shot attempt for a recall answer.

        Recall is not a practice session: it must not resume or close an
        active practice attempt for the same card. Each recall gets its own
        attempt id so two delayed successes count as two distinct attempts.
        """
        attempt_id = f"attempt-recall-{uuid.uuid4().hex}"
        now = utc_now()
        canonical_assistance = normalize_assistance_level(assistance_level)
        payload = {
            "attempt_id": attempt_id,
            "workspace_id": workspace_id,
            "card_id": card_id,
            "status": "returned",
            "answer_draft": "",
            "assistance_level": canonical_assistance,
            "file_path": None,
            "file_hash": None,
            "file_version": 1,
            "created_at": now,
            "updated_at": now,
        }
        with self._connection_scope() as connection:
            connection.execute(
                "INSERT INTO training_attempts (attempt_id, workspace_id, card_id, payload) VALUES (?, ?, ?, ?)",
                (attempt_id, workspace_id, card_id, json.dumps(payload, ensure_ascii=False)),
            )
        return payload

    @staticmethod
    def _active_payload(
        connection: sqlite3.Connection, workspace_id: str, card_id: str
    ) -> dict[str, Any] | None:
        rows = connection.execute(
            "SELECT payload FROM training_attempts WHERE workspace_id = ? AND card_id = ? ORDER BY rowid",
            (workspace_id, card_id),
        ).fetchall()
        for row in rows:
            payload = json.loads(row["payload"])
            if payload.get("status") in _ACTIVE_STATUSES:
                return payload
        return None

    def start_attempt(
        self,
        *,
        workspace_id: str,
        card_id: str,
        file_path: str | None = None,
        file_hash: str | None = None,
        file_version: int | None = None,
        assistance_level: str = "independent",
    ) -> dict[str, Any]:
        # Idempotent enter, concurrency-safe (T-0016): the check-then-insert
        # runs inside one BEGIN IMMEDIATE transaction, so two racing starts
        # (double click, two windows) cannot both observe "no active attempt".
        attempt_id = f"attempt-{uuid.uuid4().hex}"
        now = utc_now()
        canonical_assistance = normalize_assistance_level(assistance_level)
        payload = {
            "attempt_id": attempt_id,
            "workspace_id": workspace_id,
            "card_id": card_id,
            "status": "active",
            "answer_draft": "",
            "assistance_level": canonical_assistance,
            "file_path": file_path,
            "file_hash": file_hash,
            "file_version": file_version if file_version is not None else 1,
            "created_at": now,
            "updated_at": now,
        }
        with self._connection_scope(immediate=True) as connection:
            existing = self._active_payload(connection, workspace_id, card_id)
            if existing is not None:
                existing["assistance_level"] = merge_assistance_level(
                    existing.get("assistance_level"),
                    canonical_assistance,
                )
                if file_path is not None:
                    existing["file_path"] = file_path
                if file_hash is not None:
                    existing["file_hash"] = file_hash
                if file_version is not None:
                    existing["file_version"] = file_version
                existing["updated_at"] = utc_now()
                connection.execute(
                    "UPDATE training_attempts SET payload = ? WHERE attempt_id = ?",
                    (json.dumps(existing, ensure_ascii=False), existing["attempt_id"]),
                )
                return existing
            connection.execute(
                "INSERT INTO training_attempts (attempt_id, workspace_id, card_id, payload) VALUES (?, ?, ?, ?)",
                (attempt_id, workspace_id, card_id, json.dumps(payload, ensure_ascii=False)),
            )
        return payload

    def find_active_attempt(self, workspace_id: str, card_id: str) -> dict[str, Any] | None:
        with self._connection_scope() as connection:
            return self._active_payload(connection, workspace_id, card_id)

    def update_attempt(
        self,
        attempt_id: str,
        *,
        workspace_id: str | None = None,
        answer_draft: str | None = None,
        assistance_level: str | None = None,
        status: str | None = None,
        file_path: str | None = None,
        file_hash: str | None = None,
        file_version: int | None = None,
    ) -> dict[str, Any] | None:
        # Read-modify-write inside one IMMEDIATE transaction so concurrent
        # field updates (answer + hint) merge instead of last-writer-wins
        # clobbering each other (T-0017).
        with self._connection_scope(immediate=True) as connection:
            row = connection.execute(
                "SELECT payload FROM training_attempts WHERE attempt_id = ?",
                (attempt_id,),
            ).fetchone()
            if row is None:
                return None
            payload = json.loads(row["payload"])
            if workspace_id is not None and payload.get("workspace_id") != workspace_id:
                return None
            if answer_draft is not None:
                payload["answer_draft"] = answer_draft
            if assistance_level is not None:
                # Assistance never regresses (Contract v3 / T-0017): strictly
                # monotonic over canonical levels; unknown never silently upgrades
                # to independent and higher assistance never downgrades.
                payload["assistance_level"] = merge_assistance_level(
                    payload.get("assistance_level"), assistance_level
                )
            if status is not None:
                payload["status"] = status
            if file_path is not None:
                payload["file_path"] = file_path
            if file_hash is not None:
                payload["file_hash"] = file_hash
            if file_version is not None:
                payload["file_version"] = file_version
            payload["updated_at"] = utc_now()
            connection.execute(
                "UPDATE training_attempts SET payload = ? WHERE attempt_id = ?",
                (json.dumps(payload, ensure_ascii=False), attempt_id),
            )
            return payload

    def list_attempts(
        self,
        *,
        workspace_id: str,
        card_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """List attempt history for capability aggregation.

        The projection needs distinct attempts, while the active-attempt API
        still remains idempotent.  Return payloads without evidence here so
        callers can choose the evidence view they need and workspace scope is
        explicit at the query boundary.
        """
        with self._connection_scope() as connection:
            if card_id is None:
                rows = connection.execute(
                    "SELECT payload FROM training_attempts "
                    "WHERE workspace_id = ? ORDER BY rowid",
                    (workspace_id,),
                ).fetchall()
            else:
                rows = connection.execute(
                    "SELECT payload FROM training_attempts "
                    "WHERE workspace_id = ? AND card_id = ? ORDER BY rowid",
                    (workspace_id, card_id),
                ).fetchall()
        return [json.loads(row["payload"]) for row in rows]
