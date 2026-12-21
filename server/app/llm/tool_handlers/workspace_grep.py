"""Bounded read-only ``grep`` handler for ``project_read(action='grep')``."""

from __future__ import annotations

import fnmatch
import logging
import os
import re
from pathlib import Path
from typing import Any

from ...features.workspace.universal_file_reader import (
    EXTRACTABLE_DOCUMENT_SUFFIXES,
    extract_searchable_text_for_grep,
)
from .registry_core import ToolContext, _resolve_workspace_root, _safe_path_under

logger = logging.getLogger("trainer.llm.tools")

_IGNORED_DIR_NAMES = frozenset(
    {
        ".git",
        ".hg",
        ".svn",
        "node_modules",
        ".venv",
        "venv",
        "__pycache__",
        ".mypy_cache",
        ".pytest_cache",
        ".ruff_cache",
        "dist",
        "build",
        ".next",
        ".trainer",
        ".trainer-runtime",
    }
)
_MAX_SCANNED_FILES = 2_000
_MAX_EXTRACTED_DOCS = 40
_MAX_LINE_PREVIEW_CHARS = 240


async def _handle_grep_workspace_files(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    raw_query = str(args.get("query") or "").strip()
    raw_pattern = str(args.get("pattern") or "").strip()
    # Allow either query="<regex>" (with optional pattern="<glob>") or pattern="<regex>" when query omitted.
    search_text = raw_query or raw_pattern
    file_glob = raw_pattern if raw_query else ""
    if not search_text:
        return {
            "ok": False,
            "error": "missing_query",
            "detail": "project_read(action='grep') requires a non-empty query.",
        }

    root = _resolve_workspace_root(context)
    if root is None or not root.is_dir():
        return {
            "ok": False,
            "error": "workspace_root_required",
            "detail": "No readable local workspace root is configured for grep.",
        }

    from ..library_exec_process import (
        sidecar_runtime_relpath_reason,
        sidecar_secret_read_deny_predicate,
        sidecar_secret_read_deny_reason,
    )

    subdir_raw = str(args.get("directory") or args.get("path") or "").strip()
    base = root
    if subdir_raw and subdir_raw not in {".", "./"}:
        lexical_reason = sidecar_runtime_relpath_reason(subdir_raw)
        if lexical_reason is not None:
            return {"ok": False, "error": "protected_sidecar_path", "detail": lexical_reason}
        resolved_base = _safe_path_under(root, subdir_raw)
        if resolved_base is None or not resolved_base.exists():
            return {"ok": False, "error": "not_found", "detail": f"Path {subdir_raw!r} not found in workspace."}
        active_reason = sidecar_secret_read_deny_reason(resolved_base, access_root=root)
        if active_reason is not None:
            return {"ok": False, "error": "protected_sidecar_path", "detail": active_reason}
        base = resolved_base

    try:
        limit = max(1, min(int(args.get("limit", 40)), 100))
    except Exception:
        limit = 40
    case_sensitive = args.get("case_sensitive") is True
    flags = 0 if case_sensitive else re.IGNORECASE
    try:
        regex = re.compile(search_text, flags)
    except re.error:
        regex = re.compile(re.escape(search_text), flags)

    secret_deny = sidecar_secret_read_deny_predicate(root)
    matches: list[dict[str, Any]] = []
    scanned_files = 0
    extracted_docs = 0
    truncated = False

    def _scan_file(file_path: Path) -> bool:
        nonlocal scanned_files, extracted_docs, truncated
        if file_path.is_symlink() or secret_deny(file_path) is not None:
            return False
        try:
            rel = file_path.resolve().relative_to(root.resolve()).as_posix()
        except (OSError, ValueError):
            return False
        if sidecar_runtime_relpath_reason(rel) is not None:
            return False
        if file_glob and not (
            fnmatch.fnmatch(file_path.name, file_glob) or fnmatch.fnmatch(rel, file_glob)
        ):
            return False
        is_doc = file_path.suffix.lower() in EXTRACTABLE_DOCUMENT_SUFFIXES
        if is_doc:
            if extracted_docs >= _MAX_EXTRACTED_DOCS:
                return False
            extracted_docs += 1
        chunks = extract_searchable_text_for_grep(file_path)
        if not chunks:
            return False
        scanned_files += 1
        for page_no, text in chunks:
            for line_no, line in enumerate(text.splitlines(), start=1):
                if regex.search(line):
                    entry: dict[str, Any] = {
                        "path": rel,
                        "line": line_no,
                        "text": line.strip()[:_MAX_LINE_PREVIEW_CHARS],
                    }
                    if page_no is not None:
                        entry["page"] = page_no
                    matches.append(entry)
                    if len(matches) >= limit:
                        truncated = True
                        return True
        if scanned_files >= _MAX_SCANNED_FILES:
            truncated = True
            return True
        return False

    if base.is_file():
        _scan_file(base)
    else:
        stop = False
        for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
            dirnames[:] = sorted(
                d
                for d in dirnames
                if d not in _IGNORED_DIR_NAMES
                and d.casefold() != ".trainer-runtime"
                and not os.path.islink(os.path.join(dirpath, d))
                and secret_deny(Path(dirpath) / d) is None
            )
            for filename in sorted(filenames):
                if _scan_file(Path(dirpath) / filename):
                    stop = True
                    break
            if stop:
                break

    return {
        "ok": True,
        "query": search_text,
        "scanned_files": scanned_files,
        "truncated": truncated,
        "matches": matches,
    }
