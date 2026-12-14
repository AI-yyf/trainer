"""Learning slice persistence: profile, goals, plans."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from ....core.models import GoalSession, LearningPlan, UserProfile

PLANS_SCHEMA: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS user_profile (
        workspace_id TEXT PRIMARY KEY,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS learning_plan (
        plan_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE TABLE IF NOT EXISTS goal_sessions (
        goal_id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        status TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload TEXT NOT NULL
    );
    """,
    """
    CREATE INDEX IF NOT EXISTS idx_goal_sessions_workspace_status
    ON goal_sessions(workspace_id, status, updated_at DESC);
    """,
)


class LearningPlanRepository:
    """Learner profile, goal sessions, learning plans, and subplans."""
    if TYPE_CHECKING:
        _connect: Any

    def save_profile(self, workspace_id: str, profile: UserProfile) -> None:
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO user_profile (workspace_id, payload)
                VALUES (?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET payload = excluded.payload
                """,
                (workspace_id, profile.model_dump_json()),
            )

    def get_profile(self, workspace_id: str) -> UserProfile | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM user_profile WHERE workspace_id = ?",
                (workspace_id,),
            ).fetchone()
        return UserProfile.model_validate_json(row["payload"]) if row else None

    def save_goal(self, workspace_id: str, goal: GoalSession) -> None:
        """Upsert a server-owned goal session."""
        scope = (workspace_id or goal.workspace_id or "").strip()
        goal.workspace_id = scope
        with self._connect() as connection:
            connection.execute(
                """
                INSERT INTO goal_sessions (goal_id, workspace_id, status, updated_at, payload)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(goal_id) DO UPDATE SET
                  workspace_id = excluded.workspace_id,
                  status = excluded.status,
                  updated_at = excluded.updated_at,
                  payload = excluded.payload
                """,
                (
                    goal.goal_id,
                    scope,
                    goal.status,
                    goal.updated_at,
                    goal.model_dump_json(),
                ),
            )

    def get_goal(self, workspace_id: str, goal_id: str) -> GoalSession | None:
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM goal_sessions WHERE workspace_id = ? AND goal_id = ?",
                (workspace_id, goal_id),
            ).fetchone()
        return GoalSession.model_validate_json(row["payload"]) if row else None

    def get_current_goal(self, workspace_id: str) -> GoalSession | None:
        """Return the active focus first, else the most recently paused goal.

        Completed goals stay readable through ``list_goals`` but never surface
        as the learner's current focus.
        """
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM goal_sessions
                WHERE workspace_id = ? AND status IN ('active', 'paused')
                ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END,
                         updated_at DESC
                LIMIT 1
                """,
                (workspace_id,),
            ).fetchone()
        return GoalSession.model_validate_json(row["payload"]) if row else None

    def list_goals(self, workspace_id: str) -> list[GoalSession]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT payload FROM goal_sessions
                WHERE workspace_id = ?
                ORDER BY updated_at DESC
                """,
                (workspace_id,),
            ).fetchall()
        return [GoalSession.model_validate_json(row["payload"]) for row in rows]

    def mutate_goal(
        self,
        workspace_id: str,
        goal_id: str,
        mutate: Callable[[GoalSession], bool],
    ) -> GoalSession | None:
        """Atomically read-modify-write one goal.

        ``mutate`` returns True when it changed the record. SQLite's write
        lock makes activity appends and status transitions safe across
        concurrent windows.
        """
        with self._connect(immediate=True) as connection:
            row = connection.execute(
                "SELECT payload FROM goal_sessions WHERE workspace_id = ? AND goal_id = ?",
                (workspace_id, goal_id),
            ).fetchone()
            if row is None:
                return None
            goal = GoalSession.model_validate_json(row["payload"])
            if not mutate(goal):
                return goal
            goal.workspace_id = workspace_id
            connection.execute(
                """
                UPDATE goal_sessions
                SET status = ?, updated_at = ?, payload = ?
                WHERE workspace_id = ? AND goal_id = ?
                """,
                (
                    goal.status,
                    goal.updated_at,
                    goal.model_dump_json(),
                    workspace_id,
                    goal_id,
                ),
            )
        return goal

    @staticmethod
    def _stamp_plan_revision(plan: LearningPlan, revision: int) -> None:
        """Mirror the stored revision anchor onto the in-memory plan so
        callers (and snapshot serializations) see the real head."""
        extras = getattr(plan, "__pydantic_extra__", None)
        if isinstance(extras, dict):
            extras["_plan_revision"] = revision

    def save_plan(
        self,
        workspace_id: str,
        plan: LearningPlan,
        *,
        on_commit_in_tx: Callable[[sqlite3.Connection], None] | None = None,
    ) -> None:
        scope = (workspace_id or "").strip()
        existing = (getattr(plan, "workspace_id", None) or "").strip()
        if scope and not (existing and existing != scope):
            plan.workspace_id = existing or scope
        with self._connect(immediate=True) as connection:
            row = connection.execute(
                "SELECT payload FROM learning_plan WHERE plan_id = ?",
                (plan.id,),
            ).fetchone()
            current = 0
            if row is not None:
                try:
                    current = int(json.loads(row["payload"]).get("_plan_revision", 0) or 0)
                except (TypeError, ValueError):
                    current = 0
            # Legacy unconditional write still advances the revision counter so
            # a direct save can never silently reset another window's base.
            new_revision = current + 1
            plan_payload = plan.model_dump()
            plan_payload["_plan_revision"] = new_revision
            self._stamp_plan_revision(plan, new_revision)
            connection.execute(
                """
                INSERT INTO learning_plan (plan_id, workspace_id, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(plan_id) DO UPDATE SET payload = excluded.payload
                """,
                (plan.id, scope, json.dumps(plan_payload, ensure_ascii=False, default=str)),
            )
            if on_commit_in_tx is not None:
                on_commit_in_tx(connection)

    def get_plan_revision(self, workspace_id: str, plan_id: str) -> int:
        """Read the current plan revision for optimistic locking."""
        with self._connect() as connection:
            row = connection.execute(
                "SELECT payload FROM learning_plan WHERE workspace_id = ? AND plan_id = ?",
                (workspace_id, plan_id),
            ).fetchone()
        if row is None:
            return 0
        payload = json.loads(row["payload"])
        return payload.get("_plan_revision", 0)

    def save_plan_with_revision(
        self,
        workspace_id: str,
        plan: LearningPlan,
        *,
        expected_revision: int,
        allow_legacy: bool = False,
        on_commit_in_tx: Callable[[sqlite3.Connection], None] | None = None,
    ) -> dict[str, Any] | None:
        """Atomically compare and write a plan revision.

        SQLite's write lock makes the revision check and UPSERT one operation;
        two windows cannot both pass the same expected revision.
        """
        scope = (workspace_id or "").strip()
        with self._connect(immediate=True) as connection:
            row = connection.execute(
                "SELECT workspace_id, payload FROM learning_plan WHERE plan_id = ?",
                (plan.id,),
            ).fetchone()
            if row is not None and str(row["workspace_id"]) != scope:
                return None
            current = 0
            if row is not None:
                payload = json.loads(row["payload"])
                current = int(payload.get("_plan_revision", 0) or 0)
            if expected_revision != current:
                return None
            new_revision = current + 1
            plan_payload = plan.model_dump()
            plan_payload["_plan_revision"] = new_revision
            self._stamp_plan_revision(plan, new_revision)
            connection.execute(
                """
                INSERT INTO learning_plan (plan_id, workspace_id, payload)
                VALUES (?, ?, ?)
                ON CONFLICT(plan_id) DO UPDATE SET
                  workspace_id = excluded.workspace_id,
                  payload = excluded.payload
                """,
                (plan.id, scope, json.dumps(plan_payload, ensure_ascii=False, default=str)),
            )
            if on_commit_in_tx is not None:
                on_commit_in_tx(connection)
        return {"revision": new_revision}

    def get_latest_plan(self, workspace_id: str) -> LearningPlan | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT payload FROM learning_plan
                WHERE workspace_id = ?
                ORDER BY rowid DESC
                LIMIT 1
                """,
                (workspace_id,),
            ).fetchone()
        return LearningPlan.model_validate_json(row["payload"]) if row else None

    def list_plans(self, workspace_id: str) -> list[LearningPlan]:
        with self._connect() as connection:
            rows = connection.execute(
                """
                SELECT payload FROM learning_plan
                WHERE workspace_id = ?
                ORDER BY rowid ASC
                """,
                (workspace_id,),
            ).fetchall()
        return [LearningPlan.model_validate_json(row["payload"]) for row in rows]

    def get_plan_by_id(self, plan_id: str) -> tuple[str, LearningPlan] | None:
        with self._connect() as connection:
            row = connection.execute(
                """
                SELECT workspace_id, payload FROM learning_plan
                WHERE plan_id = ?
                LIMIT 1
                """,
                (plan_id,),
            ).fetchone()
        if not row:
            return None
        return str(row["workspace_id"]), LearningPlan.model_validate_json(row["payload"])

    def delete_plans(self, workspace_id: str) -> int:
        """Delete all persisted learning plans for a workspace and return row count."""
        scope = (workspace_id or "").strip()
        if not scope:
            return 0
        with self._connect(immediate=True) as connection:
            cursor = connection.execute(
                "DELETE FROM learning_plan WHERE workspace_id = ?",
                (scope,),
            )
            return max(0, int(cursor.rowcount or 0))
