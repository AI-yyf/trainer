from __future__ import annotations

from pathlib import Path

import pytest

from app.features.learning.training.specs import TaskSpec
from app.features.verify.models import CheckStatus, EvaluationRequest
from app.features.verify.service import EvaluationPipeline, SubprocessCommandRunner
from app.features.verify.verifiers import (
    CodeToolchainPlanner,
    LocalRubricReviewer,
    RubricItem,
    RubricSpec,
)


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

    # C & C++ (library files run syntax checks; files with int main() compile & run)
    c_file = sandbox / "lib.c"
    c_file.write_text("int add_c(int a, int b) { return a + b; }\n", encoding="utf-8")
    c_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(c_file), workspace=str(sandbox))
    )
    assert [c.name for c in c_cmds] == ["c-syntax"]
    assert "-fsyntax-only" in c_cmds[0].argv

    cpp_file = sandbox / "lib.cpp"
    cpp_file.write_text("int add_cpp(int a, int b) { return a + b; }\n", encoding="utf-8")
    cpp_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(cpp_file), workspace=str(sandbox))
    )
    assert [c.name for c in cpp_cmds] == ["cpp-syntax"]
    assert "-std=c++17" in cpp_cmds[0].argv

    c_main = sandbox / "main.c"
    c_main.write_text("int main(void) { return 0; }\n", encoding="utf-8")
    c_main_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(c_main), workspace=str(sandbox))
    )
    assert [c.name for c in c_main_cmds] == ["c-compile", "c-run"]

    cpp_main = sandbox / "main.cpp"
    cpp_main.write_text("int main() { return 0; }\n", encoding="utf-8")
    cpp_main_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(cpp_main), workspace=str(sandbox))
    )
    assert [c.name for c in cpp_main_cmds] == ["cpp-compile", "cpp-run"]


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
    from app.features.learning.training.specs import RequirementItem
    from app.features.verify.models import CheckResult
    from app.features.verify.service import DefaultSemanticReviewer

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


def test_default_semantic_reviewer_passes_when_static_compiler_checks_pass_standalone() -> None:
    from app.features.learning.training.specs import RequirementItem
    from app.features.verify.models import CheckResult
    from app.features.verify.service import DefaultSemanticReviewer

    spec = TaskSpec(
        id="spec-standalone-1",
        title="Implement helper",
        objective="Implement clean helper",
        requirements=[
            RequirementItem(
                category="constraint",
                text="Must compile and pass checks",
            )
        ],
    )
    for passed_checks in (
        [
            CheckResult(name="ruff", status=CheckStatus.PASSED, command=["ruff"], summary="ok"),
            CheckResult(name="pyright", status=CheckStatus.PASSED, command=["pyright"], summary="0 errors"),
            CheckResult(name="pytest", status=CheckStatus.SKIPPED, command=["pytest"], summary="no tests"),
        ],
        [CheckResult(name="node-check", status=CheckStatus.PASSED, command=["node"], summary="ok")],
        [CheckResult(name="c-syntax", status=CheckStatus.PASSED, command=["clang"], summary="ok")],
        [CheckResult(name="cpp-syntax", status=CheckStatus.PASSED, command=["clang++"], summary="ok")],
        [CheckResult(name="tsc", status=CheckStatus.PASSED, command=["tsc"], summary="ok")],
    ):
        review = DefaultSemanticReviewer().review(
            spec,
            "def add(a: int, b: int) -> int:\n    return a + b\n",
            passed_checks,
        )
        assert review.status is CheckStatus.PASSED, f"false failed for {[c.name for c in passed_checks]}"


def test_evaluation_pipeline_preserves_project_root_so_local_tsc_runs_in_sandbox(
    tmp_path: Path,
) -> None:
    import json

    from app.features.learning.training.specs import RequirementItem
    from app.features.verify.service import EvaluationPipeline, SubprocessCommandRunner

    repo_ext_nm = Path(__file__).resolve().parents[2] / "extension" / "node_modules"
    tsc_bin = repo_ext_nm / ".bin" / "tsc"
    if not tsc_bin.exists():
        pytest.skip("local extension/node_modules/.bin/tsc not available")

    project = tmp_path / "ts_proj"
    (project / "src").mkdir(parents=True)
    (project / "tsconfig.json").write_text(
        json.dumps(
            {
                "compilerOptions": {"strict": True, "noEmit": True, "target": "ES2022"},
                "include": ["src"],
            }
        ),
        encoding="utf-8",
    )
    (project / "node_modules").symlink_to(repo_ext_nm)
    good_file = project / "src" / "calc.ts"
    good_code = "export function add(a: number, b: number): number {\n  return a + b;\n}\n"
    good_file.write_text(good_code, encoding="utf-8")

    spec = TaskSpec(
        id="ts-eval-1",
        title="TS add",
        objective="Implement add in TypeScript",
        requirements=[RequirementItem(category="constraint", text="Must compile cleanly")],
    )
    pipeline = EvaluationPipeline(runner=SubprocessCommandRunner())
    good_report = pipeline.evaluate(
        EvaluationRequest(
            spec=spec,
            target_path=str(good_file),
            code=good_code,
            project_root=str(project),
        )
    )
    tsc_check = next(c for c in good_report.checks if c.name == "tsc")
    assert tsc_check.status is CheckStatus.PASSED, f"tsc did not run/pass: {tsc_check}"
    assert good_report.overall_status is CheckStatus.PASSED

    bad_code = "export function add(a: number, b: number): number {\n  return 'oops';\n}\n"
    bad_report = pipeline.evaluate(
        EvaluationRequest(
            spec=spec,
            target_path=str(good_file),
            code=bad_code,
            project_root=str(project),
        )
    )
    bad_tsc = next(c for c in bad_report.checks if c.name == "tsc")
    assert bad_tsc.status is CheckStatus.FAILED
    assert bad_report.overall_status is CheckStatus.FAILED
    # Project file on disk was never modified during evaluation.
    assert good_file.read_text(encoding="utf-8") == good_code


