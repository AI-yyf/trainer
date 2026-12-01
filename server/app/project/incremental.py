"""Incremental project update: Git Diff → stale symbol detection → surgical re-index.

When a repository's HEAD advances, only the files touched by the diff need
re-indexing. This module detects those files, surgically updates the symbol
index, and returns a change summary so callers can report what actually
changed without re-reading the entire repository (P2 §六 增量更新).
"""

from __future__ import annotations

import subprocess  # noqa: S404 - git is invoked with an argv list, no shell
from pathlib import Path

from ..core.process_env import child_process_environment

_MAX_DIFF_FILES = 500


class IncrementalUpdateError(RuntimeError):
    """Git or index failure — must never be reported as "no changes"."""


def _git_run(args: list[str], cwd: Path) -> tuple[int, str, str]:
    try:
        completed = subprocess.run(  # noqa: S404 - git is invoked with an argv list, no shell
            ["git", "-C", str(cwd), *args],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
            env=child_process_environment(),
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError) as exc:
        raise IncrementalUpdateError(f"git {args[0]} could not run: {exc}") from exc
    return completed.returncode, completed.stdout.strip(), completed.stderr.strip()


def detect_changed_files(
    repo_root: Path,
    old_commit: str,
    new_commit: str,
) -> list[str]:
    """Return POSIX-relative paths changed between two commits.

    A git failure raises :class:`IncrementalUpdateError`; it is never
    conflated with "no files changed" (v1.5 P0: a stale index must never be
    presented as up to date).
    """

    if old_commit == new_commit:
        return []
    code, raw, stderr = _git_run(
        ["diff", "--name-only", f"{old_commit}..{new_commit}"],
        repo_root,
    )
    if code != 0:
        raise IncrementalUpdateError(
            f"git diff {old_commit}..{new_commit} failed (exit {code}): {stderr or 'no stderr'}"
        )
    if not raw:
        return []
    paths: list[str] = []
    for line in raw.splitlines():
        cleaned = line.strip().replace("\\", "/")
        if cleaned and cleaned not in paths:
            paths.append(cleaned)
    return paths[:_MAX_DIFF_FILES]
