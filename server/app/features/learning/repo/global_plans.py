"""Learning slice persistence: global plans, links, transfer promotion exclusions."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ....core.models import GlobalPlan, GlobalPlanProjectLink, utc_now_iso
from ...workspace.repo.identity import DEFAULT_LOCAL_OWNER_ID

GLOBAL_PLANS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS transfer_promotion_exclusions (
        workspace_id TEXT PRIMARY KEY,
        excluded_at TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS transfer_promotion_exclusion_history (
        workspace_id TEXT PRIMARY KEY,
        excluded_at TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS global_plans (
        global_plan_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL UNIQUE,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS global_plan_project_links (
        global_plan_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        project_plan_id TEXT NOT NULL,
        payload TEXT NOT NULL,
        PRIMARY KEY (global_plan_id, workspace_id)
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_global_plan_project_links_project
    ON global_plan_project_links(project_plan_id);
    """,
)


class LearningGlobalPlanRepository:
    """Owner-wide plans, plan/project links, and transfer promotion exclusions."""
    if TYPE_CHECKING:
        _connect: Any
        _require_owner: Any

    def save_global_plan(self, plan: GlobalPlan) -> None:
        with self._connect() as connection:
            self._require_owner(connection, plan.owner_id)
            existing = connection.execute(
                "SELECT global_plan_id FROM global_plans WHERE owner_id = ?",
                (plan.owner_id,),
            ).fetchone()
            if existing is not None and str(existing["global_plan_id"]) != plan.id:
                raise ValueError("A local owner cannot replace a global plan identity.")
            connection.execute(
                """
                INSERT INTO global_plans (global_plan_id, owner_id, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(owner_id) DO UPDATE SET
                    payload = excluded.payload
                """,
                (plan.id, plan.owner_id, plan.model_dump_json()),
            )

    def get_global_plan(self, owner_id: str) -> GlobalPlan | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM global_plans
                WHERE owner_id = ?
                LIMIT 1
                """,
                (owner_id,),
            ).fetchone()
        return GlobalPlan.model_validate_json(row["payload"]) if row else None

    def get_default_global_plan(self) -> GlobalPlan | None:
        return self.get_global_plan(DEFAULT_LOCAL_OWNER_ID)

    def save_global_plan_project_link(self, link: GlobalPlanProjectLink) -> None:
        with self._connect() as connection:
            global_plan = connection.execute(
                "SELECT 1 FROM global_plans WHERE global_plan_id = ?",
                (link.global_plan_id,),
            ).fetchone()
            if global_plan is None:
                raise KeyError(f"Unknown global plan: {link.global_plan_id}")
            project_plan = connection.execute(
                "SELECT workspace_id FROM learning_plan WHERE plan_id = ?",
                (link.project_plan_id,),
            ).fetchone()
            if project_plan is None:
                raise KeyError(f"Unknown project plan: {link.project_plan_id}")
            if str(project_plan["workspace_id"]) != link.workspace_id:
                raise ValueError("Project plan does not belong to the requested workspace.")
            connection.execute(
                """
                INSERT INTO global_plan_project_links (
                    global_plan_id,
                    workspace_id,
                    project_plan_id,
                    payload
                )
                VALUES (?, ?, ?, ?)
                ON CONFLICT(global_plan_id, workspace_id) DO UPDATE SET
                    project_plan_id = excluded.project_plan_id,
                    payload = excluded.payload
                """,
                (
                    link.global_plan_id,
                    link.workspace_id,
                    link.project_plan_id,
                    link.model_dump_json(),
                ),
            )

    def get_global_plan_project_link(
        self,
        global_plan_id: str,
        workspace_id: str,
        project_plan_id: str | None = None,
    ) -> GlobalPlanProjectLink | None:
        with self._connect() as connection:
            if project_plan_id is None:
                row = connection.execute(
                    """
                    SELECT payload FROM global_plan_project_links
                    WHERE global_plan_id = ? AND workspace_id = ?
                    LIMIT 1
                    """,
                    (global_plan_id, workspace_id),
                ).fetchone()
            else:
                row = connection.execute(
                    """
                    SELECT payload FROM global_plan_project_links
                    WHERE global_plan_id = ? AND workspace_id = ? AND project_plan_id = ?
                    LIMIT 1
                    """,
                    (global_plan_id, workspace_id, project_plan_id),
                ).fetchone()
        return GlobalPlanProjectLink.model_validate_json(row["payload"]) if row else None

    def delete_global_plan_project_link(self, global_plan_id: str, workspace_id: str) -> bool:
        with self._connect() as connection:
            deleted = connection.execute(
                """
                DELETE FROM global_plan_project_links
                WHERE global_plan_id = ? AND workspace_id = ?
                """,
                (global_plan_id, workspace_id),
            )
        return bool(deleted.rowcount)

    def exclude_workspace_from_transfer_promotion(self, workspace_id: str) -> None:
        cleaned = workspace_id.strip()
        if not cleaned:
            return
        excluded_at = utc_now_iso()
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO transfer_promotion_exclusions (workspace_id, excluded_at)
                VALUES (?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET excluded_at = excluded.excluded_at
                """,
                (cleaned, excluded_at),
            )
            connection.execute(
                """
                INSERT INTO transfer_promotion_exclusion_history (workspace_id, excluded_at)
                VALUES (?, ?)
                ON CONFLICT(workspace_id) DO NOTHING
                """,
                (cleaned, excluded_at),
            )

    def include_workspace_in_transfer_promotion(self, workspace_id: str) -> None:
        cleaned = workspace_id.strip()
        if not cleaned:
            return
        with self._connect() as connection:
            connection.execute(
                "DELETE FROM transfer_promotion_exclusions WHERE workspace_id = ?",
                (cleaned,),
            )

    def list_transfer_promotion_exclusions(self) -> set[str]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT workspace_id FROM transfer_promotion_exclusions"
            ).fetchall()
        return {str(row["workspace_id"]).strip() for row in rows if str(row["workspace_id"]).strip()}

    def list_transfer_promotion_exclusion_history(self) -> set[str]:
        with self._connect() as connection:
            rows = connection.execute(
                "SELECT workspace_id FROM transfer_promotion_exclusion_history"
            ).fetchall()
        return {str(row["workspace_id"]).strip() for row in rows if str(row["workspace_id"]).strip()}
