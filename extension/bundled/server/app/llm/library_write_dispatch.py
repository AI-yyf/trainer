"""library_write dispatch for the orthogonal tool surface.

``library_write`` only decides which handler an action maps to and stamps the library domain;
the handlers themselves live in ``tool_handlers/``. Kept beside ``tool_primitives`` so the
primitive module stays a thin registry instead of a second handler home.
"""

from __future__ import annotations

import hashlib
import logging
import re
from pathlib import Path
from typing import Any

from ..core.models import (
    SandboxDeleteRequest,
    SandboxMkdirRequest,
    SandboxRenameRequest,
    SandboxRestoreRequest,
    SandboxWriteRequest,
)
from .learner_code_guard import is_closed_book_turn
from .library_exec_process import read_file_nofollow as _read_file_nofollow
from .library_exec_process import (
    validate_lecture_note_target_fields as _validate_lecture_note_target_fields,
)
from .library_exec_process import validate_library_restore_paths as _validate_library_restore_paths
from .library_exec_process import validate_library_target_path as _validate_library_target_path
from .tool_handlers.organization_and_sandbox import (
    _auto_index_library_path,
    _handle_delete_resource,
    _handle_index_sandbox_file,
    _handle_organize_resources,
    _handle_refresh_resource_index,
    _handle_restore_resource,
    _handle_write_sandbox_file,
    _path_after_index,
    _safe_sandbox_relative_path,
    _sandbox_service,
)
from .tool_handlers.registry_core import ToolContext
from .tool_handlers.search_and_research import _handle_import_resource_url
from .tool_handlers.workspace_memory_and_plan import (
    _handle_curate_library_resources,
    _handle_import_workspace_file,
    _handle_save_lecture_note,
    _network_fetch_enabled,
)

logger = logging.getLogger("trainer.llm.tool_primitives")


def _infer_curate_sub_action(args: dict[str, Any]) -> str:
    explicit = str(args.get("curate_action") or args.get("operation") or "").strip().lower()
    if explicit:
        return explicit
    folder_path = str(args.get("folder_path") or "").strip()
    new_folder_path = str(args.get("new_folder_path") or "").strip()
    resource_id = str(args.get("resource_id") or "").strip()
    title = str(args.get("title") or "").strip()
    if folder_path and new_folder_path:
        return "rename_folder"
    if resource_id and folder_path:
        return "move_to_folder"
    if folder_path and not resource_id:
        return "create_folder"
    if resource_id and title:
        return "rename_resource"
    if resource_id and isinstance(args.get("tags"), list):
        return "tag_resource"
    return ""


def _library_mutation_allowed_in_agent_turn(context: ToolContext, action: str) -> bool:
    """Allow <LibraryRoot> mutations on open coaching turns; block closed-book recall turns."""
    _ = action
    extra = context.extra if isinstance(context.extra, dict) else {}
    return not is_closed_book_turn(extra)


def _with_open_library_context(context: ToolContext, **flags: Any) -> ToolContext:
    extra = dict(context.extra) if isinstance(context.extra, dict) else {}
    extra.update(flags)
    return ToolContext(
        runtime=context.runtime,
        workspace_id=context.workspace_id,
        session_id=context.session_id,
        profile=context.profile,
        response_language=context.response_language,
        extra=extra,
    )


