"""Conversation branch (``POST /session/fork``) and lazy blob fetch (``GET /session/blobs/{blob_id}``)."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, HTTPException

from ...core.workspace_state_projector import resolve_and_apply_workspace_projection
from ..domains.session_snapshot import current_snapshot
from ..domains.workspace import current_workspace_id, fork_session
from ..runtime import TrainerRuntime

if TYPE_CHECKING:
    from .core import CoreRouteDeps


def register_session_branch_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> None:
    """Register ``POST /session/fork`` and ``GET /session/blobs/{blob_id}``."""

    @router.post("/session/fork", response_model=None)
    async def session_fork(payload: dict) -> dict[str, object]:
        requested_session_id = str(
            payload.get("session_id") or payload.get("sessionId") or ""
        ).strip()
        if not requested_session_id:
            raise HTTPException(status_code=422, detail="session_id is required to branch a conversation.")
        resolved_workspace_id = current_workspace_id(
            runtime,
            session_id=requested_session_id,
            workspace_id=str(payload.get("workspace_id") or payload.get("workspaceId") or "").strip() or None,
        )
        resolved_workspace_id = (
            runtime.repository.resolve_context_id(resolved_workspace_id) or resolved_workspace_id
        )
        if runtime.is_turn_in_flight(requested_session_id):
            raise HTTPException(
                status_code=409,
                detail="Wait for the reply to finish before branching the conversation.",
            )
        anchor_message_id = str(
            payload.get("anchor_message_id") or payload.get("anchorMessageId") or ""
        ).strip() or None
        state = fork_session(
            runtime,
            session_id=requested_session_id,
            workspace_id=resolved_workspace_id,
            anchor_message_id=anchor_message_id,
        )
        if state is None:
            raise HTTPException(
                status_code=404,
                detail="The conversation or the message to branch from was not found.",
            )
        fork_fn = getattr(runtime.repository, "fork_session_branch", None)
        if callable(fork_fn):
            fork_fn(
                source_session_id=requested_session_id,
                target_session_id=state.session_id,
                workspace_id=resolved_workspace_id,
            )
        snapshot_dict = current_snapshot(
            core.domain,
            session_id=state.session_id,
            workspace_id=resolved_workspace_id,
        ).model_dump(mode="json")
        projection_dict = resolve_and_apply_workspace_projection(
            runtime.event_ledger,
            resolved_workspace_id,
            snapshot_dict,
        )
        return {
            "session_id": state.session_id,
            "workspace_id": resolved_workspace_id,
            "snapshot": snapshot_dict,
            **({"workspace_projection": projection_dict} if projection_dict is not None else {}),
        }

    @router.get("/session/blobs/{blob_id}", response_model=None)
    async def session_blob(blob_id: str, workspace_id: str | None = None) -> dict[str, object]:
        """Lazily fetch and transparently decompress one workspace-owned turn blob."""
        raw_ws = str(workspace_id or "").strip()
        if not raw_ws:
            raise HTTPException(status_code=404, detail="Blob not found.")
        canonical_ws = runtime.repository.resolve_context_id(raw_ws) or raw_ws
        loader = getattr(runtime.repository, "load_turn_blob", None)
        raw_content = loader(blob_id, workspace_id=canonical_ws) if callable(loader) else None
        if not isinstance(raw_content, str):
            raise HTTPException(status_code=404, detail="Blob not found.")
        return {
            "blob_id": blob_id.strip().lower(),
            "content": raw_content,
            "byte_size": len(raw_content.encode("utf-8")),
        }
