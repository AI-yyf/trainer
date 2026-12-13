"""Workspace file import tool handlers.

Split out of ``workspace_files`` so that module keeps one lane per file:
listing the learner's project tree and copying selected files into the managed
library are separate responsibilities. The project root stays read-only — an
import copies into ``<LibraryRoot>`` and indexes there, never the other way
round.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from .organization_and_sandbox import (
    _handle_index_sandbox_file,
    _handle_write_sandbox_file,
)
from .registry_core import (
    ToolContext,
    _normalize_workspace_relpath,
    _resolve_workspace_root,
    _safe_path_under,
    _snapshot_file_listed,
    _snapshot_file_record,
    _workspace_file_snapshot,
)
from .workspace_files import _handle_list_workspace_files

logger = logging.getLogger("trainer.llm.tools")


async def _import_single_workspace_item(
    context: ToolContext,
    path_raw: str,
    *,
    folder: str = "",
    extra_tags: list[str] | None = None,
) -> dict[str, Any]:
    relative = _normalize_workspace_relpath(path_raw)
    from ..library_exec_process import (
        sidecar_runtime_relpath_reason,
        sidecar_secret_read_deny_reason,
    )

    # Importing copies project content into <LibraryRoot> and indexes it, so sidecar runtime
    # state must never be importable — it would turn the vault into a searchable library resource.
    lexical_reason = sidecar_runtime_relpath_reason(path_raw)
    if lexical_reason is not None:
        return {"ok": False, "error": "protected_sidecar_path", "detail": lexical_reason, "path": relative}
    text: str | None = None
    source = "workspace_snapshot"
    root = _resolve_workspace_root(context)
    target = _safe_path_under(root, path_raw) if root is not None else None
    if target is not None:
        active_reason = sidecar_secret_read_deny_reason(target, access_root=root)
        if active_reason is not None:
            return {
                "ok": False,
                "error": "protected_sidecar_path",
                "detail": active_reason,
                "path": relative,
            }
    if target is not None and target.is_file():
        try:
            text = target.read_text(encoding="utf-8", errors="replace")
            source = "workspace_disk"
            relative = str(target.relative_to(root)).replace("\\", "/") if root is not None else relative
        except Exception as exc:
            logger.debug("Suppressed exception in workspace_files: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc), "path": relative}
    if text is None:
        record = _snapshot_file_record(context, path_raw)
        if record is None:
            if _snapshot_file_listed(context, path_raw):
                remember = getattr(context.runtime, "remember_requested_workspace_file", None) if context.runtime is not None else None
                if callable(remember):
                    remember(context.workspace_id, relative)
                return {
                    "ok": False,
                    "error": "snapshot_content_unavailable",
                    "listed": True,
                    "path": relative,
                    "detail": (
                        f"Path {path_raw!r} is listed in the host workspace snapshot, "
                        "but this turn did not include its file body so it cannot be imported yet."
                    ),
                }
            return {
                "ok": False,
                "error": "not_found",
                "path": relative,
                "detail": f"Path {path_raw!r} is not available in the host workspace snapshot.",
            }
        text = str(record.get("content") or "")
        relative = str(record.get("path") or relative)
    if not text.strip():
        return {"ok": False, "error": "empty_file", "path": relative, "detail": f"Path {relative!r} has no importable text."}
    safe_folder = "/".join(
        part.strip()
        for part in folder.replace("\\", "/").split("/")
        if part.strip() and part.strip() not in {".", ".."}
    )
    dest = (
        f"sources/workspace/{safe_folder}/{Path(relative).name}"
        if safe_folder
        else f"sources/workspace/{relative.lstrip('/')}"
    )
    written = await _handle_write_sandbox_file(context, {"path": dest, "content": text, "create": True})
    if written.get("ok") is not True:
        return written
    base_tags = ["workspace", "remote"] if _workspace_file_snapshot(context).get("is_remote") else ["workspace"]
    if safe_folder:
        base_tags.append(safe_folder)
    for tag in (extra_tags or []):
        clean_tag = str(tag).strip()
        if clean_tag and clean_tag not in base_tags:
            base_tags.append(clean_tag)
    indexed = await _handle_index_sandbox_file(
        context,
        {
            "path": dest,
            "name": Path(relative).name,
            "tags": base_tags[:20],
        },
    )
    return {
        "ok": True,
        "imported": True,
        "source": source,
        "workspace_path": relative,
        "sandbox_path": dest,
        "bytes": len(text.encode("utf-8", errors="replace")),
        "library": indexed if indexed.get("ok") is True else None,
        "note": relative,
    }


async def _handle_import_workspace_file(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    """Selectively copy one or more learner-project files/folders into the local Trainer library."""
    folder = str(args.get("folder") or args.get("folder_path") or "").strip()
    raw_tags = args.get("tags")
    extra_tags = (
        [str(tag).strip() for tag in raw_tags if str(tag).strip()][:12]
        if isinstance(raw_tags, list)
        else []
    )
    raw_paths = args.get("paths")
    directory_raw = str(args.get("directory") or "").strip().replace("\\", "/").strip("/")
    path_raw = str(args.get("path") or "").strip()

    if isinstance(raw_paths, list) and raw_paths:
        target_paths = [str(p).strip() for p in raw_paths if str(p).strip()][:30]
    elif directory_raw:
        listed = await _handle_list_workspace_files(
            context,
            {"directory": directory_raw, "pattern": "**/*", "limit": 60},
        )
        if not listed.get("ok"):
            return listed
        target_paths = [
            str(item.get("path") or "")
            for item in (listed.get("items") or [])
            if isinstance(item, dict) and not item.get("is_dir") and item.get("path")
        ][:30]
        if not target_paths:
            return {
                "ok": False,
                "error": "empty_directory",
                "detail": f"No importable text files were found under {directory_raw!r}.",
            }
    elif path_raw:
        return await _import_single_workspace_item(
            context,
            path_raw,
            folder=folder,
            extra_tags=extra_tags,
        )
    else:
        return {
            "ok": False,
            "error": "missing_path",
            "detail": "import_workspace_file requires a path, paths array, or directory.",
        }

    imported_items: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for candidate in target_paths:
        outcome = await _import_single_workspace_item(
            context,
            candidate,
            folder=folder,
            extra_tags=extra_tags,
        )
        if outcome.get("ok") is True:
            imported_items.append(outcome)
        else:
            skipped.append({"path": candidate, "error": outcome.get("error"), "detail": outcome.get("detail")})
    if not imported_items:
        return {
            "ok": False,
            "error": skipped[0].get("error") if skipped else "import_failed",
            "detail": skipped[0].get("detail") if skipped else "No files were imported.",
            "skipped": skipped,
        }
    return {
        "ok": True,
        "imported": True,
        "imported_count": len(imported_items),
        "imported_items": imported_items,
        "skipped": skipped,
        "note": f"{len(imported_items)} files",
    }
