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
    if sys.platform != "win32":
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


HOME_CREDENTIAL_SUBPATHS: tuple[str, ...] = (
    ".trainer",
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".netrc",
    ".config",
    ".docker",
    ".azure",
    ".npmrc",
    ".git-credentials",
    ".pypirc",
    ".zsh_history",
    ".bash_history",
    "Library/Keychains",
    "Library/Cookies",
)


def _overlaps_home_credential(cand: Path, host_homes: Sequence[Path]) -> bool:
    for home in host_homes:
        for rel in HOME_CREDENTIAL_SUBPATHS:
            cred = lexical_norm_path(home / rel)
            if is_within_lexical(cand, cred) or is_within_lexical(cred, cand):
                return True
    return False


def pyvenv_base_dirs(prefix: Path) -> list[Path]:
    """Return base interpreter root directories referenced by ``pyvenv.cfg``."""
    cfg = prefix / "pyvenv.cfg"
    if not cfg.is_file():
        return []
    out: list[Path] = []
    with contextlib.suppress(OSError):
        for line in cfg.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.strip().lower().startswith("home") and "=" in line:
                raw_home = line.split("=", 1)[1].strip()
                if raw_home and os.path.isabs(raw_home):
                    home_path = lexical_norm_path(raw_home)
                    out.append(
                        home_path.parent
                        if home_path.name == "bin" and home_path.parent != Path("/")
                        else home_path
                    )
    return out


def _collect_nested_proj_venvs(
    resolved_proj: Path | None,
    resolved_lib: Path | None,
    host_homes: Sequence[Path],
) -> list[Path]:
    if resolved_proj is None or (
        resolved_lib is not None and is_within_lexical(resolved_lib, resolved_proj)
    ):
        return []
    nested: list[Path] = []
    for raw_root in (sys.prefix, sys.base_prefix):
        if not raw_root:
            continue
        root = lexical_norm_path(raw_root)
        if (
            root != resolved_proj
            and is_within_lexical(root, resolved_proj)
            and (root / "pyvenv.cfg").is_file()
            and not _overlaps_home_credential(root, host_homes)
            and root not in nested
        ):
            nested.append(root)
    return nested


def bind_empty_project_or_nested_venv_bwrap(
    argv: list[str],
    *,
    resolved_proj: Path,
    resolved_lib: Path,
    host_homes: Sequence[Path],
    empty_readonly_dir: Path,
) -> None:
    """Mask ``resolved_proj`` read-only while exposing a nested venv prefix if needed."""
    nested_venvs = _collect_nested_proj_venvs(resolved_proj, resolved_lib, host_homes)
    if nested_venvs:
        argv.extend(["--tmpfs", str(resolved_proj)])
        for venv_root in nested_venvs:
            argv.extend(["--ro-bind", str(venv_root), str(venv_root)])
        return
    empty_readonly_dir.mkdir(parents=True, exist_ok=True)
    with contextlib.suppress(OSError):
        os.chmod(empty_readonly_dir, 0o555)
    argv.extend(["--ro-bind", str(empty_readonly_dir), str(resolved_proj)])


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
    raw_candidates: list[str | Path] = [
        sys.prefix,
        sys.base_prefix,
        *pyvenv_base_dirs(lexical_norm_path(sys.prefix)),
    ]
    if sys.executable:
        with contextlib.suppress(OSError):
            exe_dir = lexical_norm_path(os.path.realpath(sys.executable)).parent
            raw_candidates.append(
                exe_dir.parent if exe_dir.name == "bin" and exe_dir.parent != Path("/") else exe_dir
            )
            raw_candidates.append(exe_dir)
    uv_python_dir = os.environ.get("UV_PYTHON_INSTALL_DIR", "").strip()
    if uv_python_dir and os.path.isabs(uv_python_dir):
        raw_candidates.append(uv_python_dir)
    raw_candidates.extend(("/opt/hostedtoolcache", "/nix/store"))
    raw_candidates.extend(extra_readonly_prefixes)

    for raw_prefix in raw_candidates:
        if not raw_prefix:
            continue
        cand = lexical_norm_path(raw_prefix)
        if cand not in runtime_candidates:
            runtime_candidates.append(cand)

    normalized_excludes = [lexical_norm_path(r) for r in exclude_roots]
    home_set = {lexical_norm_path(h) for h in host_homes}
    for cand in runtime_candidates:
        cand_str = str(cand)
        if cand_str in mounted_targets or cand in forbidden_roots or cand in home_set:
            continue
        if cand_str == "/usr" or cand_str.startswith("/usr/"):
            continue
        # Never mount $HOME wholesale or any credential subpath; allow explicit runtime/venv
        # prefixes (e.g. server/.venv, ~/.local/share/uv/python) strictly read-only.
        if _overlaps_home_credential(cand, host_homes):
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
