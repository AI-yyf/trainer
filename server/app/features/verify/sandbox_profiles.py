"""Pure sandbox path filtering and profile builders for verification runners."""

from __future__ import annotations

import contextlib
import os
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path

from ...platform.process import SEATBELT_BRIDGING_HELPERS

_CACHE_ENV_KEYS: tuple[str, ...] = (
    "TMPDIR",
    "GOCACHE",
    "GOMODCACHE",
    "CARGO_TARGET_DIR",
    "RUFF_CACHE_DIR",
    "MYPY_CACHE_DIR",
    "PYTHONPYCACHEPREFIX",
    "XDG_CACHE_HOME",
    "NPM_CONFIG_CACHE",
    "PIP_CACHE_DIR",
)

_SENSITIVE_NON_TRAINER_HOME_RELS: tuple[str, ...] = (
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".netrc",
    ".config/gh",
)


def sbpl_escape(path: Path | str) -> str:
    """Escape a filesystem path for inclusion in a Seatbelt SBPL string literal."""
    return str(path).replace("\\", "\\\\").replace('"', '\\"')


def _forbidden_ambient_cache_roots() -> tuple[set[Path], Path | None]:
    forbidden: set[Path] = {Path("/")}
    host_tempdir: Path | None = None
    with contextlib.suppress(OSError, RuntimeError):
        forbidden.add(Path.home().resolve())
    for raw in ("/tmp", "/private/tmp", "/var/folders", "/private/var/folders"):
        with contextlib.suppress(OSError):
            forbidden.add(Path(raw).resolve())
    with contextlib.suppress(OSError):
        host_tempdir = Path(tempfile.gettempdir()).resolve()
        forbidden.add(host_tempdir)
    raw_host_tmp = (os.environ.get("TMPDIR") or "").strip()
    if raw_host_tmp and os.path.isabs(raw_host_tmp):
        with contextlib.suppress(OSError):
            forbidden.add(Path(raw_host_tmp).resolve())
    return forbidden, host_tempdir


def _is_within(path: Path, root: Path) -> bool:
    return path == root or root in path.parents


def _overlaps(a: Path, b: Path) -> bool:
    return a == b or b in a.parents or a in b.parents


def safe_writable_cache_dirs(
    env: Mapping[str, str] | None,
    *,
    resolved_project: Path | None,
    isolated_dirs: Sequence[Path],
    cwd: str | None,
) -> list[Path]:
    """Return dedicated cache directories that cannot punch holes in sandbox denies.

    Rejects ambient roots (``/``, ``$HOME``, ``/tmp``, ``/var/folders``, host
    ``TMPDIR``), any path overlapping ``<ProjectRoot>``, any path equal to an
    isolated directory, and any path beneath non-Trainer credential directories.
    Dedicated verifier cache subdirectories beneath ``.trainer``,
    ``TrainerLibrary``, or the runtime data dir remain allowed.
    """
    if not env:
        return []
    forbidden_roots, host_tempdir = _forbidden_ambient_cache_roots()
    sensitive_cred_roots: list[Path] = []
    with contextlib.suppress(OSError, RuntimeError):
        home = Path.home().resolve()
        sensitive_cred_roots = [home / rel for rel in _SENSITIVE_NON_TRAINER_HOME_RELS]
    isolated_set = set(isolated_dirs)
    resolved_cwd: Path | None = None
    if cwd:
        with contextlib.suppress(OSError):
            resolved_cwd = Path(cwd).resolve()

    out: list[Path] = []
    seen: set[Path] = set()
    for key in _CACHE_ENV_KEYS:
        raw = str(env.get(key) or "").strip()
        if not raw or not os.path.isabs(raw):
            continue
        try:
            cache_path = Path(raw).resolve()
        except OSError:
            continue
        if cache_path in seen or cache_path in forbidden_roots:
            continue
        if key == "TMPDIR" and host_tempdir is not None and _is_within(host_tempdir, cache_path):
            continue
        if resolved_project is not None and _overlaps(cache_path, resolved_project):
            continue
        if cache_path in isolated_set:
            continue
        if any(_is_within(cache_path, cred_root) for cred_root in sensitive_cred_roots):
            continue
        if resolved_cwd is not None and _is_within(cache_path, resolved_cwd):
            # Already covered by cwd read/write grant; skip redundant allow rule.
            continue
        seen.add(cache_path)
        out.append(cache_path)
    return out


def build_seatbelt_profile(
    *,
    resolved_project: Path | None,
    resolved_cwd: Path | None,
    isolated_dirs: Sequence[Path],
    safe_cache_dirs: Sequence[Path],
) -> str:
    """Build a macOS Seatbelt SBPL profile with strict rule ordering."""
    lines = [
        "(version 1)",
        "(allow default)",
        "(deny network*)",
        *[f'(deny process-exec (literal "{sbpl_escape(h)}"))' for h in SEATBELT_BRIDGING_HELPERS],
        '(deny file-read* (subpath "/private/var/folders"))',
        '(deny file-read* (subpath "/var/folders"))',
    ]
    if resolved_project is not None:
        lines.append(f'(allow file-read* (subpath "{sbpl_escape(resolved_project)}"))')
    with contextlib.suppress(OSError, RuntimeError):
        home_dir = Path.home().resolve()
        lines.append(f'(deny file-write* (subpath "{sbpl_escape(home_dir)}"))')

    ancestor_targets: list[Path] = []
    if resolved_project is not None:
        ancestor_targets.append(resolved_project)
    if resolved_cwd is not None:
        lines.append(f'(allow file-read* file-write* (subpath "{sbpl_escape(resolved_cwd)}"))')
        ancestor_targets.append(resolved_cwd)

    seen_ancestors: set[str] = set()
    for target_root in ancestor_targets:
        node = target_root.parent
        while True:
            key = str(node)
            if key not in seen_ancestors:
                seen_ancestors.add(key)
                lines.append(f'(allow file-read-metadata (literal "{sbpl_escape(node)}"))')
            if node.parent == node:
                break
            node = node.parent

    for secret_path in isolated_dirs:
        lines.append(f'(deny file-read* file-write* (subpath "{sbpl_escape(secret_path)}"))')
    for cache_path in safe_cache_dirs:
        lines.append(f'(allow file-read* file-write* (subpath "{sbpl_escape(cache_path)}"))')
    if resolved_project is not None:
        lines.append(f'(deny file-write* (subpath "{sbpl_escape(resolved_project)}"))')
    return "\n".join(lines)


def prepare_sandbox_temp_env(
    env: Mapping[str, str],
    *,
    cwd: str | None,
    project_root: str | None,
    sandbox_backend: str,
) -> dict[str, str]:
    """Direct child ``TMPDIR`` inside ``cwd/.trainer-tmp`` when safe and sandboxed."""
    child_env = dict(env)
    if sandbox_backend == "none" or not cwd:
        return child_env
    try:
        resolved_cwd = Path(cwd).resolve()
    except OSError:
        return child_env
    if not resolved_cwd.is_dir():
        return child_env
    if project_root:
        try:
            resolved_project = Path(project_root).resolve()
        except OSError:
            return child_env
        if _is_within(resolved_cwd, resolved_project):
            return child_env
    sandbox_tmp = resolved_cwd / ".trainer-tmp"
    with contextlib.suppress(OSError):
        sandbox_tmp.mkdir(parents=True, exist_ok=True)
        child_env["TMPDIR"] = str(sandbox_tmp)
    return child_env
