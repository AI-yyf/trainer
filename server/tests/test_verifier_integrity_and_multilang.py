from __future__ import annotations

from pathlib import Path

import pytest

from app.evaluator.models import CheckStatus, EvaluationRequest
from app.evaluator.service import EvaluationPipeline, SubprocessCommandRunner
from app.evaluator.verifiers import (
    CodeToolchainPlanner,
    LocalRubricReviewer,
    RubricItem,
    RubricSpec,
)
from app.training.specs import TaskSpec


def _task_spec() -> TaskSpec:
    return TaskSpec(id="spec-multilang", title="Verify implementation", objective="Test")


def test_local_rubric_reviewer_never_credits_reference_anchor_text() -> None:
    """Regression: spec.anchor_text must never allow empty/unrelated submissions to pass."""
    spec = RubricSpec(
        items=(
            RubricItem(statement="Mention attention scaling", anchor="sqrt(d_k)"),
            RubricItem(statement="Explain softmax saturation", anchor="softmax"),
        ),
        anchor_text="Scaled dot-product attention divides by sqrt(d_k) to avoid softmax saturation.",
    )
    empty_review = LocalRubricReviewer().review(spec, "")
    assert empty_review.status is CheckStatus.FAILED
    assert empty_review.matched == []
    assert len(empty_review.missing) == 2

    unrelated_review = LocalRubricReviewer().review(spec, "I understood everything completely.")
    assert unrelated_review.status is CheckStatus.FAILED
    assert unrelated_review.matched == []
    assert len(unrelated_review.missing) == 2

    grounded_review = LocalRubricReviewer().review(
        spec,
        "We scale by SQRT(D_K) so the dot products do not push Softmax into flat gradients.",
    )
    assert grounded_review.status is CheckStatus.PASSED
    assert len(grounded_review.matched) == 2


def test_local_rubric_reviewer_normalizes_quotes_and_whitespace() -> None:
    spec = RubricSpec(
        items=(RubricItem(statement="Quote phrase", anchor='he said "hello world"'),),
    )
    review = LocalRubricReviewer().review(spec, "In the text, he  said  “hello\nworld” clearly.")
    assert review.status is CheckStatus.PASSED


def test_code_toolchain_planner_routes_typescript_javascript_go_rust_c_cpp(tmp_path: Path) -> None:
    planner = CodeToolchainPlanner()
    sandbox = tmp_path / "sandbox"
    sandbox.mkdir()

    # TypeScript
    ts_file = sandbox / "math.test.ts"
    ts_file.write_text("export const x: number = 1;\n", encoding="utf-8")
    ts_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(ts_file), workspace=str(sandbox))
    )
    assert [c.name for c in ts_cmds] == ["tsc", "node-test"]
    assert all("ruff" not in c.argv and "pyright" not in c.argv for c in ts_cmds)

    # JavaScript
    js_file = sandbox / "sum.test.mjs"
    js_file.write_text("export const add = (a, b) => a + b;\n", encoding="utf-8")
    js_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(js_file), workspace=str(sandbox))
    )
    assert [c.name for c in js_cmds] == ["node-check", "node-test"]

    # Go (with go.mod + *_test.go, caches forced inside sandbox)
    go_dir = sandbox / "goprog"
    go_dir.mkdir()
    (go_dir / "go.mod").write_text("module example.com/goprog\n\ngo 1.22\n", encoding="utf-8")
    go_file = go_dir / "calc_test.go"
    go_file.write_text("package goprog\n", encoding="utf-8")
    go_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(go_file), workspace=str(sandbox))
    )
    assert [c.name for c in go_cmds] == ["go-vet", "go-test"]
    assert go_cmds[0].env["GOCACHE"].startswith(str(sandbox.resolve()))

    # Rust (with Cargo.toml, CARGO_TARGET_DIR forced inside sandbox)
    rs_dir = sandbox / "crate"
    (rs_dir / "src").mkdir(parents=True)
    (rs_dir / "Cargo.toml").write_text("[package]\nname = 'c'\nversion = '0.1.0'\n", encoding="utf-8")
    rs_file = rs_dir / "src" / "lib.rs"
    rs_code = "#[test]\nfn it_works() { assert_eq!(2 + 2, 4); }\n"
    rs_file.write_text(rs_code, encoding="utf-8")
    rs_cmds = planner.plan(
        EvaluationRequest(
            spec=_task_spec(), target_path=str(rs_file), code=rs_code, workspace=str(sandbox)
        )
    )
    assert [c.name for c in rs_cmds] == ["cargo-check", "cargo-test"]
    assert rs_cmds[0].env["CARGO_TARGET_DIR"].startswith(str(sandbox.resolve()))

    # C & C++
    c_file = sandbox / "prog.c"
    c_file.write_text("int main(void) { return 0; }\n", encoding="utf-8")
    c_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(c_file), workspace=str(sandbox))
    )
    assert [c.name for c in c_cmds] == ["c-syntax"]
    assert "-fsyntax-only" in c_cmds[0].argv

    cpp_file = sandbox / "prog.cpp"
    cpp_file.write_text("int main() { return 0; }\n", encoding="utf-8")
    cpp_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(cpp_file), workspace=str(sandbox))
    )
    assert [c.name for c in cpp_cmds] == ["cpp-syntax"]
    assert "-std=c++17" in cpp_cmds[0].argv


