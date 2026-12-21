"""Workspace file listing tool handlers.

Split out of ``workspace_memory_and_plan`` so that module keeps one lane per
file: walking the learner's project tree, pruning sidecar runtime state and
answering "what is in this workspace" are one self-contained responsibility.
The project root is read-only here; importing lives in ``workspace_import``.
"""

from __future__ import annotations

import asyncio
import fnmatch
import logging
import os
from pathlib import Path, PurePosixPath
from typing import Any, Callable

from .registry_core import (
    ToolContext,
    _resolve_workspace_root,
    _safe_path_under,
    _snapshot_file_list,
    _snapshot_path_matches,
)

logger = logging.getLogger("trainer.llm.tools")

_WORKSPACE_IGNORED_DIRS: frozenset[str] = frozenset(
    {
        ".git",
        ".hg",
        ".svn",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        ".next",
        ".nuxt",
        ".turbo",
        "dist",
        "build",
        "target",
        ".idea",
    }
)


def _is_ignored_workspace_relpath(rel_path: str) -> bool:
    parts = [part for part in rel_path.replace("\\", "/").split("/") if part and part != "."]
    return any(part in _WORKSPACE_IGNORED_DIRS for part in parts)


def _sidecar_state_walk_predicate(root: Path) -> Callable[[Path], bool]:
    """Build a predicate that rejects sidecar runtime state anywhere under ``root``.

    A project can legitimately host the sidecar's own data dir (a Trainer root nested in the
    workspace), so the walk has to prune it instead of listing the cookie vault and the SQLite
    database as ordinary project files.
    """
    from ..library_exec_process import (
        sidecar_runtime_relpath_reason,
        sidecar_secret_read_deny_predicate,
    )

    active_reason = sidecar_secret_read_deny_predicate(root)

    def _is_sidecar_state(absolute: Path) -> bool:
        try:
            rel_posix = str(absolute.relative_to(root)).replace("\\", "/")
        except ValueError:
            rel_posix = ""
        if sidecar_runtime_relpath_reason(rel_posix) is not None:
            return True
        return active_reason(absolute) is not None

    return _is_sidecar_state


def _workspace_matches_pattern(rel_posix: str, pattern_raw: str) -> bool:
    normalized = rel_posix.strip("/")
    if not normalized:
        return False
    pattern = pattern_raw.strip() or "**/*"
    if pattern in {"**/*", "*", "**"}:
        return True
    if "/" not in pattern and "**" not in pattern:
        return fnmatch.fnmatch(PurePosixPath(normalized).name, pattern)
    return PurePosixPath(normalized).match(pattern) or fnmatch.fnmatch(normalized, pattern)


def _walk_workspace_files(
    root: Path,
    search_root: Path,
    pattern: str,
    *,
    max_depth: int | None,
    limit: int,
    include_ignored: bool = False,
) -> tuple[list[dict[str, Any]], int]:
    """Collect matching workspace paths on disk.

    Kept synchronous so the handler can run it with ``asyncio.to_thread``: a
    large tree walk on the event loop would stall every in-flight request.
    """
    collected: list[dict[str, Any]] = []
    total_seen = 0
    root_parts_count = len(search_root.resolve().parts)
    is_sidecar_state = _sidecar_state_walk_predicate(root)
    explicit_sub = search_root.resolve() != root.resolve()
    rel_base_parts = [p for p in str(search_root.resolve().relative_to(root.resolve())).replace("\\", "/").split("/") if p and p != "."] if explicit_sub else []
    always_skip = {".git"}
    skip_dirs = always_skip if include_ignored else _WORKSPACE_IGNORED_DIRS
    for current_dir, dirnames, filenames in os.walk(search_root, followlinks=False):
        current_path = Path(current_dir)
        rel_dir_parts = current_path.resolve().parts[root_parts_count:]
        current_depth = len(rel_dir_parts)
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in skip_dirs and not is_sidecar_state(current_path / d)
        )
        if max_depth is not None and current_depth >= max_depth:
            dirnames[:] = []
        for dirname in dirnames:
            full_dir = current_path / dirname
            rel_posix = str(full_dir.relative_to(root)).replace("\\", "/")
            if _workspace_matches_pattern(rel_posix, pattern):
                total_seen += 1
                if len(collected) < limit:
                    collected.append({"path": rel_posix, "is_dir": True, "size": 0})
        for filename in sorted(filenames):
            full_file = current_path / filename
            rel_posix = str(full_file.relative_to(root)).replace("\\", "/")
            rel_under_search = rel_posix.split("/")[len(rel_base_parts):]
            if any(part in skip_dirs for part in rel_under_search):
                continue
            if is_sidecar_state(full_file):
                continue
            if not _workspace_matches_pattern(rel_posix, pattern):
                continue
            try:
                stat = full_file.stat()
            except Exception as exc:
                logger.debug("Suppressed exception in workspace_files: %s", exc)
                continue
            total_seen += 1
            if len(collected) < limit:
                collected.append(
                    {
                        "path": rel_posix,
                        "is_dir": False,
                        "size": stat.st_size,
                    }
                )
    return collected, total_seen


