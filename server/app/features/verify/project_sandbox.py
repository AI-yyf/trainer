"""Bounded, symlink-free project copies into the isolated evaluation sandbox."""
from __future__ import annotations

import os
import shutil
import stat
from pathlib import Path

_PROJECT_COPY_IGNORED_DIRS = {
    ".git",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "node_modules",
    "dist",
    "build",
    ".next",
    ".turbo",
    "target",
    "vendor",
    ".cargo",
    "coverage",
    "playwright-report",
    "test-results",
    "assets",
    "output",
    ".tmp-test",
}

_PROJECT_COPY_MAX_FILES = 6000

_PROJECT_COPY_MAX_BYTES = 150 * 1024 * 1024

def _path_is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False

_PROJECT_SANDBOX_DEGRADE_SUMMARIES: dict[str, str] = {
    "file_count_limit_exceeded": (
        f"Project exceeds the full-sandbox copy cap ({_PROJECT_COPY_MAX_FILES} files); "
        "evaluation degraded to an isolated single-file sandbox (cross-file imports and project tests were skipped)."
    ),
    "byte_limit_exceeded": (
        f"Project exceeds the full-sandbox copy cap ({_PROJECT_COPY_MAX_BYTES // (1024 * 1024)} MiB); "
        "evaluation degraded to an isolated single-file sandbox (cross-file imports and project tests were skipped)."
    ),
    "copy_io_error": (
        "Could not copy the project tree into the isolated evaluation sandbox due to a filesystem error; "
        "evaluation degraded to single-file scope."
    ),
}


def project_sandbox_degrade_summary(reason: str | None) -> str | None:
    """Return a current-threshold diagnostic summary for sandbox degradation."""
    if reason == "file_count_limit_exceeded":
        return (
            f"Project exceeds the full-sandbox copy cap ({_PROJECT_COPY_MAX_FILES} files); "
            "evaluation degraded to an isolated single-file sandbox (cross-file imports and project tests were skipped)."
        )
    if reason == "byte_limit_exceeded":
        return (
            f"Project exceeds the full-sandbox copy cap ({_PROJECT_COPY_MAX_BYTES // (1024 * 1024)} MiB); "
            "evaluation degraded to an isolated single-file sandbox (cross-file imports and project tests were skipped)."
        )
    if reason in _PROJECT_SANDBOX_DEGRADE_SUMMARIES:
        return _PROJECT_SANDBOX_DEGRADE_SUMMARIES[reason]
    return None

def _copy_project_to_sandbox_with_reason(project_root: Path, sandbox: Path) -> tuple[bool, str | None]:
    """Copy a bounded, symlink-free project tree and return any degrade reason."""
    if not project_root.is_dir():
        return False, "not_directory"
    total_files = 0
    total_bytes = 0
    for current, dirs, files in os.walk(project_root, followlinks=False):
        current_path = Path(current)
        dirs[:] = [
            name
            for name in dirs
            if name not in _PROJECT_COPY_IGNORED_DIRS
            and not (current_path / name).is_symlink()
        ]
        for name in files:
            source = current_path / name
            if source.is_symlink():
                continue
            try:
                file_stat = source.stat()
            except OSError:
                continue
            if not stat.S_ISREG(file_stat.st_mode):
                continue
            total_bytes += file_stat.st_size
            total_files += 1
            if total_files > _PROJECT_COPY_MAX_FILES:
                return False, "file_count_limit_exceeded"
            if total_bytes > _PROJECT_COPY_MAX_BYTES:
                return False, "byte_limit_exceeded"
    for current, dirs, files in os.walk(project_root, followlinks=False):
        current_path = Path(current)
        dirs[:] = [
            name
            for name in dirs
            if name not in _PROJECT_COPY_IGNORED_DIRS
            and not (current_path / name).is_symlink()
        ]
        for name in files:
            source = current_path / name
            if source.is_symlink():
                continue
            try:
                file_stat = source.stat()
            except OSError:
                continue
            if not stat.S_ISREG(file_stat.st_mode):
                continue
            destination = sandbox / source.relative_to(project_root)
            try:
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)
            except OSError:
                return False, "copy_io_error"
    # Expose project node_modules via a read-only symlink (kernel sandbox keeps
    # <ProjectRoot> read-only) so TypeScript/JS checks resolve real @types and runners.
    src_node_modules = project_root / "node_modules"
    dst_node_modules = sandbox / "node_modules"
    if src_node_modules.is_dir() and not dst_node_modules.exists():
        try:
            dst_node_modules.symlink_to(src_node_modules, target_is_directory=True)
        except OSError:
            pass
    return True, None

def _copy_project_to_sandbox(project_root: Path, sandbox: Path) -> bool:
    """Copy a bounded, symlink-free project tree for project-test verification.

    The learner project itself is never written to. The copy exists so a
    training card's `pytest` check can discover the project's own tests while
    the edited file comes from the in-memory editor buffer.
    """
    copied, _reason = _copy_project_to_sandbox_with_reason(project_root, sandbox)
    return copied

def _snippet_filename_for_language(language_id: object) -> str:
    lang = str(language_id or "").strip().lower()
    mapping = {
        "typescript": "trainer_snippet.ts",
        "ts": "trainer_snippet.ts",
        "typescriptreact": "trainer_snippet.tsx",
        "tsx": "trainer_snippet.tsx",
        "javascript": "trainer_snippet.js",
        "js": "trainer_snippet.js",
        "javascriptreact": "trainer_snippet.jsx",
        "jsx": "trainer_snippet.jsx",
        "go": "trainer_snippet.go",
        "golang": "trainer_snippet.go",
        "rust": "trainer_snippet.rs",
        "rs": "trainer_snippet.rs",
        "c": "trainer_snippet.c",
        "cpp": "trainer_snippet.cpp",
        "c++": "trainer_snippet.cpp",
    }
    return mapping.get(lang, "trainer_snippet.py")
