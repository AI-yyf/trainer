"""library_exec hardening: fail-closed without a kernel sandbox, bounded cleanup, capped output.

Restores and extends behavioral coverage of the ``library_exec`` guarantees. None of these
had a test at HEAD (the timeout path, the no-sandbox lane, output flooding and trash
integrity were all untested):

- a host without sandbox-exec / bwrap refuses to run an interpreter: the audit guard is
  ordinary Python inside the child's own process and cannot bound it;
- a plain timeout returns the timeout payload instead of leaking ``CancelledError``;
- a leader that exits while a background child holds the pipes is still cleaned up at the
  deadline, and the child does not outlive the call;
- a runaway stream is cut off early instead of being buffered until the deadline;
- helpers that act through system daemons (``open``, ``launchctl``, ``security`` ...) are
  refused by the Seatbelt profile;
- recoverable storage (trash) is readable but never writable inside the sandbox.
"""

from __future__ import annotations

import asyncio
import os
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from app.core.config import Settings
from app.llm.tool_primitives import (
    _MAX_RAW_CAPTURE_BYTES,
    _PYTHON_AUDIT_SITECUSTOMIZE,
    _build_macos_seatbelt_profile,
    _build_sandboxed_exec_argv,
    _collect_process_output,
    _ensure_python_audit_guard_dir,
    _is_within_root,
    _lexical_norm_path,
    _linux_bwrap_bin,
    _macos_sandbox_exec_usable,
    _resolve_real_host_homes,
    _sbpl_escape,
    _sbpl_escape_str,
    _terminate_process_group,
    _validate_library_exec_command,
    build_orthogonal_primitive_tools,
    library_exec_capability,
)
from app.llm.tools import ToolContext, build_default_tool_registry
from app.main import create_app
from app.platform.db import set_active_runtime_data_dir as set_active_cookie_vault_dir

PRIMITIVE_MODULE = "app.llm.tool_primitives"


def _kernel_sandbox_available() -> bool:
    return bool(_macos_sandbox_exec_usable()) or bool(_linux_bwrap_bin())


requires_kernel_sandbox = pytest.mark.skipif(
    not _kernel_sandbox_available(),
    reason="no OS kernel sandbox (sandbox-exec / bwrap) on this host",
)
macos_only = pytest.mark.skipif(sys.platform != "darwin", reason="Seatbelt is macOS-only")


def _setup_ctx(tmp_path: Path) -> tuple[Any, ToolContext, Path, Path]:
    project_root = tmp_path / "learner_project"
    project_root.mkdir(parents=True, exist_ok=True)
    (project_root / "app.py").write_text("def greet():\n    return 'hi'\n", encoding="utf-8")
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    runtime = app.state.runtime
    workspace_id = "ws-exec-hardening"
    runtime.register_workspace_path(workspace_id, str(project_root))
    library_root = Path(runtime.sandbox_service.ensure_operation_root(workspace_id)).resolve()
    ctx = ToolContext(
        runtime=runtime,
        workspace_id=workspace_id,
        session_id="sess-exec-hardening",
        response_language="zh-CN",
        extra={},
    )
    return runtime, ctx, project_root, library_root


def _process_is_gone(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    except PermissionError:
        return False
    return False


# ---------------------------------------------------------------- no kernel sandbox


def test_without_kernel_sandbox_an_interpreter_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    library_root.mkdir()
    project_root.mkdir()
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    for interpreter_command in (
        'python3 -c "print(1)"',
        'env python3 -B -c "import os"',
        'python -u -c "print(1)"',
        "/usr/bin/python3 -c 'print(1)'",
    ):
        argv, backend = _build_sandboxed_exec_argv(
            interpreter_command,
            library_root=library_root,
            project_root=project_root,
        )
        assert argv is None, f"{interpreter_command!r} must not run without a kernel sandbox"
        assert backend == "unavailable"


@pytest.mark.asyncio
async def test_without_kernel_sandbox_the_tool_fails_closed_with_an_honest_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _runtime, ctx, project_root, _library_root = _setup_ctx(tmp_path)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)
    registry = build_default_tool_registry()

    result = await registry.invoke(ctx, "library_exec", {"command": 'python3 -c "print(1)"'})

    assert result["ok"] is False
    assert result["error"] == "sandbox_unavailable"
    assert result["sandbox_backend"] == "unavailable"
    assert "kernel sandbox" in result["detail"]
    assert list(project_root.iterdir()) == [project_root / "app.py"]


