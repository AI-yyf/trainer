"""The ``read_workspace_file`` tool handler.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: reading a real file out of the learner's workspace (or the sidecar's own
snapshot lane) with the same path guards the rest of the registry uses, and
slicing the requested line range without ever writing to the project.
"""

from __future__ import annotations

import logging
from typing import Any

from .organization_and_sandbox import (
    _slice_text_by_lines,
)
from .registry_core import (
    ToolContext,
    _normalize_workspace_relpath,
    _resolve_workspace_root,
    _safe_path_under,
    _snapshot_file_list,
    _snapshot_file_listed,
    _snapshot_file_record,
)

logger = logging.getLogger("trainer.llm.tools")


async def _handle_read_workspace_file(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    path_raw = str(args.get("path") or "").strip()
    if not path_raw:
        return {"ok": False, "error": "missing_path", "detail": "read_workspace_file requires a path."}
    try:
        max_chars = max(64, min(int(args.get("max_chars", 4000)), 16000))
    except Exception as exc:
        logger.debug("Suppressed exception in workspace_file_reader: %s", exc)
        max_chars = 4000

    start_line_raw = args.get("start_line")
    end_line_raw = args.get("end_line")
    from ..library_exec_process import (
        sidecar_runtime_relpath_reason,
        sidecar_secret_read_deny_reason,
    )

    lexical_reason = sidecar_runtime_relpath_reason(path_raw)
    if lexical_reason is not None:
        return {"ok": False, "error": "protected_sidecar_path", "detail": lexical_reason}
    root = _resolve_workspace_root(context)
    target = _safe_path_under(root, path_raw) if root is not None else None
    if target is not None:
        active_reason = sidecar_secret_read_deny_reason(target, access_root=root)
        if active_reason is not None:
            return {"ok": False, "error": "protected_sidecar_path", "detail": active_reason}
    if target is not None and target.is_dir():
        from .workspace_memory_and_plan import _handle_list_workspace_files

        rel_dir = str(target.relative_to(root)).replace("\\", "/") if root is not None else path_raw
        dir_args: dict[str, Any] = {"directory": rel_dir}
        for key in ("pattern", "max_depth", "limit"):
            if key in args and args[key] is not None:
                dir_args[key] = args[key]
        listed = await _handle_list_workspace_files(context, dir_args)
        if isinstance(listed, dict):
            listed = dict(listed)
            listed["action"] = "list"
            listed["resolved_from"] = "read_directory"
        return listed
    if target is not None and target.is_file():
        from ...platform.binary_io import detect_binary_kind, safe_binary_metadata

        binary_kind = detect_binary_kind(target)
        if binary_kind is not None:
            meta = safe_binary_metadata(target, binary_kind)
            return {
                "ok": True,
                "path": str(target.relative_to(root)) if root is not None else str(target),
                "absolute_path": str(target),
                "source": "workspace_disk",
                **meta,
                "truncated": False,
                "line_count": 0,
                "detail": (
                    f"Binary {binary_kind} file ({meta['byte_size']} bytes). "
                    "Refused UTF-8 text decoding to prevent corruption."
                ),
            }
        try:
            text = target.read_text(encoding="utf-8", errors="replace")
        except Exception as exc:
            logger.debug("Suppressed exception in workspace_file_reader: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        sliced_info = _slice_text_by_lines(
            text,
            start_line_raw=start_line_raw,
            end_line_raw=end_line_raw,
            max_chars=max_chars,
        )
        return {
            "ok": True,
            "path": str(target.relative_to(root)) if root is not None else str(target),
            "absolute_path": str(target),
            "source": "workspace_disk",
            "byte_size": len(text.encode("utf-8", errors="replace")),
            **sliced_info,
        }
    record = _snapshot_file_record(context, path_raw)
    if record is not None:
        text = str(record.get("content") or "")
        sliced_info = _slice_text_by_lines(
            text,
            start_line_raw=start_line_raw,
            end_line_raw=end_line_raw,
            max_chars=max_chars,
        )
        return {
            "ok": True,
            "path": str(record.get("path") or path_raw),
            "source": "workspace_snapshot",
            "byte_size": len(text.encode("utf-8", errors="replace")),
            "language_id": record.get("language_id"),
            **sliced_info,
        }
    if _snapshot_file_listed(context, path_raw):
        relative = _normalize_workspace_relpath(path_raw)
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
                "but this turn did not include its file body. Open the file in the editor "
                "or import it on a later turn after the host refreshes the snapshot."
            ),
        }
    if root is None:
        snapshot_items = _snapshot_file_list(context)
        rel_dir = _normalize_workspace_relpath(path_raw).strip("/")
        is_snapshot_dir = bool(snapshot_items) and (
            rel_dir in {"", "."}
            or any(
                str(item.get("path") or "").replace("\\", "/").startswith(f"{rel_dir}/")
                for item in snapshot_items
            )
        )
        if is_snapshot_dir:
            from .workspace_memory_and_plan import _handle_list_workspace_files

            dir_args = {"directory": rel_dir or "."}
            for key in ("pattern", "max_depth", "limit"):
                if key in args and args[key] is not None:
                    dir_args[key] = args[key]
            listed = await _handle_list_workspace_files(context, dir_args)
            if isinstance(listed, dict):
                listed = dict(listed)
                listed["action"] = "list"
                listed["resolved_from"] = "read_directory"
            return listed
    return {
        "ok": False,
        "error": "not_found",
        "detail": f"Path {path_raw!r} is not a readable file inside the active workspace.",
    }
