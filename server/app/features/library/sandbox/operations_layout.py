"""Sandbox layout constants and the cross-platform filesystem/path primitives."""
from __future__ import annotations

import errno
import os
import re
import shutil
import sys
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Iterable, Literal

from ..resources.preview import ARCHIVE_CONVERTED_SUFFIXES

ARCHIVE_SUPPORTED_SUFFIXES = frozenset(ARCHIVE_CONVERTED_SUFFIXES)

TRAINER_SANDBOX_LAYOUT: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("plan", ()),
    ("cards", ("current", "flash", "practice")),
    ("knowledge", ("remote", "debug", "function-guidance", "apis")),
    ("sources", ("inbox", "web", "folders")),
    ("notes", ()),
    ("outputs", ()),
)

TRAINER_SANDBOX_MANAGED_ROOTS = tuple(root for root, _children in TRAINER_SANDBOX_LAYOUT)

TRAINER_SANDBOX_SCAFFOLD_PATHS = tuple(
    path
    for root, children in TRAINER_SANDBOX_LAYOUT
    for path in (root, *(f"{root}/{child}" for child in children))
)

TRAINER_SANDBOX_SCAFFOLD_PATH_SET = frozenset(TRAINER_SANDBOX_SCAFFOLD_PATHS)

def current_platform() -> Literal["windows", "macos", "linux"]:
    if sys.platform.startswith("win"):
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    return "linux"

def fs_path(path: Path) -> str:
    value = str(path)
    if os.name != "nt" or not value:
        return value
    if value.startswith("\\\\?\\"):
        return value
    if value.startswith("\\\\"):
        return "\\\\?\\UNC\\" + value.lstrip("\\")
    if path.is_absolute():
        return f"\\\\?\\{value}"
    return value

def ensure_directory(path: Path) -> None:
    os.makedirs(fs_path(path), exist_ok=True)

def path_exists(path: Path) -> bool:
    return os.path.exists(fs_path(path))

def path_is_dir(path: Path) -> bool:
    return os.path.isdir(fs_path(path))

def path_is_file(path: Path) -> bool:
    return os.path.isfile(fs_path(path))

def path_stat(path: Path, *, follow_symlinks: bool = True) -> os.stat_result:
    return os.stat(fs_path(path), follow_symlinks=follow_symlinks)

