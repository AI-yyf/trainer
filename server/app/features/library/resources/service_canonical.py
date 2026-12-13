"""Canonical analysis, materialization and the markdown-only migration entry points."""
from __future__ import annotations

from typing import Any

from ....core.models import ResourceIndexRequest
from .canonical_store import (
    analyze_canonical_resources,
    materialize_canonical_resources,
    run_markdown_only_migration,
)
from .service_contract import ResourceServiceState


class ResourceCanonicalMixin(ResourceServiceState):
    """Canonical analysis, materialization and migration."""

    def analyze_canonical(self, workspace_id: str, resource_ids: list[str]) -> list[dict[str, Any]]:
        return analyze_canonical_resources(
            repository=self.repository,
            prepared_cache=self._prepared_canonical,
            workspace_id=workspace_id,
            resource_ids=resource_ids,
        )

    def materialize_canonical(self, workspace_id: str, resource_ids: list[str]) -> list[dict[str, Any]]:
        return materialize_canonical_resources(
            repository=self.repository,
            prepared_cache=self._prepared_canonical,
            writable_root=self._canonical_writable_root(workspace_id),
            workspace_id=workspace_id,
            resource_ids=resource_ids,
            record_version_fn=self._record_resource_version,
        )

    def markdown_only_migration(
        self, workspace_id: str, *, dry_run: bool = True, confirm: bool = False
    ) -> dict[str, Any]:
        return run_markdown_only_migration(
            repository=self.repository,
            data_root=self.data_root,
            writable_root=self._canonical_writable_root(workspace_id),
            workspace_id=workspace_id,
            dry_run=dry_run,
            confirm=confirm,
            index_fn=lambda rid: self.index(
                workspace_id, ResourceIndexRequest(resource_id=rid, enable_network=False)
            ),
        )
