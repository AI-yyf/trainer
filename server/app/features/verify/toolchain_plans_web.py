"""Python and JavaScript/TypeScript check-command planning."""
from __future__ import annotations

import ast
import shutil
import sys
from pathlib import Path

from .models import CheckCommand, EvaluationRequest
from .toolchain_probe import (
    _detect_js_ts_runner,
    _discover_matching_js_ts_test,
    _discover_matching_python_test,
    _find_upward_in_sandbox,
    _read_package_json_upward,
    _resolve_node_bin,
    _resolve_project_venv_python,
    _resolve_tsc_bin,
)


def _has_python_script_entrypoint(code: str) -> bool:
    """Run explicit executable entry points, never credit an empty library module."""
    try:
        module = ast.parse(code)
    except SyntaxError:
        return False
    for statement in module.body:
        if not isinstance(statement, ast.If) or not isinstance(statement.test, ast.Compare):
            continue
        test = statement.test
        if len(test.ops) != 1 or not isinstance(test.ops[0], ast.Eq):
            continue
        operands = [test.left, *test.comparators]
        if not (any(isinstance(node, ast.Name) and node.id == "__name__" for node in operands)
                and any(isinstance(node, ast.Constant) and node.value == "__main__"
                        for node in operands)):
            continue
        if any(isinstance(node, (ast.Assert, ast.Call))
               for item in statement.body for node in ast.walk(item)
               if not isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))):
            return True
    return False


