"""Learning slice persistence: global memory, structured memory, teaching assets."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ....core.models import GlobalMemory, TeachingKnowledgeAsset
from ....platform.compression import decode_json_payload, encode_json_payload
from ....platform.db import ensure_column
from .structured_state import _merge_structured_state

GLOBAL_STATE_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS teaching_assets (
        asset_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        scope TEXT NOT NULL,
        kind TEXT NOT NULL,
        source_key TEXT NOT NULL,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS structured_memory (
        workspace_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS global_memory (
        owner_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL
    );
    """,
)


class LearningGlobalStateRepository:
    """Global memory, structured memory, and teaching assets."""
    if TYPE_CHECKING:
        _connect: Any
        _require_owner: Any
        ensure_default_local_owner: Any

    def get_global_memory(self, owner_id: str) -> GlobalMemory | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM global_memory WHERE owner_id = ?",
                (owner_id,),
            ).fetchone()
        return GlobalMemory.model_validate_json(row["payload"]) if row else None

    def save_global_memory(self, memory: GlobalMemory) -> None:
        with self._connect() as connection:
            self._require_owner(connection, memory.owner_id)
            connection.execute(
                """
                INSERT INTO global_memory (owner_id, payload)
                VALUES (?, ?)
                ON CONFLICT(owner_id) DO UPDATE SET payload = excluded.payload
                """,
                (memory.owner_id, memory.model_dump_json()),
            )

    def ensure_default_global_memory(self) -> GlobalMemory:
        owner = self.ensure_default_local_owner()
        memory = self.get_global_memory(owner.id)
        if memory is not None:
            return memory
        memory = GlobalMemory(ownerId=owner.id)
        self.save_global_memory(memory)
        return memory

    def save_teaching_asset(self, workspace_id: str, asset: TeachingKnowledgeAsset) -> None:
        resolved_workspace_id = asset.workspace_id or workspace_id
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO teaching_assets (asset_id, workspace_id, scope, kind, source_key, payload)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET
                    workspace_id = excluded.workspace_id,
                    scope = excluded.scope,
                    kind = excluded.kind,
                    source_key = excluded.source_key,
                    payload = excluded.payload
                """,
                (
                    asset.id,
                    resolved_workspace_id,
                    asset.scope,
                    asset.kind,
                    asset.source_key,
                    asset.model_dump_json(),
                ),
            )

    def list_teaching_assets(
        self,
        workspace_id: str | None = None,
        *,
        scope: str | None = None,
        kind: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        query = "SELECT payload FROM teaching_assets"
        clauses: list[str] = []
        params: list[Any] = []
        if workspace_id is not None:
            clauses.append(
                "(workspace_id = ? OR scope = 'personal' OR (scope = 'general' AND workspace_id = '__global__'))"
            )
            params.append(workspace_id)
        if scope is not None:
            clauses.append("scope = ?")
            params.append(scope)
        if kind is not None:
            clauses.append("kind = ?")
            params.append(kind)
        if clauses:
            query = f"{query} WHERE {' AND '.join(clauses)}"
        query = f"{query} ORDER BY rowid DESC"
        with self._connect() as connection:
            rows = connection.execute(query, params).fetchall()
        return [TeachingKnowledgeAsset.model_validate_json(row["payload"]) for row in rows]

    def load_teaching_asset(self, asset_id: str) -> TeachingKnowledgeAsset | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM teaching_assets WHERE asset_id = ?",
                (asset_id,),
            ).fetchone()
        return TeachingKnowledgeAsset.model_validate_json(row["payload"]) if row else None

    def save_structured_memory(
        self,
        workspace_id: str,
        payload: dict[str, Any],
        *,
        expected_revision: int | None = None,
        base_payload: dict[str, Any] | None = None,
        on_commit_in_tx: Callable[[sqlite3.Connection], None] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        """Persist one workspace's structured memory; returns ``(revision, stored)``.

        Several VS Code windows share one LibraryRoot, and each window runs its
        own sidecar — so two processes can write the same workspace. The record
        is one JSON object and each process caches its own copy, so a plain
        whole-object overwrite silences whatever the other process wrote. When
        the caller can say what its copy was based on (``base_payload``), only
        the parts of ``payload`` that differ from it are applied, recursively,
        onto the stored object; every other part keeps the stored value. The
        read and the write happen in one immediate transaction, so two sidecars
        cannot interleave between them. The revision advances on every write.
        """
        with self._connect(immediate=True) as connection:
            # The SELECT and the upsert must see and update one consistent row;
            # immediate=True takes the write lock before the read so a second
            # process waits here instead of writing between read and update.
            row = connection.execute(
                "SELECT payload, revision FROM structured_memory WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
            stored = decode_json_payload(row["payload"]) if row else None
            current_revision = int(row["revision"]) if row else 0
            revision = current_revision + 1
            merged = payload
            if stored is not None and base_payload is not None:
                merged = _merge_structured_state(base_payload, payload, stored)
            connection.execute(
                """
                INSERT INTO structured_memory (workspace_id, payload, revision)
                VALUES (?, ?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET
                    payload = excluded.payload,
                    revision = excluded.revision
                """,
                (workspace_id, encode_json_payload(merged), revision),
            )
            if on_commit_in_tx is not None:
                on_commit_in_tx(connection)
        return revision, merged

    def get_structured_memory_revision(self, workspace_id: str) -> int | None:
        """Return only the current structured-memory revision for ``workspace_id``."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT revision FROM structured_memory WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
        return int(row["revision"]) if row is not None else None

    def load_structured_memory_entry(
        self, workspace_id: str
    ) -> tuple[dict[str, Any], int] | None:
        """The stored structured memory and its revision, or ``None``."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload, revision FROM structured_memory WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
        if not row:
            return None
        return decode_json_payload(row["payload"]), int(row["revision"])

    def load_structured_memory(self, workspace_id: str) -> dict[str, Any] | None:
        entry = self.load_structured_memory_entry(workspace_id)
        return entry[0] if entry else None

    def list_structured_memory(self) -> list[tuple[str, dict[str, Any]]]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT workspace_id, payload FROM structured_memory
                ORDER BY rowid DESC
                """
            ).fetchall()
        return [(str(row["workspace_id"]), decode_json_payload(row["payload"])) for row in rows]

    def _backfill_structured_memory_columns(self, connection: sqlite3.Connection) -> None:
        # Existing databases predate the structured-memory revision.
        ensure_column(connection, "structured_memory", "revision", "INTEGER NOT NULL DEFAULT 0")
