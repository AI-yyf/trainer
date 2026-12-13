"""Bounded, process-group-safe subprocess execution for code evaluation.

Supports streaming byte-capped output collection, full process-group teardown
on timeout or output overflow, and optional OS kernel read-only protection
for ``<ProjectRoot>`` when macOS ``sandbox-exec`` or Linux ``bwrap`` is usable.
"""

from __future__ import annotations

import contextlib
import os
import subprocess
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
from ...platform.win_job_object import WindowsProcessJobObject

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


def _sbpl_escape(path: Path | str) -> str:
    return str(path).replace("\\", "\\\\").replace('"', '\\"')


def _sensitive_host_dirs_to_isolate(
    *,
    resolved_project: Path,
    cwd: str | None,
) -> list[Path]:
    """Host credential/runtime dirs that project_verify subprocesses must never read or write."""
    allowed_roots: list[Path] = [resolved_project]
    if cwd:
        with contextlib.suppress(OSError):
            allowed_roots.append(Path(cwd).resolve())
    candidates: list[Path] = []
    with contextlib.suppress(OSError, RuntimeError):
        home = Path.home().resolve()
        for rel in (".trainer", ".ssh", ".aws", ".gnupg", ".kube", ".netrc", ".config/gh", "TrainerLibrary"):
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


def _wrap_readonly_project_sandbox_with_backend(
    argv: list[str],
    *,
    cwd: str | None,
    project_root: str | None,
) -> tuple[list[str], str]:
    """Wrap evaluator tool execution and return ``(argv, sandbox_backend)``."""
    if not project_root:
        return argv, "none"
    try:
        resolved_project = Path(project_root).resolve()
    except OSError:
        return argv, "none"
    if not resolved_project.is_dir():
        return argv, "none"

    isolated_dirs = _sensitive_host_dirs_to_isolate(
        resolved_project=resolved_project,
        cwd=cwd,
    )

    sb = _macos_seatbelt_bin()
    if sb:
        lines = [
            "(version 1)",
            "(allow default)",
            "(deny network*)",
            '(deny file-read* (subpath "/private/var/folders"))',
            '(deny file-read* (subpath "/var/folders"))',
            f'(allow file-read* (subpath "{_sbpl_escape(resolved_project)}"))',
            f'(deny file-write* (subpath "{_sbpl_escape(resolved_project)}"))',
        ]
        ancestor_targets: list[Path] = [resolved_project]
        if cwd:
            with contextlib.suppress(OSError):
                resolved_cwd = Path(cwd).resolve()
                lines.append(f'(allow file-read* (subpath "{_sbpl_escape(resolved_cwd)}"))')
                ancestor_targets.append(resolved_cwd)
        seen_ancestors: set[str] = set()
        for target_root in ancestor_targets:
            node = target_root.parent
            while True:
                key = str(node)
                if key not in seen_ancestors:
                    seen_ancestors.add(key)
                    lines.append(f'(allow file-read-metadata (literal "{_sbpl_escape(node)}"))')
                if node.parent == node:
                    break
                node = node.parent
        for secret_path in isolated_dirs:
            lines.append(f'(deny file-read* file-write* (subpath "{_sbpl_escape(secret_path)}"))')
        return [sb, "-p", "\n".join(lines), *argv], "macos_seatbelt"

    bwrap = _linux_bwrap_bin()
    if bwrap:
        wrapped: list[str] = [
            bwrap,
            "--die-with-parent",
            "--unshare-net",
            "--dev-bind",
            "/",
            "/",
            "--ro-bind",
            str(resolved_project),
            str(resolved_project),
        ]
        for secret_path in isolated_dirs:
            if secret_path.is_dir():
                wrapped.extend(["--tmpfs", str(secret_path)])
            elif secret_path.is_file():
                wrapped.extend(["--ro-bind", "/dev/null", str(secret_path)])
        wrapped.extend(["--", *argv])
        return wrapped, "linux_bwrap"

    win_sandbox = _windows_appcontainer_bin()
    if win_sandbox:
        win_wrapped: list[str] = [
            win_sandbox,
            "--mode",
            "project-verify",
            "--ro",
            str(resolved_project),
        ]
        if cwd:
            with contextlib.suppress(OSError):
                resolved_cwd = Path(cwd).resolve()
                win_wrapped.extend(["--rw", str(resolved_cwd), "--cwd", str(resolved_cwd)])
        win_wrapped.extend(["--", *argv])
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
    proc: subprocess.Popen[bytes],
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
                _terminate_process_group(proc)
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
    )
    launch_argv = _prepare_windows_launch_argv(launch_argv)
    with WindowsProcessJobObject() as win_job:
        if os.name == "nt":  # pragma: no cover - Windows only
            proc = subprocess.Popen(
                launch_argv,
                cwd=cwd,
                env=dict(env),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
            )
            win_job.assign_process(proc)
        else:
            proc = subprocess.Popen(
                launch_argv,
                cwd=cwd,
                env=dict(env),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                start_new_session=True,
            )
        stdout_chunks: list[bytes] = []
        stderr_chunks: list[bytes] = []
        stdout_overflow = [False]
        stderr_overflow = [False]
        overflow_event = threading.Event()

        t_out = threading.Thread(
            target=_drain_stream,
            kwargs={
                "pipe": proc.stdout,
                "cap_bytes": max_stream_bytes,
                "overflow_flag": stdout_overflow,
                "on_overflow": overflow_event,
                "proc": proc,
                "chunks": stdout_chunks,
            },
            daemon=True,
        )
        t_err = threading.Thread(
            target=_drain_stream,
            kwargs={
                "pipe": proc.stderr,
                "cap_bytes": max_stream_bytes,
                "overflow_flag": stderr_overflow,
                "on_overflow": overflow_event,
                "proc": proc,
                "chunks": stderr_chunks,
            },
            daemon=True,
        )
        t_out.start()
        t_err.start()

        timed_out = False
        try:
            proc.wait(timeout=timeout_seconds)
        except subprocess.TimeoutExpired:
            timed_out = True
            _terminate_process_group(proc)
            with contextlib.suppress(subprocess.TimeoutExpired):
                proc.wait(timeout=_DRAIN_WAIT_SECONDS)

        t_out.join(timeout=_DRAIN_WAIT_SECONDS)
        t_err.join(timeout=_DRAIN_WAIT_SECONDS)
        if timed_out or overflow_event.is_set() or proc.poll() is None:
            _terminate_process_group(proc)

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