async def _handle_list_workspace_files(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    pattern_raw = str(args.get("pattern") or "**/*").strip() or "**/*"
    directory_input = str(args.get("directory") or "").strip().replace("\\", "/")
    if pattern_raw.startswith("/") or directory_input.startswith("/"):
        return {
            "ok": False,
            "error": "absolute_pattern_rejected",
            "detail": "Pattern and directory must be relative to the workspace root.",
        }
    directory_raw = directory_input.strip("/")
    if directory_raw in {".", ""}:
        directory_raw = ""
    raw_max_depth = args.get("max_depth")
    max_depth: int | None = None
    if raw_max_depth is not None:
        try:
            max_depth = max(1, min(int(raw_max_depth), 12))
        except Exception as exc:
            logger.debug("Suppressed exception in workspace_files: %s", exc)
            max_depth = None
    try:
        limit = max(1, min(int(args.get("limit", 120)), 400))
    except Exception as exc:
        logger.debug("Suppressed exception in workspace_files: %s", exc)
        limit = 120
    root = _resolve_workspace_root(context)
    if root is not None:
        from ..library_exec_process import sidecar_secret_read_deny_reason

        # A workspace root that *is* the sidecar data dir cannot be listed without exposing the
        # SQLite database and the managed sandboxes, so refuse loudly instead of walking it.
        root_reason = sidecar_secret_read_deny_reason(root, access_root=root)
        if root_reason is not None:
            return {"ok": False, "error": "protected_sidecar_path", "detail": root_reason}
        search_root = _safe_path_under(root, directory_raw) if directory_raw else root
        if search_root is None or not search_root.is_dir():
            return {
                "ok": False,
                "error": "directory_not_found",
                "detail": f"Directory {directory_raw or '.'!r} does not exist in the workspace.",
            }
        # If pattern includes a leading directory prefix like "src/**/*" and directory wasn't set,
        # keep walking pruned tree cleanly.
        try:
            collected, total_seen = await asyncio.to_thread(
                _walk_workspace_files,
                root,
                search_root,
                pattern_raw,
                max_depth=max_depth,
                limit=limit,
                include_ignored=args.get("include_ignored") is True,
            )
        except Exception as exc:
            logger.debug("Suppressed exception in workspace_files: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        return {
            "ok": True,
            "pattern": pattern_raw,
            "directory": directory_raw or ".",
            "items": collected,
            "total_seen": total_seen,
            "truncated": total_seen > len(collected),
            "source": "workspace_disk",
        }
    snapshot_items = _snapshot_file_list(context)
    if not snapshot_items:
        return {
            "ok": False,
            "error": "no_workspace",
            "detail": "No workspace path is currently available; the learner has not opened a folder.",
        }
    from ..library_exec_process import sidecar_runtime_relpath_reason

    filtered = []
    for item in snapshot_items:
        rel_path = str(item.get("path") or "").replace("\\", "/")
        if _is_ignored_workspace_relpath(rel_path):
            continue
        if sidecar_runtime_relpath_reason(rel_path) is not None:
            continue
        if directory_raw and not (rel_path == directory_raw or rel_path.startswith(directory_raw + "/")):
            continue
        if _snapshot_path_matches(rel_path, pattern_raw):
            filtered.append(item)
    return {
        "ok": True,
        "pattern": pattern_raw,
        "directory": directory_raw or ".",
        "items": filtered[:limit],
        "total_seen": len(filtered),
        "truncated": len(filtered) > limit,
        "source": "workspace_snapshot",
    }
