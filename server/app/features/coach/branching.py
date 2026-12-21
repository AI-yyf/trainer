"""Layer-pure session history resolution and zero-copy branch forking helpers."""

from __future__ import annotations

from typing import Any
from uuid import uuid4


def resolve_session_history_state(
    runtime: Any,
    *,
    session_id: str | None,
    workspace_id: str,
) -> tuple[str, Any] | tuple[None, None]:
    if session_id:
        state = runtime.get_session(session_id)
        if state is not None and state.workspace_id == workspace_id:
            return str(state.session_id), state
        restored_payload = runtime.repository.load_session(session_id)
        if restored_payload:
            restored = runtime._restore_session(restored_payload)
            if restored is not None and restored.workspace_id == workspace_id:
                runtime.sessions[restored.session_id] = restored
                return str(restored.session_id), restored

    latest = runtime.latest_session()
    if latest is not None and latest.workspace_id == workspace_id:
        return str(latest.session_id), latest

    restored_payload = runtime.repository.load_latest_session_for_workspace(workspace_id)
    if restored_payload:
        restored = runtime._restore_session(restored_payload)
        if restored is not None:
            runtime.sessions[restored.session_id] = restored
            return str(restored.session_id), restored
    return None, None


def fork_session(
    runtime: Any,
    *,
    session_id: str,
    workspace_id: str,
    anchor_message_id: str | None,
) -> Any | None:
    """Branch a conversation into a new session sharing ancestor nodes zero-copy."""
    resolved_session_id, state = resolve_session_history_state(
        runtime,
        session_id=session_id,
        workspace_id=workspace_id,
    )
    if state is None or resolved_session_id != session_id:
        return None
    snapshot = state.snapshot.model_copy(deep=True)
    branched_earlier = False
    if anchor_message_id == "__root__":
        branched_earlier = bool(snapshot.messages)
        snapshot.messages = []
    elif anchor_message_id:
        anchor_index = next(
            (
                index
                for index, message in enumerate(snapshot.messages)
                if message.id == anchor_message_id
            ),
            None,
        )
        if anchor_index is None:
            return None
        branched_earlier = anchor_index + 1 < len(snapshot.messages)
        snapshot.messages = snapshot.messages[: anchor_index + 1]
    if branched_earlier:
        snapshot.teaching_decision = None
        snapshot.tone_decision = None
        snapshot.affect_state = None
        snapshot.exercise_prompt = None
    snapshot.parent_session_id = resolved_session_id
    snapshot.branch_anchor_message_id = (
        snapshot.messages[-1].id if snapshot.messages else None
    )
    snapshot.session_history_restored = True
    branch_id = f"session-{uuid4().hex[:10]}"
    branch = type(state)(
        session_id=branch_id,
        workspace_id=state.workspace_id,
        workspace_name=state.workspace_name,
        snapshot=snapshot,
    )
    runtime.sessions[branch_id] = branch
    repo = getattr(runtime, "repository", None)
    list_nodes = getattr(repo, "list_session_tree_nodes", None)
    if callable(list_nodes) and state.snapshot.messages and not list_nodes(session_id):
        runtime.save_session_state(session_id)
    fork_fn = getattr(repo, "fork_session_branch", None)
    if anchor_message_id != "__root__" and callable(fork_fn):
        find_node = getattr(repo, "find_message_node_id", None)
        leaf_id = (
            find_node(resolved_session_id, snapshot.branch_anchor_message_id)
            if (callable(find_node) and snapshot.branch_anchor_message_id)
            else None
        )
        fork_fn(
            source_session_id=resolved_session_id,
            target_session_id=branch_id,
            workspace_id=state.workspace_id,
            leaf_node_id=leaf_id,
        )
    runtime.save_session_state(branch_id)
    return branch
