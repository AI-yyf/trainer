"""Process lifecycle for ``library_exec``: group termination and capped output collection.

Kept apart from the tool definitions: this is asyncio plumbing with no dependency on the
tool registry, the sandbox profiles or the command validator.
"""

from __future__ import annotations

import asyncio
import contextlib
import errno
import os
import signal
from collections.abc import Callable, Iterable
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Literal

from ..platform.process import SEATBELT_BRIDGING_HELPERS as SEATBELT_BRIDGING_HELPERS

EXEC_READ_CHUNK_BYTES = 64 * 1024
# A stream is cut off (and its process group stopped) once it overruns the
# capture cap by this factor, instead of spinning until the deadline.
EXEC_OVERFLOW_FACTOR = 8
# How long to wait for a killed group's pipes to close. A child that left the
# group keeps them open, so this wait must be bounded.
EXEC_DRAIN_SECONDS = 2.0

PROTECTED_LIBRARY_TRASH_SUBPATHS: tuple[str, ...] = (
    "trash",
    ".trash",
    ".trainer-trash",
)
PROTECTED_LIBRARY_SUBPATHS: tuple[str, ...] = (
    "Identity",
    ".trainer/runtime",
    ".trainer-runtime",
)
PROTECTED_LIBRARY_READ_DENY_SUBPATHS: tuple[str, ...] = (
    ".trainer/runtime",
    ".trainer-runtime",
)


def protected_library_relpath_reason(
    raw_path: str | None,
    *,
    allow_trash: bool = False,
) -> str | None:
    """Return a rejection reason if a library-relative path targets protected storage."""
    normalized = str(raw_path or "").strip().replace("\\", "/")
    if not normalized:
        return None
    parts = [
        part.casefold()
        for part in PurePosixPath(normalized).parts
        if part not in {"", ".", "/"}
    ]
    if not parts:
        return None
    if parts[0] == "identity":
        return "Identity/ holds coach identity configuration and is read-only to library tools."
    if (len(parts) >= 2 and parts[0] == ".trainer" and parts[1] == "runtime") or (
        parts[0] == ".trainer-runtime"
    ):
        return ".trainer/runtime is protected sidecar storage and cannot be accessed or modified."
    if not allow_trash and parts[0] in {"trash", ".trash", ".trainer-trash"}:
        return "Trash directories hold recoverable deletions and can only be managed via soft_delete/restore."
    return None


def sidecar_runtime_relpath_reason(raw_path: str | None) -> str | None:
    """Return why a relative path targets reserved sidecar runtime storage, lexically.

    Usable by hosts that cannot resolve a path (snapshot-only project reads).
    """
    normalized = str(raw_path or "").strip().replace("\\", "/")
    if not normalized:
        return None
    parts = [
        part.casefold()
        for part in PurePosixPath(normalized).parts
        if part not in {"", ".", "/"}
    ]
    if (len(parts) >= 2 and parts[0] == ".trainer" and parts[1] == "runtime") or (
        parts and parts[0] == ".trainer-runtime"
    ):
        return ".trainer/runtime is protected sidecar storage and cannot be read or listed."
    return None


def protected_library_read_deny_reason(raw_path: str | None, *, root: Path | None = None) -> str | None:
    """Return a rejection reason if a library-relative path targets private runtime storage.

    ``root`` adds the active sidecar state check: a cookie vault or data dir that reached
    ``<LibraryRoot>`` through an env override or a custom data folder stays denied even when it
    does not carry the reserved ``.trainer/runtime`` name.
    """
    normalized = str(raw_path or "").strip().replace("\\", "/")
    lexical_reason = sidecar_runtime_relpath_reason(normalized)
    if lexical_reason is not None:
        return lexical_reason
    if root is not None:
        return sidecar_secret_read_deny_reason(root / normalized, access_root=root)
    return None


def infer_trash_restore_relative_path(raw_trash_path: str | None) -> str | None:
    """Infer the library-relative restore destination encoded by ``trash/<bucket>/<orig>``."""
    normalized = str(raw_trash_path or "").strip().replace("\\", "/")
    if not normalized:
        return None
    parts = [part for part in PurePosixPath(normalized).parts if part not in {"", ".", "/"}]
    if len(parts) >= 3 and parts[0].casefold() in {"trash", ".trash", ".trainer-trash"}:
        return "/".join(parts[2:])
    return None


