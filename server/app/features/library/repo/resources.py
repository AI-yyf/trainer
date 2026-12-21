"""Library slice persistence: resource records and their trash lifecycle."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ....core.models import ResourceRecord
from ....platform.compression import decode_text_envelope, encode_text_envelope

RESOURCES_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS resources (
        resource_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_resources_workspace_id
    ON resources(workspace_id);
    """,
    """
    CREATE TABLE IF NOT EXISTS resource_tombstones (
        workspace_id TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        deletion_payload TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, resource_id)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_resource_tombstones_workspace_deleted_at
    ON resource_tombstones(workspace_id, deleted_at DESC);
    """,
)


class LibraryResourceRepository:
    """Resource rows plus soft-delete tombstones and restore."""
    if TYPE_CHECKING:
        _connect: Any

    def save_resource(
        self,
        workspace_id: str,
        resource: ResourceRecord,
        *,
        on_commit_in_tx: Callable[[sqlite3.Connection], None] | None = None,
    ) -> None:
        with self._connect(immediate=True) as connection:
            payload = encode_text_envelope(resource.model_dump_json())
            updated = connection.execute(
                """
                UPDATE resources
                SET payload = ?
                WHERE workspace_id = ? AND resource_id = ?
                """,
                (payload, workspace_id, resource.id),
            )
            if not updated.rowcount or updated.rowcount <= 0:
                connection.execute(
                    """
                    INSERT INTO resources (resource_id, workspace_id, payload)
                    VALUES (?, ?, ?)
                    """,
                    (resource.id, workspace_id, payload),
                )
            if on_commit_in_tx is not None:
                on_commit_in_tx(connection)

    def list_resources(self, workspace_id: str) -> list[ResourceRecord]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT payload FROM resources WHERE workspace_id = ? ORDER BY rowid DESC",
                (workspace_id,),
            ).fetchall()
        return [ResourceRecord.model_validate_json(decode_text_envelope(row["payload"])) for row in rows]

    def get_resource(self, workspace_id: str, resource_id: str) -> ResourceRecord | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM resources
                WHERE workspace_id = ? AND resource_id = ?
                LIMIT 1
                """,
                (workspace_id, resource_id),
            ).fetchone()
        return ResourceRecord.model_validate_json(decode_text_envelope(row["payload"])) if row else None

    def list_all_resources(self, workspace_id: str | None = None) -> list[ResourceRecord]:
        cleaned = (workspace_id or "").strip()
        with self._connect() as connection:
            if cleaned:
                rows = connection.execute(
                    "SELECT payload FROM resources WHERE workspace_id = ? ORDER BY rowid DESC",
                    (cleaned,),
                ).fetchall()
            else:
                rows = connection.execute(
                    "SELECT payload FROM resources ORDER BY rowid DESC"
                ).fetchall()
        return [ResourceRecord.model_validate_json(decode_text_envelope(row["payload"])) for row in rows]

    def get_resource_by_id(self, resource_id: str) -> ResourceRecord | None:
        cleaned = (resource_id or "").strip()
        if not cleaned:
            return None
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM resources
                WHERE resource_id = ?
                ORDER BY rowid DESC
                LIMIT 1
                """,
                (cleaned,),
            ).fetchone()
        return ResourceRecord.model_validate_json(decode_text_envelope(row["payload"])) if row else None

    def delete_resource(self, workspace_id: str, resource_id: str) -> bool:
        with self._connect() as connection:
            cursor = connection.execute(
                """
                DELETE FROM resources
                WHERE workspace_id = ? AND resource_id = ?
                """,
                (workspace_id, resource_id),
            )
            connection.commit()
        return bool(cursor.rowcount and cursor.rowcount > 0)

    def archive_and_delete_resource(
        self,
        workspace_id: str,
        resource: ResourceRecord,
        *,
        deletion_payload: dict[str, Any],
        deleted_at: str,
    ) -> bool:
        """Move a resource record into durable Trash metadata in one SQLite transaction."""
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO resource_tombstones (
                    workspace_id, resource_id, payload, deletion_payload, deleted_at
                )
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(workspace_id, resource_id) DO UPDATE SET
                    payload = excluded.payload,
                    deletion_payload = excluded.deletion_payload,
                    deleted_at = excluded.deleted_at
                """,
                (
                    workspace_id,
                    resource.id,
                    encode_text_envelope(resource.model_dump_json()),
                    encode_text_envelope(json.dumps(deletion_payload, default=str, sort_keys=True)),
                    deleted_at,
                ),
            )
            cursor = connection.execute(
                """
                DELETE FROM resources
                WHERE workspace_id = ? AND resource_id = ?
                """,
                (workspace_id, resource.id),
            )
        return bool(cursor.rowcount and cursor.rowcount > 0)

    def get_deleted_resource(
        self,
        workspace_id: str,
        resource_id: str,
    ) -> tuple[ResourceRecord, dict[str, Any]] | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload, deletion_payload
                FROM resource_tombstones
                WHERE workspace_id = ? AND resource_id = ?
                LIMIT 1
                """,
                (workspace_id, resource_id),
            ).fetchone()
        if row is None:
            return None
        payload = json.loads(decode_text_envelope(row["deletion_payload"]))
        return ResourceRecord.model_validate_json(decode_text_envelope(row["payload"])), payload if isinstance(payload, dict) else {}

    def list_deleted_resources(self, workspace_id: str) -> list[tuple[ResourceRecord, str]]:
        """Return only tombstones owned by the requested workspace."""
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT payload, deleted_at
                FROM resource_tombstones
                WHERE workspace_id = ?
                ORDER BY deleted_at DESC, resource_id ASC
                """,
                (workspace_id,),
            ).fetchall()
        return [
            (ResourceRecord.model_validate_json(decode_text_envelope(row["payload"])), str(row["deleted_at"]))
            for row in rows
        ]

    def restore_deleted_resource(
        self,
        workspace_id: str,
        resource: ResourceRecord,
    ) -> bool:
        """Reactivate a tombstoned resource only after its sandbox artifacts are restored."""
        with self._connect() as connection:
            tombstone = connection.execute(
                """
                SELECT 1 FROM resource_tombstones
                WHERE workspace_id = ? AND resource_id = ?
                """,
                (workspace_id, resource.id),
            ).fetchone()
            if tombstone is None:
                return False
            existing = connection.execute(
                """
                SELECT 1 FROM resources
                WHERE workspace_id = ? AND resource_id = ?
                """,
                (workspace_id, resource.id),
            ).fetchone()
            if existing is not None:
                raise ValueError("A resource with this identifier is already active.")
            connection.execute(
                """
                INSERT INTO resources (resource_id, workspace_id, payload)
                VALUES (?, ?, ?)
                """,
                (resource.id, workspace_id, encode_text_envelope(resource.model_dump_json())),
            )
            connection.execute(
                """
                DELETE FROM resource_tombstones
                WHERE workspace_id = ? AND resource_id = ?
                """,
                (workspace_id, resource.id),
            )
        return True
