"""Converged `/v1/library/*` FastAPI routes."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter
from fastapi.responses import FileResponse, Response

from app.core.models import (
    LibraryGroupsResponse,
    ResourceCanonicalizeRequest,
    ResourceDeleteRequest,
    ResourceOrganizeRequest,
    ResourceRecord,
    ResourceRestoreRequest,
    ResourceSearchRequest,
    ResourceTrashResponse,
)

from .export_service import export_library_resource, render_library_export
from .schemas import (
    LibraryExportRenderRequest,
    LibraryGroupCreateRequest,
    LibraryGroupRenameRequest,
    LibraryGroupTrashRequest,
    LibraryResourceItem,
    LibraryResourcesResponse,
    LibrarySearchResponse,
    LibrarySessionScopeRequest,
)
from .service import (
    create_library_group,
    list_library_groups,
    list_library_trash,
    rename_library_group,
    search_library_resources,
    trash_library_group,
)
from .write_service import (
    analyze_library_canonical,
    cancel_library_organization,
    delete_library_resource,
    materialize_library_canonical,
    migrate_library_markdown_only,
    organize_library_resource,
    restore_library_resource,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def build_library_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/library", tags=["library"])

    @router.get("/resources", response_model=LibraryResourcesResponse)
    def list_library_resources(workspace_id: str) -> LibraryResourcesResponse:
        canonical_ws = runtime.repository.resolve_context_id(workspace_id) or workspace_id
        rows = runtime.repository.list_resources(canonical_ws)
        items = [
            LibraryResourceItem(
                resource_id=row.id,
                workspace_id=canonical_ws,
                name=row.name,
                kind=row.kind,
                index_status=row.index_status,
                source=row.source,
            )
            for row in rows
        ]
        return LibraryResourcesResponse(workspace_id=canonical_ws, resources=items)

    @router.post("/search", response_model=LibrarySearchResponse)
    def search_library(payload: ResourceSearchRequest) -> LibrarySearchResponse:
        # Same service the browser lane dispatches to, so the converged route cannot answer
        # with fewer filters, no material recommendation, or a reduced hit shape.
        return LibrarySearchResponse.model_validate(search_library_resources(runtime, payload))

    @router.get("/trash", response_model=ResourceTrashResponse)
    def library_trash(
        session_id: str | None = None,
        workspace_id: str | None = None,
    ) -> ResourceTrashResponse:
        return list_library_trash(runtime, session_id=session_id, workspace_id=workspace_id)

    @router.get("/groups", response_model=LibraryGroupsResponse)
    def library_groups(
        session_id: str | None = None,
        workspace_id: str | None = None,
    ) -> LibraryGroupsResponse:
        return list_library_groups(runtime, session_id=session_id, workspace_id=workspace_id)

    @router.post("/groups")
    def library_create_group(payload: LibraryGroupCreateRequest) -> dict[str, object]:
        return create_library_group(runtime, payload.model_dump(exclude_none=True))

    @router.post("/groups/rename")
    def library_rename_group(payload: LibraryGroupRenameRequest) -> dict[str, object]:
        return rename_library_group(runtime, payload.model_dump(exclude_none=True))

    @router.delete("/groups")
    def library_trash_group(payload: LibraryGroupTrashRequest) -> dict[str, object]:
        return trash_library_group(runtime, payload.model_dump(exclude_none=True))

    @router.post("/resources/delete")
    def library_delete_resource(payload: ResourceDeleteRequest) -> dict[str, object]:
        return delete_library_resource(runtime, payload)

    @router.post("/resources/restore")
    def library_restore_resource(payload: ResourceRestoreRequest) -> dict[str, object]:
        return restore_library_resource(runtime, payload)

    @router.post("/resources/organize", response_model=ResourceRecord)
    def library_organize_resource(payload: ResourceOrganizeRequest) -> ResourceRecord:
        return organize_library_resource(runtime, payload)

    @router.get("/resources/export")
    def library_export_resource(
        resource_id: str,
        session_id: str | None = None,
        workspace_id: str | None = None,
        format: str = "markdown",
    ) -> FileResponse:
        export = export_library_resource(
            runtime,
            resource_id=resource_id,
            session_id=session_id,
            workspace_id=workspace_id,
            export_format=format,
        )
        return FileResponse(
            export["path"],
            media_type=str(export["media_type"]),
            filename=str(export["filename"]),
        )

    @router.post("/export/render")
    def library_export_render(payload: LibraryExportRenderRequest) -> Response:
        content_bytes, media_type, disposition = render_library_export(
            payload.model_dump(exclude_none=True)
        )
        return Response(
            content=content_bytes,
            media_type=media_type,
            headers={"Content-Disposition": disposition},
        )

    @router.post("/organization/cancel")
    def library_organization_cancel(payload: LibrarySessionScopeRequest) -> dict[str, object]:
        return cancel_library_organization(runtime, payload.model_dump(exclude_none=True))

    @router.post("/migration/markdown-only")
    def library_markdown_only_migration(payload: LibrarySessionScopeRequest) -> dict[str, object]:
        return migrate_library_markdown_only(runtime, payload.model_dump(exclude_none=True))

    @router.post("/canonicalize/analyze")
    def library_canonicalize_analyze(payload: ResourceCanonicalizeRequest) -> dict[str, object]:
        return analyze_library_canonical(runtime, payload)

    @router.post("/canonicalize/materialize")
    def library_canonicalize_materialize(payload: ResourceCanonicalizeRequest) -> dict[str, object]:
        return materialize_library_canonical(runtime, payload)

    return router
