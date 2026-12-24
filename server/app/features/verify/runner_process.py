"""Bounded, process-group-safe subprocess execution for code evaluation.

Supports streaming byte-capped output collection, full process-group teardown
on timeout or output overflow, and optional OS kernel read-only protection
for ``<ProjectRoot>`` when macOS ``sandbox-exec`` or Linux ``bwrap`` is usable.
"""

from __future__ import annotations

import contextlib
import functools
import os
import subprocess
import sys
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

from ...platform.db import active_runtime_data_dir
from ...platform.process import (
    linux_bwrap_bin as _linux_bwrap_bin,
)
from ...platform.process import (
    macos_seatbelt_bin as _macos_seatbelt_bin,
)
from ...platform.process import (
    prepare_windows_command_argv,
    terminate_process_tree,
)
from ...platform.process import (
    windows_appcontainer_bin as _windows_appcontainer_bin,
)
from ...platform.process import (
    windows_sandbox_scope as _windows_sandbox_scope,
)
from ...platform.win_job_object import WindowsProcessJobObject
from .sandbox_profiles import (
    SENSITIVE_HOME_RELS,
    build_seatbelt_profile,
    build_verify_bwrap_argv,
    prepare_sandbox_temp_env,
    safe_writable_cache_dirs,
)

DEFAULT_EVALUATOR_STREAM_CAP_BYTES = 2 * 1024 * 1024
_READ_CHUNK_BYTES = 64 * 1024
_DRAIN_WAIT_SECONDS = 2.0
_OVERFLOW_STOP_FACTOR = 4


@dataclass(frozen=True, slots=True)
class BoundedRunResult:
    exit_code: int | None
    stdout: str
    stderr: str
    timed_out: bool = False
    output_overflow: bool = False
    kernel_sandbox_enforced: bool = False
    sandbox_backend: str = "none"


def _sensitive_host_dirs_to_isolate(
    *,
    resolved_project: Path | None,
    cwd: str | None,
) -> list[Path]:
    """Host credential/runtime dirs that verification subprocesses must never read or write."""
    allowed_roots: list[Path] = [resolved_project] if resolved_project is not None else []
    if cwd:
        with contextlib.suppress(OSError):
            allowed_roots.append(Path(cwd).resolve())
    candidates: list[Path] = []
    with contextlib.suppress(OSError, RuntimeError):
        home = Path.home().resolve()
        for rel in SENSITIVE_HOME_RELS:
            candidates.append(home / rel)
    raw_data_dir = (os.environ.get("TRAINER_DATA_DIR") or "").strip()
    if raw_data_dir:
        with contextlib.suppress(OSError):
            candidates.append(Path(raw_data_dir).expanduser().resolve())
    runtime_data_dir = active_runtime_data_dir()
    if runtime_data_dir is not None:
        with contextlib.suppress(OSError):
            candidates.append(runtime_data_dir.resolve())
    isolated: list[Path] = []
    seen: set[str] = set()
    for candidate in candidates:
        key = str(candidate)
        if key in seen:
            continue
        if any(root == candidate or candidate in root.parents for root in allowed_roots):
            continue
        seen.add(key)
        isolated.append(candidate)
    return isolated


@functools.lru_cache(maxsize=4)
def _windows_node_inprocess_test_flag(node_bin: str) -> str | None:
    """Avoid libuv < 1.53 CreateNamedPipeW(\\\\?\\pipe\\uv\\...) spin-hang inside Windows AppContainer."""
    for flag in ("--test-isolation=none", "--experimental-test-isolation=none"):
        try:
            probe = subprocess.run(
                [node_bin, flag, "-e", ""],
                capture_output=True,
                timeout=5,
                check=False,
            )
        except (OSError, subprocess.SubprocessError):
            continue
        if probe.returncode == 0:
            return flag
    return None