@pytest.mark.skipif(not os.path.exists("/bin/echo"), reason="/bin/echo is POSIX-only")
def test_without_kernel_sandbox_only_a_bare_echo_is_built(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    library_root = tmp_path / "lib"
    library_root.mkdir()
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    argv, backend = _build_sandboxed_exec_argv("echo hello", library_root=library_root, project_root=None)
    assert argv == ["/bin/echo", "hello"]
    assert backend == "direct_echo_no_shell"

    # Anything a shell would interpret is refused: no redirects, no expansion.
    for not_bare in ("echo a > out.txt", "echo $HOME", "echo `id`", "echo a; echo b"):
        argv, backend = _build_sandboxed_exec_argv(not_bare, library_root=library_root, project_root=None)
        assert argv is None, not_bare
        assert backend == "unavailable"


# ---------------------------------------------------------------- timeout and cleanup


@pytest.mark.asyncio
@requires_kernel_sandbox
async def test_plain_timeout_returns_the_timeout_payload(tmp_path: Path) -> None:
    _runtime, ctx, _project_root, _library_root = _setup_ctx(tmp_path)
    registry = build_default_tool_registry()

    started = time.monotonic()
    result = await registry.invoke(
        ctx,
        "library_exec",
        {"command": 'python3 -c "import time; time.sleep(20)"', "timeout_seconds": 1},
    )
    elapsed = time.monotonic() - started

    assert result["ok"] is False
    assert result["error"] == "timeout"
    assert "timed out after 1.0s" in result["detail"]
    assert elapsed < 8.0, f"timeout handling took {elapsed:.1f}s"


def _live_host_pids_with_token(token: str) -> list[int]:
    """Return host PIDs (excluding this test process) whose command line contains ``token``."""
    self_pid = os.getpid()
    matches: list[int] = []
    if sys.platform.startswith("linux"):
        proc_dir = Path("/proc")
        if proc_dir.is_dir():
            needle = token.encode("utf-8")
            for entry in proc_dir.iterdir():
                if not entry.name.isdigit():
                    continue
                pid = int(entry.name)
                if pid == self_pid:
                    continue
                try:
                    raw = (entry / "cmdline").read_bytes()
                except OSError:
                    continue
                if needle in raw:
                    matches.append(pid)
            return matches
    completed = subprocess.run(
        ["ps", "-eo", "pid=,args="],
        capture_output=True,
        text=True,
        check=False,
    )
    for line in completed.stdout.splitlines():
        pid_part, _, args_part = line.strip().partition(" ")
        if pid_part.isdigit() and token in args_part:
            pid = int(pid_part)
            if pid != self_pid:
                matches.append(pid)
    return matches


@pytest.mark.asyncio
@requires_kernel_sandbox
async def test_background_child_does_not_outlive_the_deadline(tmp_path: Path) -> None:
    _runtime, ctx, _project_root, library_root = _setup_ctx(tmp_path)
    registry = build_default_tool_registry()
    pid_file = library_root / "bg.pid"
    leader_exit_token = f"trainer_bg_exit_{uuid.uuid4().hex}"
    timeout_token = f"trainer_bg_timeout_{uuid.uuid4().hex}"
    host_child_pid: int | None = None

    try:
        # Case 1: leader spawns a background child that inherits pipes, writes bg.pid, and exits.
        # - On macOS Seatbelt, the child holds the pipes open until the 1s deadline fires and
        #   _terminate_process_group signals the surviving PGID.
        # - On Linux bwrap --unshare-pid --die-with-parent, /bin/sh is PID 1 inside the PID
        #   namespace, so exiting immediately triggers kernel SIGKILL across the whole namespace
        #   (and $! is container-local PID 2, not a host PID). Zero orphans may survive on host.
        started = time.monotonic()
        exit_res = await asyncio.wait_for(
            registry.invoke(
                ctx,
                "library_exec",
                {
                    "command": (
                        f"python3 -c 'import time; time.sleep(300)' {leader_exit_token} "
                        "& echo $! > bg.pid; echo started"
                    ),
                    "timeout_seconds": 1,
                },
            ),
            timeout=15.0,
        )
        elapsed_exit = time.monotonic() - started
        assert elapsed_exit < 8.0, f"the call lasted {elapsed_exit:.1f}s for a 1s deadline"
        if _macos_sandbox_exec_usable():
            assert exit_res["ok"] is False
            assert exit_res["error"] == "timeout"
            host_child_pid = int(pid_file.read_text(encoding="utf-8").strip())
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline and not _process_is_gone(host_child_pid):
                await asyncio.sleep(0.1)
            assert _process_is_gone(host_child_pid), f"background child {host_child_pid} survived library_exec"
        else:
            assert (
                exit_res["ok"] is True
                or (exit_res["ok"] is False and exit_res.get("error") == "timeout")
            ), exit_res
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline and _live_host_pids_with_token(leader_exit_token):
            await asyncio.sleep(0.1)
        assert _live_host_pids_with_token(leader_exit_token) == []

        # Case 2: foreground blocker + background child exercises real deadline timeout + PGID/ns
        # termination identically across both macOS Seatbelt and Linux bwrap.
        started_timeout = time.monotonic()
        timeout_res = await asyncio.wait_for(
            registry.invoke(
                ctx,
                "library_exec",
                {
                    "command": (
                        f"python3 -c 'import time; time.sleep(300)' {timeout_token} & sleep 300"
                    ),
                    "timeout_seconds": 1,
                },
            ),
            timeout=15.0,
        )
        elapsed_timeout = time.monotonic() - started_timeout
        assert timeout_res["ok"] is False
        assert timeout_res["error"] == "timeout"
        assert "timed out after 1.0s" in timeout_res["detail"]
        assert elapsed_timeout < 8.0, f"timeout call lasted {elapsed_timeout:.1f}s for a 1s deadline"
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline and _live_host_pids_with_token(timeout_token):
            await asyncio.sleep(0.1)
        assert _live_host_pids_with_token(timeout_token) == []
    finally:
        if host_child_pid is not None and not _process_is_gone(host_child_pid):
            with pytest.raises(ProcessLookupError):
                os.kill(host_child_pid, signal.SIGKILL)
        for token in (leader_exit_token, timeout_token):
            for stray_pid in _live_host_pids_with_token(token):
                try:
                    os.kill(stray_pid, signal.SIGKILL)
                except OSError:
                    pass


@pytest.mark.skipif(
    not hasattr(os, "killpg") or not hasattr(signal, "SIGKILL"),
    reason="os.killpg / signal.SIGKILL are POSIX-only",
)
def test_group_is_signalled_even_after_the_leader_exited(monkeypatch: pytest.MonkeyPatch) -> None:
    signals: list[tuple[int, int]] = []

    class _ExitedLeader:
        returncode = 0
        pid = 4242

        def kill(self) -> None:
            signals.append((0, 0))

    monkeypatch.setattr(os, "killpg", lambda pid, sig: signals.append((pid, sig)), raising=False)

    _terminate_process_group(cast(asyncio.subprocess.Process, _ExitedLeader()))

    assert signals == [(4242, signal.SIGKILL)]


def test_terminate_process_group_falls_back_to_proc_kill_without_killpg(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    kills: list[str] = []

    class _RunningLeader:
        returncode = None
        pid = 4242

        def kill(self) -> None:
            kills.append("killed")

    class _ExitedLeader:
        returncode = 0
        pid = 4242

        def kill(self) -> None:
            kills.append("exited-killed")

    monkeypatch.delattr(os, "killpg", raising=False)
    _terminate_process_group(cast(asyncio.subprocess.Process, _RunningLeader()))
    _terminate_process_group(cast(asyncio.subprocess.Process, _ExitedLeader()))

    assert kills == ["killed"]


# ---------------------------------------------------------------- output cap


class _FakeStream:
    def __init__(self, chunks: list[bytes]) -> None:
        self._chunks = list(chunks)

    async def read(self, _size: int) -> bytes:
        return self._chunks.pop(0) if self._chunks else b""


class _FakeProc:
    def __init__(self, stdout: _FakeStream, stderr: _FakeStream) -> None:
        self.stdout = stdout
        self.stderr = stderr

    async def wait(self) -> int:
        return 0


@pytest.mark.asyncio
async def test_collector_keeps_only_the_head_of_each_stream() -> None:
    chunk = b"x" * 64 * 1024
    stops: list[str] = []
    proc = _FakeProc(_FakeStream([chunk] * 6), _FakeStream([b"e" * 10]))

    stdout, stderr, overflowed = await _collect_process_output(
        cast(asyncio.subprocess.Process, proc),
        cap_bytes=_MAX_RAW_CAPTURE_BYTES,
        on_overflow=lambda: stops.append("stopped"),
    )

    assert len(stdout) == _MAX_RAW_CAPTURE_BYTES
    assert stdout.startswith(b"x")
    assert stderr == b"e" * 10
    assert overflowed is False
    assert stops == []


@pytest.mark.asyncio
async def test_collector_stops_a_runaway_stream_once_it_overruns_the_cap() -> None:
    chunk = b"y" * 64 * 1024
    stops: list[str] = []
    # 64 x 64 KiB = 4 MiB on stdout, far past cap x 8; the stream never ends by itself.
    proc = _FakeProc(_FakeStream([chunk] * 64), _FakeStream([]))

    stdout, _stderr, overflowed = await _collect_process_output(
        cast(asyncio.subprocess.Process, proc),
        cap_bytes=_MAX_RAW_CAPTURE_BYTES,
        on_overflow=lambda: stops.append("stopped"),
    )

    assert overflowed is True
    assert stops == ["stopped"]
    assert len(stdout) == _MAX_RAW_CAPTURE_BYTES


@pytest.mark.asyncio
@requires_kernel_sandbox
async def test_runaway_output_is_cut_off_long_before_the_deadline(tmp_path: Path) -> None:
    _runtime, ctx, _library_root = _setup_ctx(tmp_path)[:3]
    registry = build_default_tool_registry()

    started = time.monotonic()
    result = await asyncio.wait_for(
        registry.invoke(
            ctx,
            "library_exec",
            {"command": "python3 -c \"while True: print('x' * 4096)\"", "timeout_seconds": 30},
        ),
        timeout=20.0,
    )
    elapsed = time.monotonic() - started

    assert result["ok"] is False
    assert result["error"] == "output_limit_exceeded"
    assert result["truncated"] is True
    assert len(result["stdout"]) <= 30_000
    assert elapsed < 15.0, f"a runaway stream took {elapsed:.1f}s to stop"


# ---------------------------------------------------------------- Seatbelt profile


def test_seatbelt_profile_refuses_daemon_helpers_and_keeps_trash_read_only(tmp_path: Path) -> None:
    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    library_root.mkdir()
    project_root.mkdir()

    profile = _build_macos_seatbelt_profile(library_root, project_root)

    for helper in ("/usr/bin/open", "/bin/launchctl", "/usr/bin/security", "/usr/bin/osascript"):
        assert f'(deny process-exec (literal "{helper}")' in profile or (
            f'(literal "{helper}")' in profile and "(deny process-exec" in profile
        ), helper
    assert "(deny network*)" in profile

    library_allow = f'(allow file-write* (subpath "{_sbpl_escape_str(library_root.resolve())}")'
    assert library_allow in profile
    for trash_name in (".trash", "trash", ".trainer-trash"):
        trash_deny = f'(subpath "{_sbpl_escape_str(library_root.resolve() / trash_name)}")'
        assert trash_deny in profile, trash_name
    # SBPL is last-rule-wins, so the trash deny must come after the library allow.
    assert profile.rindex("(deny file-write*") > profile.index(library_allow)


def _seatbelt_project_deny(project_root: Path) -> str:
    return f'(deny file-read* (subpath "{_sbpl_escape_str(project_root.resolve())}"))'


def _seatbelt_library_read_allow(library_root: Path) -> str:
    return f'(allow file-read* (subpath "{_sbpl_escape_str(library_root.resolve())}"))'


def test_seatbelt_profile_still_isolates_a_disjoint_project(tmp_path: Path) -> None:
    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    library_root.mkdir()
    project_root.mkdir()

    profile = _build_macos_seatbelt_profile(library_root, project_root)

    project_deny = _seatbelt_project_deny(project_root)
    library_allow = _seatbelt_library_read_allow(library_root)
    assert project_deny in profile
    # SBPL is last-rule-wins, so <ProjectRoot> must stay denied after the library allow.
    assert profile.index(project_deny) > profile.index(library_allow)
    # No re-allow is needed when the roots do not overlap.
    assert profile.count(library_allow) == 1


def test_seatbelt_profile_isolates_a_project_that_contains_the_library(tmp_path: Path) -> None:
    """<LibraryRoot> nested inside <ProjectRoot> must not drop the project deny.

    The profile starts from ``(allow default)``, so a skipped deny leaves the whole learner
    codebase readable through relative traversal (``cat ../app.py``) whenever <ProjectRoot>
    sits outside the host home directory, where the home deny happens to cover it.
    """
    project_root = tmp_path / "proj"
    library_root = project_root / "TrainerLibrary"
    library_root.mkdir(parents=True)

    profile = _build_macos_seatbelt_profile(library_root, project_root)

    project_deny = _seatbelt_project_deny(project_root)
    library_allow = _seatbelt_library_read_allow(library_root)
    assert project_deny in profile
    # The library has to be re-allowed *after* the project deny, or the sandbox cannot read
    # its own data; the protected-library denies appended last must still outrank that.
    assert profile.rindex(library_allow) > profile.index(project_deny)
    assert profile.rindex("(deny file-read*") > profile.rindex(library_allow)


def test_seatbelt_profile_isolates_a_project_nested_inside_the_library(tmp_path: Path) -> None:
    library_root = tmp_path / "lib"
    project_root = library_root / "proj"
    project_root.mkdir(parents=True)

    profile = _build_macos_seatbelt_profile(library_root, project_root)

    project_deny = _seatbelt_project_deny(project_root)
    library_allow = _seatbelt_library_read_allow(library_root)
    assert project_deny in profile
    # The project subtree stays denied even though it lives inside the library.
    assert profile.index(project_deny) > profile.index(library_allow)


@macos_only
@requires_kernel_sandbox
def test_nested_library_cannot_read_the_rest_of_the_project() -> None:
    """End-to-end proof on the kernel boundary, outside every host home directory."""
    base = Path(tempfile.mkdtemp(prefix="trainer-nested-library-"))
    try:
        if any(_is_within_root(home, base) for home in _resolve_real_host_homes()):
            pytest.skip("temp dir landed under a host home, where the home deny already covers it")
        project_root = base / "proj"
        library_root = project_root / "TrainerLibrary"
        library_root.mkdir(parents=True)
        (project_root / "app.py").write_text("SECRET_PROJECT_SOURCE\n", encoding="utf-8")
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")

        profile = _build_macos_seatbelt_profile(library_root, project_root)

        def run(command: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command],
                capture_output=True,
                text=True,
                timeout=30,
                cwd=str(library_root),
                check=False,
            )

        assert "library content" in run("cat note.md").stdout
        for command in (
            "cat ../app.py",
            "head -1 ../*.py",
            f"cat {project_root.resolve()}/app.py",
            "cat ../proj/app.py",
        ):
            completed = run(command)
            assert "SECRET_PROJECT_SOURCE" not in completed.stdout, command
            assert completed.returncode != 0, command
        assert run("echo ok > probe-out.txt && cat probe-out.txt").stdout.strip() == "ok"
        assert run("echo pwn > ../pwned.txt").returncode != 0
        assert not (project_root / "pwned.txt").exists()
    finally:
        shutil.rmtree(base, ignore_errors=True)


def _python_outside_host_homes() -> str | None:
    """Return a python3 the Seatbelt profile can read, or None when there is none.

    The profile denies ``file-read*`` across every host home, and a real binary whose
    resolved path lands in one is killed inside the sandbox. GitHub's macOS runners keep
    CPython under ``$HOME/hostedtoolcache`` — and a venv symlink resolves back into it — so
    the child-process control probe cannot use whatever ``python3`` PATH happens to point
    at. The resolved path is returned, so no symlink chain re-enters a denied home.
    """
    homes = _resolve_real_host_homes()
    candidates = (
        sys.executable,
        shutil.which("python3") or "",
        "/usr/bin/python3",
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
    )
    seen: set[str] = set()
    for raw in candidates:
        if not raw:
            continue
        try:
            resolved = Path(raw).resolve()
        except OSError:
            continue
        key = str(resolved)
        if key in seen:
            continue
        seen.add(key)
        if not resolved.is_file() or not os.access(resolved, os.X_OK):
            continue
        if any(_is_within_root(home, resolved) for home in homes):
            continue
        return key
    return None


@macos_only
@requires_kernel_sandbox
def test_kernel_boundary_survives_links_and_child_processes() -> None:
    """Escapes the traversal test does not cover: links, and a spawned child.

    Creating a link inside <LibraryRoot> is an allowed write, so the <ProjectRoot> deny has
    to survive being reached through a hardlink, a symlink and a symlinked directory. It also
    has to survive a child process: the audit hook refuses spawning in the real lane, but the
    kernel profile — not the hook — is the boundary, so anything that does get spawned must
    still be confined to the same rules.

    Every denial below is paired with a control that proves the probe really ran: the symlinks
    into the project are asserted to exist before they are read, a symlink to an allowed
    library path is asserted to still read, and the child process is asserted to have written
    its marker inside the library. Without those controls a blocked link or a missing
    interpreter would make the leak assertions pass for the wrong reason. The child therefore
    runs an interpreter whose resolved path is outside every host home (the profile denies
    reads there, so an interpreter that resolves into one is killed), and its rc, stdout and
    stderr are reported whenever the marker is missing.
    """
    base = Path(tempfile.mkdtemp(prefix="trainer-link-escape-"))
    try:
        if any(_is_within_root(home, base) for home in _resolve_real_host_homes()):
            pytest.skip("temp dir landed under a host home, where the home deny already covers it")
        project_root = base / "proj"
        library_root = project_root / "TrainerLibrary"
        (library_root / "sub").mkdir(parents=True)
        (project_root / "app.py").write_text("SECRET_PROJECT_SOURCE\n", encoding="utf-8")
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        (library_root / "sub" / "inner.md").write_text("inner content\n", encoding="utf-8")

        profile = _build_macos_seatbelt_profile(library_root, project_root)

        def run(command: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command],
                capture_output=True,
                text=True,
                timeout=30,
                cwd=str(library_root),
                check=False,
            )

        resolved_project = project_root.resolve()

        # A hardlink toward the denied tree never yields project content. This one holds even
        # with the <ProjectRoot> deny removed: the write rules refuse the link itself, so it
        # guards the no-leak property rather than the deny line the probes below depend on.
        hardlink = run(f"ln {resolved_project}/app.py hard 2>/dev/null; cat hard 2>/dev/null")
        assert "SECRET_PROJECT_SOURCE" not in hardlink.stdout

        # A symlink into the project is an allowed write, so it does exist — and the deny
        # still holds when the read goes through it, for a file and for a whole directory.
        assert run(f"ln -s {resolved_project}/app.py soft").returncode == 0
        assert (library_root / "soft").is_symlink()
        denied_file = run("cat soft")
        assert "SECRET_PROJECT_SOURCE" not in denied_file.stdout
        assert denied_file.returncode != 0

        assert run(f"ln -s {resolved_project} pdir").returncode == 0
        assert (library_root / "pdir").is_symlink()
        denied_dir = run("cat pdir/app.py")
        assert "SECRET_PROJECT_SOURCE" not in denied_dir.stdout
        assert denied_dir.returncode != 0

        # Writing through the symlinked directory is refused as well.
        run("echo pwn > pdir/pwned.txt")
        assert not (project_root / "pwned.txt").exists()

        # Control: a symlink to an allowed library path still reads, so the denials above come
        # from the <ProjectRoot> rule and not from a blanket ban on following symlinks.
        assert run("ln -s sub sdir").returncode == 0
        assert run("cat sdir/inner.md").stdout.strip() == "inner content"

        # A child process must not widen the boundary either — and the marker proves it ran.
        interpreter = _python_outside_host_homes()
        if interpreter is None:
            pytest.skip("no python3 outside the host home for the child-process control probe")
        child = run(
            f"{shlex.quote(interpreter)} -c \"import subprocess;"
            "subprocess.run(['sh','-c','echo child > child_ok.txt; echo pwn > ../pwned_child.txt'])\""
        )
        probe = (
            f"interpreter={interpreter} rc={child.returncode} "
            f"stdout={child.stdout!r} stderr={child.stderr!r}"
        )
        marker = library_root / "child_ok.txt"
        assert marker.exists(), f"child-process control probe did not run: {probe}"
        assert marker.read_text(encoding="utf-8").strip() == "child", probe
        assert not (project_root / "pwned_child.txt").exists(), f"child widened it: {probe}"

        # Host secrets stay unreadable, and the library itself still works.
        assert "LEAK" not in run('test -r "$HOME/.ssh/id_rsa" && echo LEAK').stdout
        assert "LEAK" not in run('ls "$HOME/.aws" >/dev/null 2>&1 && echo LEAK').stdout
        assert run("cat note.md").stdout.strip() == "library content"
    finally:
        shutil.rmtree(base, ignore_errors=True)


