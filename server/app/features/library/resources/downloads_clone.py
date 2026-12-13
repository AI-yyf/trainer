"""Shallow git clone transport; never leaves a partially populated destination behind."""
from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

from ....core.config import child_process_environment
from .downloads_models import GIT_CLONE_TIMEOUT_SECONDS


def _git_executable() -> str | None:
    try:
        return shutil.which("git")
    except OSError:  # pragma: no cover - defensive: whose() only raises on bad PATH
        return None

def _clone_repository(clone_url: str, destination: Path) -> bool:
    """Clone ``--depth 1`` into ``destination``; never leaves a partial tree."""

    git = _git_executable()
    if not git:
        return False
    environment = {
        # A copy of this process's environment without the sidecar's own token.
        **child_process_environment(),
        # Never let git block on an interactive credential prompt.
        "GIT_TERMINAL_PROMPT": "0",
        "GCM_INTERACTIVE": "never",
    }
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        return False
    try:
        result = subprocess.run(
            [
                git,
                "clone",
                "-c",
                "core.symlinks=false",
                "-c",
                "core.fsmonitor=false",
                "--depth",
                "1",
                "--single-branch",
                "--no-tags",
                clone_url,
                str(destination),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=GIT_CLONE_TIMEOUT_SECONDS,
            env=environment,
            cwd=str(destination.parent),
        )
    except (OSError, subprocess.SubprocessError):
        shutil.rmtree(destination, ignore_errors=True)
        return False
    if result.returncode != 0:
        # A failed clone can leave a partially populated directory behind.
        shutil.rmtree(destination, ignore_errors=True)
        return False
    if not destination.is_dir():
        shutil.rmtree(destination, ignore_errors=True)
        return False
    return True
