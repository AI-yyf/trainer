"""Pure sandbox path filtering and profile builders for verification runners."""

from __future__ import annotations

import contextlib
import json
import os
import sys
import tempfile
from collections.abc import Mapping, Sequence
from pathlib import Path

from ...platform.bwrap_sandbox import (
    append_minimal_bwrap_rootfs_args,
    default_bwrap_forbidden_roots,
    is_within_lexical,
    lexical_norm_path,
    pyvenv_base_dirs,
    resolve_real_host_homes,
)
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

SENSITIVE_HOME_RELS: tuple[str, ...] = (
    ".trainer",
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".netrc",
    ".config/gh",
    "TrainerLibrary",
    "Library/Keychains",
    "Library/Cookies",
    ".npmrc",
    ".git-credentials",
    ".docker",
    ".azure",
    ".config/gcloud",
    ".zsh_history",
    ".bash_history",
    ".pypirc",
)

_SENSITIVE_NON_TRAINER_HOME_RELS: tuple[str, ...] = tuple(
    rel for rel in SENSITIVE_HOME_RELS if rel not in {".trainer", "TrainerLibrary"}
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
        "(deny file-write*)",
        '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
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
    for secret_path in isolated_dirs:
        if any(_is_within(secret_path, cache_path) for cache_path in safe_cache_dirs):
            lines.append(f'(deny file-read* file-write* (subpath "{sbpl_escape(secret_path)}"))')
    if resolved_project is not None:
        lines.append(f'(deny file-write* (subpath "{sbpl_escape(resolved_project)}"))')
    return "\n".join(lines)


def _executable_readonly_prefixes(argv: Sequence[str]) -> list[Path]:
    if not argv:
        return []
    raw_exe = str(argv[0] or "").strip()
    if not raw_exe or not os.path.isabs(raw_exe):
        return []
    candidates: list[Path] = []
    for exe_path in (raw_exe, os.path.realpath(raw_exe)):
        exe_dir = lexical_norm_path(exe_path).parent
        parent = exe_dir.parent if exe_dir.name == "bin" and exe_dir.parent != Path("/") else exe_dir
        for item in (parent, exe_dir, *pyvenv_base_dirs(parent)):
            if item not in candidates:
                candidates.append(item)
    return candidates


def build_verify_bwrap_argv(
    bwrap: str,
    argv: Sequence[str],
    *,
    resolved_project: Path | None,
    resolved_cwd: Path | None,
    isolated_dirs: Sequence[Path],
    safe_cache_dirs: Sequence[Path],
) -> list[str]:
    """Build an empty-rootfs Linux ``bwrap`` command for project/snippet verification."""
    wrapped: list[str] = [
        bwrap,
        "--die-with-parent",
        "--unshare-net",
        "--unshare-pid",
        "--unshare-ipc",
    ]
    mounted_targets: set[str] = set()
    host_homes = resolve_real_host_homes()
    forbidden_roots = default_bwrap_forbidden_roots(host_homes)
    exclude_roots: list[Path] = list(isolated_dirs)
    if resolved_project is not None:
        exclude_roots.append(resolved_project)
    if resolved_cwd is not None:
        exclude_roots.append(resolved_cwd)

    append_minimal_bwrap_rootfs_args(
        wrapped,
        mounted_targets=mounted_targets,
        forbidden_roots=forbidden_roots,
        host_homes=host_homes,
        extra_readonly_prefixes=_executable_readonly_prefixes(argv),
        exclude_roots=exclude_roots,
    )
    mounted_roots: list[Path] = [Path(t) for t in mounted_targets]
    if resolved_project is not None:
        wrapped.extend(["--ro-bind", str(resolved_project), str(resolved_project)])
        mounted_roots.append(resolved_project)
    if resolved_cwd is not None:
        wrapped.extend(["--bind", str(resolved_cwd), str(resolved_cwd)])
        mounted_roots.append(resolved_cwd)
    for cache_path in safe_cache_dirs:
        if cache_path.is_dir():
            wrapped.extend(["--bind", str(cache_path), str(cache_path)])
            mounted_roots.append(cache_path)
    for secret_path in isolated_dirs:
        if not any(is_within_lexical(secret_path, root) for root in mounted_roots):
            continue
        if secret_path.is_dir():
            wrapped.extend(["--tmpfs", str(secret_path)])
        elif secret_path.is_file():
            wrapped.extend(["--ro-bind", "/dev/null", str(secret_path)])
    if resolved_cwd is not None:
        wrapped.extend(["--chdir", str(resolved_cwd)])
    wrapped.extend(["--", *argv])
    return wrapped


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
        tmp_str = str(sandbox_tmp)
        child_env["TMPDIR"] = tmp_str
        child_env["TEMP"] = tmp_str
        child_env["TMP"] = tmp_str
    if sandbox_backend == "windows_appcontainer":
        cur_opts = str(child_env.get("NODE_OPTIONS") or "").strip()
        for flag in ("--preserve-symlinks", "--preserve-symlinks-main"):
            if flag not in cur_opts.split():
                cur_opts = f"{cur_opts} {flag}".strip()
        if "ac_node_preload.cjs" not in cur_opts:
            preload_file = sandbox_tmp / "ac_node_preload.cjs"
            py_paths = [p for p in sys.path if p and "_MEI" not in p and os.path.isdir(p)]
            sp_json = json.dumps(json.dumps({"path": py_paths, "prefix": sys.prefix}))
            vi_json = json.dumps(json.dumps(list(sys.version_info)))
            preload_src = (
                "const cp = require('child_process');\n"
                "const orig = cp.execFileSync;\n"
                "cp.execFileSync = function(file, args, options) {\n"
                "  const ci = Array.isArray(args) ? args.indexOf('-c') : -1;\n"
                "  const code = ci >= 0 ? args[ci + 1] : null;\n"
                "  if (typeof code === 'string') {\n"
                f"    if (code.includes('sys.version_info')) return {vi_json};\n"
                f"    if (code.includes('dict(path=orig_sys_path')) return {sp_json};\n"
                "  }\n"
                "  return orig.apply(this, arguments);\n"
                "};\n"
            )
            with contextlib.suppress(OSError):
                preload_file.write_text(preload_src, encoding="utf-8")
                cur_opts = f'{cur_opts} --require "{preload_file.as_posix()}"'.strip()
        child_env["NODE_OPTIONS"] = cur_opts
    return child_env


def build_windows_library_exec_argv(
    win_sandbox: str,
    *,
    scope: str,
    resolved_lib: Path,
    project_root: Path | None,
    guard_dir: Path,
    protected_rels: Sequence[str],
    secret_paths: Sequence[Path],
    comspec: str,
    command: str,
) -> list[str]:
    """Build hardened Windows AppContainer argv for ``library_exec``."""
    argv: list[str] = [
        win_sandbox, "--mode", "library-exec", "--scope", scope,
        "--rw", str(resolved_lib), "--cwd", str(resolved_lib),
    ]
    if guard_dir.exists():
        argv.extend(["--ro", str(guard_dir)])
    deny_paths: list[Path] = [lexical_norm_path(resolved_lib / rel) for rel in protected_rels]
    if project_root is not None:
        resolved_proj = project_root.resolve()
        if resolved_proj != resolved_lib and _is_within(resolved_proj, resolved_lib):
            deny_paths.append(resolved_proj)
    for secret_path in secret_paths:
        if _is_within(secret_path.resolve(), resolved_lib):
            deny_paths.append(secret_path)
    seen: set[str] = set()
    for deny_path in deny_paths:
        deny_str = str(deny_path)
        if deny_str not in seen:
            seen.add(deny_str)
            argv.extend(["--deny", deny_str])
    argv.extend(["--", comspec, "/d", "/c", command])
    return argv
