"""Memory service profile surface: global/project profiles and personal memory CRUD."""

from __future__ import annotations

import logging
from collections.abc import Sequence
from typing import Any

from ....core.models import (
    GlobalUserProfile,
    GlobalUserProfileUpdateRequest,
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemoryProvenance,
    PersonalMemorySearchHit,
    PersonalMemoryStatus,
    ProjectProfileOverride,
    UserProfile,
)
from .memory_service_core import MemoryServiceCore

logger = logging.getLogger(__name__)


class MemoryServiceProfile(MemoryServiceCore):

    def global_user_profile(self, *, owner_id: str | None = None) -> GlobalUserProfile:
        return self.personal_memory_service.get_profile(owner_id=owner_id)

    def update_global_user_profile(
        self,
        request: GlobalUserProfileUpdateRequest | dict[str, Any] | None = None,
        *,
        owner_id: str | None = None,
        workspace_id: str | None = None,
        session_id: str | None = None,
        actor: str = "user",
        **fields: Any,
    ) -> GlobalUserProfile:
        updated = self.personal_memory_service.update_profile(
            request,
            owner_id=owner_id,
            workspace_id=workspace_id,
            session_id=session_id,
            actor=actor,
            **fields,
        )
        self._invalidate_snapshot_cache()
        return updated

    def project_profile_override(self, workspace_id: str) -> ProjectProfileOverride | None:
        return self.personal_memory_service.get_project_override(workspace_id)

    def effective_profile(self, workspace_id: str | None = None) -> UserProfile | None:
        return self.personal_memory_service.effective_user_profile(workspace_id)

    def list_personal_memories(
        self,
        *,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        status: PersonalMemoryStatus | None = "active",
        include_inactive: bool = False,
        limit: int = 200,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        return self.personal_memory_service.list_items(
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status=status,
            include_inactive=include_inactive,
            limit=limit,
            owner_id=owner_id,
        )

    def search_personal_memories(
        self,
        query: str,
        *,
        kind: PersonalMemoryKind | None = None,
        kinds: Sequence[PersonalMemoryKind] | None = None,
        scope: str | None = None,
        allowed_scopes: Sequence[str] | None = None,
        allowed_project_scopes: Sequence[str] | None = None,
        workspace_id: str = "",
        limit: int = 12,
        owner_id: str | None = None,
    ) -> list[PersonalMemorySearchHit]:
        return self.personal_memory_service.search(
            query,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            workspace_id=workspace_id,
            limit=limit,
            owner_id=owner_id,
        )

    def resolve_memory_scope(self, workspace_id: str | None) -> str:
        """Return the effective ``memory_scope`` (``'personal'`` or ``'project'``) for ``workspace_id``."""
        ws_clean = str(workspace_id or "").strip()
        if not ws_clean:
            return "personal"
        try:
            structured = self._structured_for(ws_clean)
            ws_meta = structured.snapshot().workspace
            if isinstance(ws_meta, dict):
                defaults = self._coach_defaults_from_workspace(ws_meta)
                raw = str(
                    defaults.get("memory_scope")
                    or defaults.get("memoryScope")
                    or ws_meta.get("memory_scope")
                    or ws_meta.get("memoryScope")
                    or ""
                ).strip().lower()
                if raw:
                    return raw
        except Exception as exc:
            logger.debug("Falling back to personal memory_scope for %s: %s", ws_clean, exc)
        return "personal"

    def remember_personal_memory(
        self,
        *,
        kind: PersonalMemoryKind,
        content: str,
        title: str = "",
        scope: str = "global",
        evidence_summary: str = "",
        provenance: PersonalMemoryProvenance = "explicit_user",
        confidence: float = 1.0,
        source_workspace_id: str = "",
        source_session_id: str = "",
        supersede_id: str | None = None,
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> PersonalMemoryItem:
        saved = self.personal_memory_service.remember(
            kind=kind,
            content=content,
            title=title,
            scope=scope,
            evidence_summary=evidence_summary,
            provenance=provenance,
            confidence=confidence,
            source_workspace_id=source_workspace_id,
            source_session_id=source_session_id,
            supersede_id=supersede_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return saved

    def confirm_personal_memory(
        self,
        memory_id: str,
        *,
        confidence: float | None = None,
        evidence_summary: str | None = None,
        provenance: PersonalMemoryProvenance | None = None,
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "coach",
    ) -> PersonalMemoryItem:
        saved = self.personal_memory_service.confirm(
            memory_id,
            confidence=confidence,
            evidence_summary=evidence_summary,
            provenance=provenance,
            workspace_id=workspace_id,
            session_id=session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return saved

    def update_personal_memory(
        self,
        memory_id: str,
        *,
        kind: PersonalMemoryKind | None = None,
        scope: str | None = None,
        title: str | None = None,
        content: str | None = None,
        evidence_summary: str | None = None,
        confidence: float | None = None,
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        saved = self.personal_memory_service.update(
            memory_id,
            kind=kind,
            scope=scope,
            title=title,
            content=content,
            evidence_summary=evidence_summary,
            confidence=confidence,
            workspace_id=workspace_id,
            session_id=session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return saved

    def supersede_personal_memory(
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
        result = self.personal_memory_service.supersede(
            old_memory_id,
            content=content,
            kind=kind,
            title=title,
            scope=scope,
            evidence_summary=evidence_summary,
            provenance=provenance,
            confidence=confidence,
            source_workspace_id=source_workspace_id,
            source_session_id=source_session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return result

    def delete_personal_memory(
        self,
        memory_id: str,
        *,
        reason: str = "",
        workspace_id: str = "",
        session_id: str = "",
        owner_id: str | None = None,
        actor: str = "user",
    ) -> PersonalMemoryItem:
        deleted = self.personal_memory_service.delete(
            memory_id,
            reason=reason,
            workspace_id=workspace_id,
            session_id=session_id,
            owner_id=owner_id,
            actor=actor,
        )
        self._invalidate_snapshot_cache()
        return deleted
