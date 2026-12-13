from __future__ import annotations

import argparse
import ctypes
import logging
import os
import secrets
import signal
import stat
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the Trainer FastAPI sidecar.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--reload", action="store_true")
    return parser.parse_args(argv)


def _parse_parent_pid(raw: str | None) -> int | None:
    if not raw:
        return None
    try:
        pid = int(raw.strip())
    except ValueError:
        return None
    if pid <= 0 or pid == os.getpid():
        return None
    return pid


def _win32_kernel32() -> Any | None:
    win_dll = getattr(ctypes, "WinDLL", None)
    if win_dll is None:
        return None
    kernel32 = win_dll("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    kernel32.WaitForSingleObject.restype = ctypes.c_uint32
    kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
    kernel32.CloseHandle.restype = ctypes.c_int
    kernel32.GetFileType.argtypes = [ctypes.c_void_p]
    kernel32.GetFileType.restype = ctypes.c_uint32
    return kernel32


def _is_parent_alive(parent_pid: int) -> bool:
    if sys.platform == "win32":
        kernel32 = _win32_kernel32()
        if kernel32 is None:
            return True
        synchronize = 0x00100000
        wait_object_0 = 0x00000000
        error_access_denied = 5
        handle = kernel32.OpenProcess(synchronize, 0, parent_pid)
        if not handle:
            get_last_error = getattr(ctypes, "get_last_error", None)
            if callable(get_last_error) and get_last_error() == error_access_denied:
                return True
            return False
        try:
            return int(kernel32.WaitForSingleObject(handle, 0)) != wait_object_0
        finally:
            kernel32.CloseHandle(handle)
    if os.getppid() == parent_pid:
        return True
    try:
        os.kill(parent_pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _stdin_pipe_fd() -> int | None:
    try:
        fd = sys.stdin.fileno()
    except (AttributeError, OSError, ValueError):
        return None
    if sys.platform == "win32":
        try:
            import msvcrt

            kernel32 = _win32_kernel32()
            if kernel32 is None:
                return None
            file_type_pipe = 3
            handle = msvcrt.get_osfhandle(fd)
            return (
                fd
                if int(kernel32.GetFileType(ctypes.c_void_p(handle))) == file_type_pipe
                else None
            )
        except OSError:
            return None
    try:
        return fd if stat.S_ISFIFO(os.fstat(fd).st_mode) else None
    except OSError:
        return None


def _trigger_parent_death_exit(grace_seconds: float = 3.0) -> None:
    """Ask the sidecar to exit cleanly once its parent host dies, then force-exit."""
    try:
        target_signal = signal.SIGTERM if sys.platform != "win32" else signal.SIGINT
        signal.raise_signal(target_signal)
    except (OSError, ValueError):
        pass
    deadline = time.monotonic() + max(0.0, grace_seconds)
    while time.monotonic() < deadline:
        time.sleep(0.05)
    os._exit(0)


def start_parent_watchdog(
    parent_pid: int | None = None,
    *,
    watch_stdin: bool | None = None,
    stdin_fd: int | None = None,
    poll_interval: float = 1.0,
    on_parent_exit: Callable[[], None] | None = None,
) -> threading.Event | None:
    """Watch the parent Extension Host via stdin EOF and PID liveness.

    Starts daemon threads only when the launcher is given a parent PID or
    stdin-watch opt-in, so standalone/manual CLI runs stay unaffected.
    """
    resolved_pid = (
        parent_pid
        if parent_pid is not None
        else _parse_parent_pid(os.environ.get("TRAINER_PARENT_PID"))
    )
    resolved_watch_stdin = (
        watch_stdin
        if watch_stdin is not None
        else os.environ.get("TRAINER_PARENT_WATCH_STDIN") == "1"
    )
    resolved_stdin_fd = (
        stdin_fd
        if stdin_fd is not None
        else (_stdin_pipe_fd() if resolved_watch_stdin else None)
    )
    if resolved_pid is None and resolved_stdin_fd is None:
        return None

    stop_event = threading.Event()
    triggered = threading.Event()
    fire_lock = threading.Lock()
    callback = on_parent_exit or _trigger_parent_death_exit

    def fire_once() -> None:
        with fire_lock:
            if stop_event.is_set() or triggered.is_set():
                return
            triggered.set()
            stop_event.set()
        callback()

    if resolved_stdin_fd is not None:
        def _watch_stdin(fd: int) -> None:
            while not stop_event.is_set():
                try:
                    chunk = os.read(fd, 1)
                except OSError:
                    fire_once()
                    return
                if not chunk:
                    fire_once()
                    return

        threading.Thread(
            target=_watch_stdin,
            args=(resolved_stdin_fd,),
            name="trainer-parent-stdin-watchdog",
            daemon=True,
        ).start()

    if resolved_pid is not None:
        interval = max(0.02, poll_interval)
        # When spawned directly by the Extension Host on POSIX, reparenting
        # (os.getppid() changing away from resolved_pid) proves parent death
        # immediately, even if the dead parent is a zombie or its PID is reused.
        is_direct_parent = sys.platform != "win32" and os.getppid() == resolved_pid

        def _watch_pid(pid: int) -> None:
            while not stop_event.is_set():
                if (is_direct_parent and os.getppid() != pid) or not _is_parent_alive(pid):
                    fire_once()
                    return
                stop_event.wait(interval)

        threading.Thread(
            target=_watch_pid,
            args=(resolved_pid,),
            name="trainer-parent-pid-watchdog",
            daemon=True,
        ).start()

    return stop_event


def ensure_production_sidecar_token(*, reload_mode: bool = False) -> str:
    """Ensure production sidecar launches fail closed when TRAINER_SIDECAR_TOKEN is unset."""
    existing = os.environ.get("TRAINER_SIDECAR_TOKEN", "").strip()
    if existing:
        return existing
    if reload_mode or os.environ.get("TRAINER_ALLOW_UNAUTHENTICATED_DEV") == "1":
        return ""
    generated = secrets.token_urlsafe(32)
    os.environ["TRAINER_SIDECAR_TOKEN"] = generated
    logging.getLogger("trainer.sidecar").warning(
        "TRAINER_SIDECAR_TOKEN was unset; generated an ephemeral per-instance token (fail-closed)."
    )
    return generated


def main(argv: list[str] | None = None) -> None:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--pdf-worker" in argv:
        # Handle --pdf-worker BEFORE importing uvicorn/FastAPI/app.main so the
        # isolated PDF worker starts lean and no import can write to binary stdout.
        from app.features.library.resources.pdf_worker import main as pdf_worker_main

        raise SystemExit(pdf_worker_main())
    if "--standalone" in argv:
        # The study sidecar without an editor (see app.standalone): everything
        # after the flag is that mode's own command line. Imported here, lazily,
        # so the packaged binary carries it too.
        from app.standalone import main as standalone_main

        raise SystemExit(standalone_main(argv[argv.index("--standalone") + 1 :]))
    # Parse CLI flags before importing uvicorn/FastAPI/app.main so --help and
    # argument errors exit immediately without loading hundreds of modules.
    args = parse_args(argv)
    ensure_production_sidecar_token(reload_mode=bool(args.reload))
    import uvicorn

    from app.main import create_app

    watchdog_stop = start_parent_watchdog()
    server_root = Path(__file__).resolve().parent
    try:
        if args.reload:
            uvicorn.run(
                "app.main:create_app",
                factory=True,
                host=args.host,
                port=args.port,
                log_level="info",
                timeout_graceful_shutdown=1,
                reload=True,
                reload_dirs=[str(server_root)],
            )
            return
        # Pin pure-asyncio + h11 + ws=none in production so uvicorn skips dynamic
        # probing of optional native extensions (uvloop/httptools/websockets/watchfiles).
        uvicorn.run(
            create_app(),
            host=args.host,
            port=args.port,
            log_level="info",
            loop="asyncio",
            http="h11",
            ws="none",
            timeout_graceful_shutdown=1,
        )
    finally:
        if watchdog_stop is not None:
            watchdog_stop.set()


if __name__ == "__main__":
    main()
