"""The ``read_workspace_file`` tool handler.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: reading a real file out of the learner's workspace (or the sidecar's own
snapshot lane) with the same path guards the rest of the registry uses, and
slicing the requested line range without ever writing to the project.
"""

from __future__ import annotations

import base64
import binascii
import logging
import re
import tempfile
from pathlib import Path, PurePosixPath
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
_MAX_SNAPSHOT_BINARY_BYTES = 25 * 1024 * 1024
_MAX_SNAPSHOT_BASE64_CHARS = ((_MAX_SNAPSHOT_BINARY_BYTES + 2) // 3) * 4 + 4
_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


def _opt_int(raw: Any) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def _read_snapshot_binary(
    record: dict[str, Any],
    *,
    path_raw: str,
    context: ToolContext,
    args: dict[str, Any],
    max_chars: int,
    start_line_raw: Any,
    end_line_raw: Any,
) -> dict[str, Any]:
    from ...features.workspace.universal_file_reader import read_universal_file

    raw_b64 = record.get("content_base64")
    source_b64 = raw_b64 if isinstance(raw_b64, str) and raw_b64.strip() else str(record.get("content") or "")
    compact = "".join(source_b64.split())
    if len(compact) > _MAX_SNAPSHOT_BASE64_CHARS:
        return {"ok": False, "error": "snapshot_too_large", "detail": "Snapshot binary payload exceeds the 25 MB safety limit."}
    try:
        decoded = base64.b64decode(compact, validate=True)
    except (ValueError, binascii.Error):
        return {"ok": False, "error": "invalid_snapshot_encoding", "detail": "Snapshot base64 content could not be decoded."}
    if len(decoded) > _MAX_SNAPSHOT_BINARY_BYTES:
        return {"ok": False, "error": "snapshot_too_large", "detail": "Snapshot binary payload exceeds the 25 MB safety limit."}
    record_path = str(record.get("path") or path_raw)
    raw_name = PurePosixPath(record_path.replace("\\", "/")).name
    safe_name = _SAFE_FILENAME_RE.sub("_", raw_name).strip("._") or "snapshot.bin"
    if safe_name in {".", ".."}:
        safe_name = "snapshot.bin"
    elif "." in raw_name and not Path(safe_name).suffix:
        ext = _SAFE_FILENAME_RE.sub("", PurePosixPath(raw_name).suffix)[:16]
        safe_name = f"{safe_name}{ext}" if ext.startswith(".") else safe_name
    try:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_file = Path(tmp_dir) / safe_name
            tmp_file.write_bytes(decoded)
            info = read_universal_file(
                tmp_file,
                max_chars=max_chars,
                start_line=_opt_int(start_line_raw),
                end_line=_opt_int(end_line_raw),
                page=_opt_int(args.get("page")),
                start_page=_opt_int(args.get("start_page")),
                end_page=_opt_int(args.get("end_page")),
                render_images=bool(args.get("render_images")),
                vision_available=bool(context.extra.get("vision_enabled")),
            )
    except Exception as exc:
        logger.debug("Suppressed exception in workspace_file_reader snapshot binary: %s", exc)
        return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
    return {
        "ok": True,
        "path": record_path,
        "source": "workspace_snapshot",
        "language_id": record.get("language_id"),
        **info,
    }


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
        from ...features.workspace.universal_file_reader import read_universal_file

        try:
            info = read_universal_file(
                target,
                max_chars=max_chars,
                start_line=_opt_int(start_line_raw),
                end_line=_opt_int(end_line_raw),
                page=_opt_int(args.get("page")),
                start_page=_opt_int(args.get("start_page")),
                end_page=_opt_int(args.get("end_page")),
                render_images=bool(args.get("render_images")),
                vision_available=bool(context.extra.get("vision_enabled")),
            )
        except Exception as exc:
            logger.debug("Suppressed exception in workspace_file_reader: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        return {
            "ok": True,
            "path": str(target.relative_to(root)) if root is not None else str(target),
            "absolute_path": str(target),
            "source": "workspace_disk",
            **info,
        }
    record = _snapshot_file_record(context, path_raw)
    if record is not None:
        enc = str(record.get("content_encoding") or record.get("contentEncoding") or "").strip().lower()
        raw_b64 = record.get("content_base64")
        if enc == "base64" or (isinstance(raw_b64, str) and raw_b64.strip()):
            return _read_snapshot_binary(
                record, path_raw=path_raw, context=context, args=args,
                max_chars=max_chars, start_line_raw=start_line_raw, end_line_raw=end_line_raw,
            )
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
