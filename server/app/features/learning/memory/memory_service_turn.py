"""Memory service turn delegation: workspace state, reviews, recovery and turn writes."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from ....core.models import (
        WorkspaceUnderstandingSnapshot,
    )
    from .models import (
        UserFeedbackRecord,
        WeaknessRecord,
    )

from ....core.models import (
    UserProfile,
)
from .memory_service_assets import MemoryServiceAssets
from .structured_memory_service import StructuredMemoryService as StructuredMemoryService


class MemoryServiceTurn(MemoryServiceAssets):

    def profile(self, workspace_id: str) -> UserProfile | None:
        return self._turn_memory.profile(workspace_id)

    def weaknesses(self, workspace_id: str) -> list[str]:
        return self._turn_memory.weaknesses(workspace_id)

    def weakness_records(self, workspace_id: str) -> list[WeaknessRecord]:
        return self._turn_memory.weakness_records(workspace_id)

    def reviews(self, workspace_id: str) -> list[str]:
        return self._turn_memory.reviews(workspace_id)

    def save_workspace_understanding(
        self,
        workspace_id: str | None,
        understanding: WorkspaceUnderstandingSnapshot,
    ) -> None:
        return self._turn_memory.save_workspace_understanding(workspace_id, understanding)

    def record_profile(self, workspace_id: str, profile: UserProfile) -> None:
        return self._turn_memory.record_profile(workspace_id, profile)

    def structured_for_workspace(self, workspace_id: str) -> StructuredMemoryService:
        return self._turn_memory.structured_for_workspace(workspace_id)

    def record_user_feedback(self, *, workspace_id: str, **feedback: Any) -> UserFeedbackRecord:
        return self._turn_memory.record_user_feedback(workspace_id=workspace_id, **feedback)

    def update_workspace_state(self, workspace_id: str, **workspace_patch: Any) -> dict[str, Any]:
        return self._turn_memory.update_workspace_state(workspace_id, **workspace_patch)

    def mark_workspace_active(self, workspace_id: str, *, now: datetime | None = None) -> None:
        return self._turn_memory.mark_workspace_active(workspace_id, now=now)

    def record_review_offer(
        self,
        workspace_id: str,
        *,
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        return self._turn_memory.record_review_offer(workspace_id, session_id=session_id, now=now)

    def record_proactive_nudge(
        self,
        workspace_id: str,
        *,
        kind: str,
        dedup_key: str,
        session_id: str = "",
        now: datetime | None = None,
    ) -> dict[str, Any]:
        return self._turn_memory.record_proactive_nudge(
            workspace_id, kind=kind, dedup_key=dedup_key, session_id=session_id, now=now,
        )

    def record_review_refusal(
        self,
        workspace_id: str,
        *,
        reason: str = "decline",
        session_id: str = "",
        now: datetime | None = None,
    ) -> None:
        return self._turn_memory.record_review_refusal(
            workspace_id, reason=reason, session_id=session_id, now=now,
        )

    def persist_turn_context_pressure(self, workspace_id: str, **kwargs: Any) -> dict[str, Any]:
        return self._turn_memory.persist_turn_context_pressure(workspace_id, **kwargs)

    def persist_provider_capability_recovery(
        self,
        workspace_id: str,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        return self._turn_memory.persist_provider_capability_recovery(workspace_id, payload)

    def persist_streaming_checkpoint(self, workspace_id: str, **kwargs: Any) -> dict[str, Any] | None:
        return self._turn_memory.persist_streaming_checkpoint(workspace_id, **kwargs)

    def recover_workspace_facts(self, workspace_id: str) -> dict[str, Any]:
        return self._turn_memory.recover_workspace_facts(workspace_id)

    def recover_workspace_facts_for_scope(self, workspace_id: str, **kwargs: Any) -> dict[str, Any]:
        return self._turn_memory.recover_workspace_facts_for_scope(workspace_id, **kwargs)

    def record_session_message(
        self,
        session_id: str,
        message: str,
        workspace_id: str | None = None,
    ) -> None:
        return self._turn_memory.record_session_message(session_id, message, workspace_id)

    def record_recoverable_turn(self, **kwargs: Any) -> None:
        return self._turn_memory.record_recoverable_turn(**kwargs)

    def record_turn_memory(self, **kwargs: Any) -> None:
        return self._turn_memory.record_turn_memory(**kwargs)

    def save_coach_settings(self, **kwargs: Any) -> None:
        return self._turn_memory.save_coach_settings(**kwargs)

    def record_reflection(
        self,
        task_id: str,
        summary: str,
        action_items: list[str] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        return self._turn_memory.record_reflection(task_id, summary, action_items, workspace_id)

    def record_coaching_reflection(self, **kwargs: Any) -> None:
        return self._turn_memory.record_coaching_reflection(**kwargs)

    def record_evaluation_feedback(self, **kwargs: Any) -> None:
        return self._turn_memory.record_evaluation_feedback(**kwargs)
