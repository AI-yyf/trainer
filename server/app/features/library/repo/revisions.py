"""Library slice persistence: asset revisions and asset links."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ....core.models import AssetLink, AssetRevision

REVISIONS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS asset_revisions (
        revision_id TEXT PRIMARY KEY,
        asset_id TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        parent_revision_id TEXT,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_asset_revisions_owner_asset
    ON asset_revisions(owner_id, asset_id);
    """,
    """
    CREATE TABLE IF NOT EXISTS asset_links (
        link_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        relation TEXT NOT NULL,
        source_ref TEXT NOT NULL DEFAULT '',
        payload TEXT NOT NULL,
        UNIQUE(owner_id, asset_id, workspace_id, relation, source_ref)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_asset_links_owner_workspace
    ON asset_links(owner_id, workspace_id);
    """,
)


class LibraryRevisionRepository:
    """Immutable asset revisions and the links between assets."""
    if TYPE_CHECKING:
        _connect: Any
        _require_owned_asset: Any
        _set_current_asset_revision: Any

    def save_asset_revision(self, revision: AssetRevision) -> None:
        with self._connect() as connection:
            self._require_owned_asset(connection, revision.owner_id, revision.asset_id)
            if revision.parent_revision_id == revision.id:
                raise ValueError("A revision cannot be its own parent.")
            if revision.parent_revision_id:
                parent = connection.execute(
                    """
                    SELECT 1 FROM asset_revisions
                    WHERE revision_id = ? AND owner_id = ? AND asset_id = ?
                    """,
                    (revision.parent_revision_id, revision.owner_id, revision.asset_id),
                ).fetchone()
                if parent is None:
                    raise ValueError("Parent revision must belong to the same owner and asset.")
            existing = connection.execute(
                "SELECT owner_id, asset_id, payload FROM asset_revisions WHERE revision_id = ?",
                (revision.id,),
            ).fetchone()
            if existing is not None and (
                str(existing["owner_id"]) != revision.owner_id
                or str(existing["asset_id"]) != revision.asset_id
            ):
                raise PermissionError("Asset revision belongs to a different owner or asset.")
            if existing is not None:
                persisted = AssetRevision.model_validate_json(existing["payload"])
                if persisted.model_dump(mode="json") != revision.model_dump(mode="json"):
                    raise ValueError("A retained asset revision cannot be modified in place.")
                return
            connection.execute(
                """
                INSERT INTO asset_revisions (revision_id, asset_id, owner_id, parent_revision_id, payload)
                VALUES (?, ?, ?, ?, ?)
                """,
                (
                    revision.id,
                    revision.asset_id,
                    revision.owner_id,
                    revision.parent_revision_id,
                    revision.model_dump_json(),
                ),
            )
            self._set_current_asset_revision(
                connection,
                revision.owner_id,
                revision.asset_id,
                revision.id,
                updated_at=revision.updated_at,
            )

    def get_asset_revision(
        self,
        owner_id: str,
        asset_id: str,
        revision_id: str,
    ) -> AssetRevision | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM asset_revisions
                WHERE owner_id = ? AND asset_id = ? AND revision_id = ?
                """,
                (owner_id, asset_id, revision_id),
            ).fetchone()
        return AssetRevision.model_validate_json(row["payload"]) if row else None

    def list_asset_revisions(self, owner_id: str, asset_id: str) -> list[AssetRevision]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT payload FROM asset_revisions
                WHERE owner_id = ? AND asset_id = ?
                ORDER BY rowid DESC
                """,
                (owner_id, asset_id),
            ).fetchall()
        return [AssetRevision.model_validate_json(row["payload"]) for row in rows]

    def delete_asset_revision(self, owner_id: str, asset_id: str, revision_id: str) -> bool:
        with self._connect() as connection:
            self._require_owned_asset(connection, owner_id, asset_id)
            child = connection.execute(
                """
                SELECT 1 FROM asset_revisions
                WHERE owner_id = ? AND asset_id = ? AND parent_revision_id = ?
                LIMIT 1
                """,
                (owner_id, asset_id, revision_id),
            ).fetchone()
            if child is not None:
                raise ValueError("Cannot delete an asset revision that has retained descendants.")
            cursor = connection.execute(
                """
                DELETE FROM asset_revisions
                WHERE owner_id = ? AND asset_id = ? AND revision_id = ?
                """,
                (owner_id, asset_id, revision_id),
            )
            if cursor.rowcount and cursor.rowcount > 0:
                current = connection.execute(
                    """
                    SELECT revision_id FROM asset_revisions
                    WHERE owner_id = ? AND asset_id = ?
                    ORDER BY rowid DESC
                    LIMIT 1
                    """,
                    (owner_id, asset_id),
                ).fetchone()
                replacement = str(current["revision_id"]) if current else None
                self._set_current_asset_revision(
                    connection,
                    owner_id,
                    asset_id,
                    replacement,
                )
        return bool(cursor.rowcount and cursor.rowcount > 0)

    def save_asset_link(self, link: AssetLink) -> None:
        with self._connect() as connection:
            self._require_owned_asset(connection, link.owner_id, link.asset_id)
            existing = connection.execute(
                "SELECT owner_id, asset_id FROM asset_links WHERE link_id = ?",
                (link.id,),
            ).fetchone()
            if existing is not None and (
                str(existing["owner_id"]) != link.owner_id
                or str(existing["asset_id"]) != link.asset_id
            ):
                raise PermissionError("Asset link belongs to a different owner or asset.")
            existing_relationship = connection.execute(
                """
                SELECT link_id FROM asset_links
                WHERE owner_id = ? AND asset_id = ? AND workspace_id = ?
                  AND relation = ? AND source_ref = ?
                """,
                (
                    link.owner_id,
                    link.asset_id,
                    link.workspace_id,
                    link.relation,
                    link.source_ref,
                ),
            ).fetchone()
            if existing_relationship is not None:
                link = link.model_copy(update={"id": str(existing_relationship["link_id"])})
            connection.execute(
                """
                INSERT INTO asset_links (
                    link_id, owner_id, asset_id, workspace_id, relation, source_ref, payload
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(owner_id, asset_id, workspace_id, relation, source_ref) DO UPDATE SET
                    payload = excluded.payload
                """,
                (
                    link.id,
                    link.owner_id,
                    link.asset_id,
                    link.workspace_id,
                    link.relation,
                    link.source_ref,
                    link.model_dump_json(),
                ),
            )

    def list_asset_links(
        self,
        owner_id: str,
        *,
        asset_id: str | None = None,
        workspace_id: str | None = None,
    ) -> list[AssetLink]:
        clauses = ["owner_id = ?"]
        params: list[Any] = [owner_id]
        if asset_id is not None:
            clauses.append("asset_id = ?")
            params.append(asset_id)
        if workspace_id is not None:
            clauses.append("workspace_id = ?")
            params.append(workspace_id)
        with self._connect() as connection:
            rows = connection.execute(
                f"SELECT payload FROM asset_links WHERE {' AND '.join(clauses)} ORDER BY rowid DESC",
                params,
            ).fetchall()
        return [AssetLink.model_validate_json(row["payload"]) for row in rows]

    def delete_asset_link(
        self,
        owner_id: str,
        asset_id: str,
        workspace_id: str,
        relation: str,
        *,
        source_ref: str = "",
    ) -> bool:
        with self._connect() as connection:
            self._require_owned_asset(connection, owner_id, asset_id)
            cursor = connection.execute(
                """
                DELETE FROM asset_links
                WHERE owner_id = ? AND asset_id = ? AND workspace_id = ?
                  AND relation = ? AND source_ref = ?
                """,
                (owner_id, asset_id, workspace_id, relation, source_ref),
            )
        return bool(cursor.rowcount and cursor.rowcount > 0)
