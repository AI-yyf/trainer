"""GoalStore — goal-session persistence, lookup and mutation primitives.

Owns the repository handle and every write path. Later layers in the chain
mutate goal sessions only through these primitives, so the ledger event and
status/identity refresh stay in exactly one place.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import TYPE_CHECKING, Literal

from ....core.models import GoalSession, utc_now_iso
from ...repository import TrainerRepository

if TYPE_CHECKING:
    from ....core.event_ledger import EventLedgerService

from .intent import normalize_goal_title

logger = logging.getLogger(__name__)


class GoalStore:
    """Server-owned goal sessions, persisted through the trainer repository."""

    def __init__(
        self,
        repository: TrainerRepository,
        *,
        max_activities: int = 40,
        event_ledger: "EventLedgerService | None" = None,
    ) -> None:
        self.repository = repository
        self.max_activities = max(1, int(max_activities))
        self.event_ledger = event_ledger


    def current(self, workspace_id: str) -> GoalSession | None:
        scope = (workspace_id or "").strip()
        return self.repository.get_current_goal(scope) if scope else None


    def get(self, workspace_id: str, goal_id: str) -> GoalSession | None:
        scope = (workspace_id or "").strip()
        key = (goal_id or "").strip()
        return self.repository.get_goal(scope, key) if scope and key else None


    def list(self, workspace_id: str) -> list[GoalSession]:
        scope = (workspace_id or "").strip()
        return self.repository.list_goals(scope) if scope else []


    def _record_goal_event(
        self,
        event_type: str,
        *,
        workspace_id: str,
        goal_id: str,
        idempotency_key: str = "",
        payload: dict[str, str] | None = None,
    ) -> None:
        """Append a goal lifecycle fact to the unified ledger (best effort).

        The ledger is optional (embedded/test runtimes); failures must never
        block the goal mutation that already persisted.
        """
        if self.event_ledger is None:
            return
        try:
            self.event_ledger.record_event(
                event_type,
                actor="system",
                scope="goal",
                project_id=workspace_id,
                workspace_id=workspace_id,
                source_chain=["goal_service"],
                payload_ref={"goal_id": goal_id, **(payload or {})},
                reversibility="reversible",
                audit_note=f"Goal {goal_id}: {event_type}",
                idempotency_key=idempotency_key,
            )
        except Exception as exc:
            logger.debug("Goal audit ledger append skipped (%s): %s", goal_id, exc)


    def _target(
        self,
        workspace_id: str,
        goal_id: str | None,
        *,
        include_completed: bool = True,
    ) -> GoalSession | None:
        if goal_id and str(goal_id).strip():
            goal = self.get(workspace_id, str(goal_id))
            if goal is not None and (include_completed or goal.status != "completed"):
                return goal
            return None
        return self.current(workspace_id)


    def _mutate(
        self,
        goal: GoalSession,
        mutate: Callable[[GoalSession], bool],
    ) -> GoalSession | None:
        return self.repository.mutate_goal(goal.workspace_id, goal.goal_id, mutate)


    @staticmethod
    def _same_title(left: str, right: str) -> bool:
        return normalize_goal_title(left).casefold() == normalize_goal_title(right).casefold()


    @staticmethod
    def _set_status(
        goal: GoalSession,
        status: Literal["active", "paused", "completed"],
    ) -> bool:
        if goal.status == status:
            return False
        goal.status = status
        now = utc_now_iso()
        goal.updated_at = now
        if status == "completed":
            goal.completed_at = now
        elif status == "active":
            goal.completed_at = None
        return True


    @staticmethod
    def _refresh_identity(
        goal: GoalSession,
        *,
        session_id: str | None,
        plan_id: str | None,
        stage_id: str | None,
        position: str,
        status: Literal["active", "paused", "completed"],
    ) -> bool:
        changed = False
        if session_id and goal.session_id != session_id:
            goal.session_id = session_id
            changed = True
        if plan_id and goal.plan_id != plan_id:
            goal.plan_id = plan_id
            changed = True
        if stage_id and goal.stage_id != stage_id:
            goal.stage_id = stage_id
            changed = True
        if position and goal.current_position != position:
            goal.current_position = position
            changed = True
        if status == "active" and goal.status != "active":
            goal.status = "active"
            goal.completed_at = None
            changed = True
        if changed:
            goal.updated_at = utc_now_iso()
        return changed
