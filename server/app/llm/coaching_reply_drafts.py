"""Small execution-state helpers retained from the agent loop refactor."""

from __future__ import annotations

from typing import Any

from .provider.text import _visible_model_text


def _agent_result_visible_text(result: Any) -> str:
    return _visible_model_text(getattr(result, "final_content", "") or "")


def _agentic_has_grounded_resource_evidence(tool_events: list[dict[str, Any]]) -> bool:
    grounded_tool_names = {
        "library_read",
        "project_read",
        "web_fetch",
        "search_learning_materials",
        "search_resources",
        "read_workspace_file",
    }
    for event in tool_events:
        if not isinstance(event, dict):
            continue
        name = str(event.get("name") or "").strip()
        if name not in grounded_tool_names:
            continue
        if str(event.get("type") or "").strip() == "tool_result":
            if event.get("ok") is False:
                continue
            result = event.get("result")
            if isinstance(result, dict) and result.get("ok") is False:
                continue
        return True
    return False


def _agent_loop_max_steps(
    coach_context: dict[str, Any] | None,
    requested: int | None = None,
) -> int:
    """Resolve the last-resort safety ceiling for one agent turn."""
    _ = coach_context
    if requested is not None:
        return max(1, int(requested))
    from .agent_loop import SAFETY_MAX_STEPS

    return SAFETY_MAX_STEPS