def _resolved_or_raw(raw: Path) -> Path:
    """Resolve a path without failing when it does not exist yet."""
    try:
        return raw.expanduser().resolve(strict=False)
    except (OSError, RuntimeError, ValueError):
        return raw


def sidecar_secret_deny_paths() -> tuple[list[Path], list[Path]]:
    """Return ``(data_dir_roots, vault_files)`` that ``library_exec`` must never expose.

    Sidecar runtime state — the SQLite database, personal memory and the browser cookie
    vault — is never library content, so the exec sandbox keeps it unreadable wherever the
    data dir was configured, including inside ``<LibraryRoot>``. The kernel profile is the
    boundary here; the static command validator is only defense-in-depth.
    """
    from ..platform.db import active_runtime_data_dir

    data_dir = active_runtime_data_dir()
    roots = [_resolved_or_raw(Path(data_dir))] if data_dir is not None else []
    vault_dir = data_dir or (Path.home() / ".trainer" / "runtime")
    vault_files = [
        _resolved_or_raw(vault_dir / "browser-cookies.json"),
        _resolved_or_raw(vault_dir / "browser-cookies.enc.json"),
        _resolved_or_raw(vault_dir / "browser_cookies.json"),
        _resolved_or_raw(vault_dir / "browser_cookies.enc.json"),
    ]
    env_vault = os.environ.get("TRAINER_BROWSER_COOKIES_FILE", "").strip()
    if env_vault:
        vault_files.append(_resolved_or_raw(Path(env_vault).expanduser()))
    return roots, vault_files


def _is_within(candidate: Path, root: Path) -> bool:
    try:
        candidate.relative_to(root)
        return True
    except ValueError:
        return False


def bwrap_secret_deny_args(library_root: Path) -> list[str]:
    """bwrap mounts that keep sidecar runtime state out of the exec namespace.

    A data dir inside ``<LibraryRoot>`` is shadowed by an empty tmpfs, which also hides the
    vault under it; a vault that reaches the library some other way (an env override) is
    shadowed by ``/dev/null`` so it reads as empty. A data dir that *is* ``<LibraryRoot>`` is
    shadowed whole too: nothing under it can be read, which fails closed instead of exposing
    the SQLite database to the sandbox.
    """
    roots, files = sidecar_secret_deny_paths()
    args: list[str] = []
    hidden: list[Path] = []
    for root in roots:
        if _is_within(root, library_root) and root.exists():
            hidden.append(root)
            args.extend(["--tmpfs", str(root)])
    for vault in files:
        if not _is_within(vault, library_root) or not vault.exists():
            continue
        if any(_is_within(vault, hidden_root) for hidden_root in hidden):
            continue
        args.extend(["--ro-bind", "/dev/null", str(vault)])
    return args


_SIDECAR_VAULT_DENY_REASON = "The browser cookie vault is protected sidecar state and cannot be read or listed."
_SIDECAR_DATA_DIR_DENY_REASON = "Sidecar runtime state (data directory) is protected and cannot be read or listed."


def _sidecar_deny_reason(
    candidate: Path,
    access_root: Path | None,
    state: tuple[list[Path], list[Path]],
) -> str | None:
    roots, files = state
    # The raw form catches a candidate that only *looks* inside the data dir; the resolved form
    # catches one that reaches it through a symlinked ancestor (``/var`` -> ``/private/var``).
    forms = [candidate, _resolved_or_raw(candidate)]
    for vault in files:
        if any(form == vault for form in forms):
            return _SIDECAR_VAULT_DENY_REASON
    for root in roots:
        if access_root is not None and access_root != root and _is_within(access_root, root):
            continue
        if any(_is_within(form, root) for form in forms):
            return _SIDECAR_DATA_DIR_DENY_REASON
    return None


