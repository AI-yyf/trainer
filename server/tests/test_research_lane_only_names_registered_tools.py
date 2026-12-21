"""The research lane must only write registered tool names into the turn lists.

The registry exposes exactly the 8 orthogonal primitives, so the legacy research
names (``search_learning_materials``, ``assess_research_evidence``,
``search_resources``) and the ``save_formal_plan`` action name are not tools:
writing them into ``denied_tool_names`` / ``allowed_tool_names`` can never take
effect. Worse, the formal plan search lane could narrow a turn to
``["assess_research_evidence"]``, which would leave that turn with no callable
tool at all.

These tests drive the real handlers and the real registry; nothing here asserts
on source text.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from app.core.config import Settings
from app.llm.tool_handlers.search_and_research import (
    _handle_search_learning_materials,
    _transition_formal_research_to_synthesis,
)
from app.llm.tool_primitives import ORTHOGONAL_PRIMITIVE_NAMES
from app.llm.tools import ToolContext, ToolRegistry, build_default_tool_registry
from app.main import create_app

_REGISTERED = set(ORTHOGONAL_PRIMITIVE_NAMES)
_FORMAL_TOOLS = [
    "learning_inspect",
    "save_formal_plan",
    "manage_learning_task",
    "project_read",
    "library_read",
    "web_fetch",
]
_SEARCH_ARGS: dict[str, Any] = {
    "action": "learning_materials",
    "query": "Raft leader election term numbers",
    "required_facets": ["leader election", "term numbers"],
    "preferred_domains": ["raft.github.io"],
}


class _StubResearch:
    def search_web(self, query: str, **_kwargs: Any) -> dict[str, Any]:
        return {
            "query": query,
            "results": [
                {
                    "id": "src-1",
                    "title": "Raft Consensus Specification",
                    "url": "https://raft.github.io/raft.pdf",
                    "source": "raft.github.io",
                    "snippet": "Leader election uses randomized election timeouts and term numbers.",
                    "evidence_excerpt": (
                        "Leader election uses randomized election timeouts and term numbers."
                    ),
                    "fetched_at": "2026-11-25T00:00:00+00:00",
                    "trust_score": 0.95,
                }
            ],
        }


def _context(tmp_path: Path, extra: dict[str, Any]) -> ToolContext:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    runtime = app.state.runtime
    runtime.research_service = _StubResearch()
    return ToolContext(
        runtime=runtime,
        workspace_id="ws-research-names",
        session_id="sess-research-names",
        response_language="zh-CN",
        extra=extra,
    )


def _formal_extra(allowed: list[str] | None) -> dict[str, Any]:
    extra: dict[str, Any] = {
        "allow_coach_only_tools": True,
        "formal_plan_mutation": True,
        "denied_tool_names": [],
        "learner_message": "请帮我制定并保存一份 1 个阶段的 Raft 学习计划",
    }
    if allowed is not None:
        extra["allowed_tool_names"] = allowed
    return extra


def _exposed_names(registry: ToolRegistry, ctx: ToolContext) -> set[str]:
    schemas = registry.as_protocol_schemas(
        "openai_chat_completions",
        allow_coach_only=True,
        allowed_tool_names=ctx.extra.get("allowed_tool_names"),
        denied_tool_names=ctx.extra.get("denied_tool_names"),
        formal_plan_mutation=True,
    )
    return {str(schema["function"]["name"]) for schema in schemas}


@pytest.mark.parametrize(
    "allowed",
    [
        None,
        [],
        ["assess_research_evidence"],
        ["learning_action", "save_formal_plan"],
        list(ORTHOGONAL_PRIMITIVE_NAMES),
    ],
)
def test_synthesis_transition_keeps_only_registered_names(allowed: list[str] | None) -> None:
    extra: dict[str, Any] = {"denied_tool_names": ["project_read"]}
    if allowed is not None:
        extra["allowed_tool_names"] = allowed
    ctx = ToolContext(runtime=None, workspace_id="ws-research-names", extra=extra)

    _transition_formal_research_to_synthesis(ctx)

    assert ctx.extra["allowed_tool_names"] == ["save_formal_plan", "library_read"]
    assert ctx.extra["denied_tool_names"] == ["project_read", "web_fetch"]
    assert set(ctx.extra["allowed_tool_names"]) <= _REGISTERED
    assert set(ctx.extra["denied_tool_names"]) <= _REGISTERED


@pytest.mark.asyncio
@pytest.mark.parametrize("allowed", [list(_FORMAL_TOOLS), None])
async def test_formal_search_lane_narrows_to_web_fetch(
    tmp_path: Path, allowed: list[str] | None
) -> None:
    ctx = _context(tmp_path, _formal_extra(allowed))
    registry = build_default_tool_registry()

    search = await registry.invoke(ctx, "web_fetch", dict(_SEARCH_ARGS))
    assert search["ok"] is True, search
    assert ctx.extra["allowed_tool_names"] == ["web_fetch", "library_read"]
    assert "web_fetch" in _exposed_names(registry, ctx)


@pytest.mark.asyncio
async def test_formal_search_lane_never_locks_the_turn_to_an_unregistered_name(
    tmp_path: Path,
) -> None:
    ctx = _context(tmp_path, _formal_extra(["assess_research_evidence"]))
    registry = build_default_tool_registry()

    search = await _handle_search_learning_materials(ctx, dict(_SEARCH_ARGS))
    assert search["ok"] is True, search
    # Under the old lane this turn kept only the unregistered name, so the
    # registry gate refused web_fetch and the turn had no callable tool left.
    assert ctx.extra["allowed_tool_names"] == ["web_fetch", "library_read"]
    assert "web_fetch" in _exposed_names(registry, ctx)


@pytest.mark.asyncio
async def test_legacy_research_names_are_not_registered_tools(tmp_path: Path) -> None:
    ctx = _context(tmp_path, _formal_extra(list(_FORMAL_TOOLS)))
    registry = build_default_tool_registry()
    for name in (
        "search_learning_materials",
        "assess_research_evidence",
        "search_resources",
        "learning_action",
    ):
        assert registry.get(name) is None

    _transition_formal_research_to_synthesis(ctx)

    # The synthesis allowlist refuses first, so an unregistered name never
    # reaches the deny list or the unknown-tool diagnosis in this lane.
    result = await registry.invoke(ctx, "search_resources", {"query": "raft"})
    assert result["ok"] is False
    assert result["error"] == "tool_not_available"
