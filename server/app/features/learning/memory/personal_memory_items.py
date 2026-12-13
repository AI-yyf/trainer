"""Personal memory reads: item lookup, listing, teaching insights and search."""

from __future__ import annotations

from collections.abc import Sequence

from ....core.models import (
    PersonalMemoryItem,
    PersonalMemoryKind,
    PersonalMemorySearchHit,
    PersonalMemoryStatus,
)
from .personal_memory_profile import PersonalMemoryProfile


class PersonalMemoryItems(PersonalMemoryProfile):

    def get(
        self,
        memory_id: str,
        *,
        owner_id: str | None = None,
    ) -> PersonalMemoryItem | None:
        resolved_owner = self._resolve_owner(owner_id)
        return self.repository.get_personal_memory_item(memory_id, owner_id=resolved_owner)

    def list_items(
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
        resolved_owner = self._resolve_owner(owner_id)
        return self.repository.list_personal_memory_items(
            resolved_owner,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=allowed_project_scopes,
            status=status,
            include_inactive=include_inactive,
            limit=limit,
        )

    def _allowed_project_scopes_for_workspace(self, workspace_id: str) -> list[str]:
        cleaned_ws = workspace_id.strip()
        if not cleaned_ws:
            return []
        scopes: list[str] = [f"project:{cleaned_ws}"]
        resolve_ctx = getattr(self.repository, "resolve_context_id", None)
        if callable(resolve_ctx):
            resolved_ctx = resolve_ctx(cleaned_ws)
            if isinstance(resolved_ctx, str) and resolved_ctx.strip():
                candidate = f"project:{resolved_ctx.strip()}"
                if candidate not in scopes:
                    scopes.append(candidate)
        return scopes

    def list_teaching_insights(
        self,
        *,
        domain: str | None = None,
        workspace_id: str | None = None,
        limit: int = 50,
        owner_id: str | None = None,
    ) -> list[PersonalMemoryItem]:
        domain_scope = f"domain:{domain.strip()}" if domain and domain.strip() else None
        project_scopes = (
            self._allowed_project_scopes_for_workspace(workspace_id)
            if workspace_id and workspace_id.strip()
            else []
        )
        if not domain_scope and not project_scopes:
            return self.list_items(
                kind="teaching_insight",
                status="active",
                limit=limit,
                owner_id=owner_id,
            )[:limit]

        if domain_scope:
            allowed_scopes = ["global", domain_scope, *project_scopes]
            items = self.list_items(
                kind="teaching_insight",
                allowed_scopes=allowed_scopes,
                status="active",
                limit=limit,
                owner_id=owner_id,
            )
        else:
            items = self.list_items(
                kind="teaching_insight",
                allowed_project_scopes=project_scopes,
                status="active",
                limit=limit,
                owner_id=owner_id,
            )

        project_scope_set = set(project_scopes)
        filtered: list[PersonalMemoryItem] = []
        for item in items:
            if item.scope == "global":
                filtered.append(item)
            elif domain_scope and item.scope == domain_scope:
                filtered.append(item)
            elif project_scope_set and item.scope in project_scope_set:
                filtered.append(item)
            elif not domain_scope and not item.scope.startswith("project:"):
                filtered.append(item)
        return filtered[:limit]

    def search(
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
        resolved_owner = self._resolve_owner(owner_id)
        cleaned_ws = workspace_id.strip()
        effective_allowed_project_scopes = allowed_project_scopes
        if (
            scope is None
            and allowed_scopes is None
            and effective_allowed_project_scopes is None
            and cleaned_ws
        ):
            effective_allowed_project_scopes = self._allowed_project_scopes_for_workspace(cleaned_ws)

        hits = self.repository.search_personal_memory_items(
            query,
            owner_id=resolved_owner,
            kind=kind,
            kinds=kinds,
            scope=scope,
            allowed_scopes=allowed_scopes,
            allowed_project_scopes=effective_allowed_project_scopes,
            workspace_id=cleaned_ws,
            limit=limit,
        )
        if effective_allowed_project_scopes is not None and scope is None and allowed_scopes is None:
            allowed_set = set(effective_allowed_project_scopes)
            hits = [
                hit
                for hit in hits
                if not hit.item.scope.startswith("project:")
                or hit.item.scope in allowed_set
            ]
        return hits[:limit]