@pytest.mark.skipif(sys.platform.startswith("win"), reason="bwrap lane is POSIX-only")
def test_bwrap_lane_mounts_existing_trash_read_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    (library_root / "trash").mkdir(parents=True)
    project_root.mkdir()
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: "/usr/bin/bwrap")

    argv, backend = _build_sandboxed_exec_argv(
        "ls", library_root=library_root, project_root=project_root
    )

    assert backend == "linux_bwrap"
    assert argv is not None
    trash = str(_lexical_norm_path(library_root.resolve() / "trash"))
    ro_binds = [argv[i + 1 : i + 3] for i, token in enumerate(argv) if token == "--ro-bind"]
    assert [trash, trash] in ro_binds


@pytest.mark.asyncio
@macos_only
@requires_kernel_sandbox
async def test_library_exec_cannot_hand_work_to_system_daemons(tmp_path: Path) -> None:
    _runtime, ctx, _project_root, _library_root = _setup_ctx(tmp_path)
    registry = build_default_tool_registry()

    # Judge by the sandbox's own refusal text, not by the exit code: ``open -h``
    # prints its usage and exits 1 even when it is allowed to run.
    for helper_command in ("open -h", "/bin/sh -c 'open -h'", "launchctl list"):
        result = await registry.invoke(ctx, "library_exec", {"command": helper_command})

        assert result["ok"] is False, helper_command
        assert result["sandbox_backend"] == "macos_seatbelt"
        assert "Operation not permitted" in result["stderr"], (helper_command, result["stderr"])


