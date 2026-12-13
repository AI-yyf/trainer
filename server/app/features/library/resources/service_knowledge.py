"""Knowledge-facing delegations: dedupe, fragments, references and prompt context."""
from __future__ import annotations

from typing import Any

from ....core.models import ResourceRecord as ApiResourceRecord
from . import governance
from .service_contract import ResourceServiceState


class ResourceKnowledgeMixin(ResourceServiceState):
    """Dedupe, fragment, reference and context delegations."""

    def dedupe_resources(self, resources: list[ApiResourceRecord]) -> list[ApiResourceRecord]:
        return governance.dedupe_resources(resources)

    def top_knowledge_fragments(
        self, workspace_id: str, *, max_fragments: int = 8
    ) -> list[dict[str, Any]]:
        return governance.top_knowledge_fragments(
            self.repository.list_resources(workspace_id), max_fragments=max_fragments
        )

    def curated_background_references(
        self, workspace_id: str, *, max_fragments: int = 6, focus_area: str | None = None
    ) -> list[dict[str, Any]]:
        return governance.curated_background_references(
            self.repository.list_resources(workspace_id), max_fragments=max_fragments, focus_area=focus_area
        )

    def merge_external_references(
        self,
        *,
        requested_fragments: list[dict[str, object]] | None = None,
        curated_fragments: list[dict[str, object]] | None = None,
        research_findings: list[dict[str, object]] | None = None,
        focus_area: str | None = None,
        limit: int = 6,
    ) -> list[dict[str, Any]]:
        return governance.merge_external_references(
            requested_fragments=requested_fragments,
            curated_fragments=curated_fragments,
            research_findings=research_findings,
            focus_area=focus_area,
            limit=limit,
        )

    def is_curatable_resource(self, resource: ApiResourceRecord) -> bool:
        return governance.resource_is_curatable(resource)

    def is_commercial_reuse_eligible(self, resource: ApiResourceRecord) -> bool:
        return governance.is_commercial_reuse_eligible(resource.source_governance)

    def build_requested_resource_context(
        self,
        workspace_id: str,
        resource_ids: list[str],
        *,
        max_items: int = 4,
        summary_chars: int = 220,
        fragments_per_source: int = 2,
    ) -> dict[str, object]:
        return governance.build_requested_resource_context(
            self.repository.list_resources(workspace_id),
            resource_ids,
            max_items=max_items,
            summary_chars=summary_chars,
            fragments_per_source=fragments_per_source,
        )

    def build_workspace_understanding_context(
        self,
        workspace_id: str,
        resource_ids: list[str],
        *,
        max_items: int = 100,
    ) -> dict[str, object]:
        return governance.build_workspace_understanding_context(
            self.repository.list_resources(workspace_id),
            resource_ids,
            max_items=max_items,
        )
