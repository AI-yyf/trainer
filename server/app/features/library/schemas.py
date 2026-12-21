"""Pydantic v2 contract schemas for `/v1/library/*`."""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from app.core.models import ResourceRecord


class LibraryResourceItem(BaseModel):
    resource_id: str
    workspace_id: str
    name: str
    kind: str = "markdown"
    index_status: str = "pending"
    source: str = ""


class LibraryResourcesResponse(BaseModel):
    workspace_id: str
    resources: list[LibraryResourceItem] = Field(default_factory=list)


class LibrarySearchHit(BaseModel):
    """One hit, projected 1:1 from what the search index and serializer produce.

    Fields the serializer coerces (``str``/``float``/``bool``) are typed precisely; the
    three it passes through untouched (``location``, ``rank_reasons``,
    ``matched_fields``, ``updated_at``) stay permissive so the converged route can never
    reject a hit the legacy route would have returned.
    """

    id: str
    resource_id: str
    trust_score: float = 0.0
    location: dict[str, Any] = Field(default_factory=dict)
    can_inject_training_card: bool = False
    rank_score: float = 0.0
    rank_reasons: list[Any] = Field(default_factory=list)
    matched_fields: list[Any] = Field(default_factory=list)
    updated_at: Any = None
    title: str = ""
    source: str = ""
    source_type: str = ""
    summary: str = ""
    trust_state: str = ""
    freshness: str = ""
    file_type: str = ""
    project_scope: str = ""
    workspace_id: str = ""
    project_id: str = ""
    kind: str = ""
    index_state: str = ""
    citation_id: str = ""
    preview_tier: str = ""
    preview_kind: str = ""
    match_summary: str = ""
    version_id: str | None = None
    content_hash: str | None = None
    collection_path: str | None = None
    collection_root: str | None = None


class LibrarySearchResponse(BaseModel):
    workspace_id: str
    query: str
    total: int = 0
    ranking_strategy: str = "lexical_first"
    filters: dict[str, str] = Field(default_factory=dict)
    hits: list[LibrarySearchHit] = Field(default_factory=list)


class LibraryGroupCreateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    session_id: str | None = None
    workspace_id: str | None = None
    name: str | None = None
    path: str | None = None
    parent_path: str | None = None


class LibraryGroupRenameRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    session_id: str | None = None
    workspace_id: str | None = None
    path: str | None = None
    from_path: str | None = None
    to_path: str | None = None
    new_name: str | None = None


class LibraryGroupTrashRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    session_id: str | None = None
    workspace_id: str | None = None
    path: str | None = None


class LibrarySessionScopeRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    session_id: str | None = None
    workspace_id: str | None = None


class LibraryExportRenderRequest(BaseModel):
    model_config = ConfigDict(extra="allow")

    markdown: str = ""
    title: str | None = None
    format: str = "markdown"


class LibraryGroupSummary(BaseModel):
    path: str
    name: str
    workspace_path: str
    resource_count: int = 0


class LibraryGroupCreateResponse(BaseModel):
    workspace_id: str
    created: bool
    managed_root: str
    group: LibraryGroupSummary


class LibraryGroupRenameResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    workspace_id: str
    renamed: bool
    from_path: str = Field(alias="from")
    to_path: str = Field(alias="to")
    moved_resource_count: int = 0


class LibraryGroupTrashResponse(BaseModel):
    workspace_id: str
    trashed: bool
    group: str
    trash_path: str
    moved_resource_count: int = 0
    recoverable: bool = True


class LibraryResourceDeleteResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    removed: bool
    detail: str = ""
    search_index_removed: bool = False
    semantic_removed: bool = False
    recoverable: bool = False
    deleted_at: str = ""


class LibraryResourceRestoreResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    restored: bool
    resource: ResourceRecord
    sandbox_state: Any = None
    reindex_required: bool = False


class LibraryOrganizationCancelResponse(BaseModel):
    ok: bool
    cleared: bool
    cancelled: bool
    already_committed: bool
    cancel_latched: bool
    workspace_id: str
    error: str | None = None


class LibraryMarkdownMigrationResponse(BaseModel):
    model_config = ConfigDict(extra="allow")

    status: str
    workspace_id: str = ""
    converted: int = 0
    failures: list[dict[str, Any]] = Field(default_factory=list)
    manifest_path: str | None = None


class LibraryCanonicalizeResponse(BaseModel):
    ok: bool
    items: list[dict[str, Any]] = Field(default_factory=list)