def sidecar_secret_read_deny_reason(candidate: Path, *, access_root: Path | None = None) -> str | None:
    """Return why an absolute path is sidecar runtime state that host read tools must not expose.

    ``access_root`` is the root the caller is scoped to (``<ProjectRoot>`` or ``<LibraryRoot>``).
    A data dir that *strictly contains* ``access_root`` is the sidecar's own home — the default
    library lives at ``<data_dir>/sandboxes/<workspace>`` — so containment is skipped there. A
    data dir that *is* ``access_root`` is not skipped: "read the root but not the data dir" is
    unsatisfiable then, and denying it whole is the honest answer. The cookie vault is denied
    unconditionally.
    """
    resolved_access_root = _resolved_or_raw(access_root) if access_root is not None else None
    return _sidecar_deny_reason(candidate, resolved_access_root, sidecar_secret_deny_paths())


def sidecar_secret_read_deny_predicate(access_root: Path | None) -> Callable[[Path], str | None]:
    """Same rule as :func:`sidecar_secret_read_deny_reason`, with the deny state resolved once."""
    state = sidecar_secret_deny_paths()
    resolved_access_root = _resolved_or_raw(access_root) if access_root is not None else None

    def _reason(candidate: Path) -> str | None:
        return _sidecar_deny_reason(candidate, resolved_access_root, state)

    return _reason


def validate_library_target_path(
    root: Path,
    relative: str,
    *,
    mode: Literal["read", "write"] = "write",
    allow_trash: bool = False,
) -> tuple[Path | None, str | None, str | None]:
    """Validate a library-relative path against lexical protection, symlinks, root escape, and resolved protection.

    Returns ``(resolved_target, error_code, error_detail)``. When valid,
    ``error_code`` and ``error_detail`` are ``None``.
    """
    normalized = str(relative or "").strip().replace("\\", "/")
    if not normalized:
        return None, "invalid_path", "Library path is required."
    win_candidate = PureWindowsPath(normalized)
    if (
        PurePosixPath(normalized).is_absolute()
        or win_candidate.is_absolute()
        or bool(win_candidate.drive)
        or bool(win_candidate.root)
    ):
        return None, "invalid_path", "Library path must be a relative path inside <LibraryRoot>."

    if mode == "read":
        lexical_reason = protected_library_read_deny_reason(normalized)
        if lexical_reason is not None:
            return None, "protected_library_path", lexical_reason
    else:
        lexical_reason = protected_library_relpath_reason(normalized, allow_trash=allow_trash)
        if lexical_reason is not None:
            return None, "protected_path", lexical_reason

    parts = [part for part in PurePosixPath(normalized).parts if part not in {"", "."}]
    if not parts or any(part == ".." for part in parts):
        return None, "invalid_path", "Library path must be a relative path without '..'."

    resolved_root = root.resolve()
    current = resolved_root
    for part in parts:
        current = current / part
        if os.path.islink(current):
            return (
                None,
                "symlink_not_allowed",
                f"Symlink paths are not permitted inside <LibraryRoot>: {relative}",
            )

    try:
        resolved_target = current.resolve(strict=False)
        resolved_rel = resolved_target.relative_to(resolved_root).as_posix()
    except (OSError, ValueError):
        return None, "invalid_path", "Path escapes <LibraryRoot>."

    if mode == "read":
        resolved_reason = protected_library_read_deny_reason(resolved_rel)
        if resolved_reason is not None:
            return None, "protected_library_path", resolved_reason
    else:
        resolved_reason = protected_library_relpath_reason(resolved_rel, allow_trash=allow_trash)
        if resolved_reason is not None:
            return None, "protected_path", resolved_reason

    active_reason = sidecar_secret_read_deny_reason(resolved_target, access_root=resolved_root)
    if active_reason is not None:
        return None, "protected_library_path" if mode == "read" else "protected_path", active_reason

    return resolved_target, None, None