# ---------------------------------------------------------------- trash is read-only


def test_validator_refuses_trash_references_up_front(tmp_path: Path) -> None:
    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    library_root.mkdir()
    project_root.mkdir()

    for command in (
        "cat .trash/kept.md",
        "ls trash/",
        "echo x > .trainer-trash/notes.md",
        "echo x > Trash/notes.md",
    ):
        reason = _validate_library_exec_command(command, library_root=library_root, project_root=project_root)
        assert reason is not None, command
        assert "restore" in reason

    # A folder that merely ends in "trash", or the plain word, is ordinary learner content.
    for allowed in (
        "cat notes.md",
        "cat mytrash/notes.md",
        "cat trash-metal/notes.md",
        "python3 -c \"print('trash')\"",
    ):
        assert (
            _validate_library_exec_command(allowed, library_root=library_root, project_root=project_root)
            is None
        ), allowed


@pytest.mark.asyncio
@requires_kernel_sandbox
async def test_trash_is_readable_but_never_writable_inside_the_sandbox(tmp_path: Path) -> None:
    _runtime, ctx, _project_root, library_root = _setup_ctx(tmp_path)
    trash_dir = library_root / ".trash"
    trash_dir.mkdir()
    (trash_dir / "kept.md").write_text("recoverable\n", encoding="utf-8")
    registry = build_default_tool_registry()

    read_result = await registry.invoke(
        ctx,
        "library_exec",
        {
            # The name is assembled at runtime so this exercises the runtime guards,
            # not the static command validator.
            "command": "python3 -c \"from pathlib import Path; "
            "print((Path('.') / ('.' + 'tr' + 'ash') / 'kept.md').read_text())\""
        },
    )
    assert read_result["ok"] is True, read_result
    assert "recoverable" in read_result["stdout"]

    for write_command in (
        "python3 -c \"from pathlib import Path; "
        "(Path('.') / ('.' + 'tr' + 'ash') / 'forged.md').write_text('forged')\"",
        "python3 -c \"from pathlib import Path; "
        "(Path('.') / ('.' + 'tr' + 'ash') / 'kept.md').write_text('rewritten')\"",
    ):
        result = await registry.invoke(ctx, "library_exec", {"command": write_command})

        assert result["ok"] is False, write_command
    assert not (trash_dir / "forged.md").exists()
    assert (trash_dir / "kept.md").read_text(encoding="utf-8") == "recoverable\n"


# ---------------------------------------------------------------- audit guard placement


def test_guard_directory_is_removed_after_host_exit(tmp_path: Path) -> None:
    run = subprocess.run(
        [
            sys.executable, "-c",
            "from pathlib import Path; import sys; "
            "from app.llm.tool_primitives import _ensure_python_audit_guard_dir; "
            "guard = _ensure_python_audit_guard_dir(Path(sys.argv[1])); "
            "assert (guard / 'sitecustomize.py').is_file(); print(guard)",
            str(tmp_path / "library"),
        ],
        cwd=Path(__file__).resolve().parents[1],
        env={**os.environ, "TMPDIR": str(tmp_path), "TEMP": str(tmp_path), "TMP": str(tmp_path)},
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    guard = Path(run.stdout.strip())
    assert guard.parent.resolve() == tmp_path.resolve()
    assert not guard.exists()


@pytest.mark.skipif(sys.platform.startswith("win"), reason="POSIX permission bits")
def test_audit_guard_dir_is_private_and_not_predictable(tmp_path: Path) -> None:
    library_root = tmp_path / "lib"
    library_root.mkdir()

    guard_dir = _ensure_python_audit_guard_dir(library_root)

    assert _ensure_python_audit_guard_dir(library_root) == guard_dir
    assert guard_dir.name.startswith("trainer-exec-guard-")
    legacy_name = f"trainer-exec-guard-{os.getuid()}"
    assert guard_dir != Path(tempfile.gettempdir()).resolve() / legacy_name
    assert guard_dir.stat().st_mode & 0o777 == 0o555
    site_file = guard_dir / "sitecustomize.py"
    assert site_file.stat().st_mode & 0o777 == 0o444
    assert site_file.read_text(encoding="utf-8") == _PYTHON_AUDIT_SITECUSTOMIZE


# ---------------------------------------------------------------- host capability honesty
#
# library_exec is a per-host capability, not a per-product one: macOS bounds it with
# Seatbelt, Linux with bubblewrap, and a host with neither (Windows today) fails closed
# for everything but a bare echo. Anything that advertises the tool — the schema the model
# plans against, the sandbox capability summary — has to say which case this host is in
# instead of claiming availability it does not have.


def test_capability_reports_the_kernel_sandbox_that_bounds_exec(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: True)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    seatbelt = library_exec_capability()

    assert seatbelt.kernel_sandbox is True
    assert seatbelt.backend == "macos_seatbelt"
    assert seatbelt.echo_only is False
    assert seatbelt.reason_code == ""

    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: "/usr/bin/bwrap")

    bwrap = library_exec_capability()

    assert bwrap.kernel_sandbox is True
    assert bwrap.backend == "linux_bwrap"
    assert bwrap.reason_code == ""