def test_code_toolchain_planner_discovers_native_tests_cmake_and_persistent_cache(
    tmp_path: Path,
) -> None:
    planner = CodeToolchainPlanner()
    sandbox = tmp_path / "sandbox"
    cache_dir = tmp_path / "verifier-cache"

    # Python source file discovers matching tests/test_<stem>.py
    py_proj = sandbox / "pyproj"
    (py_proj / "src").mkdir(parents=True)
    (py_proj / "tests").mkdir(parents=True)
    src_py = py_proj / "src" / "calc.py"
    src_py.write_text("def add(a: int, b: int) -> int:\n    return a + b\n", encoding="utf-8")
    test_py = py_proj / "tests" / "test_calc.py"
    test_py.write_text("from src.calc import add\ndef test_add(): assert add(1, 2) == 3\n", encoding="utf-8")
    py_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(src_py), workspace=str(py_proj))
    )
    pytest_cmd = next(c for c in py_cmds if c.name == "pytest")
    assert str(test_py.resolve()) in pytest_cmd.argv

    # JS source file discovers matching .test.mjs and package.json runner
    js_proj = sandbox / "jsproj"
    js_proj.mkdir(parents=True)
    (js_proj / "package.json").write_text('{"name":"demo","scripts":{"test":"node --test"}}', encoding="utf-8")
    src_js = js_proj / "math.mjs"
    src_js.write_text("export const mul = (a, b) => a * b;\n", encoding="utf-8")
    test_js = js_proj / "math.test.mjs"
    test_js.write_text("import test from 'node:test';\n", encoding="utf-8")
    js_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(src_js), workspace=str(js_proj))
    )
    assert [c.name for c in js_cmds] == ["node-check", "node-test"]
    assert str(test_js.resolve()) in js_cmds[1].argv

    # Go & Rust honor persistent cache_dir
    go_dir = sandbox / "goapp"
    go_dir.mkdir(parents=True)
    (go_dir / "go.mod").write_text("module example.com/goapp\n\ngo 1.22\n", encoding="utf-8")
    go_file = go_dir / "main.go"
    go_file.write_text("package main\nfunc main() {}\n", encoding="utf-8")
    go_cmds = planner.plan(
        EvaluationRequest(
            spec=_task_spec(),
            target_path=str(go_file),
            workspace=str(sandbox),
            cache_dir=str(cache_dir),
        )
    )
    assert go_cmds[0].env["GOCACHE"].startswith(str(cache_dir.resolve()))

    rs_dir = sandbox / "rsapp"
    (rs_dir / "src").mkdir(parents=True)
    (rs_dir / "Cargo.toml").write_text("[package]\nname='r'\nversion='0.1.0'\n", encoding="utf-8")
    (rs_dir / "src" / "lib.rs").write_text("#[test]\nfn t() {}\n", encoding="utf-8")
    rs_main = rs_dir / "src" / "main.rs"
    rs_main.write_text("fn main() {}\n", encoding="utf-8")
    rs_cmds = planner.plan(
        EvaluationRequest(
            spec=_task_spec(),
            target_path=str(rs_main),
            workspace=str(sandbox),
            cache_dir=str(cache_dir),
        )
    )
    assert [c.name for c in rs_cmds] == ["cargo-check", "cargo-test"]
    assert rs_cmds[0].env["CARGO_TARGET_DIR"].startswith(str(cache_dir.resolve()))

    # CMakeLists.txt sets C++20 standard and include dir
    cpp_dir = sandbox / "cppproj"
    (cpp_dir / "include").mkdir(parents=True)
    (cpp_dir / "CMakeLists.txt").write_text("set(CMAKE_CXX_STANDARD 20)\n", encoding="utf-8")
    cpp_main = cpp_dir / "app.cpp"
    cpp_main.write_text("int main() { return 0; }\n", encoding="utf-8")
    cpp_cmds = planner.plan(
        EvaluationRequest(spec=_task_spec(), target_path=str(cpp_main), workspace=str(cpp_dir))
    )
    assert [c.name for c in cpp_cmds] == ["cpp-compile", "cpp-run"]
    assert "-std=c++20" in cpp_cmds[0].argv
    assert str((cpp_dir / "include").resolve()) in cpp_cmds[0].argv



