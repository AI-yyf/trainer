"""Write-side library operations behind ``/v1/library/*``.

Each function resolves the workspace, runs exactly one ``runtime.resource_service``
operation, and applies the same side effects the retired legacy routes applied
(session refresh, browser notification, evidence bookkeeping). The converged
routes own these contracts; the browser lane dispatches to them in-process, so
there is one implementation per operation rather than a legacy handler plus a
lossy copy.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException

from app.core.models import (
    ResourceCanonicalizeRequest,
    ResourceDeleteRequest,
    ResourceOrganizeRequest,
    ResourceRecord,
    ResourceRestoreRequest,
)
from app.features.browser_bridge import BrowserBridgeService
from app.features.workspace.runtime_helpers import (
    current_workspace_id,
    refresh_workspace_sessions,
)
from app.llm.tools import cancel_resource_organization_pending

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

logger = logging.getLogger(__name__)

_SAFE_RESOURCE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")


def require_safe_resource_id(raw: str) -> str:
    """Reject anything that is not an opaque, path-free resource identifier."""

    resource_id = str(raw or "").strip()
    if not _SAFE_RESOURCE_ID.fullmatch(resource_id):
        raise HTTPException(
            status_code=422,
            detail="resource_id must be a non-empty safe identifier.",
        )
    return resource_id


def notify_browser_library_changed(
    runtime: TrainerRuntime,
    workspace_id: str,
    resource_id: str = "",
) -> None:
    """Tell a paired Side Panel that this workspace's library changed."""

    service = getattr(runtime, "browser_bridge", None)
    if isinstance(service, BrowserBridgeService):
        service.notify_library_changed(workspace_id, resource_id=resource_id)


def payload_workspace_id(runtime: TrainerRuntime, body: Mapping[str, Any]) -> str:
    return current_workspace_id(
        runtime,
        session_id=str(body.get("session_id") or body.get("sessionId") or "").strip() or None,
        workspace_id=str(body.get("workspace_id") or body.get("workspaceId") or "").strip() or None,
    )


def delete_library_resource(
    runtime: TrainerRuntime,
    request: ResourceDeleteRequest,
) -> dict[str, object]:
    """Soft-delete one resource and its sandbox artifacts (recoverable via Trash)."""

    workspace_id = current_workspace_id(
        runtime, session_id=request.session_id, workspace_id=request.workspace_id
    )
    resource_id = require_safe_resource_id(request.resource_id)
    try:
        deletion = runtime.resource_service.delete(
            workspace_id,
            resource_id,
            sandbox_service=runtime.sandbox_service,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Resource not found.") from exc
    except PermissionError as exc:
        raise HTTPException(
            status_code=409,
            detail="Resource cannot be deleted while its workspace artifact is active.",
        ) from exc

    if not deletion.get("removed"):
        raise HTTPException(status_code=409, detail="Resource deletion did not complete.")

    attempt_store = getattr(runtime, "attempt_store", None)
    version_store = getattr(runtime, "resource_version_store", None)
    if attempt_store is not None and version_store is not None:
        content_hash = version_store.current_content_hash(workspace_id, resource_id)
        if content_hash:
            attempt_store.mark_evidence_source_deleted(
                workspace_id=workspace_id,
                content_hash=content_hash,
                resource_id=resource_id,
            )

    refresh_workspace_sessions(runtime, workspace_id)
    notify_browser_library_changed(runtime, workspace_id, resource_id)
    return deletion


def restore_library_resource(
    runtime: TrainerRuntime,
    request: ResourceRestoreRequest,
) -> dict[str, object]:
    """Bring one soft-deleted resource back from Trash."""

    workspace_id = current_workspace_id(
        runtime, session_id=request.session_id, workspace_id=request.workspace_id
    )
    resource_id = require_safe_resource_id(request.resource_id)
    try:
        restoration = runtime.resource_service.restore_resource(
            workspace_id,
            resource_id,
            sandbox_service=runtime.sandbox_service,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Deleted resource not found.") from exc
    except (PermissionError, ValueError) as exc:
        raise HTTPException(
            status_code=409,
            detail="Resource could not be restored from Trash.",
        ) from exc

    if not restoration.get("restored"):
        raise HTTPException(status_code=409, detail="Resource restoration did not complete.")

    try:
        refresh_workspace_sessions(runtime, workspace_id)
    except Exception:
        logger.warning(
            "Resource restored but session refresh failed for workspace %s.",
            workspace_id,
            exc_info=True,
        )
    notify_browser_library_changed(runtime, workspace_id, resource_id)
    return restoration


def organize_library_resource(
    runtime: TrainerRuntime,
    request: ResourceOrganizeRequest,
) -> ResourceRecord:
    """Learner-driven organization: rename, retag, regroup."""

    workspace_id = current_workspace_id(
        runtime, session_id=request.session_id, workspace_id=request.workspace_id
    )
    try:
        organized = runtime.resource_service.organize_resource(workspace_id, request)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Resource not found.") from exc
    except PermissionError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": "resource_move_blocked", "message": str(exc)},
        ) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    refresh_workspace_sessions(runtime, workspace_id)
    notify_browser_library_changed(runtime, workspace_id, organized.id)
    return organized


def cancel_library_organization(
    runtime: TrainerRuntime,
    body: Mapping[str, Any],
) -> dict[str, object]:
    """Clear server-side organize-pending state for this workspace (host cancel)."""

    workspace_id = payload_workspace_id(runtime, body)
    result = cancel_resource_organization_pending(runtime, workspace_id)
    return {**result, "workspace_id": workspace_id}


def migrate_library_markdown_only(
    runtime: TrainerRuntime,
    body: Mapping[str, Any],
) -> dict[str, object]:
    """Preview or run the Markdown-only library migration.

    The default is a dry-run. The destructive pass requires an explicit
    ``confirm: true`` and writes a manifest before removing any original.
    """

    workspace_id = current_workspace_id(
        runtime,
        session_id=str(body.get("session_id") or ""),
        workspace_id=str(body.get("workspace_id") or ""),
    )
    return runtime.resource_service.markdown_only_migration(
        workspace_id,
        dry_run=body.get("dry_run", True) is not False,
        confirm=body.get("confirm") is True,
    )


def analyze_library_canonical(
    runtime: TrainerRuntime,
    request: ResourceCanonicalizeRequest,
) -> dict[str, object]:
    """Stage: recognise source types and parse document structure."""

    workspace_id = current_workspace_id(
        runtime, session_id=request.session_id, workspace_id=request.workspace_id
    )
    items = runtime.resource_service.analyze_canonical(workspace_id, request.resource_ids)
    return {"ok": all(item.get("ok") for item in items) if items else True, "items": items}


def materialize_library_canonical(
    runtime: TrainerRuntime,
    request: ResourceCanonicalizeRequest,
) -> dict[str, object]:
    """Stage: write canonical Markdown, originals and extracted assets."""

    workspace_id = current_workspace_id(
        runtime, session_id=request.session_id, workspace_id=request.workspace_id
    )
    items = runtime.resource_service.materialize_canonical(workspace_id, request.resource_ids)
    return {"ok": all(item.get("ok") for item in items) if items else True, "items": items}
