"""GoalLifecycle — start / pause / resume / complete.

A goal records a continuous capability focus, its real learning activities and
the resume position. Finishing a goal ends the focus; it never promotes
competency or rewrites evidence.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Literal
from uuid import uuid4

from ....core.models import GoalSession, LearningPlan, utc_now_iso

if TYPE_CHECKING:
    pass

from .intent import normalize_goal_title
from .store import GoalStore

logger = logging.getLogger(__name__)


def _active_plan_position(plan: LearningPlan | None) -> tuple[str | None, str | None, str]:
    if plan is None:
        return None, None, ""
    stage_id = (getattr(plan, "current_stage_id", None) or "").strip() or None
    stages = list(getattr(plan, "stages", None) or [])
    stage = next(
        (item for item in stages if stage_id and getattr(item, "id", "") == stage_id),
        None,
    ) or next((item for item in stages if getattr(item, "status", "") == "active"), None)
    position = ""
    if stage is not None:
        stage_id = str(getattr(stage, "id", "") or "").strip() or stage_id
        position = str(getattr(stage, "title", "") or getattr(stage, "goal", "") or "").strip()
    if not position:
        position = str(getattr(plan, "current_step", "") or "").strip()
    plan_id = str(getattr(plan, "id", "") or getattr(plan, "plan_id", "") or "").strip() or None
    return plan_id, stage_id, position[:160]



class GoalLifecycle(GoalStore):
    """Lifecycle transitions on top of the persisted goal sessions."""

    def start(
        self,
        *,
        workspace_id: str,
        title: str,
        session_id: str | None = None,
        concept: str = "",
        capability: str = "",
        source: Literal["user_explicit", "coach_detected", "plan_stage"] = "user_explicit",
        plan: LearningPlan | None = None,
    ) -> GoalSession:
        scope = (workspace_id or "").strip()
        normalized = normalize_goal_title(title)
        if not scope:
            raise ValueError("workspace_id_required")
        if not normalized:
            raise ValueError("goal_title_required")
        if source not in {"user_explicit", "coach_detected", "plan_stage"}:
            raise ValueError("unsupported_goal_source")

        plan_id, stage_id, position = _active_plan_position(plan)
        existing = self.current(scope)
        same_title = next(
            (
                goal
                for goal in self.list(scope)
                if goal.status != "completed" and self._same_title(goal.title, normalized)
            ),
            None,
        )
        if same_title is not None:
            if same_title.status == "active":
                return same_title
            if source == "coach_detected":
                return same_title
            if existing is not None and existing.goal_id != same_title.goal_id:
                self._mutate(existing, lambda goal: self._set_status(goal, "paused"))
            return self._mutate(
                same_title,
                lambda goal: self._refresh_identity(
                    goal,
                    session_id=session_id,
                    plan_id=plan_id,
                    stage_id=stage_id,
                    position=position,
                    status="active",
                ),
            ) or same_title
        if existing is not None and existing.status == "active":
            if source == "coach_detected":
                # Observed learning intent never replaces an explicit focus.
                return existing
            self._mutate(existing, lambda goal: self._set_status(goal, "paused"))

        now = utc_now_iso()
        goal = GoalSession(
            goalId=f"goal-{uuid4().hex[:12]}",
            workspaceId=scope,
            sessionId=session_id,
            title=normalized,
            concept=normalize_goal_title(concept) or normalized,
            capability=normalize_goal_title(capability),
            planId=plan_id,
            stageId=stage_id,
            status="active",
            source=source,
            currentPosition=position,
            startedAt=now,
            updatedAt=now,
        )
        self.repository.save_goal(scope, goal)
        self._record_goal_event(
            "goal_started",
            workspace_id=scope,
            goal_id=goal.goal_id,
            idempotency_key=f"goal_started:{goal.goal_id}",
            payload={"goal_id": goal.goal_id, "title": goal.title, "source": source},
        )
        return goal


    def pause(self, workspace_id: str, goal_id: str | None = None) -> GoalSession | None:
        target = self._target(workspace_id, goal_id)
        if target is None or target.status != "active":
            return target
        return self._mutate(target, lambda goal: self._set_status(goal, "paused"))


    def resume(self, workspace_id: str, goal_id: str | None = None) -> GoalSession | None:
        target = self._target(workspace_id, goal_id, include_completed=False)
        if target is None or target.status == "completed":
            return target
        # One active focus: pausing siblings keeps the UI and Coach unambiguous.
        for other in self.list(workspace_id):
            if other.goal_id != target.goal_id and other.status == "active":
                self._mutate(other, lambda goal: self._set_status(goal, "paused"))
        if target.status == "active":
            return target
        return self._mutate(target, lambda goal: self._set_status(goal, "active"))


    def complete(self, workspace_id: str, goal_id: str | None = None) -> GoalSession | None:
        target = self._target(workspace_id, goal_id, include_completed=False)
        if target is None or target.status == "completed":
            return target
        completed = self._mutate(target, lambda goal: self._set_status(goal, "completed"))
        if completed is not None:
            self._record_goal_event(
                "goal_completed",
                workspace_id=workspace_id,
                goal_id=completed.goal_id,
                idempotency_key=f"goal_completed:{completed.goal_id}",
                payload={"goal_id": completed.goal_id, "title": completed.title},
            )
        return completed