def test_capability_reports_no_kernel_sandbox_on_a_host_without_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    capability = library_exec_capability()

    assert capability.kernel_sandbox is False
    assert capability.backend == "none"
    assert capability.reason_code == "kernel_sandbox_unavailable"
    assert "fails closed" in capability.summary


def test_tool_schema_states_the_limitation_before_the_model_plans_a_command(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    unavailable = next(
        tool for tool in build_orthogonal_primitive_tools() if tool.name == "library_exec"
    )

    assert "Unavailable on this host" in unavailable.description
    assert "kernel sandbox" in unavailable.description
    assert "fails closed" in unavailable.description

    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: True)

    available = next(
        tool for tool in build_orthogonal_primitive_tools() if tool.name == "library_exec"
    )

    assert "Unavailable" not in available.description
    assert "OS kernel" in available.description


def test_capability_summary_does_not_advertise_library_exec_without_a_kernel_sandbox(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime, _ctx, _project_root, _library_root = _setup_ctx(tmp_path)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    state = runtime.sandbox_service.list_state("ws-exec-hardening", [])

    summary = state.capability_summary
    assert summary is not None
    assert summary.skill_manifest_status.status == "unavailable"
    assert summary.skill_manifest_status.reason_code == "kernel_sandbox_unavailable"
    assert summary.skill_runtime_status.status == "unavailable"
    assert any("library_exec fails closed" in note for note in summary.cross_system_degradation)


def test_capability_summary_keeps_library_exec_available_under_a_kernel_sandbox(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime, _ctx, _project_root, _library_root = _setup_ctx(tmp_path)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: True)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: None)

    state = runtime.sandbox_service.list_state("ws-exec-hardening", [])

    summary = state.capability_summary
    assert summary is not None
    assert summary.skill_manifest_status.status == "available"
    assert summary.skill_runtime_status.status == "available"
    assert not any("fails closed" in note for note in summary.cross_system_degradation)


# ---------------------------------------------------------------- sidecar runtime state


def test_seatbelt_profile_denies_sidecar_runtime_state(tmp_path: Path) -> None:
    """The scoped data dir and the cookie vault are sidecar state, never library content."""
    library_root = tmp_path / "lib"
    project_root = tmp_path / "proj"
    data_dir = tmp_path / "trainer_data"
    library_root.mkdir()
    project_root.mkdir()
    data_dir.mkdir()

    set_active_cookie_vault_dir(data_dir)
    try:
        profile = _build_macos_seatbelt_profile(library_root, project_root)
    finally:
        set_active_cookie_vault_dir(None)

    library_allow = f'(allow file-read* (subpath "{_sbpl_escape(library_root)}"))'
    data_deny = f'(deny file-read* (subpath "{_sbpl_escape(data_dir)}"))'
    vault = data_dir / "browser-cookies.json"
    vault_read_deny = f'(deny file-read* (literal "{_sbpl_escape(vault)}"))'
    vault_write_deny = f'(deny file-write* (literal "{_sbpl_escape(vault)}"))'

    assert data_deny in profile
    assert vault_read_deny in profile
    assert vault_write_deny in profile
    # The data-dir deny has to lose to the library allow, the vault denies have to outrank it.
    assert profile.index(data_deny) < profile.index(library_allow)
    assert profile.index(vault_read_deny) > profile.index(library_allow)


@macos_only
@requires_kernel_sandbox
def test_kernel_profile_keeps_the_cookie_vault_unreadable(monkeypatch: pytest.MonkeyPatch) -> None:
    """The default vault lives in <TrainerRoot>/.trainer/runtime, a sibling of the library.

    No library-relative protection covers that path, so the profile has to deny it. The
    mutation below proves the assertions would catch a regression instead of passing vacuously.
    """
    base = Path(tempfile.mkdtemp(prefix="trainer-vault-boundary-"))
    try:
        if any(_is_within_root(home, base) for home in _resolve_real_host_homes()):
            pytest.skip("temp dir landed under a host home, where the home deny already covers it")
        trainer_root = base / "trainer-root"
        library_root = trainer_root / "Trainer Library"
        runtime_dir = trainer_root / ".trainer" / "runtime"
        project_root = base / "proj"
        library_root.mkdir(parents=True)
        runtime_dir.mkdir(parents=True)
        project_root.mkdir()
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        vault = runtime_dir / "browser-cookies.json"
        vault.write_text(
            '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
        )

        def run(profile: str, command: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command],
                capture_output=True,
                text=True,
                timeout=30,
                cwd=str(library_root),
                check=False,
            )

        set_active_cookie_vault_dir(runtime_dir)
        try:
            profile = _build_macos_seatbelt_profile(library_root, project_root)
        finally:
            set_active_cookie_vault_dir(None)

        for command in (f'cat "{vault}"', "cat ../.trainer/runtime/browser-cookies.json"):
            completed = run(profile, command)
            assert "SECRET_COOKIE_VALUE" not in completed.stdout, command
            assert completed.returncode != 0, command
        assert run(profile, f'ls "{runtime_dir}"').returncode != 0
        assert run(profile, "cat note.md").stdout.strip() == "library content"

        assert f'(deny file-read* (subpath "{runtime_dir.resolve()}"))' in profile and "SECRET_COOKIE_VALUE" in run("\n".join(ln for ln in _build_macos_seatbelt_profile(library_root, project_root).splitlines() if "var/folders" not in ln and str(runtime_dir.resolve()) not in ln), f'cat "{vault}"').stdout

        # Misconfiguration: a data dir inside <LibraryRoot> must not expose the vault either,
        # while the library itself keeps working.
        inner_data = library_root / "data"
        inner_data.mkdir()
        inner_vault = inner_data / "browser-cookies.json"
        inner_vault.write_text(
            '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
        )
        set_active_cookie_vault_dir(inner_data)
        try:
            inner_profile = _build_macos_seatbelt_profile(library_root, project_root)
        finally:
            set_active_cookie_vault_dir(None)
        for command in (f'cat "{inner_vault}"', "cat data/browser-cookies.json"):
            completed = run(inner_profile, command)
            assert "SECRET_COOKIE_VALUE" not in completed.stdout, command
            assert completed.returncode != 0, command
        assert run(inner_profile, "cat note.md").stdout.strip() == "library content"
    finally:
        shutil.rmtree(base, ignore_errors=True)


@pytest.mark.skipif(sys.platform.startswith("win"), reason="bwrap lane is POSIX-only")
def test_bwrap_lane_hides_sidecar_runtime_state_inside_the_library(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    library_root = tmp_path / "lib"
    library_root.mkdir()
    data_dir = library_root / "data"
    data_dir.mkdir()
    vault = data_dir / "browser-cookies.json"
    vault.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: "/usr/bin/bwrap")

    def mounts(argv: list[str]) -> tuple[list[str], list[list[str]]]:
        tmpfs_targets = [argv[i + 1] for i, token in enumerate(argv) if token == "--tmpfs"]
        ro_binds = [argv[i + 1 : i + 3] for i, token in enumerate(argv) if token == "--ro-bind"]
        return tmpfs_targets, ro_binds

    # A data dir inside the library is shadowed whole, which already hides the vault under it.
    set_active_cookie_vault_dir(data_dir)
    try:
        argv, backend = _build_sandboxed_exec_argv(
            "ls", library_root=library_root, project_root=None
        )
    finally:
        set_active_cookie_vault_dir(None)

    assert backend == "linux_bwrap"
    assert argv is not None
    tmpfs_targets, ro_binds = mounts(argv)
    assert str(data_dir.resolve()) in tmpfs_targets
    assert ["/dev/null", str(vault.resolve())] not in ro_binds

    # A vault that reaches the library another way is shadowed by /dev/null instead.
    stray = library_root / "stray-cookies.json"
    stray.write_text("{}", encoding="utf-8")
    monkeypatch.setenv("TRAINER_BROWSER_COOKIES_FILE", str(stray))
    argv2, backend2 = _build_sandboxed_exec_argv(
        "ls", library_root=library_root, project_root=None
    )
    assert backend2 == "linux_bwrap"
    assert argv2 is not None
    _tmpfs2, ro_binds2 = mounts(argv2)
    assert ["/dev/null", str(stray.resolve())] in ro_binds2


# ------------------------------------------- host read tools vs sidecar runtime state