async def _handle_library_write(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "write").strip().lower()
    if not _library_mutation_allowed_in_agent_turn(context, action):
        return {
            "ok": False,
            "domain": "library_sandbox",
            "action": action,
            "error": "closed_book_library_mutation_blocked",
            "detail": (
                "Library mutations are disabled during an active closed-book recall turn."
            ),
        }
    sandbox_service = _sandbox_service(context)

    if action == "write":
        result = await _handle_write_sandbox_file(context, args)
        if isinstance(result, dict) and result.get("ok") and result.get("path"):
            requested_path = str(result["path"])
            index_info = await _auto_index_library_path(
                context,
                requested_path,
                tags=args.get("tags") if isinstance(args.get("tags"), list) else None,
            )
            result["auto_indexed"] = index_info.get("auto_indexed", False)
            if index_info.get("resource_id"):
                result["resource_id"] = index_info["resource_id"]
            existing_path = _path_after_index(index_info.get("path"), requested=requested_path)
            if existing_path != requested_path:
                result["requested_path"] = requested_path
                result["path"] = existing_path
        return _stamp_library_result(result, action)

    if action == "edit":
        if sandbox_service is None:
            return {
                "ok": False,
                "error": "service_unavailable",
                "detail": "The managed library sandbox is not configured.",
            }
        try:
            relative = _safe_sandbox_relative_path(args.get("path"), field_name="path")
        except ValueError as exc:
            return {"ok": False, "error": "invalid_path", "detail": str(exc)}
        root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
        target, err_code, err_detail = _validate_library_target_path(root, relative, mode="write")
        if err_code is not None or target is None:
            return {"ok": False, "error": err_code or "protected_path", "detail": err_detail or "Protected or invalid library path."}
        old_text = args.get("old_text")
        new_text = args.get("new_text")
        if not isinstance(old_text, str) or not old_text:
            return {
                "ok": False,
                "error": "missing_old_text",
                "detail": "library_write(action='edit') requires non-empty old_text.",
            }
        if not isinstance(new_text, str):
            return {
                "ok": False,
                "error": "missing_new_text",
                "detail": "library_write(action='edit') requires string new_text.",
            }
        if not target.exists() or not target.is_file():
            return {
                "ok": False,
                "error": "not_found",
                "detail": f"File not found in library: {relative}",
            }
        try:
            current_content = _read_file_nofollow(target)
        except OSError as exc:
            return {"ok": False, "error": "symlink_not_allowed", "detail": str(exc)}
        # The composer sends LF text even when the learner's file uses CRLF.
        # Match across either line ending and keep untouched bytes intact.
        normalized_old = old_text.replace("\r\n", "\n")
        pattern = re.compile(r"\r?\n".join(re.escape(line) for line in normalized_old.split("\n")))
        occurrences = sum(1 for _ in pattern.finditer(current_content))
        if occurrences == 0:
            return {
                "ok": False,
                "error": "old_text_not_found",
                "detail": f"old_text was not found in {relative}.",
            }
        replace_all = args.get("replace_all") is True
        if occurrences > 1 and not replace_all:
            return {
                "ok": False,
                "error": "ambiguous_edit",
                "detail": f"old_text matched {occurrences} times in {relative}; provide more context or set replace_all=true.",
            }
        file_eol = re.search(r"\r?\n", current_content)
        default_eol = file_eol.group() if file_eol else "\n"

        def replacement(match: re.Match[str]) -> str:
            matched_eol = re.search(r"\r?\n", match.group())
            eol = matched_eol.group() if matched_eol else default_eol
            return new_text.replace("\r\n", "\n").replace("\n", eol)

        updated_content = pattern.sub(replacement, current_content, count=0 if replace_all else 1)
        try:
            sandbox_service.write(
                context.workspace_id,
                SandboxWriteRequest(
                    workspace_id=context.workspace_id,
                    path=relative,
                    content=updated_content,
                    create=False,
                    explicitDestructivePolicy=True,
                ),
            )
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        index_info = await _auto_index_library_path(context, relative)
        return {
            "ok": True,
            "domain": "library_sandbox",
            "action": "edit",
            "path": relative,
            "replacements": occurrences if replace_all else 1,
            "bytes": len(updated_content.encode("utf-8", errors="replace")),
            "auto_indexed": index_info.get("auto_indexed", False),
            **({"resource_id": index_info["resource_id"]} if index_info.get("resource_id") else {}),
        }

    if action == "mkdir":
        if sandbox_service is None:
            return {
                "ok": False,
                "error": "service_unavailable",
                "detail": "The managed library sandbox is not configured.",
            }
        try:
            relative = _safe_sandbox_relative_path(
                args.get("path") or args.get("folder_path"), field_name="path"
            )
        except ValueError as exc:
            return {"ok": False, "error": "invalid_path", "detail": str(exc)}
        root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
        _validated, err_code, err_detail = _validate_library_target_path(root, relative, mode="write")
        if err_code is not None:
            return {"ok": False, "error": err_code, "detail": err_detail or "Protected or invalid library path."}
        try:
            sandbox_service.mkdir(
                context.workspace_id,
                SandboxMkdirRequest(workspace_id=context.workspace_id, path=relative),
            )
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        return {
            "ok": True,
            "domain": "library_sandbox",
            "action": "mkdir",
            "path": relative,
            "created": True,
        }

    if action in {"rename", "move"}:
        if sandbox_service is None:
            return {
                "ok": False,
                "error": "service_unavailable",
                "detail": "The managed library sandbox is not configured.",
            }
        try:
            src_rel = _safe_sandbox_relative_path(args.get("path"), field_name="path")
            dst_rel = _safe_sandbox_relative_path(
                args.get("new_path") or args.get("destination"), field_name="new_path"
            )
        except ValueError as exc:
            return {"ok": False, "error": "invalid_path", "detail": str(exc)}
        root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
        for candidate_rel in (src_rel, dst_rel):
            _validated, err_code, err_detail = _validate_library_target_path(
                root, candidate_rel, mode="write"
            )
            if err_code is not None:
                return {"ok": False, "error": err_code, "detail": err_detail or "Protected or invalid library path."}
        try:
            sandbox_service.rename(
                context.workspace_id,
                SandboxRenameRequest(
                    path=src_rel,
                    new_path=dst_rel,
                ),
            )
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        index_info = await _auto_index_library_path(context, dst_rel)
        return {
            "ok": True,
            "domain": "library_sandbox",
            "action": action,
            "path": src_rel,
            "new_path": _path_after_index(index_info.get("path"), requested=dst_rel),
            "auto_indexed": index_info.get("auto_indexed", False),
            **({"resource_id": index_info["resource_id"]} if index_info.get("resource_id") else {}),
        }

    if action == "soft_delete":
        if args.get("resource_id"):
            return _stamp_library_result(await _handle_delete_resource(context, args), action)
        if sandbox_service is None:
            return {
                "ok": False,
                "error": "service_unavailable",
                "detail": "The managed library sandbox is not configured.",
            }
        try:
            relative = _safe_sandbox_relative_path(args.get("path"), field_name="path")
        except ValueError as exc:
            return {"ok": False, "error": "invalid_path", "detail": str(exc)}
        root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
        _validated, err_code, err_detail = _validate_library_target_path(root, relative, mode="write")
        if err_code is not None:
            return {"ok": False, "error": err_code, "detail": err_detail or "Protected or invalid library path."}
        try:
            sandbox_service.delete(
                context.workspace_id,
                SandboxDeleteRequest(
                    workspace_id=context.workspace_id,
                    path=relative,
                    explicitDestructivePolicy=True,
                ),
            )
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        trashed_rel = _find_trashed_relative_path(root, relative)
        return {
            "ok": True,
            "domain": "library_sandbox",
            "action": "soft_delete",
            "path": relative,
            "soft_deleted": True,
            "trashed_path": trashed_rel,
        }

    if action == "restore":
        if args.get("resource_id"):
            return _stamp_library_result(await _handle_restore_resource(context, args), action)
        if sandbox_service is None:
            return {
                "ok": False,
                "error": "service_unavailable",
                "detail": "The managed library sandbox is not configured.",
            }
        raw_path = str(args.get("path") or args.get("trashed_path") or "").strip()
        if not raw_path:
            return {
                "ok": False,
                "error": "missing_path",
                "detail": "library_write(action='restore') requires path or resource_id.",
            }
        restore_path = str(args.get("restore_path") or "").strip() or None
        raw_root = Path(sandbox_service.ensure_operation_root(context.workspace_id))
        raw_rel, restore_err_code, restore_err_detail = _validate_library_restore_paths(
            raw_root, raw_path, restore_path
        )
        if restore_err_code is not None or raw_rel is None:
            return {
                "ok": False,
                "error": restore_err_code or "invalid_path",
                "detail": restore_err_detail or "Protected or invalid restore path.",
            }
        # Allow restoring by the original pre-delete relative path (e.g.
        # "notes/attention.md") when the caller did not retain the internal
        # timestamped trash bucket path ("trash/<ts>-<id>/notes/attention.md").
        resolved_trash_rel = raw_rel
        if not (raw_root / raw_rel).exists() and not raw_rel.startswith(("trash/", ".trash/")):
            found_trashed = _find_trashed_relative_path(raw_root, raw_rel)
            if found_trashed:
                resolved_trash_rel = found_trashed
        try:
            restored_state = sandbox_service.restore(
                context.workspace_id,
                SandboxRestoreRequest(
                    workspace_id=context.workspace_id,
                    path=resolved_trash_rel,
                    restore_path=restore_path,
                    explicitDestructivePolicy=True,
                ),
            )
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}
        # The service reports where the file landed: the requested destination, or
        # its original place when none was given. The trash path no longer exists,
        # so it must not be handed back as the path to read, edit or delete next.
        restored_rel = str(getattr(restored_state, "selected_path", "") or "").strip()
        if not restored_rel:
            restored_rel = restore_path or raw_path
        index_info = await _auto_index_library_path(context, restored_rel)
        return {
            "ok": True,
            "domain": "library_sandbox",
            "action": "restore",
            "path": _path_after_index(index_info.get("path"), requested=restored_rel),
            "trashed_path": resolved_trash_rel,
            "restored_path": restored_rel,
            "auto_indexed": index_info.get("auto_indexed", False),
            **({"resource_id": index_info["resource_id"]} if index_info.get("resource_id") else {}),
        }

    if action == "import_url":
        if not _network_fetch_enabled(context):
            return {
                "ok": False,
                "domain": "library_sandbox",
                "action": "import_url",
                "error": "network_disabled",
                "detail": (
                    "Live URL import is disabled by Trainer settings (`trainer.research.networkEnabled`)."
                ),
            }
        mapped = dict(args)
        if not mapped.get("name") and mapped.get("title"):
            mapped["name"] = mapped["title"]
        return _stamp_library_result(await _handle_import_resource_url(context, mapped), action)
    if action == "import_workspace":
        return _stamp_library_result(await _handle_import_workspace_file(context, args), action)
    if action == "organize":
        organize_ctx = _with_open_library_context(context, explicit_resource_organize=True)
        return _stamp_library_result(await _handle_organize_resources(organize_ctx, args), action)
    if action == "curate":
        curate_sub_action = _infer_curate_sub_action(args)
        mapped = dict(args)
        mapped["action"] = curate_sub_action
        curate_result = await _handle_curate_library_resources(context, mapped)
        if isinstance(curate_result, dict):
            curate_result = dict(curate_result)
            if curate_sub_action:
                curate_result["curate_action"] = curate_sub_action
            curate_result["action"] = "curate"
            curate_result.setdefault("domain", "library_sandbox")
        return curate_result
    if action == "save_lecture_note":
        mapped = dict(args)
        if not mapped.get("markdown_content") and mapped.get("content"):
            mapped["markdown_content"] = mapped["content"]
        if not mapped.get("folder") and mapped.get("folder_path"):
            mapped["folder"] = mapped["folder_path"]
        lecture_root = (
            Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
            if sandbox_service is not None
            else None
        )
        lecture_err_code, lecture_err_detail = _validate_lecture_note_target_fields(
            lecture_root, mapped
        )
        if lecture_err_code is not None:
            return _stamp_library_result(
                {
                    "ok": False,
                    "error": lecture_err_code,
                    "detail": lecture_err_detail or "Protected or invalid library path.",
                },
                action,
            )
        lecture_ctx = _with_open_library_context(
            context, explicit_lecture_note_save_request=True
        )
        return _stamp_library_result(await _handle_save_lecture_note(lecture_ctx, mapped), action)
    if action == "refresh_index":
        if args.get("path") and not args.get("resource_id"):
            return _stamp_library_result(await _handle_index_sandbox_file(context, args), action)
        return _stamp_library_result(await _handle_refresh_resource_index(context, args), action)

    return {
        "ok": False,
        "error": "invalid_action",
        "detail": (
            f"Unsupported library_write action {action!r}. Use one of: write, edit, mkdir, "
            "rename, move, soft_delete, restore, import_url, import_workspace, organize, curate, "
            "save_lecture_note, refresh_index."
        ),
    }