def _wrap_readonly_project_sandbox_with_backend(
    argv: list[str],
    *,
    cwd: str | None,
    project_root: str | None,
    env: Mapping[str, str] | None = None,
) -> tuple[list[str], str]:
    """Wrap evaluator tool execution and return ``(argv, sandbox_backend)``."""
    resolved_project: Path | None = None
    resolved_cwd: Path | None = None
    if project_root:
        try:
            resolved_project = Path(project_root).resolve()
        except OSError:
            return argv, "none"
        if not resolved_project.is_dir():
            return argv, "none"
    if cwd:
        try:
            candidate_cwd = Path(cwd).resolve()
        except OSError:
            candidate_cwd = None
        if candidate_cwd is not None and candidate_cwd.is_dir():
            resolved_cwd = candidate_cwd
    if resolved_project is None and resolved_cwd is None:
        return argv, "none"

    isolated_dirs = _sensitive_host_dirs_to_isolate(
        resolved_project=resolved_project,
        cwd=str(resolved_cwd) if resolved_cwd is not None else cwd,
    )
    cache_dirs = safe_writable_cache_dirs(
        env,
        resolved_project=resolved_project,
        isolated_dirs=isolated_dirs,
        cwd=str(resolved_cwd) if resolved_cwd is not None else cwd,
    )

    sb = _macos_seatbelt_bin()
    if sb:
        profile = build_seatbelt_profile(
            resolved_project=resolved_project,
            resolved_cwd=resolved_cwd,
            isolated_dirs=isolated_dirs,
            safe_cache_dirs=cache_dirs,
        )
        return [sb, "-p", profile, *argv], "macos_seatbelt"

    bwrap = _linux_bwrap_bin()
    if bwrap:
        wrapped = build_verify_bwrap_argv(
            bwrap,
            argv,
            resolved_project=resolved_project,
            resolved_cwd=resolved_cwd,
            isolated_dirs=isolated_dirs,
            safe_cache_dirs=cache_dirs,
        )
        return wrapped, "linux_bwrap"

    win_sandbox = _windows_appcontainer_bin()
    if win_sandbox:
        win_wrapped: list[str] = [win_sandbox, "--mode", "project-verify", "--scope", _windows_sandbox_scope(resolved_project or resolved_cwd)]
        if resolved_project is not None:
            win_wrapped.extend(["--ro", str(resolved_project)])
        if resolved_cwd is not None:
            win_wrapped.extend(["--rw", str(resolved_cwd), "--cwd", str(resolved_cwd)])
        for cache_path in cache_dirs:
            win_wrapped.extend(["--rw", str(cache_path)])
        for secret_path in isolated_dirs:
            win_wrapped.extend(["--deny", str(secret_path)])
        effective_argv = list(argv)
        if effective_argv:
            exe_stem = Path(effective_argv[0]).stem.lower()
            if (
                not getattr(sys, "frozen", False)
                and exe_stem in {"pyright", "pytest"}
                and os.path.isabs(effective_argv[0])
            ):
                with contextlib.suppress(OSError):
                    if Path(effective_argv[0]).resolve().parent == Path(sys.executable).resolve().parent:
                        effective_argv = [sys.executable, "-m", exe_stem, *effective_argv[1:]]
                        exe_stem = Path(effective_argv[0]).stem.lower()
            is_pytest = exe_stem == "pytest" or effective_argv[1:3] == ["-m", "pytest"]
            if is_pytest:
                if not any(a == "-s" or a.startswith("--capture") for a in effective_argv[1:]):
                    effective_argv.append("--capture=sys")
                if not any(a.startswith("--log-file") for a in effective_argv[1:]) and "no:logging" not in effective_argv[1:]:
                    if resolved_cwd is not None:
                        pytest_tmp = resolved_cwd / ".trainer-tmp"
                        with contextlib.suppress(OSError):
                            pytest_tmp.mkdir(parents=True, exist_ok=True)
                        effective_argv.append(f"--log-file={pytest_tmp / 'pytest.log'}")
                    else:
                        effective_argv.extend(["-p", "no:logging"])
            if exe_stem == "node":
                if resolved_cwd is not None:
                    for idx in range(1, len(effective_argv)):
                        arg = effective_argv[idx]
                        if not arg.startswith("-") and os.path.isabs(arg):
                            with contextlib.suppress(OSError, ValueError):
                                effective_argv[idx] = str(Path(arg).resolve().relative_to(resolved_cwd))
                if "--test" in effective_argv and not any(
                    a.startswith(("--test-isolation", "--experimental-test-isolation")) for a in effective_argv
                ):
                    iso_flag = _windows_node_inprocess_test_flag(effective_argv[0])
                    if iso_flag:
                        effective_argv.insert(effective_argv.index("--test") + 1, iso_flag)
        win_wrapped.extend(["--", *effective_argv])
        return win_wrapped, "windows_appcontainer"

    return argv, "none"


def _wrap_readonly_project_sandbox(
    argv: list[str],
    *,
    cwd: str | None,
    project_root: str | None,
) -> list[str]:
    """Wrap evaluator tool execution so ``<ProjectRoot>`` is kernel-write-protected."""
    wrapped, _backend = _wrap_readonly_project_sandbox_with_backend(
        argv,
        cwd=cwd,
        project_root=project_root,
    )
    return wrapped


def _prepare_windows_launch_argv(argv: list[str]) -> list[str]:
    """Invoke Windows ``.cmd`` / ``.bat`` shims safely via platform process helpers."""
    return prepare_windows_command_argv(argv)