def test_code_toolchain_planner_still_requires_sandbox_cwd(tmp_path: Path) -> None:
    planner = CodeToolchainPlanner()
    ts_file = tmp_path / "a.ts"
    ts_file.write_text("export const a = 1;\n", encoding="utf-8")
    with pytest.raises(ValueError, match="sandbox cwd is required"):
        planner.plan(EvaluationRequest(spec=_task_spec(), target_path=str(ts_file), workspace=None))


def test_evaluation_pipeline_executes_real_javascript_check_without_polluting_project(
    tmp_path: Path,
) -> None:
    project = tmp_path / "js_proj"
    project.mkdir()
    good = project / "ok.test.mjs"
    good.write_text(
        "import test from 'node:test';\n"
        "import assert from 'node:assert/strict';\n"
        "test('adds', () => assert.equal(1 + 2, 3));\n",
        encoding="utf-8",
    )
    before = sorted(p.name for p in project.iterdir())
    report = EvaluationPipeline(runner=SubprocessCommandRunner()).evaluate(
        EvaluationRequest(
            spec=_task_spec(),
            target_path=str(good),
            project_root=str(project),
        )
    )
    after = sorted(p.name for p in project.iterdir())
    assert before == after
    assert report.overall_status is CheckStatus.PASSED
    assert [c.name for c in report.checks[:2]] == ["node-check", "node-test"]

    broken = project / "broken.mjs"
    broken.write_text("export const x = (;\n", encoding="utf-8")
    broken_report = EvaluationPipeline(runner=SubprocessCommandRunner()).evaluate(
        EvaluationRequest(
            spec=_task_spec(),
            target_path=str(broken),
            project_root=str(project),
        )
    )
    assert broken_report.overall_status is CheckStatus.FAILED
    assert broken_report.checks[0].name == "node-check"
    assert broken_report.checks[0].status is CheckStatus.FAILED
    assert all(c.name != "hypothesis" for c in report.checks)


def test_default_semantic_reviewer_does_not_false_fail_when_tests_pass() -> None:
    from app.evaluator.models import CheckResult
    from app.evaluator.service import DefaultSemanticReviewer
    from app.training.specs import RequirementItem

    spec = TaskSpec(
        id="spec-test-1",
        title="moving average",
        objective="Implement sliding window average",
        requirements=[
            RequirementItem(
                category="constraint",
                text="Must return empty list when window exceeds input length",
            )
        ],
    )
    checks = [
        CheckResult(name="ruff", status=CheckStatus.PASSED, command=["ruff"], summary="ok"),
        CheckResult(name="pytest", status=CheckStatus.PASSED, command=["pytest"], summary="2 passed"),
    ]
    review = DefaultSemanticReviewer().review(
        spec,
        "def moving_average(xs, w):\n    return [] if w > len(xs) else [sum(xs[i:i+w])/w for i in range(len(xs)-w+1)]\n",
        checks,
    )
    assert review.status is CheckStatus.PASSED


def test_typescript_planner_discovers_project_local_tsc(tmp_path: Path) -> None:
    project = tmp_path / "ts_app"
    local_bin = project / "node_modules" / ".bin"
    local_bin.mkdir(parents=True)
    tsc_path = local_bin / "tsc"
    tsc_path.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    src = project / "src" / "util.ts"
    src.parent.mkdir(parents=True)
    src.write_text("export const x: number = 1;\n", encoding="utf-8")
    sandbox = tmp_path / "sb"
    sandbox.mkdir()
    commands = CodeToolchainPlanner().plan(
        EvaluationRequest(
            spec=_task_spec(),
            target_path=str(src),
            workspace=str(sandbox),
            project_root=str(project),
        )
    )
    assert commands[0].name == "tsc"
    assert Path(commands[0].argv[0]).resolve() == tsc_path.resolve()

