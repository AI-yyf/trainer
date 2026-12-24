"""Personal memory service: supersede, delete and relationship maturity."""

from __future__ import annotations

from ....core.event_ledger import (
    EVENT_PERSONAL_MEMORY_DELETED,
)
from ....core.models import (
    GlobalUserProfile,
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemoryProvenance,
    RelationshipMaturityTier,
    UserRelationshipMaturity,
    utc_now_iso,
)
from .personal_memory_updates import collect_turn_memory_updates as collect_turn_memory_updates
from .personal_memory_updates import current_turn_memory_updates as current_turn_memory_updates
from .personal_memory_write import PersonalMemoryWrite


class PersonalMemoryService(PersonalMemoryWrite):

    def supersede(
        self,
        old_memory_id: str,
        *,
        content: str,
        kind: PersonalMemoryKind | None = None,
        title: str | None = None,
        scope: str | None = None,
        evidence_summary: str = "",
        provenance: PersonalMemoryProvenance = "explicit_user",
        confidence: float = 1.0,
        source_workspace_id: str = "",
        source_session_id: str = "",
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> tuple[PersonalMemoryItem, PersonalMemoryItem]:
        resolved_owner = self._resolve_owner(owner_id)
        with self._write_lock, self.repository._connect(immediate=True):
            prior = self._require_active_item(old_memory_id, owner_id=resolved_owner)
            created = self.remember(
                kind=kind or prior.kind,
                content=content,
                title=title if title is not None else prior.title,
                scope=scope or prior.scope,
                evidence_summary=evidence_summary,
                provenance=provenance,
                confidence=confidence,
                source_workspace_id=source_workspace_id or prior.source_workspace_id,
                source_session_id=source_session_id or prior.source_session_id,
                supersede_id=prior.id,
                owner_id=resolved_owner,
                actor=actor,
            )
            refreshed_prior = self.repository.get_personal_memory_item(
                prior.id, owner_id=resolved_owner
            )
            assert refreshed_prior is not None
            return refreshed_prior, created

    def delete(
        self,
        memory_id: str,
        *,
        reason: str = "",
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        resolved_owner = self._resolve_owner(owner_id)
        with self._write_lock, self.repository._connect(immediate=True) as connection:
            current = self.repository.get_personal_memory_item(memory_id, owner_id=resolved_owner)
            if current is None:
                raise KeyError(f"Unknown personal memory item: {memory_id}")
            if current.status == "deleted":
                return current
            deleted = current.model_copy(
                update={"status": "deleted", "updated_at": utc_now_iso()}
            )
            saved = self.repository.save_personal_memory_item(deleted)
            self._audit(
                EVENT_PERSONAL_MEMORY_DELETED,
                owner_id=resolved_owner,
                actor=actor,
                workspace_id=workspace_id or saved.source_workspace_id,
                before_state_ref=current.model_dump(mode="json", by_alias=False),
                after_state_ref=saved.model_dump(mode="json", by_alias=False),
                payload_ref={
                    "memory_id": saved.id,
                    "reason": reason.strip(),
                    "session_id": session_id,
                },
                audit_note=f"Deleted personal memory {saved.id}.",
                transaction=connection,
            )
            self._materialize(
                owner_id=resolved_owner,
                workspace_id=workspace_id or saved.source_workspace_id,
            )
            self._notify_mutated(
                scope=saved.scope,
                workspace_id=workspace_id or saved.source_workspace_id,
                deleted_text=saved.content,
            )
            return saved

    def relationship_maturity(
        self,
        *,
        owner_id: str | None = None,
        profile: GlobalUserProfile | None = None,
    ) -> UserRelationshipMaturity:
        resolved_owner = self._resolve_owner(owner_id)
        stats = self.repository.count_personal_memory_stats(resolved_owner)
        if profile is None:
            profile = self.repository.get_global_user_profile(resolved_owner)
        has_explicit_profile = bool(profile is not None and profile.has_meaningful_fields())
        active_count = stats["active_memory_count"]
        session_count = stats["session_count"]
        workspace_count = stats["workspace_count"]

        tier: RelationshipMaturityTier
        if (
            (active_count >= 12 and session_count >= 6)
            or active_count >= 20
            or (workspace_count >= 3 and session_count >= 8)
        ):
            tier = "long_term"
        elif (
            has_explicit_profile
            or active_count >= 3
            or session_count >= 2
            or workspace_count >= 2
        ):
            tier = "familiar"
        else:
            tier = "new"

        return UserRelationshipMaturity(
            tier=tier,
            activeMemoryCount=active_count,
            sessionCount=session_count,
            workspaceCount=workspace_count,
            hasExplicitProfile=has_explicit_profile,
        )