def _terminate_process_group(proc: subprocess.Popen[bytes]) -> None:
    """Terminate the spawned process and every descendant even if the leader exited."""
    if proc.pid:
        terminate_process_tree(proc.pid)


def _drain_stream(
    pipe: object,
    *,
    cap_bytes: int,
    overflow_flag: list[bool],
    on_overflow: threading.Event,
    terminate_fn: object,
    chunks: list[bytes],
) -> None:
    reader = getattr(pipe, "read", None)
    if not callable(reader):
        return
    captured = 0
    seen_total = 0
    hard_stop_bytes = cap_bytes * _OVERFLOW_STOP_FACTOR
    try:
        while True:
            chunk = reader(_READ_CHUNK_BYTES)
            if not isinstance(chunk, (bytes, bytearray)) or not chunk:
                break
            raw_chunk = bytes(chunk)
            seen_total += len(raw_chunk)
            if captured < cap_bytes:
                room = cap_bytes - captured
                piece = raw_chunk[:room]
                chunks.append(piece)
                captured += len(piece)
            if seen_total > hard_stop_bytes and not overflow_flag[0]:
                overflow_flag[0] = True
                on_overflow.set()
                if callable(terminate_fn):
                    terminate_fn()
                break
    except (OSError, ValueError):
        return
    finally:
        closer = getattr(pipe, "close", None)
        if callable(closer):
            with contextlib.suppress(OSError):
                closer()


def run_bounded_sandboxed_command(
    argv: list[str],
    *,
    cwd: str | None,
    env: Mapping[str, str],
    timeout_seconds: float = 60.0,
    project_root: str | None = None,
    max_stream_bytes: int = DEFAULT_EVALUATOR_STREAM_CAP_BYTES,
) -> BoundedRunResult:
    """Execute one verification command with group cleanup and stream caps."""
    launch_argv, sandbox_backend = _wrap_readonly_project_sandbox_with_backend(
        argv,
        cwd=cwd,
        project_root=project_root,
        env=env,
    )
    child_env = prepare_sandbox_temp_env(
        env,
        cwd=cwd,
        project_root=project_root,
        sandbox_backend=sandbox_backend,
    )
    launch_argv = _prepare_windows_launch_argv(launch_argv)
    with WindowsProcessJobObject() as win_job:
        if os.name == "nt":  # pragma: no cover - Windows only
            proc = subprocess.Popen(
                launch_argv, cwd=cwd, env=child_env, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
            )
            win_job.assign_process(proc)
        else:
            proc = subprocess.Popen(
                launch_argv, cwd=cwd, env=child_env, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True,
            )
        term_lock = threading.Lock()
        leader_reaped = [False]

        def _terminate_once() -> None:
            with term_lock:
                if leader_reaped[0]:
                    return
                _terminate_process_group(proc)

        stdout_chunks: list[bytes] = []
        stderr_chunks: list[bytes] = []
        stdout_overflow = [False]
        stderr_overflow = [False]
        overflow_event = threading.Event()
        t_out = threading.Thread(target=_drain_stream, kwargs={"pipe": proc.stdout, "cap_bytes": max_stream_bytes, "overflow_flag": stdout_overflow, "on_overflow": overflow_event, "terminate_fn": _terminate_once, "chunks": stdout_chunks}, daemon=True)
        t_err = threading.Thread(target=_drain_stream, kwargs={"pipe": proc.stderr, "cap_bytes": max_stream_bytes, "overflow_flag": stderr_overflow, "on_overflow": overflow_event, "terminate_fn": _terminate_once, "chunks": stderr_chunks}, daemon=True)
        t_out.start()
        t_err.start()

        timed_out = False
        try:
            proc.wait(timeout=timeout_seconds)
        except subprocess.TimeoutExpired:
            timed_out = True
            _terminate_once()
            with contextlib.suppress(subprocess.TimeoutExpired):
                proc.wait(timeout=_DRAIN_WAIT_SECONDS)
        if overflow_event.is_set() or timed_out or proc.poll() is None:
            _terminate_once()
        with term_lock:
            leader_reaped[0] = proc.poll() is not None
        t_out.join(timeout=_DRAIN_WAIT_SECONDS)
        t_err.join(timeout=_DRAIN_WAIT_SECONDS)

    stdout_text = b"".join(stdout_chunks).decode("utf-8", errors="replace")
    stderr_text = b"".join(stderr_chunks).decode("utf-8", errors="replace")
    return BoundedRunResult(
        exit_code=proc.returncode,
        stdout=stdout_text,
        stderr=stderr_text,
        timed_out=timed_out,
        output_overflow=overflow_event.is_set(),
        kernel_sandbox_enforced=sandbox_backend != "none",
        sandbox_backend=sandbox_backend,
    )
