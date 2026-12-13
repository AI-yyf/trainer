"""Git-diff helpers behind change-impact analysis.

Split out of the call-graph module so both files stay inside the 400-line ceiling.
``compute_change_impact`` consumes :func:`changed_files_from_diff` and
:func:`_old_file_symbols` from here.
"""

from __future__ import annotations

import re
import subprocess  # noqa: S404 - git is invoked with an argv list, no shell
from pathlib import Path

from ....core.config import child_process_environment
from ....platform.process import run_git_command

MAX_DIFF_FILES = 500

# --- git diff → changed files/symbols → affected callers -------------------


def _git(args: list[str], cwd: Path) -> str:
    try:
        completed = run_git_command(
            args,
            cwd=cwd,
            timeout=30,
            env=child_process_environment(),
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        return ""
    # rstrip only: `git status --porcelain` columns are positional, the
    # leading status byte/space must survive (`.strip()` shifted them).
    return completed.stdout.rstrip()


def changed_files_from_diff(repo_root: Path, *, since: str = "") -> tuple[list[str], str]:
    """Changed files from ``since..HEAD`` (or the working tree when omitted).

    Returns ``(files, basis)`` where basis documents the diff source honestly.
    """

    if since.strip():
        output = _git(["diff", "--name-only", f"{since.strip()}..HEAD"], repo_root)
        basis = f"git diff {since.strip()}..HEAD"
        files = [line.strip() for line in output.splitlines() if line.strip()]
    else:
        output = _git(["status", "--porcelain"], repo_root)
        basis = "git status --porcelain (working tree vs HEAD)"
        files = []
        for line in output.splitlines():
            if len(line) < 4:
                continue
            path = line[3:].strip().strip('"')
            if path.startswith("-> "):
                path = path[3:]
            if path and not path.endswith("/"):
                files.append(path)
    deduped: list[str] = []
    seen: set[str] = set()
    for item in files:
        if item not in seen:
            seen.add(item)
            deduped.append(item)
    return deduped[:MAX_DIFF_FILES], basis


def _old_file_symbols(repo_root: Path, relative: str, since: str) -> list[str]:
    """Symbol names present in ``since``'s version of the file (removed check)."""

    if not since.strip():
        return []
    blob = _git(["show", f"{since.strip()}:{relative}"], repo_root)
    if not blob:
        return []
    names: list[str] = []
    for line in blob.splitlines():
        stripped = line.strip()
        match = re.match(r"(?:async\s+)?def\s+([A-Za-z_]\w*)", stripped)
        if not match:
            match = re.match(r"(?:pub\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)", stripped)
        if not match:
            match = re.match(r"(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)", stripped)
        if match:
            names.append(match.group(1))
    return names