def validate_library_restore_paths(
    raw_root: Path,
    raw_path: str,
    restore_path: str | None,
) -> tuple[str | None, str | None, str | None]:
    """Validate restore source (lexical relative or absolute without resolving symlinks) and destination."""
    root = raw_root.resolve()
    raw_candidate = Path(raw_path)
    if raw_candidate.is_absolute():
        norm_candidate = Path(os.path.normpath(os.fspath(raw_candidate)))
        raw_rel = ""
        for base in (root, Path(os.path.normpath(os.fspath(raw_root)))):
            try:
                raw_rel = norm_candidate.relative_to(base).as_posix()
                break
            except ValueError:
                continue
        if not raw_rel or raw_rel == ".":
            return None, "invalid_path", "Restore source path must stay inside <LibraryRoot>."
    else:
        raw_rel = raw_path.strip().replace("\\", "/")

    _validated_src, src_err_code, src_err_detail = validate_library_target_path(
        root, raw_rel, mode="write", allow_trash=True
    )
    if src_err_code is not None:
        return None, src_err_code, src_err_detail or "Protected or invalid restore source path."

    effective_restore_dst = (
        restore_path.strip().replace("\\", "/")
        if restore_path is not None and restore_path.strip()
        else infer_trash_restore_relative_path(raw_rel)
    )
    if effective_restore_dst is not None:
        _validated_dst, dst_err_code, dst_err_detail = validate_library_target_path(
            root, effective_restore_dst, mode="write", allow_trash=False
        )
        if dst_err_code is not None:
            return None, dst_err_code, dst_err_detail or "Protected or invalid restore destination path."
    return raw_rel, None, None


def validate_lecture_note_target_fields(
    root: Path | None,
    mapped: dict[str, object],
) -> tuple[str | None, str | None]:
    """Validate lecture note folder/path/filename fields individually and combined."""
    for candidate_field in ("folder", "path", "filename"):
        raw_field = mapped.get(candidate_field)
        raw_str = raw_field if isinstance(raw_field, str) else None
        protected_reason = protected_library_relpath_reason(raw_str)
        if protected_reason is not None:
            return "protected_path", protected_reason
        if root is not None and raw_str and raw_str.strip():
            _validated, err_code, err_detail = validate_library_target_path(
                root, raw_str.strip(), mode="write"
            )
            if err_code is not None:
                return err_code, err_detail or "Protected or invalid library path."
    if root is not None:
        folder_val = str(mapped.get("folder") or "").strip().strip("/\\")
        file_val = str(mapped.get("filename") or "").strip().lstrip("/\\")
        if folder_val and file_val:
            _validated, err_code, err_detail = validate_library_target_path(
                root, f"{folder_val}/{file_val}", mode="write"
            )
            if err_code is not None:
                return err_code, err_detail or "Protected or invalid library path."
    return None, None