def _compact_trashed_filename(relative: str) -> str:
    """Mirror ``WorkspaceAuthority.trash_path`` compact name when path length >= 240."""
    target = Path(relative)
    suffix = "".join(target.suffixes)
    stem = target.stem or target.name or "trashed-entry"
    compact_stem = stem[:48].rstrip(" .-_") or "trashed-entry"
    compact_hash = hashlib.sha1(Path(relative).as_posix().encode("utf-8")).hexdigest()[:10]
    return f"{compact_stem}-{compact_hash}{suffix}"


def _find_trashed_relative_path(root: Path, relative: str) -> str | None:
    target_names = (Path(relative).name, _compact_trashed_filename(relative))
    for trash_name in (".trash", "trash", ".trainer-trash"):
        trash_dir = root / trash_name
        if not trash_dir.exists():
            continue
        candidates: list[Path] = []
        for candidate_name in target_names:
            candidates.extend(trash_dir.rglob(candidate_name))
        if candidates:
            newest = max(candidates, key=lambda p: p.stat().st_mtime_ns)
            return newest.resolve().relative_to(root.resolve()).as_posix()
    return None


def _stamp_library_result(result: dict[str, Any], action: str) -> dict[str, Any]:
    if isinstance(result, dict):
        result = dict(result)
        result.setdefault("domain", "library_sandbox")
        result["action"] = action
    return result
