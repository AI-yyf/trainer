"""The command-runner protocol, its subprocess implementation and the default factory."""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Protocol

from ...core.config import child_process_environment
from .acceptance_evidence import _pytest_collected_no_tests
from .models import CheckCommand, CheckResult, CheckStatus
from .runner_process import run_bounded_sandboxed_command

_ORIGINAL_SUBPROCESS_RUN = subprocess.run

class CommandRunner(Protocol):
    def run(self, command: CheckCommand) -> CheckResult: ...

def _normalize_process_output(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, bytes):
        return value.decode("utf-8", errors="replace")
    return str(value)

class SubprocessCommandRunner:
    def run(self, command: CheckCommand) -> CheckResult:
        executable = self._resolve_executable(command.argv[0])
        if executable is None:
            return CheckResult(
                name=command.name,
                status=CheckStatus.SKIPPED,
                command=command.argv,
                summary=f"{command.argv[0]} is not installed.",
            )
        argv = [executable, *command.argv[1:]]
        run_env = child_process_environment()
        if command.env:
            run_env.update(command.env)
        try:
            kernel_sandbox_enforced: bool | None = None
            sandbox_backend: str | None = None
            if subprocess.run is not _ORIGINAL_SUBPROCESS_RUN:
                completed = subprocess.run(
                    argv,
                    cwd=command.cwd,
                    # Learner code and project test suites never see the sidecar's token.
                    env=run_env,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=60,
                    check=False,
                )
                returncode = completed.returncode
                stdout = completed.stdout or ""
                stderr = completed.stderr or ""
            else:
                bounded = run_bounded_sandboxed_command(
                    argv,
                    cwd=command.cwd,
                    env=run_env,
                    timeout_seconds=60.0,
                    project_root=command.project_root,
                )
                if (
                    bounded.sandbox_backend != "none"
                    and os.path.isabs(executable)
                    and not os.path.exists(executable)
                    and (bounded.exit_code == 71 or "execvp" in bounded.stderr.lower() or "createprocessw" in bounded.stderr.lower())
                ):
                    raise FileNotFoundError(2, os.strerror(2), executable)
                kernel_sandbox_enforced = bounded.kernel_sandbox_enforced
                sandbox_backend = bounded.sandbox_backend
                if bounded.timed_out:
                    return CheckResult(
                        name=command.name,
                        status=CheckStatus.ERROR,
                        command=argv,
                        stdout=bounded.stdout,
                        stderr=bounded.stderr,
                        summary=f"{command.name} timed out after 60 seconds.",
                        kernel_sandbox_enforced=kernel_sandbox_enforced,
                        sandbox_backend=sandbox_backend,
                    )
                if bounded.output_overflow:
                    return CheckResult(
                        name=command.name,
                        status=CheckStatus.ERROR,
                        command=argv,
                        stdout=bounded.stdout,
                        stderr=bounded.stderr,
                        exit_code=bounded.exit_code,
                        summary=f"{command.name} exceeded output capture limit and was terminated.",
                        kernel_sandbox_enforced=kernel_sandbox_enforced,
                        sandbox_backend=sandbox_backend,
                    )
                returncode = bounded.exit_code if bounded.exit_code is not None else 1
                stdout = bounded.stdout
                stderr = bounded.stderr
        except subprocess.TimeoutExpired as exc:
            stdout = _normalize_process_output(getattr(exc, "stdout", None))
            stderr = _normalize_process_output(getattr(exc, "stderr", None))
            return CheckResult(
                name=command.name,
                status=CheckStatus.ERROR,
                command=argv,
                stdout=stdout,
                stderr=stderr,
                summary=f"{command.name} timed out after 60 seconds.",
            )
        except OSError as exc:
            return CheckResult(
                name=command.name,
                status=CheckStatus.ERROR,
                command=argv,
                summary=f"Could not start {command.name}: {exc.strerror or type(exc).__name__}.",
            )
        combined = f"{stdout}\n{stderr}".lower()
        missing_module = (
            command.argv[1:3] == ["-m", command.name]
            and re.search(rf": No module named ['\"]?{re.escape(command.name)}['\"]?\s*$", stderr.strip())
        )
        pyright_nodeenv_unavailable = (
            command.name == "pyright"
            and returncode != 0
            and ("nodeenv failed" in combined or "could not install node" in combined)
        )
        if (
            missing_module
            or pyright_nodeenv_unavailable
            or "uv trampoline failed" in combined
            or "failed to canonicalize script path" in combined
        ):
            status = CheckStatus.SKIPPED
        elif command.name == "pytest" and _pytest_collected_no_tests(
            returncode,
            stdout,
            stderr,
        ):
            status = CheckStatus.SKIPPED
        else:
            status = CheckStatus.PASSED if returncode == 0 else CheckStatus.FAILED
        summary = (
            stdout.strip().splitlines()[-1]
            if stdout.strip()
            else stderr.strip().splitlines()[-1]
            if stderr.strip()
            else ""
        )
        if returncode != 0:
            errors = [line.strip() for line in stderr.splitlines()
                      if "error:" in line.lower() or ": No module named " in line]
            if errors:
                summary = errors[-1]
        return CheckResult(
            name=command.name,
            status=status,
            command=argv,
            stdout=stdout,
            stderr=stderr,
            exit_code=returncode,
            summary=summary,
            kernel_sandbox_enforced=kernel_sandbox_enforced,
            sandbox_backend=sandbox_backend,
        )
    def _resolve_executable(self, executable: str) -> str | None:
        candidate = str(executable or "").strip().strip("\"'")
        if not candidate:
            return None

        candidate_path = Path(candidate)
        if candidate_path.is_absolute():
            # Lexical normalization only: Path.resolve() would follow symlinks,
            # which on POSIX rewrites `.venv/bin/python` (a symlink to the base
            # interpreter) into e.g. `/usr/bin/python3`. The spawned verifier
            # then loses venv membership ("No module named pytest"). abspath
            # keeps the invoked path so the OS-level venv detection applies.
            return os.path.abspath(candidate)

        resolved = shutil.which(candidate)
        if resolved is not None:
            return str(Path(resolved).resolve(strict=False))

        sibling = self._resolve_sibling_console_script(candidate)
        if sibling is not None:
            return str(sibling)

        return None

    def _resolve_sibling_console_script(self, candidate: str) -> Path | None:
        # Keep the invoked interpreter path un-resolved: on POSIX the venv
        # python is a symlink, and resolving it would point the sibling search
        # at the base interpreter's directory (e.g. /usr/bin) instead of the
        # venv bin directory that actually hosts the console scripts.
        scripts_dir = Path(sys.executable).absolute().parent
        sibling_candidates = [scripts_dir / candidate]
        if os.name == "nt" and not Path(candidate).suffix:
            sibling_candidates.append(scripts_dir / f"{candidate}.exe")

        for path in sibling_candidates:
            if path.is_file():
                return path.resolve(strict=False)
        return None

def default_command_runner() -> CommandRunner:
    """The runner an EvaluationPipeline uses when none is injected.

    Indirection rather than calling ``SubprocessCommandRunner()`` inline: the
    suite replaces *this* to stop spawning real linters for every test, while
    the runner class itself stays directly constructible and directly tested.
    Swapping the class would have silently changed what
    ``tests/test_evaluator.py`` exercises.
    """
    return SubprocessCommandRunner()
