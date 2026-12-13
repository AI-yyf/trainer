"""Phase 2 regression tests: native LSP handoff, tree-sitter structural symbols,
Pydantic rubric review, tsc NODE_PATH, relative -I resolution, and check_cache sandbox_backend.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.features.learning.training.specs import TaskSpec
from app.features.verify import EvaluatorService
from app.features.verify.check_cache import CheckResultCache
from app.features.verify.llm_judge import (
    RubricJudgeItem,
    RubricJudgePayload,
)
from app.features.verify.models import CheckCommand, CheckResult, CheckStatus, EvaluationRequest
from app.features.verify.structural_symbols import _extract_structural_symbols
from app.features.verify.verifiers import CodeToolchainPlanner, _discover_c_cpp_flags
from app.features.workspace import build_call_graph, build_repo_index, distill_project_knowledge


def test_analysis_adapter_removed_and_workspace_slice_builds_callgraph(tmp_path: Path) -> None:
    server_root = Path(__file__).resolve().parents[1]
    assert not (
        server_root / "app" / "features" / "workspace" / "project" / "analysis_adapter.py"
    ).exists()
    assert callable(distill_project_knowledge)

    (tmp_path / "utils.py").write_text("def greet(name: str) -> str:\n    return name\n", encoding="utf-8")
    (tmp_path / "app.py").write_text(
        "from utils import greet\n\ndef main() -> str:\n    return greet('ada')\n",
        encoding="utf-8",
    )
    index = build_repo_index(tmp_path)
    graph = build_call_graph(tmp_path, index)
    assert any(edge.caller_symbol == "main" and edge.callee_symbol == "greet" for edge in graph.edges)


def test_tree_sitter_extracts_python_structural_symbols() -> None:
    code = (
        "class Queue:\n"
        "    def push(self, item):\n"
        "        return item\n\n"
        "async def run_worker():\n"
        "    return True\n"
    )
    exact, lowered = _extract_structural_symbols(code, "python")
    assert "Queue" in exact
    assert "push" in exact
    assert "run_worker" in exact
    assert "queue" in lowered


def test_pydantic_rubric_payload_validates_structured_items() -> None:
    payload = RubricJudgePayload(
        items=[
            RubricJudgeItem(
                index=0,
                matched=True,
                evidence_quote="with self._lock:",
                reason="Ensures lock release on exceptions.",
            )
        ],
        summary="All criteria satisfied.",
    )
    assert payload.items[0].matched is True
    assert payload.items[0].index == 0
    assert payload.summary == "All criteria satisfied."


def test_check_cache_preserves_sandbox_backend(tmp_path: Path) -> None:
    sandbox = tmp_path / "sandbox"
    sandbox.mkdir()
    target = sandbox / "sample.py"
    target.write_text("def ok() -> bool:\n    return True\n", encoding="utf-8")
    cache = CheckResultCache(max_entries=16)
    cmd = CheckCommand(name="ruff", argv=["ruff", "check", str(target)])
    result = CheckResult(
        name="ruff",
        status=CheckStatus.PASSED,
        command=["ruff", "check", str(target)],
        summary="ok",
        sandbox_backend="sandbox-exec",
    )
    cache.put(cmd, str(sandbox), result)
    loaded = cache.get(cmd, str(sandbox))
    assert loaded is not None
    assert loaded.sandbox_backend == "sandbox-exec"


def test_code_toolchain_planner_sets_tsc_node_path_and_resolves_relative_includes(tmp_path: Path) -> None:
    project_root = tmp_path / "proj"
    sandbox_root = tmp_path / "sandbox"
    (project_root / "node_modules" / ".bin").mkdir(parents=True)
    (project_root / "node_modules" / ".bin" / "tsc").write_text("#!/bin/sh\n", encoding="utf-8")
    (project_root / "src").mkdir(parents=True)
    ts_file = project_root / "src" / "main.ts"
    ts_file.write_text("export const x: number = 1;\n", encoding="utf-8")
    sandbox_root.mkdir(parents=True)

    planner = CodeToolchainPlanner()
    ts_cmds = planner.plan(
        EvaluationRequest(
            spec=TaskSpec(id="t-ts", title="TS", objective="Check TS"),
            workspace=str(sandbox_root),
            project_root=str(project_root),
            target_path=str(ts_file),
        )
    )
    tsc_cmd = next((c for c in ts_cmds if c.name == "tsc"), None)
    assert tsc_cmd is not None
    assert str(project_root / "node_modules") in tsc_cmd.env.get("NODE_PATH", "")

    # Relative -I in compile_commands.json should resolve against entry directory
    c_proj = tmp_path / "cproj"
    (c_proj / "build").mkdir(parents=True)
    (c_proj / "include").mkdir(parents=True)
    c_file = c_proj / "src.c"
    c_file.write_text("int main(void) { return 0; }\n", encoding="utf-8")
    cc_payload: list[dict[str, Any]] = [
        {
            "directory": str(c_proj / "build"),
            "file": str(c_file),
            "command": f"cc -I../include -c {c_file}",
        }
    ]
    (c_proj / "compile_commands.json").write_text(json.dumps(cc_payload), encoding="utf-8")
    inc_flags, _std_flag = _discover_c_cpp_flags(c_file, c_proj, is_cpp=False)
    resolved_inc = str((c_proj / "include").resolve())
    assert resolved_inc in inc_flags


def test_features_verify_exports_evaluator_service() -> None:
    svc = EvaluatorService()
    assert svc is not None
