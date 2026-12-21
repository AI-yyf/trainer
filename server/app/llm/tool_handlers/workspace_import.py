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
    _sandbox_service,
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

_MAX_AUTO_INDEX_BINARY_BYTES = 64 * 1024 * 1024
_MAX_SHA256_BYTES = 512 * 1024 * 1024


def _build_import_tags(context: ToolContext, safe_folder: str, extra_tags: list[str] | None) -> list[str]:
    base_tags = ["workspace", "remote"] if _workspace_file_snapshot(context).get("is_remote") else ["workspace"]
    if safe_folder:
        base_tags.append(safe_folder)
    for tag in (extra_tags or []):
        clean_tag = str(tag).strip()
        if clean_tag and clean_tag not in base_tags:
            base_tags.append(clean_tag)
    return base_tags[:20]


async def _import_disk_file_lossless(
    context: ToolContext,
    *,
    target: Path,
    relative: str,
    dest: str,
    safe_folder: str,
    extra_tags: list[str] | None,
) -> dict[str, Any]:
    from ...platform.binary_io import copy_file_lossless_cow, detect_binary_kind, file_sha256
    from ..harness import invalidate_sandbox_operations
    from ..library_exec_process import validate_library_target_path

    try:
        byte_size = target.stat().st_size
    except OSError as exc:
        return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc), "path": relative}
    if byte_size == 0:
        return {"ok": False, "error": "empty_file", "path": relative, "detail": f"Path {relative!r} is empty."}

    binary_kind = detect_binary_kind(target)
    if binary_kind is None and byte_size <= 1_048_576:
        try:
            if not target.read_bytes().strip():
                return {"ok": False, "error": "empty_file", "path": relative, "detail": f"Path {relative!r} has no importable text."}
        except OSError as exc:
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc), "path": relative}

    sandbox_service = _sandbox_service(context)
    if sandbox_service is None:
        return {"ok": False, "error": "service_unavailable", "detail": "The managed sandbox is not configured."}
    sandbox_root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
    resolved_dest, err_code, err_detail = validate_library_target_path(sandbox_root, dest, mode="write")
    if err_code is not None or resolved_dest is None:
        return {"ok": False, "error": err_code or "protected_path", "detail": err_detail or "Destination path is not writable.", "path": relative}

    try:
        copy_method, copied_bytes = copy_file_lossless_cow(target, resolved_dest)
    except OSError as exc:
        return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc), "path": relative}
    invalidate_sandbox_operations(context.runtime, context.workspace_id)

    sha256_hex = file_sha256(resolved_dest) if copied_bytes <= _MAX_SHA256_BYTES else None
    indexed_payload: dict[str, Any] | None = None
    index_skipped_reason: str | None = None
    if binary_kind is not None and copied_bytes > _MAX_AUTO_INDEX_BINARY_BYTES:
        index_skipped_reason = "large_binary_file"
    else:
        indexed = await _handle_index_sandbox_file(
            context,
            {
                "path": dest,
                "name": Path(relative).name,
                "tags": _build_import_tags(context, safe_folder, extra_tags),
            },
        )
        indexed_payload = indexed if indexed.get("ok") is True else None

    result: dict[str, Any] = {
        "ok": True,
        "imported": True,
        "source": "workspace_disk",
        "workspace_path": relative,
        "sandbox_path": dest,
        "bytes": copied_bytes,
        "copy_method": copy_method,
        "is_binary": binary_kind is not None,
        "binary_kind": binary_kind,
        "library": indexed_payload,
        "note": relative,
    }
    if sha256_hex:
        result["sha256"] = sha256_hex
    if index_skipped_reason:
        result["index_skipped_reason"] = index_skipped_reason
    return result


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
    safe_folder = "/".join(
        part.strip()
        for part in folder.replace("\\", "/").split("/")
        if part.strip() and part.strip() not in {".", ".."}
    )
    if target is not None and target.is_file():
        relative = str(target.relative_to(root)).replace("\\", "/") if root is not None else relative
        dest = (
            f"sources/workspace/{safe_folder}/{Path(relative).name}"
            if safe_folder
            else f"sources/workspace/{relative.lstrip('/')}"
        )
        return await _import_disk_file_lossless(
            context,
            target=target,
            relative=relative,
            dest=dest,
            safe_folder=safe_folder,
            extra_tags=extra_tags,
        )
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
    dest = (
        f"sources/workspace/{safe_folder}/{Path(relative).name}"
        if safe_folder
        else f"sources/workspace/{relative.lstrip('/')}"
    )
    written = await _handle_write_sandbox_file(context, {"path": dest, "content": text, "create": True})
    if written.get("ok") is not True:
        return written
    base_tags = _build_import_tags(context, safe_folder, extra_tags)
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
