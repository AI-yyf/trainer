"""Process lifecycle for ``library_exec``: group termination and capped output collection.

Kept apart from the tool definitions: this is asyncio plumbing with no dependency on the
tool registry, the sandbox profiles or the command validator.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import signal
from collections.abc import Callable, Iterable
from pathlib import PurePosixPath

EXEC_READ_CHUNK_BYTES = 64 * 1024
# A stream is cut off (and its process group stopped) once it overruns the
# capture cap by this factor, instead of spinning until the deadline.
EXEC_OVERFLOW_FACTOR = 8
# How long to wait for a killed group's pipes to close. A child that left the
# group keeps them open, so this wait must be bounded.
EXEC_DRAIN_SECONDS = 2.0

PROTECTED_LIBRARY_SUBPATHS: tuple[str, ...] = (
    "Identity",
    ".trainer/runtime",
    ".trainer-runtime",
)
PROTECTED_LIBRARY_READ_DENY_SUBPATHS: tuple[str, ...] = (
    ".trainer/runtime",
    ".trainer-runtime",
)


def protected_library_relpath_reason(raw_path: str | None) -> str | None:
    """Return a rejection reason if a library-relative path targets protected storage."""
    normalized = str(raw_path or "").strip().replace("\\", "/")
    if not normalized:
        return None
    parts = [
        part.casefold()
        for part in PurePosixPath(normalized).parts
        if part not in {"", "."}
    ]
    if not parts:
        return None
    if parts[0] == "identity":
        return "Identity/ holds coach identity configuration and is read-only to library tools."
    if (len(parts) >= 2 and parts[0] == ".trainer" and parts[1] == "runtime") or (
        parts[0] == ".trainer-runtime"
    ):
        return ".trainer/runtime is protected sidecar storage and cannot be accessed or modified."
    return None


def protected_library_read_deny_reason(raw_path: str | None) -> str | None:
    """Return a rejection reason if a library-relative path targets private runtime storage."""
    normalized = str(raw_path or "").strip().replace("\\", "/")
    if not normalized:
        return None
    parts = [
        part.casefold()
        for part in PurePosixPath(normalized).parts
        if part not in {"", "."}
    ]
    if (len(parts) >= 2 and parts[0] == ".trainer" and parts[1] == "runtime") or (
        parts and parts[0] == ".trainer-runtime"
    ):
        return ".trainer/runtime is protected sidecar storage and cannot be read or listed."
    return None


# Host helpers that do their work through system daemons. The Seatbelt network
# deny cannot see that traffic (``open`` hands the URL to LaunchServices, the
# browser makes the request), and Keychain, pasteboard and launchd are no part
# of running a learner's script, so executing them is refused outright.
SEATBELT_BRIDGING_HELPERS: tuple[str, ...] = (
    "/usr/bin/open",
    "/usr/bin/osascript",
    "/bin/launchctl",
    "/usr/bin/launchctl",
    "/usr/bin/security",
    "/usr/bin/pbcopy",
    "/usr/bin/pbpaste",
    "/usr/bin/automator",
    "/usr/bin/shortcuts",
)


def terminate_process_group(proc: asyncio.subprocess.Process) -> None:
    # Signal the group even when the leader already exited: its background
    # children then still own the pgid, which keeps the id reserved and the
    # signal safe. Only a leader that is alive and unreachable through the
    # group needs the direct kill.
    killpg = getattr(os, "killpg", None)
    sigkill = getattr(signal, "SIGKILL", getattr(signal, "SIGTERM", 9))
    if callable(killpg) and proc.pid:
        with contextlib.suppress(ProcessLookupError, PermissionError, OSError, AttributeError):
            killpg(proc.pid, sigkill)
    if proc.pid and proc.returncode is None:
        with contextlib.suppress(ProcessLookupError, OSError):
            proc.kill()


async def abandon_process_group(
    proc: asyncio.subprocess.Process,
    collect_task: asyncio.Task[tuple[bytes, bytes, bool]],
) -> None:
    """Stop the process group and stop depending on its pipes.

    A child that left the group (``setsid``) keeps the pipes open, so the drain
    is bounded: after ``EXEC_DRAIN_SECONDS`` the collector is cancelled rather
    than awaited forever.
    """
    terminate_process_group(proc)
    try:
        if not collect_task.done():
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(asyncio.shield(collect_task), timeout=EXEC_DRAIN_SECONDS)
    finally:
        if not collect_task.done():
            collect_task.cancel()
            # Retrieve the outcome so a late failure never surfaces as an
            # "exception was never retrieved" warning at garbage collection.
            collect_task.add_done_callback(lambda task: task.cancelled() or task.exception())


async def collect_process_output(
    proc: asyncio.subprocess.Process,
    *,
    cap_bytes: int,
    on_overflow: Callable[[], None],
) -> tuple[bytes, bytes, bool]:
    """Read both pipes, retaining at most ``cap_bytes`` per stream.

    ``communicate()`` buffers everything a process writes before the caller can
    truncate it, so an accidental ``while True: print(...)`` grew the sidecar
    without bound until the deadline.  Here each stream keeps only its head; a
    stream that overruns the cap by ``EXEC_OVERFLOW_FACTOR`` stops the process
    group outright.  Returns ``(stdout, stderr, overflowed)`` once the process
    has exited and both pipes are closed.
    """
    overflowed = False

    async def _pump(stream: asyncio.StreamReader | None) -> bytes:
        nonlocal overflowed
        if stream is None:
            return b""
        kept: list[bytes] = []
        kept_bytes = 0
        seen_bytes = 0
        while True:
            chunk = await stream.read(EXEC_READ_CHUNK_BYTES)
            if not chunk:
                return b"".join(kept)
            seen_bytes += len(chunk)
            room = cap_bytes - kept_bytes
            if room > 0:
                kept.append(chunk[:room])
                kept_bytes += min(len(chunk), room)
            elif not overflowed and seen_bytes > cap_bytes * EXEC_OVERFLOW_FACTOR:
                overflowed = True
                on_overflow()

    stdout, stderr, _ = await asyncio.gather(_pump(proc.stdout), _pump(proc.stderr), proc.wait())
    return stdout, stderr, overflowed


def sbpl_deny_process_exec(paths: tuple[str, ...]) -> str:
    return "(deny process-exec {})".format(" ".join(f'(literal "{path}")' for path in paths))


def sbpl_deny_file_write_subpaths(escaped_subpaths: Iterable[str]) -> str:
    return "(deny file-write* {})".format(" ".join(f'(subpath "{path}")' for path in escaped_subpaths))


def sbpl_deny_file_read_subpaths(escaped_subpaths: Iterable[str]) -> str:
    return "(deny file-read* {})".format(" ".join(f'(subpath "{path}")' for path in escaped_subpaths))


PYTHON_AUDIT_SITECUSTOMIZE = '''"""Trainer C-level PEP 578 sys.addaudithook sandbox guard for library_exec."""
import os
import sys
from pathlib import Path

_LIB_ROOT = Path(os.environ.get("TRAINER_LIBRARY_ROOT", os.getcwd())).resolve()
_RAW_PROJ = os.environ.get("TRAINER_PROJECT_ROOT", "").strip()
_PROJ_ROOT = Path(_RAW_PROJ).resolve() if _RAW_PROJ else None
_SYS_READ_ROOTS = tuple(
    Path(p).resolve()
    for p in (
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/lib64",
        "/opt",
        "/Library",
        "/System",
        "/private/etc",
        "/etc",
        "/dev",
        "/var/select",
        "/private/var/select",
        sys.prefix,
        sys.base_prefix,
        sys.exec_prefix,
    )
    if os.path.exists(p)
)
_WRITE_FLAGS = (
    os.O_WRONLY
    | os.O_RDWR
    | getattr(os, "O_CREAT", 0)
    | getattr(os, "O_TRUNC", 0)
    | getattr(os, "O_APPEND", 0)
)

def _under(root: Path, target: Path) -> bool:
    try:
        target.relative_to(root)
        return True
    except ValueError:
        return False

def _resolve_arg(raw) -> Path | None:
    if isinstance(raw, int) or raw is None:
        return None
    try:
        p = Path(os.fsdecode(raw))
        if not p.is_absolute():
            p = Path(os.getcwd()) / p
        return p.resolve()
    except Exception:
        return None

def _under_casefold_parts(root: Path, target: Path, protected_parts: tuple[tuple[str, ...], ...]) -> tuple[str, ...] | None:
    try:
        rel_parts = tuple(part.casefold() for part in target.relative_to(root).parts)
    except ValueError:
        return None
    for protected in protected_parts:
        if len(rel_parts) >= len(protected) and rel_parts[:len(protected)] == protected:
            return protected
    return None

_PROTECTED_READ_SUBPATH_PARTS = ((".trainer", "runtime"), (".trainer-runtime",))
_PROTECTED_WRITE_SUBPATH_PARTS = (("identity",), (".trainer", "runtime"), (".trainer-runtime",))

def _check_read(target: Path, event: str) -> None:
    if str(target).startswith("/dev/"):
        return
    if _under(_LIB_ROOT, target):
        if _under_casefold_parts(_LIB_ROOT, target, _PROTECTED_READ_SUBPATH_PARTS) is not None:
            raise PermissionError(f"Sandbox blocked {event} on protected runtime storage: {target}")
        return
    if _PROJ_ROOT is not None and _PROJ_ROOT != _LIB_ROOT and _under(_PROJ_ROOT, target):
        raise PermissionError(f"Sandbox blocked {event} on <ProjectRoot>: {target}")
    if any(_under(r, target) for r in _SYS_READ_ROOTS):
        return
    raise PermissionError(f"Sandbox blocked {event} outside <LibraryRoot>: {target}")

def _check_write(target: Path, event: str) -> None:
    if str(target) == "/dev/null":
        return
    if _PROJ_ROOT is not None and _PROJ_ROOT != _LIB_ROOT and _under(_PROJ_ROOT, target):
        raise PermissionError(f"Sandbox blocked write to read-only <ProjectRoot>: {target}")
    if not _under(_LIB_ROOT, target):
        raise PermissionError(f"Sandbox blocked write outside <LibraryRoot>: {target}")
    protected = _under_casefold_parts(_LIB_ROOT, target, _PROTECTED_WRITE_SUBPATH_PARTS)
    if protected is not None:
        raise PermissionError(
            f"Sandbox blocked {event} into protected library path {'/'.join(protected)}: {target}"
        )
    for trash_name in (".trash", "trash", ".trainer-trash"):
        if _under(_LIB_ROOT / trash_name, target):
            raise PermissionError(
                f"Sandbox blocked {event} into recoverable storage {trash_name}/; "
                "use library_write(action='restore')."
            )

def _audit(event: str, args: tuple) -> None:
    if event == "open":
        raw_path, mode, flags = (args + (None, None, 0))[:3]
        target = _resolve_arg(raw_path)
        if target is None:
            return
        is_write = bool(isinstance(flags, int) and (flags & _WRITE_FLAGS)) or (
            isinstance(mode, str) and any(m in mode for m in ("w", "a", "x", "+"))
        )
        if is_write:
            _check_write(target, event)
        else:
            _check_read(target, event)
    elif event in ("os.chdir", "os.listdir", "os.scandir", "glob.glob", "glob.glob/2"):
        target = _resolve_arg(args[0] if args else None)
        if target is not None:
            if not _under(_LIB_ROOT, target):
                raise PermissionError(f"Sandbox blocked {event} outside <LibraryRoot>: {target}")
            if _under_casefold_parts(_LIB_ROOT, target, _PROTECTED_READ_SUBPATH_PARTS) is not None:
                raise PermissionError(f"Sandbox blocked {event} on protected runtime storage: {target}")
    elif event in (
        "os.remove",
        "os.unlink",
        "os.rmdir",
        "shutil.rmtree",
        "os.symlink",
        "os.link",
        "os.chmod",
        "os.chown",
    ):
        raise PermissionError(f"Sandbox blocked destructive {event}; use library_write(action='soft_delete').")
    elif event in ("os.rename", "os.replace"):
        src = _resolve_arg(args[0] if len(args) > 0 else None)
        dst = _resolve_arg(args[1] if len(args) > 1 else None)
        if src is not None:
            _check_write(src, event)
        if dst is not None:
            _check_write(dst, event)
    elif event in ("os.mkdir", "os.makedirs"):
        target = _resolve_arg(args[0] if args else None)
        if target is not None:
            _check_write(target, event)
    elif event in (
        "socket.connect",
        "socket.bind",
        "socket.sendto",
        "socket.sendmsg",
        "socket.getaddrinfo",
        "urllib.Request",
        "http.client.connect",
        "ftplib.connect",
        "smtplib.connect",
    ):
        raise PermissionError(f"Network access ({event}) is blocked inside library_exec; use web_fetch instead.")
    elif event in ("subprocess.Popen", "os.system", "os.exec", "os.posix_spawn", "os.fork"):
        raise PermissionError(f"Nested process spawning ({event}) is blocked inside library_exec Python scripts.")
    elif event in ("ctypes.dlopen", "ctypes.dlsym"):
        raise PermissionError(f"Direct native library loading ({event}) is blocked inside library_exec.")
    elif event == "sqlite3.connect":
        raw_db = args[0] if args else None
        if isinstance(raw_db, str) and raw_db.strip() in {":memory:", ""}:
            return
        target = _resolve_arg(raw_db)
        if target is None or not _under(_LIB_ROOT, target):
            raise PermissionError(f"Sandbox blocked sqlite3.connect outside <LibraryRoot>: {raw_db}")
        if _under_casefold_parts(_LIB_ROOT, target, _PROTECTED_WRITE_SUBPATH_PARTS) is not None:
            raise PermissionError(f"Sandbox blocked sqlite3.connect on protected library storage: {raw_db}")

sys.addaudithook(_audit)
'''