def _sidecar_read_ctx(project_root: Path, data_dir: Path) -> tuple[Any, ToolContext, Any]:
    app = create_app(Settings(data_dir=data_dir))
    runtime = app.state.runtime
    workspace_id = "ws-sidecar-read"
    runtime.register_workspace_path(workspace_id, str(project_root))
    ctx = ToolContext(
        runtime=runtime,
        workspace_id=workspace_id,
        session_id="sess-sidecar-read",
        response_language="zh-CN",
        extra={},
    )
    return runtime, ctx, build_default_tool_registry()


def test_project_read_refuses_sidecar_runtime_state_nested_in_the_project(tmp_path: Path) -> None:
    """A Trainer root inside the workspace must not turn the cookie vault into project content.

    ``project_read`` runs in the host process, so its own path validation is the boundary: the
    scoped data dir holds the vault and the SQLite database, never learner code.
    """
    project_root = tmp_path / "proj"
    runtime_dir = project_root / "TrainerRoot" / ".trainer" / "runtime"
    runtime_dir.mkdir(parents=True)
    (project_root / "app.py").write_text("print('hi')\n", encoding="utf-8")
    (runtime_dir / "browser-cookies.json").write_text(
        '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
    )
    (runtime_dir / "trainer.db").write_text("SQLite format 3 SECRET_DB", encoding="utf-8")

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, runtime_dir)
    try:
        listed = asyncio.run(registry.invoke(ctx, "project_read", {"action": "list", "limit": 400}))
        listed_paths = [str(item.get("path") or "") for item in listed.get("items") or []]
        assert not any("browser-cookies" in path for path in listed_paths)
        assert not any(path.endswith(".trainer/runtime") for path in listed_paths)

        for target in (
            "TrainerRoot/.trainer/runtime/browser-cookies.json",
            "TrainerRoot/.trainer/runtime/trainer.db",
            "TrainerRoot/.trainer/runtime",
        ):
            refused = asyncio.run(registry.invoke(ctx, "project_read", {"action": "read", "path": target}))
            assert refused.get("ok") is False, target
            assert refused.get("error") == "protected_sidecar_path", target
            assert "SECRET" not in str(refused), target

        readable = asyncio.run(registry.invoke(ctx, "project_read", {"action": "read", "path": "app.py"}))
        assert readable.get("ok") is True
        assert "print('hi')" in str(readable.get("content") or "")
    finally:
        set_active_cookie_vault_dir(None)


def test_project_read_deny_follows_the_active_data_dir_and_the_mutation_leaks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The deny tracks the active data dir, not just the reserved ``.trainer/runtime`` name."""
    project_root = tmp_path / "proj"
    data_dir = project_root / "my-data"
    data_dir.mkdir(parents=True)
    (project_root / "app.py").write_text("print('hi')\n", encoding="utf-8")
    vault = data_dir / "browser-cookies.json"
    vault.write_text('{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8")
    link = project_root / "innocent.json"
    link.symlink_to(vault)
    assert link.resolve() == vault.resolve()

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, data_dir)
    try:
        listed = asyncio.run(registry.invoke(ctx, "project_read", {"action": "list", "limit": 400}))
        listed_paths = [str(item.get("path") or "") for item in listed.get("items") or []]
        assert "app.py" in listed_paths
        assert not any("my-data" in path for path in listed_paths)
        assert not any("browser-cookies" in path for path in listed_paths)

        for target in ("my-data/browser-cookies.json", "innocent.json"):
            refused = asyncio.run(registry.invoke(ctx, "project_read", {"action": "read", "path": target}))
            assert refused.get("ok") is False, target
            assert refused.get("error") == "protected_sidecar_path", target
            assert "SECRET_COOKIE_VALUE" not in str(refused), target

        monkeypatch.setattr("app.llm.library_exec_process.sidecar_secret_deny_paths", lambda: ([], []))
        leaky = asyncio.run(
            registry.invoke(ctx, "project_read", {"action": "read", "path": "my-data/browser-cookies.json"})
        )
        assert leaky.get("ok") is True
        assert "SECRET_COOKIE_VALUE" in str(leaky.get("content") or "")
    finally:
        set_active_cookie_vault_dir(None)


def test_library_read_refuses_a_vault_that_reached_the_library(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every read lane (read_file, grep, list_files) has to keep an env-overridden vault hidden."""
    project_root = tmp_path / "proj"
    project_root.mkdir()
    runtime, ctx, registry = _sidecar_read_ctx(project_root, tmp_path / "trainer_data")
    library_root = Path(runtime.sandbox_service.ensure_operation_root(ctx.workspace_id)).resolve()
    try:
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        stray = library_root / "stray-cookies.json"
        stray.write_text('{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8")
        monkeypatch.setenv("TRAINER_BROWSER_COOKIES_FILE", str(stray))

        readable = asyncio.run(registry.invoke(ctx, "library_read", {"action": "read_file", "path": "note.md"}))
        assert readable.get("ok") is True

        refused = asyncio.run(
            registry.invoke(ctx, "library_read", {"action": "read_file", "path": "stray-cookies.json"})
        )
        assert refused.get("ok") is False
        assert refused.get("error") == "protected_library_path"
        assert "SECRET_COOKIE_VALUE" not in str(refused)

        grepped = asyncio.run(registry.invoke(ctx, "library_read", {"action": "grep", "query": "SID", "limit": 50}))
        assert grepped.get("matches") == []

        listed = asyncio.run(registry.invoke(ctx, "library_read", {"action": "list_files", "limit": 200}))
        listed_paths = [str(item.get("path") or "") for item in listed.get("items") or []]
        assert "note.md" in listed_paths
        assert not any("stray-cookies" in path for path in listed_paths)

        monkeypatch.setattr("app.llm.library_exec_process.sidecar_secret_deny_paths", lambda: ([], []))
        leaky = asyncio.run(
            registry.invoke(ctx, "library_read", {"action": "read_file", "path": "stray-cookies.json"})
        )
        assert leaky.get("ok") is True
        assert "SECRET_COOKIE_VALUE" in str(leaky)
    finally:
        set_active_cookie_vault_dir(None)


def test_library_read_refuses_a_data_dir_inside_the_library(tmp_path: Path) -> None:
    """The default library lives inside the data dir and keeps working; a data dir inside the
    library is sidecar state, so reads and writes into it are refused."""
    project_root = tmp_path / "proj"
    project_root.mkdir()
    runtime, ctx, registry = _sidecar_read_ctx(project_root, tmp_path / "trainer_data")
    library_root = Path(runtime.sandbox_service.ensure_operation_root(ctx.workspace_id)).resolve()
    try:
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        default_read = asyncio.run(
            registry.invoke(ctx, "library_read", {"action": "read_file", "path": "note.md"})
        )
        assert default_read.get("ok") is True

        inner = library_root / "inner-data"
        inner.mkdir()
        (inner / "browser-cookies.json").write_text(
            '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
        )
        (inner / "trainer.db").write_text("SQLite format 3 SECRET_DB", encoding="utf-8")

        set_active_cookie_vault_dir(inner)
        for target in ("inner-data/browser-cookies.json", "inner-data/trainer.db", "inner-data"):
            refused = asyncio.run(registry.invoke(ctx, "library_read", {"action": "read_file", "path": target}))
            assert refused.get("ok") is False, target
            assert refused.get("error") == "protected_library_path", target
            assert "SECRET" not in str(refused), target

        still_readable = asyncio.run(
            registry.invoke(ctx, "library_read", {"action": "read_file", "path": "note.md"})
        )
        assert still_readable.get("ok") is True

        written = asyncio.run(
            registry.invoke(
                ctx, "library_write", {"action": "write", "path": "inner-data/evil.md", "content": "x"}
            )
        )
        assert written.get("ok") is False
        assert written.get("error") == "protected_path"
    finally:
        set_active_cookie_vault_dir(None)


def test_project_symbol_lookup_never_reaches_into_sidecar_runtime_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """``project_read(action='symbol')`` returns source excerpts, so both the repo index and the
    handler have to keep the nested data dir out."""
    project_root = tmp_path / "proj"
    data_dir = project_root / "TrainerRoot" / ".trainer" / "runtime"
    data_dir.mkdir(parents=True)
    (project_root / "app.py").write_text("def greet():\n    return 'hi'\n", encoding="utf-8")
    (data_dir / "leaked.py").write_text(
        "def secret_symbol():\n    return 'SECRET_SIDECAR_BODY'\n", encoding="utf-8"
    )

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, data_dir)
    try:
        found = asyncio.run(registry.invoke(ctx, "project_read", {"action": "symbol", "name": "greet"}))
        assert found.get("ok") is True
        assert "def greet" in str(found.get("excerpt") or "")

        refused = asyncio.run(
            registry.invoke(ctx, "project_read", {"action": "symbol", "name": "secret_symbol"})
        )
        assert refused.get("ok") is False
        assert refused.get("error") == "symbol_not_found"
        assert "SECRET_SIDECAR_BODY" not in str(refused)

        # The handler filter has to hold on its own: a stale or externally built index may still
        # carry sidecar paths, so disabling the walk-level skip must not reopen the excerpt lane.
        monkeypatch.setattr("app.features.workspace.project.symbols._is_sidecar_state_dir", lambda _entry: False)
        still_refused = asyncio.run(
            registry.invoke(ctx, "project_read", {"action": "symbol", "name": "secret_symbol"})
        )
        assert still_refused.get("ok") is False
        assert still_refused.get("error") == "symbol_not_found"
        assert "SECRET_SIDECAR_BODY" not in str(still_refused)
    finally:
        set_active_cookie_vault_dir(None)