def read_text(path: Path, *, encoding: str = "utf-8", errors: str = "strict") -> str:
    target = fs_path(path)
    if os.path.islink(target):
        raise PermissionError(f"Refusing to read symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target, os.O_RDONLY | nofollow)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to read symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "r", encoding=encoding, errors=errors)
        except BaseException:
            os.close(fd)
            raise
        with handle:
            return handle.read()
    with open(target, "r", encoding=encoding, errors=errors) as handle:
        return handle.read()

def read_text_limited(path: Path, *, limit: int, encoding: str = "utf-8", errors: str = "replace") -> str:
    target = fs_path(path)
    if os.path.islink(target):
        raise PermissionError(f"Refusing to read symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target, os.O_RDONLY | nofollow)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to read symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "r", encoding=encoding, errors=errors)
        except BaseException:
            os.close(fd)
            raise
        with handle:
            return handle.read(limit)
    with open(target, "r", encoding=encoding, errors=errors) as handle:
        return handle.read(limit)

def write_text(path: Path, content: str, *, encoding: str = "utf-8") -> None:
    target = fs_path(path)
    if os.path.islink(target):
        raise PermissionError(f"Refusing to write through symlink path: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    if nofollow:
        try:
            fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | nofollow, 0o644)
        except OSError as exc:
            if exc.errno == errno.ELOOP:
                raise PermissionError(f"Refusing to write through symlink path: {path}") from exc
            raise
        try:
            handle = os.fdopen(fd, "w", encoding=encoding, newline="")
        except BaseException:
            os.close(fd)
            raise
        with handle:
            handle.write(content)
        return
    with open(target, "w", encoding=encoding, newline="") as handle:
        handle.write(content)

def iterdir_paths(path: Path) -> list[Path]:
    return [path / child for child in os.listdir(fs_path(path))]

def _skip_symlinks(_directory: str, names: list[str]) -> list[str]:
    base = Path(_directory)
    return [name for name in names if (base / name).is_symlink()]

def copy_tree(source: Path, target: Path) -> None:
    try:
        shutil.copytree(fs_path(source), fs_path(target), symlinks=True, ignore=_skip_symlinks)
    except (shutil.Error, OSError) as exc:
        raise ValueError(f"Failed to copy resource folder into sandbox: {exc}") from exc

def copy_file(source: Path, target: Path) -> None:
    try:
        shutil.copy2(fs_path(source), fs_path(target))
    except OSError as exc:
        raise ValueError(f"Failed to copy resource file into sandbox: {exc}") from exc

def remove_tree(path: Path, *, ignore_errors: bool = False) -> None:
    shutil.rmtree(fs_path(path), ignore_errors=ignore_errors)

def unlink_path(path: Path) -> None:
    try:
        os.unlink(fs_path(path))
    except FileNotFoundError:
        return

def move_path(source: Path, target: Path) -> None:
    shutil.move(fs_path(source), fs_path(target))

def iter_paths(root: Path) -> Iterable[Path]:
    if not path_exists(root):
        return
    stack = [root]
    while stack:
        current = stack.pop()
        yield current
        if not path_is_dir(current):
            continue
        children = sorted(iterdir_paths(current), key=lambda item: str(item).lower(), reverse=True)
        stack.extend(children)

def _assert_no_symlink_components_under_root(
    root: Path,
    root_resolved: Path,
    candidate: Path,
    *,
    host_absolute: bool,
) -> None:
    """Reject any symlink component inside ``root`` (prevents directory-symlink bypasses)."""
    if not host_absolute:
        raw_parts = [part for part in candidate.relative_to(root).parts if part not in {"", "."}]
    else:
        norm_cand = Path(os.path.normpath(os.fspath(candidate)))
        raw_parts = []
        matched_base = False
        for base in (root_resolved, Path(os.path.normpath(os.fspath(root)))):
            try:
                raw_parts = [part for part in norm_cand.relative_to(base).parts if part not in {"", "."}]
                matched_base = True
                break
            except ValueError:
                continue
        if not matched_base:
            probe = norm_cand
            while True:
                if os.path.islink(fs_path(probe)):
                    raise ValueError("Symlink paths are not permitted inside the sandbox root.")
                if probe.resolve(strict=False) == root_resolved or probe.parent == probe:
                    break
                probe = probe.parent
            return
    current = root_resolved
    for part in raw_parts:
        if part == "..":
            current = current.parent
            continue
        current = current / part
        if os.path.islink(fs_path(current)):
            raise ValueError("Symlink paths are not permitted inside the sandbox root.")

def resolve_within_root(root: Path, value: str, *, allow_missing: bool = False) -> Path:
    raw_value = str(value or "").strip()
    candidate = Path(raw_value)
    host_absolute = candidate.is_absolute()
    cross_system_absolute = (
        PurePosixPath(raw_value).is_absolute() or PureWindowsPath(raw_value).is_absolute()
    )
    if cross_system_absolute and not host_absolute:
        raise ValueError("Sandbox path must stay inside the sandbox root.")
    if not host_absolute:
        candidate = root / candidate
    resolved = candidate.resolve(strict=False)
    root_resolved = root.resolve(strict=False)
    try:
        resolved.relative_to(root_resolved)
    except ValueError:
        raise ValueError("Sandbox path must stay inside the sandbox root.") from None
    _assert_no_symlink_components_under_root(
        root,
        root_resolved,
        candidate,
        host_absolute=host_absolute,
    )
    if resolved == root_resolved:
        return resolved
    if not allow_missing and not path_exists(resolved):
        raise FileNotFoundError(f"Sandbox path does not exist: {resolved}")
    return resolved

def resolve_relative_destination_within_root(
    root: Path,
    value: str,
    *,
    allow_missing: bool = False,
) -> Path:
    raw_value = str(value or "").strip()
    windows_path = PureWindowsPath(raw_value)
    if (
        Path(raw_value).is_absolute()
        or PurePosixPath(raw_value).is_absolute()
        or bool(windows_path.drive)
        or bool(windows_path.root)
        or any(part == ".." for part in re.split(r"[\\\/]+", raw_value))
    ):
        raise ValueError("Sandbox destination must be a relative path inside the sandbox root.")
    return resolve_within_root(root, raw_value, allow_missing=allow_missing)

def relative_path(root: Path, value: Path) -> str:
    try:
        return value.relative_to(root).as_posix()
    except ValueError:
        return value.name

def local_path(value: str) -> Path | None:
    if value.startswith(("http://", "https://")):
        return None
    return Path(value).expanduser()

def safe_workspace_slug(workspace_id: str) -> str:
    cleaned = "".join(character if character.isalnum() else "-" for character in workspace_id.lower())
    return cleaned.strip("-") or "workspace"

def safe_name(value: str) -> str:
    cleaned = "".join(
        character if character.isalnum() or character in {"-", "_", "."} else "-"
        for character in value
    )
    return cleaned.strip("-") or "resource"

def ensure_workspace_scaffold(root: Path) -> None:
    for rel in TRAINER_SANDBOX_SCAFFOLD_PATHS:
        ensure_directory(root / Path(rel))

def is_scaffold_relative_path(rel_path: str) -> bool:
    normalized = str(rel_path or "").strip().replace("\\", "/").strip("/")
    return normalized in TRAINER_SANDBOX_SCAFFOLD_PATH_SET

def trash_root_path(root: Path) -> Path:
    trash_root = root / "trash"
    ensure_directory(trash_root)
    return trash_root
