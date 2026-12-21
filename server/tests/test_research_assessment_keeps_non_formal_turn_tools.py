"""An ordinary research turn must keep its own tool surface after an assessment.

``web_fetch(action='assess_evidence')`` used to finish *every* turn the way a
formal plan turn is finished: it dropped the turn's ``allowed_tool_names``
allowlist and then locked the turn to ``learning_action`` while telling the
model to call ``save_formal_plan`` — a write the registry refuses outside an
explicit formal plan turn. Only a formal plan turn narrowed the tool surface
during search, so only that lane may restore it and hand over to synthesis.

These tests drive the real registry and the real turn-context builder; nothing
here asserts on source text.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from app.core.config import Settings
from app.llm.agent_tool_context import _build_agent_tool_context_extra
from app.llm.tool_primitives import ORTHOGONAL_PRIMITIVE_NAMES
from app.llm.tools import ToolContext, build_default_tool_registry
from app.main import create_app

_DIMENSIONS = ("coverage", "source_quality", "recency", "contradictions", "applicability")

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


def _non_formal_extra() -> dict[str, Any]:
    extra = _build_agent_tool_context_extra(
        coach_context=None,
        attachment_delivery={},
        answer_mode="guided",
        current_file=None,
        learner_message="Raft 领导者选举和任期号到底怎么配合？帮我查一下可靠资料。",
    )
    assert extra.get("formal_plan_mutation") is not True
    assert extra["allowed_tool_names"] == list(ORTHOGONAL_PRIMITIVE_NAMES)
    return extra


def _formal_extra() -> dict[str, Any]:
    return {
        "allow_coach_only_tools": True,
        "formal_plan_mutation": True,
        "allowed_tool_names": [
            "learning_inspect",
            "save_formal_plan",
            "manage_learning_task",
            "project_read",
            "library_read",
            "web_fetch",
        ],
        "denied_tool_names": [],
        "learner_message": "请帮我制定并保存一份 1 个阶段的 Raft 学习计划",
    }


def _setup(tmp_path: Path, extra: dict[str, Any]) -> tuple[ToolContext, Any]:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    runtime = app.state.runtime
    runtime.research_service = _StubResearch()
    ctx = ToolContext(
        runtime=runtime,
        workspace_id="ws-research-turn",
        session_id="sess-research-turn",
        response_language="zh-CN",
        extra=extra,
    )
    return ctx, build_default_tool_registry()


def _quality_checks(*, coverage_status: str) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    for dimension in _DIMENSIONS:
        status = coverage_status if dimension == "coverage" else "satisfied"
        checks.append(
            {
                "dimension": dimension,
                "status": status,
                "source_ids": ["src-1"] if status == "satisfied" else [],
                "rationale": f"Verified {dimension} directly against the primary Raft specification.",
            }
        )
    return checks


def _assess_payload(verdict: str, *, term_numbers_missing: bool) -> dict[str, Any]:
    term_numbers: dict[str, Any] = (
        {
            "facet": "term numbers",
            "status": "missing",
            "source_ids": [],
            "evidence_quotes": [],
            "rationale": "The fetched excerpt does not define how term numbers advance.",
        }
        if term_numbers_missing
        else {
            "facet": "term numbers",
            "status": "covered",
            "source_ids": ["src-1"],
            "evidence_quotes": [
                {"source_id": "src-1", "quote": "randomized election timeouts and term numbers"}
            ],
            "rationale": "Primary paper links term numbers to election rounds.",
        }
    )
    return {
        "action": "assess_evidence",
        "verdict": verdict,
        "evidence_standard": {
            "risk_level": "normal",
            "minimum_independent_sources": 1,
            "requires_authoritative_source": True,
            "claim_types": ["factual"],
            "freshness_requirement": "stable",
            "applicability_scope": "Core Raft consensus protocol mechanics.",
            "stopping_rule": "Stop once leader election and term numbers are directly quoted.",
            "unresolved_uncertainties": [],
            "quality_checks": _quality_checks(
                coverage_status="unresolved" if term_numbers_missing else "satisfied"
            ),
        },
        "facet_assessments": [
            {
                "facet": "leader election",
                "status": "covered",
                "source_ids": ["src-1"],
                "evidence_quotes": [
                    {
                        "source_id": "src-1",
                        "quote": "Leader election uses randomized election timeouts",
                    }
                ],
                "rationale": "Primary paper directly defines leader election timeout mechanics.",
            },
            term_numbers,
        ],
    }


async def _searched_turn(
    tmp_path: Path, extra: dict[str, Any]
) -> tuple[ToolContext, Any, list[str], list[str]]:
    ctx, registry = _setup(tmp_path, extra)
    search = await registry.invoke(ctx, "web_fetch", dict(_SEARCH_ARGS))
    assert search["ok"] is True, search
    return (
        ctx,
        registry,
        list(ctx.extra.get("allowed_tool_names") or []),
        list(ctx.extra.get("denied_tool_names") or []),
    )


@pytest.mark.asyncio
async def test_non_formal_sufficient_verdict_keeps_the_turn_tools(tmp_path: Path) -> None:
    ctx, registry, allowed_before, denied_before = await _searched_turn(
        tmp_path, _non_formal_extra()
    )

    assess = await registry.invoke(
        ctx, "web_fetch", _assess_payload("sufficient", term_numbers_missing=False)
    )
    assert assess["ok"] is True, assess
    assert assess["research_complete"] is True

    # The turn's own allowlist survives: dropping it would widen the turn's
    # tools, and the synthesis handover would deny the research lane outright.
    assert ctx.extra["allowed_tool_names"] == allowed_before
    assert list(ctx.extra.get("denied_tool_names") or []) == denied_before
    assert "_formal_research_synthesizing" not in ctx.extra
    assert "save_formal_plan" not in str(assess["instruction"])
    assert "answer the learner" in str(assess["instruction"])

    followup = await registry.invoke(ctx, "web_fetch", dict(_SEARCH_ARGS))
    assert followup["ok"] is True, followup


@pytest.mark.asyncio
async def test_non_formal_gap_verdict_keeps_the_search_lane(tmp_path: Path) -> None:
    ctx, registry, allowed_before, denied_before = await _searched_turn(
        tmp_path, _non_formal_extra()
    )

    assess = await registry.invoke(
        ctx, "web_fetch", _assess_payload("gaps_remain", term_numbers_missing=True)
    )
    assert assess["ok"] is True, assess
    assert assess["research_status"] == "gaps_remain"
    assert ctx.extra["allowed_tool_names"] == allowed_before
    assert list(ctx.extra.get("denied_tool_names") or []) == denied_before
    assert "_formal_research_synthesizing" not in ctx.extra
    assert "missing facets" in str(assess["instruction"])

    followup = await registry.invoke(ctx, "web_fetch", dict(_SEARCH_ARGS))
    assert followup["ok"] is True, followup


@pytest.mark.asyncio
async def test_non_formal_exhausted_verdict_answers_with_gaps(tmp_path: Path) -> None:
    ctx, registry, allowed_before, denied_before = await _searched_turn(
        tmp_path, _non_formal_extra()
    )

    assess = await registry.invoke(
        ctx, "web_fetch", _assess_payload("exhausted_with_gaps", term_numbers_missing=True)
    )
    assert assess["ok"] is True, assess
    assert assess["research_exhausted"] is True
    assert ctx.extra["allowed_tool_names"] == allowed_before
    assert list(ctx.extra.get("denied_tool_names") or []) == denied_before
    assert "_formal_research_synthesizing" not in ctx.extra
    assert "save_formal_plan" not in str(assess["instruction"])
    assert "gaps" in str(assess["instruction"])


@pytest.mark.asyncio
async def test_formal_plan_lane_still_hands_over_to_synthesis(tmp_path: Path) -> None:
    ctx, registry, _allowed_before, _denied_before = await _searched_turn(
        tmp_path, _formal_extra()
    )

    assess = await registry.invoke(
        ctx, "web_fetch", _assess_payload("sufficient", term_numbers_missing=False)
    )
    assert assess["ok"] is True, assess
    assert ctx.extra["allowed_tool_names"] == ["save_formal_plan", "library_read"]
    assert ctx.extra["_formal_research_synthesizing"] is True
    assert "web_fetch" in list(ctx.extra.get("denied_tool_names") or [])
    assert "save_formal_plan" in str(assess["instruction"])

    # Research is closed for the rest of the formal plan turn.
    followup = await registry.invoke(ctx, "web_fetch", dict(_SEARCH_ARGS))
    assert followup["ok"] is False
    assert followup["error"] == "tool_not_available"