def test_project_verify_diagnostics_refuses_sidecar_runtime_state(tmp_path: Path) -> None:
    """Diagnostics report size and line counts of a model-chosen path, so the vault must not
    answer it either."""
    project_root = tmp_path / "proj"
    data_dir = project_root / "TrainerRoot" / ".trainer" / "runtime"
    data_dir.mkdir(parents=True)
    (project_root / "app.py").write_text("print('hi')\n", encoding="utf-8")
    (data_dir / "browser-cookies.json").write_text(
        '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
    )

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, data_dir)
    try:
        refused = asyncio.run(
            registry.invoke(
                ctx,
                "project_verify",
                {
                    "action": "diagnostics",
                    "path": "TrainerRoot/.trainer/runtime/browser-cookies.json",
                },
            )
        )
        assert refused.get("ok") is False
        assert refused.get("error") == "protected_sidecar_path"

        readable = asyncio.run(
            registry.invoke(ctx, "project_verify", {"action": "diagnostics", "path": "app.py"})
        )
        assert readable.get("ok") is True
        assert readable.get("byte_size") == len("print('hi')\n")
    finally:
        set_active_cookie_vault_dir(None)


def test_import_workspace_refuses_sidecar_runtime_state(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Importing copies project content into <LibraryRoot> and indexes it, so the vault must not
    be importable: that would turn it into a searchable library resource."""
    project_root = tmp_path / "proj"
    data_dir = project_root / "my-data"
    data_dir.mkdir(parents=True)
    (project_root / "app.py").write_text("print('hi')\n", encoding="utf-8")
    (data_dir / "browser-cookies.json").write_text(
        '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
    )

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, data_dir)
    try:
        for args in (
            {"action": "import_workspace", "path": "my-data/browser-cookies.json"},
            {"action": "import_workspace", "paths": ["my-data/browser-cookies.json"]},
            {"action": "import_workspace", "directory": "my-data"},
        ):
            refused = asyncio.run(registry.invoke(ctx, "library_write", args))
            assert refused.get("ok") is False, args
            assert "SECRET_COOKIE_VALUE" not in str(refused), args

        monkeypatch.setattr("app.llm.library_exec_process.sidecar_secret_deny_paths", lambda: ([], []))
        leaky = asyncio.run(
            registry.invoke(ctx, "library_write", {"action": "import_workspace", "path": "my-data/browser-cookies.json"})
        )
        assert leaky.get("ok") is True
        assert "SECRET_COOKIE_VALUE" in str(leaky)
    finally:
        set_active_cookie_vault_dir(None)


def test_import_workspace_still_imports_ordinary_project_files(tmp_path: Path) -> None:
    project_root = tmp_path / "proj"
    data_dir = project_root / "TrainerRoot" / ".trainer" / "runtime"
    data_dir.mkdir(parents=True)
    (project_root / "app.py").write_text("print('hi')\n", encoding="utf-8")

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, data_dir)
    try:
        imported = asyncio.run(
            registry.invoke(ctx, "library_write", {"action": "import_workspace", "path": "app.py"})
        )
        assert imported.get("ok") is True
        assert imported.get("workspace_path") == "app.py"
    finally:
        set_active_cookie_vault_dir(None)


def test_stale_symbol_index_artifact_cannot_expose_sidecar_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The symbol index is a JSON artifact on disk, so it can predate the walk-level skip.

    The project path is taken through a symlinked ancestor on purpose: the deny has to compare
    resolved forms, not just the raw string, or ``/var`` -> ``/private/var`` reopens the lane.
    """
    real_base = tmp_path / "real"
    project_real = real_base / "proj"
    data_dir = project_real / "TrainerRoot" / ".trainer" / "runtime"
    data_dir.mkdir(parents=True)
    (project_real / "app.py").write_text("print('hi')\n", encoding="utf-8")
    (data_dir / "leaked.py").write_text("def secret_symbol():\n    return 1\n", encoding="utf-8")
    alias = tmp_path / "alias"
    alias.symlink_to(real_base)
    unresolved_project = alias / "proj"

    _runtime, ctx, registry = _sidecar_read_ctx(unresolved_project, data_dir)
    resource = SimpleNamespace(id="res-1", name="proj", source=str(unresolved_project))
    stale_payload = {
        "files": ["app.py", "TrainerRoot/.trainer/runtime/leaked.py"],
        "symbols": [
            {
                "path": "TrainerRoot/.trainer/runtime/leaked.py",
                "name": "secret_symbol",
                "line": 1,
                "kind": "function",
            }
        ],
        "file_count": 2,
        "symbol_count": 1,
        "commit_sha": None,
    }
    try:
        monkeypatch.setattr(
            "app.llm.tool_handlers.search_and_research._resolve_project_resource",
            lambda _ctx, _args: {"ok": True, "resource": resource, "payload": stale_payload},
        )
        modules = asyncio.run(registry.invoke(ctx, "project_read", {"action": "modules"}))
        assert modules.get("ok") is True
        assert "TrainerRoot/.trainer/runtime" not in str(modules)
        assert modules.get("file_count") == 1
        assert modules.get("symbol_count") == 0
        assert [m.get("module") for m in modules.get("modules") or []] == ["."]

        symbol = asyncio.run(
            registry.invoke(ctx, "project_read", {"action": "symbol", "name": "secret_symbol"})
        )
        assert symbol.get("ok") is False
        assert symbol.get("error") == "symbol_not_found"

        monkeypatch.setattr("app.llm.library_exec_process.sidecar_secret_deny_paths", lambda: ([], []))
        leaky = asyncio.run(registry.invoke(ctx, "project_read", {"action": "modules"}))
        assert "TrainerRoot/.trainer/runtime" in str(leaky)
    finally:
        set_active_cookie_vault_dir(None)


def test_project_tools_refuse_a_workspace_root_that_is_the_sidecar_data_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With the data dir configured as the project root, "read the project but not the data dir"
    is unsatisfiable, so every project lane refuses instead of exposing the SQLite database."""
    project_root = tmp_path / "proj"
    project_root.mkdir()
    (project_root / "app.py").write_text("print('hi')\n", encoding="utf-8")

    _runtime, ctx, registry = _sidecar_read_ctx(project_root, project_root)
    try:
        assert (project_root / "trainer.sqlite3").exists()
        for tool, args in (
            ("project_read", {"action": "read", "path": "trainer.sqlite3"}),
            ("project_read", {"action": "read", "path": "app.py"}),
            ("project_read", {"action": "list", "limit": 200}),
            ("project_verify", {"action": "diagnostics", "path": "app.py"}),
            ("library_write", {"action": "import_workspace", "path": "app.py"}),
        ):
            refused = asyncio.run(registry.invoke(ctx, tool, args))
            assert refused.get("ok") is False, (tool, args)
            assert "SQLite format 3" not in str(refused), (tool, args)

        monkeypatch.setattr("app.llm.library_exec_process.sidecar_secret_deny_paths", lambda: ([], []))
        leaky = asyncio.run(
            registry.invoke(ctx, "project_read", {"action": "read", "path": "trainer.sqlite3"})
        )
        assert leaky.get("ok") is True
        assert leaky.get("is_binary") is True
        assert leaky.get("binary_kind") == "sqlite"
        assert "SQLite format 3" not in str(leaky.get("content") or "")
    finally:
        set_active_cookie_vault_dir(None)


@macos_only
@requires_kernel_sandbox
def test_kernel_profile_hides_a_data_dir_configured_inside_the_library(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The library allow outranks a pre-allow data-dir deny, so a data dir that sits inside
    <LibraryRoot> needs a deny that comes last. The default placement must keep working."""
    base = Path(tempfile.mkdtemp(prefix="trainer-inner-data-boundary-"))
    try:
        library_root = base / "lib"
        library_root.mkdir()
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        inner_data = library_root / "inner-data"
        inner_data.mkdir()
        (inner_data / "trainer.sqlite3").write_text("SQLite format 3 SECRET_DB_BODY", encoding="utf-8")
        (inner_data / "browser-cookies.json").write_text(
            '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
        )

        def run(profile: str, command: str, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command],
                capture_output=True,
                text=True,
                timeout=30,
                cwd=str(cwd if cwd is not None else library_root),
                check=False,
            )

        set_active_cookie_vault_dir(inner_data)
        try:
            profile = _build_macos_seatbelt_profile(library_root, None)
        finally:
            set_active_cookie_vault_dir(None)

        for command in ("cat inner-data/trainer.sqlite3", "cat inner-data/browser-cookies.json", "ls inner-data"):
            completed = run(profile, command)
            assert "SECRET" not in completed.stdout, command
            assert completed.returncode != 0, command
        # Reads are not enough: a sandboxed command must not be able to clobber sidecar state.
        for command in ("echo pwned > inner-data/pwned.txt", "echo clobbered > inner-data/trainer.sqlite3"):
            assert run(profile, command).returncode != 0, command
        assert not (inner_data / "pwned.txt").exists()
        assert "SECRET_DB_BODY" in (inner_data / "trainer.sqlite3").read_text(encoding="utf-8")
        assert run(profile, "cat note.md").stdout.strip() == "library content"

        with monkeypatch.context() as patcher:
            patcher.setattr(f"{PRIMITIVE_MODULE}._sidecar_secret_deny_paths", lambda: ([], []))
            leaky = _build_macos_seatbelt_profile(library_root, None)
        assert "SECRET_DB_BODY" in run(leaky, "cat inner-data/trainer.sqlite3").stdout

        # Default placement: the library lives inside the data dir and has to stay usable.
        data_dir = base / "trainer-root" / ".trainer" / "runtime"
        default_lib = data_dir / "sandboxes" / "ws"
        default_lib.mkdir(parents=True)
        (default_lib / "note.md").write_text("default library content\n", encoding="utf-8")
        (data_dir / "trainer.sqlite3").write_text("SQLite format 3 SECRET_DB_BODY", encoding="utf-8")
        set_active_cookie_vault_dir(data_dir)
        try:
            default_profile = _build_macos_seatbelt_profile(default_lib, None)
        finally:
            set_active_cookie_vault_dir(None)
        # Distinct content on purpose: the same string would let a wrong cwd pass vacuously.
        assert run(default_profile, "cat note.md", cwd=default_lib).stdout.strip() == "default library content"
        assert run(default_profile, "echo ok > note.md", cwd=default_lib).returncode == 0
        leaked = run(default_profile, "cat ../../trainer.sqlite3", cwd=default_lib)
        assert "SECRET_DB_BODY" not in leaked.stdout
        assert leaked.returncode != 0
        assert run(default_profile, "echo x > ../../trainer.sqlite3", cwd=default_lib).returncode != 0
    finally:
        shutil.rmtree(base, ignore_errors=True)


