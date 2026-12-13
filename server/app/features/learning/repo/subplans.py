"""Learning slice persistence: subplans."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ....core.models import SubPlan

SUBPLANS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS subplans (
        subplan_id TEXT PRIMARY KEY,
        parent_plan_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_subplans_parent_plan
    ON subplans(parent_plan_id);
    """,
)


class LearningSubplanRepository:
    """Subplans hanging off a learning plan."""
    if TYPE_CHECKING:
        _connect: Any

    def save_subplan(self, plan_id: str, subplan: SubPlan) -> None:
        with self._connect() as connection:
            parent = connection.execute(
                """
                SELECT workspace_id FROM learning_plan
                WHERE plan_id = ?
                LIMIT 1
                """,
                (plan_id,),
            ).fetchone()
            if parent is None:
                raise ValueError(f"Learning plan '{plan_id}' was not found.")
            workspace_id = str(parent["workspace_id"])
            existing = connection.execute(
                """
                SELECT parent_plan_id, workspace_id FROM subplans
                WHERE subplan_id = ?
                LIMIT 1
                """,
                (subplan.id,),
            ).fetchone()
            if existing is not None and (
                str(existing["parent_plan_id"]) != plan_id
                or str(existing["workspace_id"]) != workspace_id
            ):
                raise ValueError(f"Sub-plan '{subplan.id}' belongs to a different learning plan.")
            connection.execute(
                """
                INSERT INTO subplans (subplan_id, parent_plan_id, workspace_id, payload)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(subplan_id) DO UPDATE SET payload = excluded.payload
                """,
                (subplan.id, plan_id, workspace_id, subplan.model_dump_json()),
            )

    def get_subplan(self, plan_id: str, subplan_id: str) -> SubPlan | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM subplans
                WHERE parent_plan_id = ? AND subplan_id = ?
                LIMIT 1
                """,
                (plan_id, subplan_id),
            ).fetchone()
        return SubPlan.model_validate_json(row["payload"]) if row else None

    def list_subplans(self, plan_id: str) -> list[SubPlan]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT payload FROM subplans
                WHERE parent_plan_id = ?
                ORDER BY rowid ASC
                """,
                (plan_id,),
            ).fetchall()
        return [SubPlan.model_validate_json(row["payload"]) for row in rows]

    def delete_subplan(self, plan_id: str, subplan_id: str) -> bool:
        with self._connect() as connection:
            deleted = connection.execute(
                """
                DELETE FROM subplans
                WHERE parent_plan_id = ? AND subplan_id = ?
                """,
                (plan_id, subplan_id),
            )
        return bool(deleted.rowcount)
