"""Library slice persistence: library assets, ownership guards, legacy schema columns."""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from ....core.models import LibraryAsset
from ....platform.db import ensure_column

ASSETS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS library_assets (
        asset_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        asset_type TEXT NOT NULL,
        scope TEXT NOT NULL,
        project_id TEXT,
        context_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        deleted_at TEXT,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_library_assets_owner
    ON library_assets(owner_id);
    """,
)


class LibraryAssetRepository:
    """Owner-scoped library assets with archive/restore and legacy column migration."""
    if TYPE_CHECKING:
        _connect: Any
        _require_owner: Any

    def save_library_asset(self, asset: LibraryAsset) -> None:
        with self._connect() as connection:
            self._require_owner(connection, asset.owner_id)
            existing = connection.execute(
                "SELECT owner_id, payload FROM library_assets WHERE asset_id = ?",
                (asset.id,),
            ).fetchone()
            if existing is not None and str(existing["owner_id"]) != asset.owner_id:
                raise PermissionError("Library asset belongs to a different local owner.")
            if existing is not None and asset.current_revision_id is None:
                existing_asset = LibraryAsset.model_validate_json(existing["payload"])
                if existing_asset.current_revision_id:
                    asset = asset.model_copy(
                        update={"current_revision_id": existing_asset.current_revision_id}
                    )
            connection.execute(
                """
                INSERT INTO library_assets (
                    asset_id, owner_id, asset_type, scope, project_id, context_id, status, deleted_at, payload
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(asset_id) DO UPDATE SET
                    asset_type = excluded.asset_type,
                    scope = excluded.scope,
                    project_id = excluded.project_id,
                    context_id = excluded.context_id,
                    status = excluded.status,
                    deleted_at = excluded.deleted_at,
                    payload = excluded.payload
                """,
                (
                    asset.id,
                    asset.owner_id,
                    asset.asset_type,
                    asset.scope,
                    asset.project_id,
                    asset.context_id,
                    asset.status,
                    asset.deleted_at,
                    asset.model_dump_json(),
                ),
            )

    def get_library_asset(self, owner_id: str, asset_id: str) -> LibraryAsset | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM library_assets WHERE owner_id = ? AND asset_id = ?",
                (owner_id, asset_id),
            ).fetchone()
        return LibraryAsset.model_validate_json(row["payload"]) if row else None

    def list_library_assets(
        self,
        owner_id: str,
        *,
        scope: str | None = None,
        asset_type: str | None = None,
        project_id: str | None = None,
        context_id: str | None = None,
        include_deleted: bool = False,
    ) -> list[LibraryAsset]:
        clauses = ["owner_id = ?"]
        params: list[Any] = [owner_id]
        if scope is not None:
            clauses.append("scope = ?")
            params.append(scope)
        if asset_type is not None:
            clauses.append("asset_type = ?")
            params.append(asset_type)
        if project_id is not None:
            clauses.append("project_id = ?")
            params.append(project_id)
        if context_id is not None:
            clauses.append("context_id = ?")
            params.append(context_id)
        if not include_deleted:
            clauses.append("status = 'active'")
        with self._connect() as connection:
            rows = connection.execute(
                f"SELECT payload FROM library_assets WHERE {' AND '.join(clauses)} ORDER BY rowid DESC",
                params,
            ).fetchall()
        return [LibraryAsset.model_validate_json(row["payload"]) for row in rows]

    def search_library_assets(
        self,
        owner_id: str,
        query: str,
        *,
        scope: str | None = None,
        asset_type: str | None = None,
        project_id: str | None = None,
        context_id: str | None = None,
        include_deleted: bool = False,
        limit: int = 50,
    ) -> list[LibraryAsset]:
        normalized_query = query.strip().casefold()
        assets = self.list_library_assets(
            owner_id,
            scope=scope,
            asset_type=asset_type,
            project_id=project_id,
            context_id=context_id,
            include_deleted=include_deleted,
        )
        if not normalized_query:
            return assets[: max(1, min(limit, 100))]

        def score(asset: LibraryAsset) -> tuple[int, int]:
            haystacks = [asset.title, asset.canonical_source, asset.asset_type, asset.scope]
            haystacks.extend(source.ref for source in asset.source_chain)
            haystacks.extend(str(value) for value in asset.payload.values() if isinstance(value, str))
            normalized_values = [value.casefold() for value in haystacks if value]
            title_score = 0 if normalized_query in asset.title.casefold() else 1
            occurrences = sum(value.count(normalized_query) for value in normalized_values)
            return (title_score, -occurrences)

        matches = [
            asset
            for asset in assets
            if any(
                normalized_query in value.casefold()
                for value in [
                    asset.title,
                    asset.canonical_source,
                    asset.asset_type,
                    asset.scope,
                    *(source.ref for source in asset.source_chain),
                    *(str(value) for value in asset.payload.values() if isinstance(value, str)),
                ]
                if value
            )
        ]
        return sorted(matches, key=score)[: max(1, min(limit, 100))]

    def archive_library_asset(
        self,
        owner_id: str,
        asset_id: str,
        *,
        deleted_at: str,
        reason: str = "",
    ) -> LibraryAsset:
        with self._connect() as connection:
            self._require_owned_asset(connection, owner_id, asset_id)
            row = connection.execute(
                "SELECT payload FROM library_assets WHERE owner_id = ? AND asset_id = ?",
                (owner_id, asset_id),
            ).fetchone()
            if row is None:
                raise KeyError(f"Unknown library asset: {asset_id}")
            asset = LibraryAsset.model_validate_json(row["payload"])
            if asset.status == "deleted":
                return asset
            archived = asset.model_copy(
                update={
                    "status": "deleted",
                    "deleted_at": deleted_at,
                    "deletion_reason": reason.strip(),
                    "updated_at": deleted_at,
                }
            )
            connection.execute(
                """
                UPDATE library_assets
                SET status = ?, deleted_at = ?, payload = ?
                WHERE owner_id = ? AND asset_id = ?
                """,
                (
                    archived.status,
                    archived.deleted_at,
                    archived.model_dump_json(),
                    owner_id,
                    asset_id,
                ),
            )
        return archived

    def restore_library_asset(self, owner_id: str, asset_id: str, *, restored_at: str) -> LibraryAsset:
        with self._connect() as connection:
            self._require_owned_asset(connection, owner_id, asset_id)
            row = connection.execute(
                "SELECT payload FROM library_assets WHERE owner_id = ? AND asset_id = ?",
                (owner_id, asset_id),
            ).fetchone()
            if row is None:
                raise KeyError(f"Unknown library asset: {asset_id}")
            asset = LibraryAsset.model_validate_json(row["payload"])
            if asset.status == "active":
                return asset
            restored = asset.model_copy(
                update={
                    "status": "active",
                    "deleted_at": None,
                    "deletion_reason": "",
                    "updated_at": restored_at,
                }
            )
            connection.execute(
                """
                UPDATE library_assets
                SET status = ?, deleted_at = ?, payload = ?
                WHERE owner_id = ? AND asset_id = ?
                """,
                (
                    restored.status,
                    restored.deleted_at,
                    restored.model_dump_json(),
                    owner_id,
                    asset_id,
                ),
            )
        return restored

    def delete_library_asset(self, owner_id: str, asset_id: str) -> bool:
        with self._connect() as connection:
            self._require_owned_asset(connection, owner_id, asset_id)
            connection.execute(
                "DELETE FROM asset_links WHERE owner_id = ? AND asset_id = ?",
                (owner_id, asset_id),
            )
            connection.execute(
                "DELETE FROM asset_revisions WHERE owner_id = ? AND asset_id = ?",
                (owner_id, asset_id),
            )
            cursor = connection.execute(
                "DELETE FROM library_assets WHERE owner_id = ? AND asset_id = ?",
                (owner_id, asset_id),
            )
        return bool(cursor.rowcount and cursor.rowcount > 0)

    def _require_owned_asset(
        self,
        connection: sqlite3.Connection,
        owner_id: str,
        asset_id: str,
    ) -> None:
        self._require_owner(connection, owner_id)
        row = connection.execute(
            "SELECT owner_id FROM library_assets WHERE asset_id = ?",
            (asset_id,),
        ).fetchone()
        if row is None:
            raise KeyError(f"Unknown library asset: {asset_id}")
        if str(row["owner_id"]) != owner_id:
            raise PermissionError("Library asset belongs to a different local owner.")

    @staticmethod
    def _set_current_asset_revision(
        connection: sqlite3.Connection,
        owner_id: str,
        asset_id: str,
        revision_id: str | None,
        *,
        updated_at: str | None = None,
    ) -> None:
        row = connection.execute(
            "SELECT payload FROM library_assets WHERE owner_id = ? AND asset_id = ?",
            (owner_id, asset_id),
        ).fetchone()
        if row is None:
            raise KeyError(f"Unknown library asset: {asset_id}")
        asset = LibraryAsset.model_validate_json(row["payload"])
        updated_asset = asset.model_copy(
            update={
                "current_revision_id": revision_id,
                "updated_at": updated_at or asset.updated_at,
            }
        )
        connection.execute(
            """
            UPDATE library_assets
            SET payload = ?
            WHERE owner_id = ? AND asset_id = ?
            """,
            (updated_asset.model_dump_json(), owner_id, asset_id),
        )

    def _migrate_library_asset_schema(self, connection: sqlite3.Connection) -> None:
        ensure_column(connection, "library_assets", "project_id", "TEXT")
        ensure_column(connection, "library_assets", "context_id", "TEXT")
        ensure_column(connection, "library_assets", "status", "TEXT NOT NULL DEFAULT 'active'")
        ensure_column(connection, "library_assets", "deleted_at", "TEXT")
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_library_assets_owner_status ON library_assets(owner_id, status)"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_library_assets_owner_project ON library_assets(owner_id, project_id)"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_library_assets_owner_context ON library_assets(owner_id, context_id)"
        )
