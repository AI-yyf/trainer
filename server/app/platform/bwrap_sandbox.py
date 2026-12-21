"""Shared minimal empty-rootfs Linux bubblewrap (``bwrap``) helpers.

Starts from an empty tmpfs rootfs (never ``--ro-bind / /`` or ``--dev-bind / /``)
and mounts only core read-only OS/toolchain directories, minimal ``/etc/*``
files, ``/dev``, ``/proc``, and an isolated ``/tmp``.
"""

from __future__ import annotations

import contextlib
import os
import sys
from collections.abc import Sequence
from pathlib import Path

CORE_OS_DIRS: tuple[str, ...] = ("/usr", "/bin", "/sbin", "/lib", "/lib64", "/lib32")

CORE_ETC_ENTRIES: tuple[str, ...] = (
    "/etc/alternatives",
    "/etc/ld.so.cache",
    "/etc/ld.so.conf",
    "/etc/ld.so.conf.d",
    "/etc/localtime",
    "/etc/timezone",
    "/etc/ssl",
    "/etc/ca-certificates",
    "/etc/pki",
    "/etc/locale.alias",
    "/etc/default/locale",
    "/etc/terminfo",
    "/etc/protocols",
    "/etc/services",
    "/etc/nsswitch.conf",
    "/etc/magic",
    "/etc/mime.types",
)

STATIC_FORBIDDEN_PREFIXES: tuple[str, ...] = (
    "/",
    "/home",
    "/root",
    "/Users",
    "/tmp",
    "/private/tmp",
    "/var",
    "/etc",
)


def lexical_norm_path(raw: str | Path) -> Path:
    """Return an absolute lexically normalized path without touching the filesystem."""
    return Path(os.path.normpath(os.path.abspath(str(raw))))


def is_within_lexical(candidate: Path, root: Path) -> bool:
    """Return True when ``candidate`` is equal to or nested beneath ``root``."""
    try:
        lexical_norm_path(candidate).relative_to(lexical_norm_path(root))
        return True
    except ValueError:
        return False


def resolve_real_host_homes() -> list[Path]:
    """Return deduplicated host home directories, both lexical and realpath forms."""
    raw_candidates: list[str] = []
    if hasattr(os, "getuid"):
        with contextlib.suppress(Exception):
            import pwd

            pw_dir = pwd.getpwuid(os.getuid()).pw_dir
            if pw_dir:
                raw_candidates.append(pw_dir)
    for env_key in ("HOME", "USERPROFILE"):
        env_val = os.environ.get(env_key, "").strip()
        if env_val:
            raw_candidates.append(env_val)
    homes: list[Path] = []
    seen: set[str] = set()
    for raw in raw_candidates:
        if not raw or not os.path.isabs(raw):
            continue
        normed = lexical_norm_path(raw)
        variants = [normed]
        if str(normed).startswith("/var/"):
            variants.append(lexical_norm_path(f"/private{normed}"))
        with contextlib.suppress(OSError, ValueError):
            variants.append(lexical_norm_path(os.path.realpath(normed)))
        for variant in variants:
            key = str(variant)
            if key not in seen:
                seen.add(key)
                homes.append(variant)
    return homes


def default_bwrap_forbidden_roots(host_homes: Sequence[Path]) -> set[Path]:
    """Return the standard set of roots that must never be bind-mounted wholesale."""
    return {
        *(Path(p) for p in STATIC_FORBIDDEN_PREFIXES),
        *(lexical_norm_path(h) for h in host_homes),
        *(lexical_norm_path(h / ".trainer") for h in host_homes),
    }


def append_minimal_bwrap_rootfs_args(
    argv: list[str],
    *,
    mounted_targets: set[str],
    forbidden_roots: set[Path],
    host_homes: Sequence[Path],
    extra_readonly_prefixes: Sequence[Path] = (),
    exclude_roots: Sequence[Path] = (),
) -> None:
    """Append empty-rootfs read-only OS/runtime mounts plus ``/dev``, ``/proc``, ``/tmp``."""
    for sys_root in CORE_OS_DIRS:
        if sys_root in mounted_targets:
            continue
        if os.path.islink(sys_root):
            with contextlib.suppress(OSError):
                argv.extend(["--symlink", os.readlink(sys_root), sys_root])
                mounted_targets.add(sys_root)
        elif os.path.isdir(sys_root):
            argv.extend(["--ro-bind", sys_root, sys_root])
            mounted_targets.add(sys_root)

    for etc_entry in CORE_ETC_ENTRIES:
        if etc_entry in mounted_targets:
            continue
        if os.path.exists(etc_entry):
            argv.extend(["--ro-bind", etc_entry, etc_entry])
            mounted_targets.add(etc_entry)

    runtime_candidates: list[Path] = []
    for raw_prefix in (sys.prefix, sys.base_prefix, "/opt/hostedtoolcache", "/nix/store"):
        if not raw_prefix:
            continue
        cand = lexical_norm_path(raw_prefix)
        if cand not in runtime_candidates:
            runtime_candidates.append(cand)
    for extra in extra_readonly_prefixes:
        cand = lexical_norm_path(extra)
        if cand not in runtime_candidates:
            runtime_candidates.append(cand)

    normalized_excludes = [lexical_norm_path(r) for r in exclude_roots]
    for cand in runtime_candidates:
        cand_str = str(cand)
        if cand_str in mounted_targets or cand in forbidden_roots:
            continue
        if cand_str == "/usr" or cand_str.startswith("/usr/"):
            continue
        if any(is_within_lexical(cand, h) for h in host_homes):
            continue
        if any(is_within_lexical(h / ".trainer", cand) for h in host_homes):
            continue
        if any(
            is_within_lexical(cand, excl) or is_within_lexical(excl, cand)
            for excl in normalized_excludes
        ):
            continue
        if cand.is_dir():
            argv.extend(["--ro-bind", cand_str, cand_str])
            mounted_targets.add(cand_str)

    argv.extend(["--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"])
