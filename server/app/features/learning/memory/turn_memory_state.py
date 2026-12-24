"""Turn-memory state writes: profile, weaknesses, reviews and review-offer bookkeeping."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any

from ....core.models import (
    UserProfile,
    WorkspaceUnderstandingSnapshot,
)
from .models import UserFeedbackRecord, WeaknessRecord, utc_now
from .proactive_review import (
    PROACTIVE_BUDGET_KEY,
    REVIEW_INTERVENTION_KEY,
    merge_review_offer,
    merge_review_refusal,
)
from .proactive_review import (
    record_proactive_nudge as merge_proactive_nudge,
)
from .structured_memory_service import StructuredMemoryService

if TYPE_CHECKING:
    from .service import MemoryService


class TurnMemoryState:

    """Handles workspace recovery facts, turn/reflection persistence, and coach settings."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def profile(self, workspace_id: str) -> UserProfile | None:
        personal_service = getattr(self._memory, "personal_memory_service", None)
        if personal_service is not None:
            return personal_service.effective_user_profile(workspace_id)
        return self._memory.repository.get_profile(workspace_id)

    def weaknesses(self, workspace_id: str) -> list[str]:
        return list(self._memory.snapshot(workspace_id, readonly=True).weaknesses)

    def weakness_records(self, workspace_id: str) -> list[WeaknessRecord]:
        return list(self._memory._structured_for(workspace_id)._weaknesses.values())

    def reviews(self, workspace_id: str) -> list[str]:
        snapshot = self._memory.snapshot(workspace_id, readonly=True)
        if snapshot.due_reviews:
            return [
                f"{item.concept}: {item.reason}"
                + (f" (due {item.due_at})" if item.due_at else "")
                for item in snapshot.due_reviews[:4]
            ]
        return list(snapshot.reflections) if snapshot.reflections else [
            "Spec adherence before code style",
            "Boundary conditions before convenience helpers",
            "Reflection recorded after each pass",
        ]

    def save_workspace_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        structured.update_workspace(
            workspace_id=resolved_workspace_id,
            workspace_understanding=understanding.model_dump(),
        )
        self._memory.record_teaching_assets_from_understanding(resolved_workspace_id, understanding)
        self._memory._persist_structured(resolved_workspace_id)

    def record_profile(self, workspace_id: str, profile: UserProfile) -> None:
        self._memory.repository.save_profile(workspace_id, profile)
        self._memory._structured_for(workspace_id).update_profile(**profile.model_dump())
        personal_service = getattr(self._memory, "personal_memory_service", None)
        if personal_service is not None:
            current_global = personal_service.get_profile()
            merged_goals = list(
                dict.fromkeys(
                    goal
                    for goal in [profile.long_term_goal, *profile.long_term_goals, *current_global.long_term_goals]
                    if str(goal or "").strip()
                )
            )
            merged_libraries = list(
                dict.fromkeys(
                    lib
                    for lib in [*current_global.preferred_libraries, *profile.preferred_libraries]
                    if str(lib or "").strip()
                )
            )
            # Never clobber customized global preferences with default session-bootstrap UserProfile values.
            next_weekly = (
                profile.weekly_hours
                if profile.weekly_hours != 4 or current_global.weekly_hours == 4
                else current_global.weekly_hours
            )
            next_style = (
                profile.teaching_style
                if profile.teaching_style not in {"", "auto"} or current_global.teaching_style in {"", "auto"}
                else current_global.teaching_style
            )
            next_policy = (
                profile.answer_policy
                if profile.answer_policy not in {"", "auto"} or current_global.answer_policy in {"", "auto"}
                else current_global.answer_policy
            )
            personal_service.update_profile(
                workspace_id=workspace_id,
                background=profile.background or current_global.background,
                long_term_goals=merged_goals,
                weekly_hours=next_weekly,
                teaching_style=next_style,
                answer_policy=next_policy,
                preferred_libraries=merged_libraries,
            )
            if profile.target_project:
                personal_service.update_project_override(
                    workspace_id,
                    target_project=profile.target_project,
                    long_term_goal=profile.long_term_goal,
                )
        self._memory._persist_structured(workspace_id)

    def structured_for_workspace(self, workspace_id: str) -> StructuredMemoryService:
        return self._memory._structured_for(workspace_id)

    def record_user_feedback(self, *, workspace_id: str, **feedback: Any) -> UserFeedbackRecord:
        record = self._memory._structured_for(workspace_id).record_user_feedback(**feedback)
        self._memory._persist_structured(workspace_id)
        return record

    def update_workspace_state(self, workspace_id: str, **workspace_patch: Any) -> dict[str, Any]:
        structured = self._memory._structured_for(workspace_id)
        updated = structured.update_workspace(**workspace_patch)
        self._memory._persist_structured(workspace_id)
        return updated

    def mark_workspace_active(self, workspace_id: str, *, now: datetime | None = None) -> None:
        structured = self._memory._structured_for(workspace_id)
        structured.update_workspace(last_active_at=(now or utc_now()).isoformat())
        self._memory._persist_structured(workspace_id)

    def record_review_offer(
        self,
        workspace_id: str,
        *,
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        moment = now or utc_now()
        structured = self._memory._structured_for(workspace_id)
        state = merge_review_offer(
            structured._workspace.get(REVIEW_INTERVENTION_KEY),
            now=moment,
            session_id=session_id,
        )
        structured.update_workspace(review_intervention=state, last_active_at=moment.isoformat())
        self._memory._persist_structured(workspace_id)

    def record_proactive_nudge(
        self,
        workspace_id: str,
        *,
        kind: str,
        dedup_key: str,
        session_id: str = "",
        now: datetime | None = None,
    ) -> dict[str, Any]:
        moment = now or utc_now()
        structured = self._memory._structured_for(workspace_id)
        state = merge_proactive_nudge(
            structured._workspace.get(PROACTIVE_BUDGET_KEY),
            now=moment,
            kind=kind,
            dedup_key=dedup_key,
            session_id=session_id,
        )
        structured.update_workspace(**{PROACTIVE_BUDGET_KEY: state, "last_active_at": moment.isoformat()})
        self._memory._persist_structured(workspace_id)
        return state

    def record_review_refusal(
        self,
        workspace_id: str,
        *,
        reason: str = "decline",
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        moment = now or utc_now()
        structured = self._memory._structured_for(workspace_id)
        state = merge_review_refusal(
            structured._workspace.get(REVIEW_INTERVENTION_KEY),
            now=moment,
            reason=reason,
            session_id=session_id,
        )
        structured.update_workspace(review_intervention=state, last_active_at=moment.isoformat())
        self._memory._persist_structured(workspace_id)
