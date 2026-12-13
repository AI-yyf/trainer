"""Workspace slice persistence: local owner identity and owner guards."""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from ....core.identity import DEFAULT_LOCAL_OWNER_ID as DEFAULT_LOCAL_OWNER_ID
from ....core.models import LocalOwner

IDENTITY_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS local_owners (
        owner_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS owner_identity_roots (
        owner_id TEXT PRIMARY KEY,
        root_id TEXT NOT NULL DEFAULT '',
        identity_dir TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    """,
)

DEFAULT_LOCAL_OWNER_NAME = "Local Trainer"


class WorkspaceIdentityRepository:
    """Local owner identity rows and owner existence guards."""
    if TYPE_CHECKING:
        _connect: Any

    def save_local_owner(self, owner: LocalOwner) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO local_owners (owner_id, payload)
                VALUES (?, ?)
                ON CONFLICT(owner_id) DO UPDATE SET payload = excluded.payload
                """,
                (owner.id, owner.model_dump_json()),
            )

    def get_local_owner(self, owner_id: str) -> LocalOwner | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM local_owners WHERE owner_id = ?",
                (owner_id,),
            ).fetchone()
        return LocalOwner.model_validate_json(row["payload"]) if row else None

    def ensure_default_local_owner(self) -> LocalOwner:
        owner = self.get_local_owner(DEFAULT_LOCAL_OWNER_ID)
        if owner is not None:
            return owner
        owner = LocalOwner(id=DEFAULT_LOCAL_OWNER_ID, displayName=DEFAULT_LOCAL_OWNER_NAME)
        self.save_local_owner(owner)
        return owner

    @staticmethod
    def _require_owner(connection: sqlite3.Connection, owner_id: str) -> None:
        row = connection.execute(
            "SELECT 1 FROM local_owners WHERE owner_id = ?",
            (owner_id,),
        ).fetchone()
        if row is None:
            raise KeyError(f"Unknown local owner: {owner_id}")
