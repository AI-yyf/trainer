"""Cross-platform process-tree teardown (psutil), Windows argv escaping, and safe Git calls."""

from __future__ import annotations

import contextlib
import functools
import os
import re
import shutil
import signal
import subprocess
import sys
import time
from collections.abc import Mapping, Sequence
from pathlib import Path

import psutil

_CMD_METACHAR_RE = re.compile(r"[&|^%<>\r\n]")
_NODE_CMD_ENTRY_RE = re.compile(r'node(?:\.exe)?"?\s+"?%?~?dp0%?\\?([^"\r\n]+\.(?:m?js|cjs))"?', re.IGNORECASE)


def terminate_process_tree(pid: int, *, timeout: float = 2.0) -> None:
    """Terminate ``pid`` and all recursive descendants even if the leader already exited."""
    if pid <= 0:
        return
    try:
        parent = psutil.Process(pid)
    except (psutil.NoSuchProcess, psutil.AccessDenied, ValueError):
        parent = None

    if parent is not None:
        targets: list[psutil.Process] = []
        with contextlib.suppress(psutil.NoSuchProcess, psutil.AccessDenied):
            targets.extend(parent.children(recursive=True))
        targets.append(parent)
        for proc in targets:
            with contextlib.suppress(psutil.NoSuchProcess, psutil.AccessDenied):
                proc.terminate()
        _gone, alive = psutil.wait_procs(targets, timeout=timeout)
        for proc in alive:
            with contextlib.suppress(psutil.NoSuchProcess, psutil.AccessDenied):
                proc.kill()
        if alive:
            psutil.wait_procs(alive, timeout=0.5)

    # Belt-and-suspenders POSIX process-group signal in case a child detached its parent link.
    if os.name != "nt":
        killpg = getattr(os, "killpg", None)
        if callable(killpg):
            sent_term = False
            with contextlib.suppress(OSError):
                killpg(pid, signal.SIGTERM)
                sent_term = True
            if sent_term and parent is None:
                time.sleep(min(0.25, max(0.05, timeout / 4.0)))
            with contextlib.suppress(OSError):
                killpg(pid, signal.SIGKILL)


def prepare_windows_command_argv(argv: list[str]) -> list[str]:
    """Avoid ``cmd.exe /s /c`` outer-quote stripping & metachar injection for Windows ``.cmd`` shims."""
    if os.name != "nt" or not argv:
        return argv
    suffix = Path(argv[0]).suffix.lower()
    if suffix not in {".cmd", ".bat"}:
        return argv

    cmd_path = Path(argv[0])
    # Unwrap Node package shims (tsc.cmd / eslint.cmd / ...) directly to `node <entry.js>`.
    if cmd_path.is_file():
        with contextlib.suppress(OSError):
            shim_text = cmd_path.read_text(encoding="utf-8", errors="replace")
            match = _NODE_CMD_ENTRY_RE.search(shim_text)
            node_exe = shutil.which("node")
            if match and node_exe:
                script_rel = match.group(1).replace("\\", os.sep)
                script_path = (cmd_path.parent / script_rel).resolve(strict=False)
                if script_path.is_file():
                    return [node_exe, str(script_path), *argv[1:]]

    for item in argv:
        if _CMD_METACHAR_RE.search(item):
            raise ValueError("Refusing Windows batch invocation containing shell metacharacters.")

    comspec = (os.environ.get("ComSpec") or "").strip() or shutil.which("cmd.exe") or "cmd.exe"
    # Outer `cmd /d /c` with an inner full command string prevents /s outer-quote stripping bugs
    # when both binary path and target path contain spaces.
    quoted = subprocess.list2cmdline(argv)
    return [comspec, "/d", "/c", quoted]


def run_git_command(
    args: Sequence[str],
    *,
    cwd: Path | str | None = None,
    timeout: float = 30.0,
    env: Mapping[str, str] | None = None,
    disable_symlinks: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Run ``git`` safely with UTF-8 decoding and disabled symlink materialization."""
    command: list[str] = ["git"]
    if disable_symlinks:
        command.extend(["-c", "core.symlinks=false", "-c", "core.fsmonitor=false"])
    if cwd is not None:
        command.extend(["-C", str(cwd)])
    command.extend(str(a) for a in args)
    return subprocess.run(  # noqa: S603 - fixed argv, no shell
        command,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
        env=dict(env) if env is not None else None,
    )


@functools.lru_cache(maxsize=1)
def macos_seatbelt_bin() -> str | None:
    """Absolute path of a usable macOS ``sandbox-exec``, or ``None``.

    Single source of truth for "does this host enforce a kernel sandbox", so the
    evaluator lane and ``library_exec`` can never disagree about it.
    """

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
    except (OSError, subprocess.SubprocessError):
        return None
    return sb if probe.returncode == 0 else None


@functools.lru_cache(maxsize=1)
def linux_bwrap_bin() -> str | None:
    """Absolute path of a usable Linux ``bwrap``, or ``None``."""

    if not sys.platform.startswith("linux"):
        return None
    bwrap = shutil.which("bwrap")
    if not bwrap:
        return None
    true_bin = shutil.which("true") or "/bin/true"
    try:
        probe = subprocess.run(
            [bwrap, "--ro-bind", "/", "/", "--", true_bin],
            capture_output=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return bwrap if probe.returncode == 0 else None
