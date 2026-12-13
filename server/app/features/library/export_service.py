"""Library export behind ``/v1/library/*``: owned-resource downloads and Markdown/PDF rendering.

``GET /v1/library/resources/export`` downloads one resource's owned export; the
render route turns arbitrary Markdown (a coach reply, a whole session) into
Markdown or PDF bytes. Both are pure functions of the request plus the resolved
workspace, so the converged routes and the browser lane share one implementation.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from fastapi import HTTPException

from app.features.library.resources.pdf_export import (
    ExportRenderError,
    parse_export_render_payload,
    render_export_bytes,
)
from app.features.workspace.runtime_helpers import current_workspace_id

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

_EXPORT_FORMATS = frozenset({"markdown", "md", "pdf"})


def export_library_resource(
    runtime: TrainerRuntime,
    *,
    resource_id: str,
    session_id: str | None = None,
    workspace_id: str | None = None,
    export_format: str = "markdown",
) -> dict[str, Any]:
    """Resolve the owned Markdown/PDF export for one resource."""

    resolved_workspace_id = current_workspace_id(
        runtime,
        session_id=session_id,
        workspace_id=workspace_id,
    )
    normalized_format = str(export_format or "markdown").strip().lower()
    if normalized_format not in _EXPORT_FORMATS:
        raise HTTPException(
            status_code=422,
            detail=f"Unsupported export format: {export_format}",
        )
    try:
        return runtime.resource_service.export_resource(
            resolved_workspace_id,
            str(resource_id or "").strip(),
            export_format=normalized_format,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="Resource not found.") from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": "no_local_snapshot", "message": str(exc)},
        ) from exc


def render_library_export(payload: dict[str, Any]) -> tuple[bytes, str, str]:
    """Render arbitrary Markdown to Markdown or PDF bytes.

    Returns ``(content_bytes, media_type, content_disposition)``.
    """

    try:
        parsed = parse_export_render_payload(payload if isinstance(payload, dict) else {})
        content_bytes, media_type = render_export_bytes(parsed)
    except ExportRenderError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "message": exc.message},
        ) from exc
    return content_bytes, media_type, parsed.disposition
