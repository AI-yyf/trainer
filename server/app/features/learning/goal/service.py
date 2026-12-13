"""GoalService — the composed public entry point.

The chain `GoalStore -> GoalLifecycle -> GoalService` keeps one repository
handle exactly as the single-class version did, while each file stays
readable. This module also re-exports the intent helpers, so the historical
`...goal.service` import surface stays stable.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Literal
from uuid import uuid4

from ....core.models import GoalActivity, GoalSession, LearningPlan, utc_now_iso

if TYPE_CHECKING:
    pass


from .intent import (
    detect_explicit_goal_command,
    detect_goal_candidate,
    normalize_goal_title,
)
from .lifecycle import GoalLifecycle
from .store import GoalStore

logger = logging.getLogger(__name__)


class GoalService(GoalLifecycle):
    """Turn-level observation and activity recording."""

    def observe_turn(
        self,
        *,
        workspace_id: str,
        message: str,
        intent: str = "coach",
        active_view: str | None = None,
        goal_mode: bool = False,
        goal_text: str | None = None,
        session_id: str | None = None,
        plan: LearningPlan | None = None,
    ) -> GoalSession | None:
        """Persist an explicit goal, or conservatively detect one on plain chat."""
        current = self.current(workspace_id)
        if goal_mode:
            title = normalize_goal_title(goal_text or "")
            if title:
                return self.start(
                    workspace_id=workspace_id,
                    title=title,
                    session_id=session_id,
                    source="user_explicit",
                    plan=plan,
                )
            return current
        explicit_title = detect_explicit_goal_command(message)
        if (
            explicit_title
            and str(intent or "coach").strip().lower() == "coach"
            and str(active_view or "coach").strip().lower() in {"coach", ""}
        ):
            return self.start(
                workspace_id=workspace_id,
                title=explicit_title,
                session_id=session_id,
                concept=explicit_title,
                source="user_explicit",
                plan=plan,
            )
        if current is not None:
            return current
        if str(intent or "coach").strip().lower() != "coach":
            return None
        if str(active_view or "coach").strip().lower() not in {"coach", ""}:
            return None
        candidate = detect_goal_candidate(message)
        if not candidate:
            return None
        return self.start(
            workspace_id=workspace_id,
            title=candidate,
            session_id=session_id,
            concept=candidate,
            source="coach_detected",
            plan=plan,
        )


    def record_activity(
        self,
        *,
        workspace_id: str,
        kind: Literal["evaluation", "training_attempt", "verification", "review"],
        summary: str = "",
        result: Literal["passed", "failed", "pending", "completed", "unknown"] = "unknown",
        concept: str = "",
        evidence_refs: list[str] | None = None,
        event_key: str = "",
        occurred_at: str | None = None,
    ) -> GoalSession | None:
        """Append one real learning activity to the active goal.

        Paused/completed goals are not advanced. A repeated ``event_key`` is
        idempotent so retries and multi-window replays cannot inflate counts.
        """
        goal = self.current(workspace_id)
        if goal is None or goal.status != "active":
            return goal
        normalized_kind = str(kind or "").strip().lower()
        if normalized_kind not in {"evaluation", "training_attempt", "verification", "review"}:
            raise ValueError("unsupported_goal_activity_kind")
        allowed_results: dict[
            str,
            Literal["passed", "failed", "pending", "completed", "unknown"],
        ] = {
            "passed": "passed",
            "failed": "failed",
            "pending": "pending",
            "completed": "completed",
            "unknown": "unknown",
        }
        normalized_result = allowed_results.get(
            str(result or "unknown").strip().lower(),
            "unknown",
        )
        refs = [str(item).strip() for item in (evidence_refs or []) if str(item).strip()]
        key = str(event_key or "").strip()
        key = f"{normalized_kind}:{key}" if key else ""

        def mutate(target: GoalSession) -> bool:
            if key and any(activity.event_key == key for activity in target.activities):
                return False
            prior_refs = {
                ref
                for activity in target.activities
                for ref in activity.evidence_refs
            }
            activity = GoalActivity(
                activityId=f"activity-{uuid4().hex[:12]}",
                kind=kind,
                summary=normalize_goal_title(summary)[:120],
                result=normalized_result,
                concept=normalize_goal_title(concept),
                occurredAt=occurred_at or utc_now_iso(),
                evidenceRefs=refs,
                eventKey=key,
            )
            target.activities.append(activity)
            target.activities = target.activities[-self.max_activities :]
            target.activity_count += 1
            target.evidence_count += len({ref for ref in refs if ref not in prior_refs})
            target.latest_activity = activity
            target.last_activity_at = activity.occurred_at
            if activity.summary:
                target.current_position = activity.summary
            target.updated_at = activity.occurred_at
            return True

        updated = self.repository.mutate_goal(workspace_id, goal.goal_id, mutate)
        if updated is not None and updated.latest_activity is not None:
            latest = updated.latest_activity
            fingerprint = key or f"{kind}:{normalize_goal_title(summary)[:80]}:{latest.occurred_at}"
            self._record_goal_event(
                "goal_activity_recorded",
                workspace_id=workspace_id,
                goal_id=goal.goal_id,
                idempotency_key=f"goal_activity:{goal.goal_id}:{fingerprint}",
                payload={
                    "goal_id": goal.goal_id,
                    "kind": kind,
                    "result": normalized_result,
                    "activity_id": latest.activity_id,
                },
            )
        return updated



__all__ = [
    "GoalService",
    "GoalStore",
    "detect_explicit_goal_command",
    "detect_goal_candidate",
    "normalize_goal_title",
]