def read_file_nofollow(
    path: Path,
    *,
    max_bytes: int | None = None,
    encoding: str = "utf-8",
    errors: str = "replace",
) -> str:
    """Read a regular file without following leaf symlinks (POSIX ``O_NOFOLLOW`` + link guard)."""
    target_str = os.fspath(path)
    if os.path.islink(target_str):
        raise PermissionError(f"Refusing to read symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target_str, os.O_RDONLY | nofollow)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to read symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "rb")
        except BaseException:
            os.close(fd)
            raise
        with handle:
            raw = handle.read() if max_bytes is None else handle.read(max_bytes)
        return raw.decode(encoding, errors=errors)
    with open(target_str, "rb") as handle:
        raw = handle.read() if max_bytes is None else handle.read(max_bytes)
    return raw.decode(encoding, errors=errors)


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
# Annotations such as ``Path | None`` are evaluated at def time on Python 3.9, which
# raised TypeError while importing this module and left the child with NO guard at all
# (site prints the traceback and continues). Postponed annotations keep the guard
# loadable on every interpreter the exec PATH can reach.
from __future__ import annotations

import os
import sys
from pathlib import Path

_LIB_ROOT = Path(os.environ.get("TRAINER_LIBRARY_ROOT", os.getcwd())).resolve()
_RAW_PROJ = os.environ.get("TRAINER_PROJECT_ROOT", "").strip()
_PROJ_ROOT = Path(_RAW_PROJ).resolve() if _RAW_PROJ else None
_SYS_READ_ROOTS = tuple(
    Path(p).resolve()
    for p in (
        "/usr", "/bin", "/sbin", "/lib", "/lib64", "/lib32", "/opt", "/Library",
        "/System", "/private/etc", "/etc", "/dev", "/var/select", "/private/var/select",
        os.environ.get("SystemRoot", ""), os.environ.get("WINDIR", ""),
        sys.prefix, sys.base_prefix, sys.exec_prefix, str(Path(__file__).resolve().parent),
    )
    if p and os.path.exists(p)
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

def _resolve_arg(raw, dir_fd=None) -> Path | None:
    if isinstance(raw, int) or raw is None:
        return None
    try:
        p = Path(os.fsdecode(raw))
        if not p.is_absolute():
            base = Path(os.getcwd())
            if isinstance(dir_fd, int) and dir_fd >= 0:
                try:
                    base = Path(os.readlink(f"/proc/self/fd/{dir_fd}"))
                except OSError:
                    try:
                        import fcntl
                        raw_fd = fcntl.fcntl(dir_fd, getattr(fcntl, "F_GETPATH", 50), bytes(1024))
                        base = Path(os.fsdecode(raw_fd.split(b"\\x00", 1)[0]))
                    except Exception:
                        return None
            p = base / p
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
    elif event == "os.chdir":
        target = _resolve_arg(args[0] if args else None)
        if target is not None:
            if not _under(_LIB_ROOT, target):
                raise PermissionError(f"Sandbox blocked {event} outside <LibraryRoot>: {target}")
            if _under_casefold_parts(_LIB_ROOT, target, _PROTECTED_READ_SUBPATH_PARTS) is not None:
                raise PermissionError(f"Sandbox blocked {event} on protected runtime storage: {target}")
    elif event in ("os.listdir", "os.scandir", "glob.glob", "glob.glob/2"):
        # Directory enumeration follows the same read policy as ``open``. Denying it
        # outright broke the interpreter itself: importlib's FileFinder fills its
        # directory cache with os.listdir, swallows the PermissionError, and then treats
        # the directory as empty, so every package submodule (asyncio.base_events,
        # json.decoder, xml.etree, ...) became unimportable. Listing stays denied for
        # <ProjectRoot>, protected runtime storage and every non-system path.
        target = _resolve_arg(args[0] if args else None)
        if target is not None:
            _check_read(target, event)
    elif event in ("os.remove", "os.unlink", "os.rmdir", "shutil.rmtree", "os.chmod"):
        def _real(p: Path) -> Path:
            s = os.path.realpath(str(p))
            return Path(s[4:] if s.startswith("\\\\\\\\?\\\\") else s)
        tmp_root = _real(_LIB_ROOT / ".trainer-tmp")
        fd_idx = 2 if event == "os.chmod" else 1
        dir_fd = args[fd_idx] if len(args) > fd_idx and isinstance(args[fd_idx], int) else None
        target = _resolve_arg(args[0] if args else None, dir_fd)
        real_target = _real(target) if target is not None else None
        if real_target is None or real_target == tmp_root or not _under(tmp_root, real_target):
            raise PermissionError(f"Sandbox blocked destructive {event}; use library_write(action='soft_delete').")
    elif event in ("os.symlink", "os.link", "os.chown"):
        raise PermissionError(f"Sandbox blocked destructive {event}; use library_write(action='soft_delete').")
    elif event in ("os.rename", "os.replace"):
        src_fd = args[2] if len(args) > 2 and isinstance(args[2], int) else None
        dst_fd = args[3] if len(args) > 3 and isinstance(args[3], int) else None
        src = _resolve_arg(args[0] if len(args) > 0 else None, src_fd)
        dst = _resolve_arg(args[1] if len(args) > 1 else None, dst_fd)
        if src is not None:
            _check_write(src, event)
        if dst is not None:
            _check_write(dst, event)
    elif event in ("os.mkdir", "os.makedirs"):
        dir_fd = args[2] if len(args) > 2 and isinstance(args[2], int) else None
        target = _resolve_arg(args[0] if args else None, dir_fd)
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

if os.name == "nt":
    import nt as _nt
    _orig_mkdir = _nt.mkdir
    def _ac_mkdir(path, mode=0o777, *, dir_fd=None):
        eff = 0o777 if mode == 0o700 else mode
        return _orig_mkdir(path, eff) if dir_fd is None else _orig_mkdir(path, eff, dir_fd=dir_fd)
    os.mkdir = _nt.mkdir = _ac_mkdir

sys.addaudithook(_audit)
'''

