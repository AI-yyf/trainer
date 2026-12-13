"""Memory service identity surface: soul, identity files and global memory."""

from __future__ import annotations

from ....core.models import (
    GlobalMemory,
    PersonalMemoryItem,
    UserIdentityFileInfo,
    UserIdentityFilesSnapshot,
    UserRelationshipMaturity,
)
from .memory_service_profile import MemoryServiceProfile
from .models import utc_now


class MemoryServiceIdentity(MemoryServiceProfile):

    def list_teaching_insights(
        self,
        *,
        domain: str | None = None,
        workspace_id: str | None = None,
        limit: int = 50,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        return self.personal_memory_service.list_teaching_insights(
            domain=domain,
            workspace_id=workspace_id,
            limit=limit,
            owner_id=owner_id,
        )

    def user_relationship_maturity(self, *, owner_id: str | None = None) -> UserRelationshipMaturity:
        return self.personal_memory_service.relationship_maturity(owner_id=owner_id)

    def get_soul(self, workspace_id: str | None = None) -> str:
        return self.identity_service.get_soul(workspace_id)

    def update_soul(
        self,
        content: str,
        *,
        workspace_id: str | None = None,
        session_id: str | None = None,
        actor: str = "user",
        owner_id: str | None = None,
    ) -> UserIdentityFileInfo:
        info = self.identity_service.update_soul(
            content,
            workspace_id=workspace_id,
            session_id=session_id,
            actor=actor,
            owner_id=owner_id,
        )
        self._invalidate_snapshot_cache()
        return info

    def identity_files(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
        include_content: bool = True,
    ) -> UserIdentityFilesSnapshot:
        return self.identity_service.snapshot(
            workspace_id,
            owner_id=owner_id,
            materialize_if_missing=True,
            include_content=include_content,
        )

    def global_memory(self) -> GlobalMemory:
        return self.repository.ensure_default_global_memory()

    def update_global_memory(
        self,
        *,
        preferences: dict[str, str] | None = None,
        long_term_goals: list[str] | None = None,
    ) -> GlobalMemory:
        current = self.global_memory()
        next_preferences = (
            {str(key).strip(): str(value).strip() for key, value in preferences.items() if str(key).strip()}
            if preferences is not None
            else dict(current.preferences)
        )
        next_goals = list(long_term_goals) if long_term_goals is not None else list(current.long_term_goals)
        updated = GlobalMemory(
            ownerId=current.owner_id,
            preferences=next_preferences,
            longTermGoals=next_goals,
            capabilityProfile=current.capability_profile,
            growthHistory=current.growth_history,
            createdAt=current.created_at,
            updatedAt=utc_now().isoformat(),
        )
        self.repository.save_global_memory(updated)
        if long_term_goals is not None:
            self.personal_memory_service.update_profile(owner_id=current.owner_id, long_term_goals=next_goals)
        if preferences is not None:
            for key, value in next_preferences.items():
                if key and value:
                    self.personal_memory_service.remember(
                        kind="preference",
                        title=key,
                        content=value,
                        scope="global",
                        evidence_summary="Updated via global_memory preferences",
                        provenance="explicit_user",
                        confidence=0.95,
                        owner_id=current.owner_id,
                        actor="user",
                    )
        self._invalidate_snapshot_cache()
        return updated
