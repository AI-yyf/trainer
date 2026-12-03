"""The sidecar launcher, as the packaged binary runs it.

``run_sidecar.py --standalone …`` hands everything after the flag to the
standalone study mode, so an installed build can run without an editor and
without a Python environment in front of it.
"""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

import pytest

SERVER_ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = SERVER_ROOT / "run_sidecar.py"


def load_launcher():
    sys.path.insert(0, str(SERVER_ROOT))
    spec = importlib.util.spec_from_file_location("run_sidecar_launcher", LAUNCHER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_standalone_flag_hands_the_rest_of_the_command_line_to_that_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    launcher = load_launcher()
    import app.standalone

    seen: list[list[str]] = []
    monkeypatch.setattr(
        app.standalone, "main", lambda argv: seen.append(list(argv)) or 3
    )
    with pytest.raises(SystemExit) as exit_info:
        launcher.main(
            [
                "--host",
                "127.0.0.1",
                "--standalone",
                "--root",
                str(tmp_path / "study"),
                "--name",
                "Proofs",
                "--port",
                "34905",
            ]
        )

    assert exit_info.value.code == 3, "the mode's own exit status is passed through"
    # Only what followed the flag: the mode has its own --host and --port.
    assert seen == [["--root", str(tmp_path / "study"), "--name", "Proofs", "--port", "34905"]]


def test_without_the_flag_the_launcher_still_parses_its_own_arguments() -> None:
    launcher = load_launcher()
    args = launcher.parse_args(["--host", "127.0.0.1", "--port", "8765"])
    assert (args.host, args.port, args.reload) == ("127.0.0.1", 8765, False)


def test_the_standalone_mode_is_reachable_through_the_launcher_help() -> None:
    launcher = load_launcher()
    with pytest.raises(SystemExit) as exit_info:
        launcher.main(["--standalone", "--help"])
    assert exit_info.value.code == 0


def test_the_packaged_binary_names_the_standalone_module() -> None:
    bundle_script = SERVER_ROOT.parent / "extension" / "scripts" / "bundle-sidecar-binary.mjs"
    assert '"app.standalone"' in bundle_script.read_text(encoding="utf-8")


def test_parent_watchdog_triggers_immediately_on_stdin_pipe_eof() -> None:
    import os
    import threading

    launcher = load_launcher()
    read_fd, write_fd = os.pipe()
    fired = threading.Event()
    fire_count = 0

    def on_exit() -> None:
        nonlocal fire_count
        fire_count += 1
        fired.set()

    stop_event = launcher.start_parent_watchdog(
        parent_pid=None,
        watch_stdin=True,
        stdin_fd=read_fd,
        on_parent_exit=on_exit,
    )
    assert stop_event is not None
    try:
        assert not fired.is_set()
        os.close(write_fd)
        assert fired.wait(timeout=2.0), "watchdog must fire promptly on stdin pipe EOF"
        assert fire_count == 1
    finally:
        stop_event.set()
        os.close(read_fd)


def test_parent_watchdog_triggers_when_parent_pid_is_gone(monkeypatch: pytest.MonkeyPatch) -> None:
    import threading

    launcher = load_launcher()
    alive_state = {"alive": True}
    monkeypatch.setattr(launcher, "_is_parent_alive", lambda _pid: alive_state["alive"])
    fired = threading.Event()

    stop_event = launcher.start_parent_watchdog(
        parent_pid=424242,
        watch_stdin=False,
        poll_interval=0.02,
        on_parent_exit=fired.set,
    )
    assert stop_event is not None
    try:
        assert not fired.wait(timeout=0.06)
        alive_state["alive"] = False
        assert fired.wait(timeout=2.0), "watchdog must fire once parent PID disappears"
    finally:
        stop_event.set()


def test_parent_watchdog_subprocess_exits_when_host_stdin_pipe_closes() -> None:
    import os
    import subprocess

    script = (
        "import time, run_sidecar; "
        "run_sidecar.start_parent_watchdog(poll_interval=0.05); "
        "print('READY', flush=True); "
        "time.sleep(30)"
    )
    env = dict(os.environ)
    env["TRAINER_PARENT_PID"] = str(os.getpid())
    env["TRAINER_PARENT_WATCH_STDIN"] = "1"
    proc = subprocess.Popen(
        [sys.executable, "-c", script],
        cwd=str(SERVER_ROOT),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
        text=True,
    )
    try:
        assert proc.stdout is not None and proc.stdin is not None
        ready_line = proc.stdout.readline().strip()
        assert ready_line == "READY"
        # Simulate abrupt parent host death closing the stdin pipe.
        proc.stdin.close()
        exit_code = proc.wait(timeout=5.0)
        assert exit_code is not None
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5.0)


def test_pdf_worker_lazy_import_ordering_preserved() -> None:
    import subprocess

    probe = subprocess.run(
        [
            sys.executable,
            "-c",
            (
                "import sys, run_sidecar; "
                "assert 'uvicorn' not in sys.modules; "
                "assert 'app.main' not in sys.modules; "
                "assert 'fitz' not in sys.modules"
            ),
        ],
        cwd=str(SERVER_ROOT),
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert probe.returncode == 0, probe.stderr


def test_parent_watchdog_detects_posix_reparenting_even_if_pid_reused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import os
    import threading

    if sys.platform == "win32":
        pytest.skip("POSIX ppid reparenting check")

    launcher = load_launcher()
    ppid_state = {"ppid": 55555}
    monkeypatch.setattr(os, "getppid", lambda: ppid_state["ppid"])
    # Simulate a zombie or reused PID where os.kill(pid, 0) still reports alive.
    monkeypatch.setattr(launcher, "_is_parent_alive", lambda _pid: True)
    fired = threading.Event()

    stop_event = launcher.start_parent_watchdog(
        parent_pid=55555,
        watch_stdin=False,
        poll_interval=0.02,
        on_parent_exit=fired.set,
    )
    assert stop_event is not None
    try:
        assert not fired.wait(timeout=0.06)
        ppid_state["ppid"] = 1
        assert fired.wait(timeout=2.0), "watchdog must fire immediately on POSIX reparenting"
    finally:
        stop_event.set()


def test_parent_watchdog_fires_only_once_on_simultaneous_stdin_and_pid_triggers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import os
    import threading

    launcher = load_launcher()
    read_fd, write_fd = os.pipe()
    alive_state = {"alive": True}
    monkeypatch.setattr(launcher, "_is_parent_alive", lambda _pid: alive_state["alive"])
    fired = threading.Event()
    calls: list[int] = []
    calls_lock = threading.Lock()

    def on_exit() -> None:
        with calls_lock:
            calls.append(1)
        fired.set()

    stop_event = launcher.start_parent_watchdog(
        parent_pid=424243,
        watch_stdin=True,
        stdin_fd=read_fd,
        poll_interval=0.02,
        on_parent_exit=on_exit,
    )
    assert stop_event is not None
    try:
        alive_state["alive"] = False
        os.close(write_fd)
        assert fired.wait(timeout=2.0)
        # Allow both threads to settle and confirm strictly single firing.
        threading.Event().wait(0.08)
        assert len(calls) == 1
    finally:
        stop_event.set()
        os.close(read_fd)
