"""Bounded, process-group-safe subprocess execution for code evaluation.

Supports streaming byte-capped output collection, full process-group teardown
on timeout or output overflow, and optional OS kernel read-only protection
for ``<ProjectRoot>`` when macOS ``sandbox-exec`` or Linux ``bwrap`` is usable.
"""

from __future__ import annotations

import contextlib
import functools
import os
import shutil
import signal
import subprocess
import sys
import threading
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path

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


@functools.lru_cache(maxsize=1)
def _macos_seatbelt_bin() -> str | None:
    if sys.platform != "darwin":
        return None
    sb = shutil.which("sandbox-exec") or (
        "/usr/bin/sandbox-exec" if os.path.exists("/usr/bin/sandbox-exec") else ""
    )
    if not sb:
        return None
    try:
        probe = subprocess.run(
            [sb, "-p", "(version 1)(allow default)", "/usr/bin/true"],
            capture_output=True,
            timeout=5,
            check=False,
        )
        return sb if probe.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


@functools.lru_cache(maxsize=1)
def _linux_bwrap_bin() -> str | None:
    if not sys.platform.startswith("linux"):
        return None
    bwrap = shutil.which("bwrap")
    if not bwrap:
        return None
    try:
        probe = subprocess.run(
            [bwrap, "--ro-bind", "/", "/", "--", "/bin/true"],
            capture_output=True,
            timeout=5,
            check=False,
        )
        return bwrap if probe.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def _wrap_readonly_project_sandbox_with_backend(
    argv: list[str],
    *,
    cwd: str | None,
    project_root: str | None,
) -> tuple[list[str], str]:
    """Wrap evaluator tool execution and return ``(argv, sandbox_backend)``."""
    del cwd
    if not project_root:
        return argv, "none"
    try:
        resolved_project = Path(project_root).resolve()
    except OSError:
        return argv, "none"
    if not resolved_project.is_dir():
        return argv, "none"

    sb = _macos_seatbelt_bin()
    if sb:
        lines = [
            "(version 1)",
            "(allow default)",
            f'(deny file-write* (subpath "{_sbpl_escape(resolved_project)}"))',
        ]
        return [sb, "-p", "\n".join(lines), *argv], "macos_seatbelt"

    bwrap = _linux_bwrap_bin()
    if bwrap:
        return [
            bwrap,
            "--die-with-parent",
            "--dev-bind",
            "/",
            "/",
            "--ro-bind",
            str(resolved_project),
            str(resolved_project),
            "--",
            *argv,
        ], "linux_bwrap"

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
    """Invoke Windows ``.cmd`` / ``.bat`` shims via ``cmd.exe /d /s /c`` without shell=True."""
    if os.name != "nt" or not argv:
        return argv
    suffix = Path(argv[0]).suffix.lower()
    if suffix not in {".cmd", ".bat"}:
        return argv
    comspec = (os.environ.get("ComSpec") or "").strip() or shutil.which("cmd.exe") or "cmd.exe"
    return [comspec, "/d", "/s", "/c", *argv]


def _terminate_process_group(proc: subprocess.Popen[bytes]) -> None:
    """Terminate the spawned process and every descendant in its session/group."""
    if proc.poll() is not None:
        return
    if os.name == "nt":  # pragma: no cover - Windows only
        if proc.pid:
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                subprocess.run(
                    ["taskkill", "/pid", str(proc.pid), "/t", "/f"],
                    capture_output=True,
                    timeout=5,
                    check=False,
                )
        with contextlib.suppress(OSError):
            proc.kill()
        return
    killpg = getattr(os, "killpg", None)
    if callable(killpg) and proc.pid:
        with contextlib.suppress(OSError):
            killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=0.35)
            return
        except subprocess.TimeoutExpired:
            pass
        with contextlib.suppress(OSError):
            killpg(proc.pid, signal.SIGKILL)
    with contextlib.suppress(OSError):
        proc.kill()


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
    if proc.poll() is None:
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