class CodeToolchainWebPlansMixin:
    """Python / JS / TS check-command planners."""

    def _plan_python(
        self, request: EvaluationRequest, target: str, cwd: str, sandbox_root: Path
    ) -> tuple[CheckCommand, ...]:
        target_path = Path(request.target_path).resolve() if request.target_path else None
        project_root = Path(request.project_root).resolve() if request.project_root else None
        project_root_str = str(project_root) if project_root is not None else None
        if request.pytest_args:
            pytest_args = list(request.pytest_args)
        else:
            discovered_test = (
                _discover_matching_python_test(target_path, sandbox_root)
                if target_path is not None
                else None
            )
            if discovered_test is not None:
                pytest_args = [str(discovered_test)]
            elif project_root is not None and (sandbox_root / "tests").is_dir():
                pytest_args = [str(sandbox_root)]
            else:
                pytest_args = [target]
        if "-p" not in pytest_args:
            pytest_args = [*pytest_args, "-p", "no:cacheprovider"]
        project_venv_python = (
            _resolve_project_venv_python(target_path, project_root)
            if not request.verification_python
            else None
        )
        python = request.verification_python or project_venv_python or (
            (shutil.which("python3") or shutil.which("python") or "python3")
            if getattr(sys, "frozen", False)
            else sys.executable
        )
        modules = bool(
            request.verification_python
            or project_venv_python
            or getattr(sys, "frozen", False)
        )
        commands = [
            CheckCommand(
                name="ruff",
                argv=[python, "-m", "ruff", "check", target] if modules else ["ruff", "check", target],
                cwd=cwd,
                project_root=project_root_str,
            ),
            CheckCommand(
                name="pyright",
                argv=[python, "-m", "pyright", target] if modules else ["pyright", target],
                cwd=cwd,
                project_root=project_root_str,
            ),
            CheckCommand(
                name="pytest",
                argv=[python, "-m", "pytest", *pytest_args],
                cwd=cwd,
                project_root=project_root_str,
            ),
        ]
        if _has_python_script_entrypoint(request.code or ""):
            commands.append(
                CheckCommand(
                    name="python-script",
                    argv=[python, "-B", target],
                    cwd=cwd,
                    project_root=project_root_str,
                )
            )
        return tuple(commands)

    def _plan_js_ts_test_command(
        self,
        *,
        test_file: Path,
        target_path: Path,
        cwd: str,
        sandbox_root: Path,
        project_root: Path | None,
        is_typescript: bool,
        cache_root: Path | None = None,
    ) -> CheckCommand:
        project_root_str = str(project_root) if project_root is not None else None
        pkg = _read_package_json_upward(target_path, sandbox_root, project_root)
        runner = _detect_js_ts_runner(pkg)
        env: dict[str, str] = {}
        if project_root is not None:
            node_modules = project_root / "node_modules"
            if node_modules.is_dir():
                env["NODE_PATH"] = str(node_modules)
        if runner == "vitest":
            vitest_bin = _resolve_node_bin("vitest", target_path, sandbox_root, project_root)
            if vitest_bin:
                if cache_root is not None:
                    env["XDG_CACHE_HOME"] = str(cache_root / "vitest-cache")
                return CheckCommand(
                    name="node-test",
                    argv=[vitest_bin, "run", str(test_file), "--no-file-parallelism"],
                    cwd=cwd,
                    env=env,
                    project_root=project_root_str,
                )
        if runner == "jest":
            jest_bin = _resolve_node_bin("jest", target_path, sandbox_root, project_root)
            if jest_bin:
                jest_cache = (cache_root / "jest-cache") if cache_root is not None else (sandbox_root / ".jest-cache")
                return CheckCommand(
                    name="node-test",
                    argv=[
                        jest_bin,
                        "--runTestsByPath",
                        str(test_file),
                        "--cacheDirectory",
                        str(jest_cache),
                    ],
                    cwd=cwd,
                    env=env,
                    project_root=project_root_str,
                )
        argv = (
            ["node", "--experimental-strip-types", "--test", str(test_file)]
            if is_typescript
            else ["node", "--test", str(test_file)]
        )
        return CheckCommand(
            name="node-test",
            argv=argv,
            cwd=cwd,
            env=env,
            project_root=project_root_str,
        )

    def _plan_typescript(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        project_root: Path | None = None,
        cache_root: Path | None = None,
    ) -> tuple[CheckCommand, ...]:
        project_root_str = str(project_root) if project_root is not None else None
        tsc = _resolve_tsc_bin(target_path, sandbox_root, project_root)
        tsconfig = _find_upward_in_sandbox(target_path, sandbox_root, "tsconfig.json")
        if tsconfig is None and project_root is not None:
            tsconfig = _find_upward_in_sandbox(
                target_path, project_root, "tsconfig.json", relative_to_root=sandbox_root
            )
        if tsconfig is not None:
            argv = [tsc, "--noEmit", "--incremental", "false", "--pretty", "false", "--skipLibCheck", "-p", str(tsconfig)]
        else:
            argv = [
                tsc,
                "--noEmit",
                "--pretty",
                "false",
                "--skipLibCheck",
                "--target",
                "ES2022",
                "--module",
                "ESNext",
                "--moduleResolution",
                "bundler",
                target,
            ]
        tsc_env: dict[str, str] = {}
        if project_root is not None:
            node_modules = project_root / "node_modules"
            if node_modules.is_dir():
                tsc_env["NODE_PATH"] = str(node_modules)
        commands = [CheckCommand(name="tsc", argv=argv, cwd=cwd, env=tsc_env, project_root=project_root_str)]
        matched_test = _discover_matching_js_ts_test(target_path, sandbox_root)
        if matched_test is not None:
            commands.append(
                self._plan_js_ts_test_command(
                    test_file=matched_test,
                    target_path=target_path,
                    cwd=cwd,
                    sandbox_root=sandbox_root,
                    project_root=project_root,
                    is_typescript=True,
                    cache_root=cache_root,
                )
            )
        return tuple(commands)

    def _plan_javascript(
        self,
        target_path: Path,
        target: str,
        cwd: str,
        sandbox_root: Path,
        project_root: Path | None = None,
        cache_root: Path | None = None,
    ) -> tuple[CheckCommand, ...]:
        project_root_str = str(project_root) if project_root is not None else None
        commands = [
            CheckCommand(
                name="node-check",
                argv=["node", "--check", target],
                cwd=cwd,
                project_root=project_root_str,
            )
        ]
        matched_test = _discover_matching_js_ts_test(target_path, sandbox_root)
        if matched_test is not None:
            commands.append(
                self._plan_js_ts_test_command(
                    test_file=matched_test,
                    target_path=target_path,
                    cwd=cwd,
                    sandbox_root=sandbox_root,
                    project_root=project_root,
                    is_typescript=False,
                    cache_root=cache_root,
                )
            )
        return tuple(commands)