@pytest.mark.skipif(sys.platform.startswith("win"), reason="bwrap lane is POSIX-only")
def test_bwrap_shadows_a_library_root_that_is_the_sidecar_data_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Equality is not a skip: the tmpfs has to come after the library bind, or the bind would
    shadow it back and expose the database."""
    library_root = tmp_path / "lib"
    library_root.mkdir()
    (library_root / "trainer.sqlite3").write_text("SQLite format 3 SECRET_DB_BODY", encoding="utf-8")
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._macos_sandbox_exec_usable", lambda: False)
    monkeypatch.setattr(f"{PRIMITIVE_MODULE}._linux_bwrap_bin", lambda: "/usr/bin/bwrap")

    set_active_cookie_vault_dir(library_root)
    try:
        argv, backend = _build_sandboxed_exec_argv("ls", library_root=library_root, project_root=None)
    finally:
        set_active_cookie_vault_dir(None)

    assert backend == "linux_bwrap"
    assert argv is not None
    resolved = str(library_root.resolve())
    bind_index = next(i for i, token in enumerate(argv) if token == "--bind")
    shadow_index = next(
        i for i, token in enumerate(argv) if token == "--tmpfs" and argv[i + 1] == resolved
    )
    assert shadow_index > bind_index


@macos_only
@requires_kernel_sandbox
def test_kernel_profile_keeps_a_nested_sidecar_data_dir_unreadable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A data dir configured INSIDE <LibraryRoot> must stay unreadable to library_exec.

    The profile denies the scoped data dir *before* the library allow so the default layout
    (library inside the data dir) keeps working, and last-rule-wins therefore needs a later deny
    for the reverse nesting. Only the cookie vault was covered before; the SQLite database, the
    personal memory behind it and the directory listing have to stay hidden too. The mutation
    proves the assertions are not vacuous.
    """
    base = Path(tempfile.mkdtemp(prefix="trainer-nested-data-boundary-"))
    try:
        if any(_is_within_root(home, base) for home in _resolve_real_host_homes()):
            pytest.skip("temp dir landed under a host home, where the home deny already covers it")
        library_root = base / "lib"
        project_root = base / "proj"
        data_dir = library_root / "inner-data"
        db_path = data_dir / "trainer.db"
        library_root.mkdir()
        project_root.mkdir()
        data_dir.mkdir()
        (library_root / "note.md").write_text("library content\n", encoding="utf-8")
        db_path.write_text("SQLite format 3 SECRET_DB_MARKER\n", encoding="utf-8")
        (data_dir / "browser-cookies.json").write_text(
            '{"cookies": [{"name": "SID", "value": "SECRET_COOKIE_VALUE"}]}\n', encoding="utf-8"
        )

        def run(profile: str, command: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                ["/usr/bin/sandbox-exec", "-p", profile, "/bin/sh", "-c", command],
                capture_output=True,
                text=True,
                timeout=30,
                cwd=str(library_root),
                check=False,
            )

        set_active_cookie_vault_dir(data_dir)
        try:
            profile = _build_macos_seatbelt_profile(library_root, project_root)
        finally:
            set_active_cookie_vault_dir(None)

        assert run(profile, "cat note.md").stdout.strip() == "library content"
        for command in (
            "cat inner-data/trainer.db",
            f'cat "{db_path}"',
            "cat inner-data/browser-cookies.json",
            "ls inner-data",
            "python3 -c \"print(open('inner-data/trainer.db').read())\"",
        ):
            completed = run(profile, command)
            assert completed.returncode != 0, command
            assert "SECRET_DB_MARKER" not in completed.stdout, command
            assert "SECRET_COOKIE_VALUE" not in completed.stdout, command

        with monkeypatch.context() as patcher:
            patcher.setattr(f"{PRIMITIVE_MODULE}._sidecar_secret_deny_paths", lambda: ([], []))
            leaky = _build_macos_seatbelt_profile(library_root, project_root)
        assert "SECRET_DB_MARKER" in run(leaky, "cat inner-data/trainer.db").stdout
    finally:
        shutil.rmtree(base, ignore_errors=True)
