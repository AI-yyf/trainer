"""Phase 2: 8 dual-domain orthogonal tool primitives for Trainer 2.0 (Pi-agent paradigm).

Converges the 43 legacy coach tools into 8 clean, composable primitives split
strictly across two authority domains plus learning state:

- ``<ProjectRoot>`` (STRICTLY READ-ONLY — learner's codebase):
  1. ``project_read``   — inspect current file, list/read project files, modules, symbols, diff impact
  2. ``project_verify`` — diagnostics, practice verification, rubric review, anchor comparison

- ``<LibraryRoot>`` (FULL PI AUTONOMY + ``.trash/`` soft-delete + auto FTS5 indexing):
  3. ``library_read``   — search FTS5 library, read excerpts, list/read/grep sandbox files & folders
  4. ``library_write``  — write, surgical edit, mkdir, rename/move, ``.trash/`` soft_delete, restore,
                          import URL/workspace file, organize, curate, save lecture note, refresh index
                          (every content mutation auto-indexes into SQLite FTS5!)
  5. ``library_exec``   — bounded shell/script execution strictly inside ``cwd=<LibraryRoot>``
                          (blocks irreversible deletes & ``<ProjectRoot>`` escapes; auto-indexes outputs)
  6. ``web_fetch``      — web search, page fetch, academic papers, learning materials, evidence check

- Learning State Domain:
  7. ``learning_inspect`` — inspect plan, learning truth, recall memory, list skills
  8. ``learning_action``  — host-gated formal plan commit, learning note, task mint, skill invoke, image gen
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import logging
import math
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import time
from collections.abc import Mapping
from pathlib import Path, PureWindowsPath
from typing import Any

from ..core.config import SIDECAR_SECRET_ENV_VARS
from ..core.models import (
    SandboxDeleteRequest,
    SandboxMkdirRequest,
    SandboxRenameRequest,
    SandboxRestoreRequest,
    SandboxWriteRequest,
)
from .learner_code_guard import is_closed_book_turn
from .library_exec_process import (
    EXEC_OVERFLOW_FACTOR as _EXEC_OVERFLOW_FACTOR,
)
from .library_exec_process import (
    PROTECTED_LIBRARY_READ_DENY_SUBPATHS as _PROTECTED_LIBRARY_READ_DENY_SUBPATHS,
)
from .library_exec_process import (
    PROTECTED_LIBRARY_SUBPATHS as _PROTECTED_LIBRARY_SUBPATHS,
)
from .library_exec_process import (
    PYTHON_AUDIT_SITECUSTOMIZE as _PYTHON_AUDIT_SITECUSTOMIZE,
)
from .library_exec_process import (
    SEATBELT_BRIDGING_HELPERS as _SEATBELT_BRIDGING_HELPERS,
)
from .library_exec_process import (
    abandon_process_group as _abandon_process_group,
)
from .library_exec_process import (
    collect_process_output as _collect_process_output,
)
from .library_exec_process import (
    protected_library_read_deny_reason as _protected_library_read_deny_reason,
)
from .library_exec_process import (
    read_file_nofollow as _read_file_nofollow,
)
from .library_exec_process import (
    sbpl_deny_file_read_subpaths as _sbpl_deny_file_read_subpaths,
)
from .library_exec_process import (
    sbpl_deny_file_write_subpaths as _sbpl_deny_file_write_subpaths,
)
from .library_exec_process import (
    sbpl_deny_process_exec as _sbpl_deny_process_exec,
)
from .library_exec_process import (
    terminate_process_group as _terminate_process_group,
)
from .library_exec_process import (
    validate_lecture_note_target_fields as _validate_lecture_note_target_fields,
)
from .library_exec_process import (
    validate_library_restore_paths as _validate_library_restore_paths,
)
from .library_exec_process import (
    validate_library_target_path as _validate_library_target_path,
)
from .tool_handlers.organization_and_sandbox import (
    _INDEXABLE_LIBRARY_EXTENSIONS,
    _auto_index_library_path,
    _handle_delete_resource,
    _handle_index_sandbox_file,
    _handle_inspect_current_file,
    _handle_list_resources,
    _handle_list_sandbox,
    _handle_organize_resources,
    _handle_read_sandbox_file,
    _handle_refresh_resource_index,
    _handle_restore_resource,
    _handle_write_sandbox_file,
    _path_after_index,
    _safe_sandbox_relative_path,
    _sandbox_service,
)
from .tool_handlers.registry_core import (
    ToolContext,
    ToolDefinition,
    ToolRegistry,
    _enum,
    _explicit_learning_note_request_allowed,
    _formal_plan_mutation_allowed,
    _string,
    _task_mint_tool_allowed,
)
from .tool_handlers.search_and_research import (
    _handle_analyze_project_impact,
    _handle_assess_research_evidence,
    _handle_import_resource_url,
    _handle_list_project_modules,
    _handle_read_project_symbol,
    _handle_search_learning_materials,
    _handle_search_resources,
)
from .tool_handlers.verification_and_excerpt import (
    _handle_compare_with_anchor,
    _handle_read_resource_excerpt,
    _handle_read_workspace_file,
    _handle_run_rubric_review,
    _handle_verify_practice_current_file,
)
from .tool_handlers.workspace_memory_and_plan import (
    _handle_curate_library_resources,
    _handle_fetch_web_page,
    _handle_generate_image,
    _handle_import_workspace_file,
    _handle_inspect_learning_truth,
    _handle_inspect_personal_memory,
    _handle_inspect_plan,
    _handle_invoke_skill,
    _handle_list_library_folders,
    _handle_list_skills,
    _handle_list_workspace_files,
    _handle_next_task,
    _handle_recall_memory,
    _handle_record_learning_note,
    _handle_remember_personal_memory,
    _handle_run_diagnostics,
    _handle_save_formal_plan,
    _handle_save_lecture_note,
    _handle_search_academic_papers,
    _handle_specify_task,
    _handle_web_search,
    _network_fetch_enabled,
)

logger = logging.getLogger("trainer.llm.tool_primitives")

ORTHOGONAL_PRIMITIVE_NAMES: tuple[str, ...] = (
    "project_read",
    "project_verify",
    "library_read",
    "library_write",
    "library_exec",
    "web_fetch",
    "learning_inspect",
    "learning_action",
)

ORTHOGONAL_PRIMITIVE_SET: frozenset[str] = frozenset(ORTHOGONAL_PRIMITIVE_NAMES)

# Guardrails for library_exec: forbid irreversible deletes, privilege escalation,
# symlinks, tilde/env home escapes, pipe-to-shell, and path traversal outside <LibraryRoot>.
_LIBRARY_EXEC_FORBIDDEN_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"(?:^|[;&|\n`$(]\s*|(?:xargs|env|command)\s+)(?:['\"]?/(?:bin|usr/bin)/)?['\"]?rm['\"]?(?:\s|$)",
            re.IGNORECASE,
        ),
        "Use library_write(action='soft_delete') instead of rm so deletions stay recoverable in .trash/.",
    ),
    (
        re.compile(r"\bunlink\b\s*(?:\(|[^\s])", re.IGNORECASE),
        "Use library_write(action='soft_delete') instead of unlink.",
    ),
    (
        re.compile(r"\brmdir\b\s*(?:\(|[^\s])", re.IGNORECASE),
        "Use library_write(action='soft_delete') instead of rmdir.",
    ),
    (
        re.compile(r"\bfind\b[^\n;|&]*\s-(?:delete|exec\s+(?:['\"]?/(?:bin|usr/bin)/)?['\"]?rm\b)", re.IGNORECASE),
        "Use library_write(action='soft_delete') instead of find -delete / -exec rm.",
    ),
    (
        re.compile(
            r"\b(?:os\.(?:remove|unlink|rmdir|removedirs)|shutil\.rmtree|Path\([^)]*\)\.unlink|fs\.(?:rmSync|unlinkSync|rmdirSync|rm\b))\s*\(",
            re.IGNORECASE,
        ),
        "Direct file deletion in inline scripts is forbidden; use library_write(action='soft_delete') so deletions stay recoverable in .trash/.",
    ),
    (
        re.compile(r"\b(?:git\s+clean\b|shred\b)", re.IGNORECASE),
        "Irreversible cleanup commands (git clean / shred) are forbidden in library_exec.",
    ),
    (
        re.compile(r"(?:^|[;&|\n`$(]\s*)ln\s+|\bos\.symlink\s*\(", re.IGNORECASE),
        "Creating symlinks is forbidden in library_exec to prevent sandbox path escapes.",
    ),
    (
        # Path-shaped references only: a dotted store name anywhere, or an undotted
        # "trash/" segment. A learner's print('trash') must stay untouched.
        re.compile(
            r"\.(?:trainer-)?trash(?:[/\\]|$|[\s'\"])|(?:^|[\s'\"=/\\(\[])trash/",
            re.IGNORECASE,
        ),
        "Recoverable deletions in trash storage are read-only inside library_exec; "
        "use library_write(action='restore').",
    ),
    (
        re.compile(
            r"\.trainer(?:/runtime|\\runtime|-runtime)(?:[/\\]|$|[\s'\"])",
            re.IGNORECASE,
        ),
        ".trainer/runtime is protected sidecar storage and cannot be accessed in library_exec.",
    ),
    (
        re.compile(
            r"(?:>|>>|\b(?:tee|truncate|mv|cp|rm|chmod|chown|touch|mkdir|rmdir|dd)\b[^\n;|&]*)(?:^|[\s'\"=/\\(\[])(?:\./)?Identity(?:[/\\]|$|[\s'\"])",
            re.IGNORECASE,
        ),
        "Identity/ is protected and non-writable inside library_exec.",
    ),
    (
        re.compile(r"\bsudo\b|\bsu\b|\bchmod\b|\bchown\b|\bmkfs\b|\bdd\s+if=", re.IGNORECASE),
        "Privileged or destructive system commands are forbidden in library_exec.",
    ),
    (
        re.compile(r"\|\s*(?:ba|z|da)?sh\b", re.IGNORECASE),
        "Piping remote or generated content directly into a shell is forbidden.",
    ),
    (
        re.compile(r"\bgit\s+push\b", re.IGNORECASE),
        "Remote git push is forbidden in library_exec.",
    ),
    (
        re.compile(r"(?:^|[\s'\"=:(])~(?:/|\s|$|['\"])"),
        "Home-directory (~) expansion is forbidden; use relative paths inside <LibraryRoot>.",
    ),
    (
        re.compile(r"\$(?:\{)?(?:HOME|USERPROFILE|OLDPWD|TMPDIR)(?:\})?\b", re.IGNORECASE),
        "Environment-variable directory escapes ($HOME / $OLDPWD / $TMPDIR) are forbidden in library_exec.",
    ),
    (
        re.compile(r"(?:^|[;&|\n]\s*)cd(?:\s*|\s+-)(?:$|[;&|\n])"),
        "Bare 'cd' / 'cd -' escapes <LibraryRoot>; stay inside relative paths under <LibraryRoot>.",
    ),
    (
        re.compile(r"(?:^|[\s'\"=/(\[])\.\.(?:[/\\]|$|[\s'\"])" ),
        "Parent directory traversal ('..') is forbidden; library_exec is strictly confined to <LibraryRoot>.",
    ),
    (
        re.compile(
            r"\bxargs\b|\beval\b|\bbase64\s+(?:-[dD]|--decode)\b|\b(?:chr|b64decode|fromhex)\s*\(",
            re.IGNORECASE,
        ),
        "Dynamic command/path decoding (xargs / eval / base64 -d / chr / b64decode) is forbidden in library_exec.",
    ),
    (
        re.compile(
            r"\bpython[0-9.]*\s+-[A-Za-z]*[SIE]|\b(?:node|perl|ruby)\s+-e\b|\bosascript\b",
            re.IGNORECASE,
        ),
        "Bypassing Python site sandbox flags (-S/-I/-E) or unsandboxed inline interpreters is forbidden in library_exec.",
    ),
    (
        re.compile(
            r"(?:^|[;&|\n`$(]\s*|(?:env|command)\s+)(?:['\"]?/(?:bin|usr/bin|usr/local/bin|opt/homebrew/bin)/)?['\"]?(?:curl|wget|nc|ncat|netcat|ssh|scp|sftp|rsync|ftp|telnet)['\"]?(?:\s|$)",
            re.IGNORECASE,
        ),
        "Outbound network commands are forbidden in library_exec; use web_fetch instead.",
    ),
)

_SENSITIVE_HOST_HOME_SUBPATHS: tuple[str, ...] = (
    ".ssh",
    ".aws",
    ".gnupg",
    ".kube",
    ".docker",
    ".azure",
    ".config/gcloud",
    ".config/gh",
    "Library/Keychains",
    "Library/Cookies",
    "Library/Accounts",
    "Library/Mail",
    "Library/Messages",
    "Library/Safari",
)

_SENSITIVE_HOST_HOME_LITERALS: tuple[str, ...] = (
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".gitconfig",
    ".git-credentials",
    ".env",
    ".bash_history",
    ".zsh_history",
    ".python_history",
)

_ALLOWED_SYSTEM_EXEC_PREFIXES: tuple[str, ...] = (
    "/usr/bin/",
    "/usr/local/bin/",
    "/usr/sbin/",
    "/bin/",
    "/sbin/",
    "/opt/homebrew/bin/",
    "/opt/homebrew/opt/",
    "/opt/homebrew/Cellar/",
    "/Library/Developer/CommandLineTools/usr/bin/",
)

_STRIPPED_SUBPROCESS_ENV_KEYS: frozenset[str] = frozenset(
    {
        "PYTHONPATH",
        "PYTHONHOME",
        "PYTHONSTARTUP",
        "PYTHONEXECUTABLE",
        "__PYVENV_LAUNCHER__",
        "PYINSTALLER_RESET_ENVIRONMENT",
        "_MEIPASS",
        "_MEIPASS2",
        "LD_LIBRARY_PATH",
        "LD_PRELOAD",
        "DYLD_LIBRARY_PATH",
        "DYLD_FALLBACK_LIBRARY_PATH",
        "DYLD_INSERT_LIBRARIES",
        "DYLD_FRAMEWORK_PATH",
    }
)

_ALLOWED_SUBPROCESS_ENV_KEYS: frozenset[str] = frozenset(
    {
        "PATH",
        "LANG",
        "LC_ALL",
        "LC_CTYPE",
        "TERM",
        "TZ",
        "SYSTEMROOT",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
    }
)

_MAX_EXEC_TIMEOUT_SECONDS = 30.0
_DEFAULT_EXEC_TIMEOUT_SECONDS = 15.0
_MAX_EXEC_OUTPUT_BYTES = 30_000
_MAX_RAW_CAPTURE_BYTES = 262_144
# Recoverable-deletion stores. library_exec may read them but never write into
# them: a forged or edited trash entry would turn "soft delete" into a lie.
_TRASH_DIRNAMES = (".trash", "trash", ".trainer-trash")

_MACOS_SANDBOX_USABLE: bool | None = None
_LINUX_BWRAP_BIN: str | None | bool = False


def _is_within_root(root: Path, candidate: Path) -> bool:
    try:
        candidate.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def _workspace_project_root(context: ToolContext) -> Path | None:
    runtime = context.runtime
    resolver = getattr(runtime, "resolve_workspace_path", None) if runtime is not None else None
    if not callable(resolver):
        return None
    raw = resolver(context.workspace_id)
    if not raw:
        return None
    try:
        return Path(str(raw)).resolve()
    except Exception as exc:
        logger.debug("Suppressed exception in tool_primitives: %s", exc)
        return None


# ---------------------------------------------------------------------------
# 1. project_read (<ProjectRoot> strictly read-only)
# ---------------------------------------------------------------------------


_PROJECT_READ_LIST_ALIASES = frozenset({"ls", "dir", "find", "search"})


async def _handle_project_read(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    raw_action = str(args.get("action") or "read").strip().lower()
    action = "list" if raw_action in _PROJECT_READ_LIST_ALIASES else raw_action
    if action == "inspect_current":
        result = await _handle_inspect_current_file(context, args)
    elif action == "list":
        mapped = dict(args)
        if not mapped.get("directory") and mapped.get("path"):
            mapped["directory"] = mapped["path"]
        if not mapped.get("pattern") and mapped.get("query"):
            query_text = str(mapped["query"]).strip()
            if raw_action in {"find", "search"} and query_text and not any(
                ch in query_text for ch in ("*", "?", "[")
            ):
                mapped["pattern"] = f"*{query_text}*"
            else:
                mapped["pattern"] = query_text
        result = await _handle_list_workspace_files(context, mapped)
    elif action == "read":
        result = await _handle_read_workspace_file(context, args)
    elif action == "modules":
        result = await _handle_list_project_modules(context, args)
    elif action == "symbol":
        mapped = dict(args)
        if not mapped.get("name") and mapped.get("symbol"):
            mapped["name"] = mapped["symbol"]
        if not mapped.get("file") and mapped.get("path"):
            mapped["file"] = mapped["path"]
        result = await _handle_read_project_symbol(context, mapped)
    elif action == "impact":
        result = await _handle_analyze_project_impact(context, args)
    else:
        return {
            "ok": False,
            "error": "invalid_action",
            "detail": (
                f"Unsupported project_read action {raw_action!r}. "
                "Use one of: inspect_current, list, read, modules, symbol, impact."
            ),
        }
    if isinstance(result, dict):
        result = dict(result)
        result.setdefault("domain", "project_readonly")
        result.setdefault("action", action)
    return result


# ---------------------------------------------------------------------------
# 2. project_verify (<ProjectRoot> strictly read-only verification)
# ---------------------------------------------------------------------------


async def _handle_project_verify(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "diagnostics").strip().lower()
    extra = context.extra if isinstance(context.extra, dict) else {}
    if action == "diagnostics":
        mapped = dict(args)
        if not mapped.get("path"):
            current_file = extra.get("current_file")
            if isinstance(current_file, dict) and current_file.get("path"):
                mapped["path"] = current_file["path"]
        result = await _handle_run_diagnostics(context, mapped)
    elif action == "verify_practice":
        if extra.get("completed_training_return_feedback") is True:
            return {
                "ok": False,
                "error": "tool_not_available",
                "detail": (
                    "Practice verification is already recorded for this completed training return."
                ),
            }
        result = await _handle_verify_practice_current_file(context, args)
    elif action == "rubric_review":
        if extra.get("rubric_review_allowed") is not True:
            return {
                "ok": False,
                "error": "rubric_review_not_allowed",
                "detail": "rubric_review is only available in a host-gated practice turn with a card rubric attached.",
            }
        result = await _handle_run_rubric_review(context, args)
    elif action == "compare_anchor":
        result = await _handle_compare_with_anchor(context, args)
    else:
        return {
            "ok": False,
            "error": "invalid_action",
            "detail": (
                f"Unsupported project_verify action {action!r}. "
                "Use one of: diagnostics, verify_practice, rubric_review, compare_anchor."
            ),
        }
    if isinstance(result, dict):
        result.setdefault("domain", "project_readonly")
        result.setdefault("action", action)
    return result


# ---------------------------------------------------------------------------
# 3. library_read (<LibraryRoot> search, read, list, grep)
# ---------------------------------------------------------------------------


def _grep_library_root(
    root: Path,
    pattern: str,
    *,
    subdir: str | None = None,
    limit: int = 40,
    include_trash: bool = False,
) -> dict[str, Any]:
    resolved_root = root.resolve()
    base = resolved_root
    if subdir:
        safe_sub = _safe_sandbox_relative_path(subdir, field_name="path")
        validated_base, err_code, err_detail = _validate_library_target_path(
            resolved_root,
            safe_sub,
            mode="read",
        )
        if err_code is not None or validated_base is None:
            return {
                "ok": False,
                "error": err_code or "invalid_path",
                "detail": err_detail or "Search path escapes <LibraryRoot>.",
            }
        base = validated_base
        if not base.exists():
            return {
                "ok": False,
                "error": "not_found",
                "detail": f"Path not found in library: {safe_sub}",
            }
    try:
        regex = re.compile(pattern, re.IGNORECASE)
    except re.error:
        regex = re.compile(re.escape(pattern), re.IGNORECASE)
    matches: list[dict[str, Any]] = []
    scanned_files = 0
    for dirpath, dirnames, filenames in os.walk(base, followlinks=False):
        if not include_trash:
            dirnames[:] = [
                d
                for d in dirnames
                if d.casefold() not in {".trash", "trash", ".trainer-trash", ".trainer", ".trainer-runtime"}
                and not d.startswith(".git")
                and not os.path.islink(os.path.join(dirpath, d))
            ]
        else:
            dirnames[:] = [
                d
                for d in dirnames
                if d.casefold() not in {".trainer", ".trainer-runtime"}
                and not d.startswith(".git")
                and not os.path.islink(os.path.join(dirpath, d))
            ]
        for filename in sorted(filenames):
            file_path = Path(dirpath) / filename
            if file_path.is_symlink():
                continue
            if file_path.suffix.lower() not in _INDEXABLE_LIBRARY_EXTENSIONS:
                continue
            try:
                resolved_file = file_path.resolve()
                rel = resolved_file.relative_to(resolved_root).as_posix()
            except (OSError, ValueError):
                continue
            if _protected_library_read_deny_reason(rel) is not None:
                continue
            try:
                if file_path.stat(follow_symlinks=False).st_size > 1_048_576:
                    continue
                text = _read_file_nofollow(file_path, errors="ignore")
            except OSError:
                continue
            scanned_files += 1
            for line_no, line in enumerate(text.splitlines(), start=1):
                if regex.search(line):
                    matches.append({"path": rel, "line": line_no, "text": line.strip()[:240]})
                    if len(matches) >= limit:
                        return {
                            "ok": True,
                            "domain": "library_sandbox",
                            "action": "grep",
                            "pattern": pattern,
                            "scanned_files": scanned_files,
                            "truncated": True,
                            "matches": matches,
                        }
    return {
        "ok": True,
        "domain": "library_sandbox",
        "action": "grep",
        "pattern": pattern,
        "scanned_files": scanned_files,
        "truncated": False,
        "matches": matches,
    }


async def _handle_library_read(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "search").strip().lower()
    if action == "search":
        result = await _handle_search_resources(context, args)
        raw_ids = args.get("resource_ids")
        if isinstance(raw_ids, list) and raw_ids and isinstance(result, dict):
            allowed_ids = {str(rid).strip() for rid in raw_ids if str(rid).strip()}
            hits = result.get("hits")
            if allowed_ids and isinstance(hits, list):
                result = dict(result)
                result["hits"] = [
                    h
                    for h in hits
                    if isinstance(h, dict)
                    and str(h.get("resource_id") or h.get("id") or "").strip() in allowed_ids
                ]
    elif action == "excerpt":
        mapped = dict(args)
        if mapped.get("chars") is None and mapped.get("max_chars") is not None:
            mapped["chars"] = mapped["max_chars"]
        result = await _handle_read_resource_excerpt(context, mapped)
    elif action == "list_resources":
        result = await _handle_list_resources(context, args)
    elif action == "list_folders":
        result = await _handle_list_library_folders(context, args)
    elif action == "list_files":
        result = await _handle_list_sandbox(context, args)
    elif action == "read_file":
        result = await _handle_read_sandbox_file(context, args)
    elif action == "grep":
        sandbox_service = _sandbox_service(context)
        if sandbox_service is None:
            return {
                "ok": False,
                "error": "service_unavailable",
                "detail": "The managed library sandbox is not configured.",
            }
        pattern = str(args.get("query") or args.get("pattern") or "").strip()
        if not pattern:
            return {
                "ok": False,
                "error": "missing_pattern",
                "detail": "library_read(action='grep') requires query or pattern.",
            }
        root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
        try:
            limit = max(1, min(int(args.get("limit", 40)), 100))
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            limit = 40
        result = _grep_library_root(
            root,
            pattern,
            subdir=str(args.get("path") or "").strip() or None,
            limit=limit,
            include_trash=args.get("include_trash") is True,
        )
    else:
        return {
            "ok": False,
            "error": "invalid_action",
            "detail": (
                f"Unsupported library_read action {action!r}. "
                "Use one of: search, excerpt, list_resources, list_folders, list_files, read_file, grep."
            ),
        }
    if isinstance(result, dict):
        result.setdefault("domain", "library_sandbox")
        result["action"] = action
    return result


# ---------------------------------------------------------------------------
# 4. library_write (<LibraryRoot> full Pi writes + .trash/ soft-delete + auto FTS5)
# ---------------------------------------------------------------------------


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
        trashed_rel = None
        for trash_name in (".trash", "trash", ".trainer-trash"):
            trash_dir = root / trash_name
            if trash_dir.exists():
                matches = sorted(
                    trash_dir.rglob(Path(relative).name),
                    key=lambda p: p.stat().st_mtime,
                    reverse=True,
                )
                if matches:
                    trashed_rel = matches[0].resolve().relative_to(root).as_posix()
                    break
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
        try:
            restored_state = sandbox_service.restore(
                context.workspace_id,
                SandboxRestoreRequest(
                    workspace_id=context.workspace_id,
                    path=raw_rel,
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
            "trashed_path": raw_path,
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


def _stamp_library_result(result: dict[str, Any], action: str) -> dict[str, Any]:
    if isinstance(result, dict):
        result = dict(result)
        result.setdefault("domain", "library_sandbox")
        result["action"] = action
    return result


# ---------------------------------------------------------------------------
# 5. library_exec (<LibraryRoot> bounded shell/script execution)
# ---------------------------------------------------------------------------


_WIN_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:(?:\\\\|[/\\])")
_UNC_PREFIX_RE = re.compile(r"^(?:\\\\|//)[^/\\]+[/\\][^/\\]+")


def _normalize_candidate_path(raw_token: str) -> str:
    token = raw_token.strip().strip("'\"")
    if not token:
        return ""
    if token.startswith("\\\\"):
        rest = re.sub(r"\\+", r"\\", token.lstrip("\\"))
        return f"\\\\{rest}" if rest else ""
    if _WIN_DRIVE_PREFIX_RE.match(token):
        return re.sub(r"\\+", r"\\", token)
    return token


def _is_windows_absolute_path(token: str) -> bool:
    return bool(_WIN_DRIVE_PREFIX_RE.match(token) or _UNC_PREFIX_RE.match(token))


def _is_candidate_absolute_path(token: str) -> bool:
    if token.startswith("/") and not token.startswith("//") and len(token) > 1:
        return True
    return _is_windows_absolute_path(token)


def _extract_candidate_absolute_paths(cleaned: str) -> tuple[list[str], str | None]:
    try:
        lexed_tokens = shlex.split(cleaned, posix=True)
    except ValueError:
        return [], "Malformed shell quoting in library_exec command."

    candidates: list[str] = []

    def _add(raw_token: str) -> None:
        token = _normalize_candidate_path(raw_token)
        if _is_candidate_absolute_path(token) and token not in candidates:
            candidates.append(token)

    def _scan_text(text: str, *, include_embedded_posix: bool = False) -> None:
        if include_embedded_posix:
            for embedded in re.findall(
                r"(?:^|[\s'\"=(,\[])(/(?!/)[A-Za-z0-9._+@~-]+(?:/[A-Za-z0-9._+@~ -]*)*)",
                text,
            ):
                _add(embedded)
        for quoted in re.findall(r"['\"](/(?!/)[^'\"\n;|&<>()]+)['\"]", text):
            _add(quoted)
        for unquoted in re.findall(r"(?:^|[\s=(,\[])(/(?!/)[^\s'\"|;&<>()]+)", text):
            _add(unquoted)
        for win_quoted in re.findall(
            r"['\"]([A-Za-z]:(?:\\\\|[/\\])[^'\"\n;|&<>()]*)['\"]", text
        ):
            _add(win_quoted)
        for win_unquoted in re.findall(
            r"(?:^|[\s=(,\[])([A-Za-z]:(?:\\\\|[/\\])[^\s'\"|;&<>()]*)", text
        ):
            _add(win_unquoted)
        for unc_quoted in re.findall(
            r"['\"]((?:\\\\\\\\|\\\\|//)[^/\\\s'\"\n;|&<>()]+(?:\\\\|[/\\])[^'\"\n;|&<>()]*)['\"]",
            text,
        ):
            _add(unc_quoted)
        for unc_unquoted in re.findall(
            r"(?:^|[\s=(,\[])((?:\\\\\\\\|\\\\|//)[^/\\\s'\"\n;|&<>()]+(?:\\\\|[/\\])[^\s'\"|;&<>()]*)",
            text,
        ):
            _add(unc_unquoted)

    for token in lexed_tokens:
        _add(token)
        if "=" in token:
            _, rhs = token.split("=", 1)
            _add(rhs)
        _scan_text(token, include_embedded_posix=True)

    _scan_text(cleaned, include_embedded_posix=False)
    return candidates, None


_EXEC_GUARD_DIR: Path | None = None


def _ensure_python_audit_guard_dir(library_root: Path) -> Path:
    """Materialise the audit guard as the child's private ``sitecustomize.py``.

    ``mkdtemp`` keeps the directory unpredictable and owner-only. A fixed name in a
    shared temp dir let another local user pre-create it, so every library_exec child
    of this user would import that user's module ahead of the guard.
    """
    global _EXEC_GUARD_DIR
    (library_root / ".trainer-tmp").mkdir(parents=True, exist_ok=True)
    guard_dir: Path | None = _EXEC_GUARD_DIR
    if guard_dir is None or not (guard_dir / "sitecustomize.py").is_file():
        guard_dir = Path(tempfile.mkdtemp(prefix="trainer-exec-guard-"))
        site_file = guard_dir / "sitecustomize.py"
        site_file.write_text(_PYTHON_AUDIT_SITECUSTOMIZE, encoding="utf-8")
        with contextlib.suppress(OSError):
            os.chmod(site_file, 0o444)
            os.chmod(guard_dir, 0o555)
        _EXEC_GUARD_DIR = guard_dir
    return guard_dir


def _macos_sandbox_exec_usable() -> bool:
    global _MACOS_SANDBOX_USABLE
    if _MACOS_SANDBOX_USABLE is not None:
        return _MACOS_SANDBOX_USABLE
    if sys.platform != "darwin":
        _MACOS_SANDBOX_USABLE = False
        return False
    sb = shutil.which("sandbox-exec")
    if not sb:
        _MACOS_SANDBOX_USABLE = False
        return False
    try:
        probe = subprocess.run(
            [sb, "-p", "(version 1)(allow default)", "/usr/bin/true"],
            capture_output=True,
            timeout=2.0,
        )
        _MACOS_SANDBOX_USABLE = probe.returncode == 0
    except Exception as exc:
        logger.debug("Suppressed exception in tool_primitives: %s", exc)
        _MACOS_SANDBOX_USABLE = False
    return _MACOS_SANDBOX_USABLE


def _linux_bwrap_bin() -> str | None:
    global _LINUX_BWRAP_BIN
    if _LINUX_BWRAP_BIN is not False:
        return _LINUX_BWRAP_BIN if isinstance(_LINUX_BWRAP_BIN, str) else None
    if not sys.platform.startswith("linux"):
        _LINUX_BWRAP_BIN = None
        return None
    bwrap = shutil.which("bwrap")
    if not bwrap:
        _LINUX_BWRAP_BIN = None
        return None
    try:
        probe = subprocess.run(
            [bwrap, "--ro-bind", "/", "/", "/bin/true"],
            capture_output=True,
            timeout=2.0,
        )
        _LINUX_BWRAP_BIN = bwrap if probe.returncode == 0 else None
    except Exception as exc:
        logger.debug("Suppressed exception in tool_primitives: %s", exc)
        _LINUX_BWRAP_BIN = None
    return _LINUX_BWRAP_BIN


def _lexical_norm_path(raw: str | Path) -> Path:
    return Path(os.path.normpath(os.path.abspath(str(raw))))


def _sbpl_escape_str(raw_path: str | Path) -> str:
    return str(raw_path).replace("\\", "\\\\").replace('"', '\\"')


def _sbpl_escape(path: Path) -> str:
    return _sbpl_escape_str(path.resolve())


def _resolve_real_host_homes() -> list[Path]:
    """Return deduplicated lexical host home directories without stat()ing restricted paths."""
    raw_candidates: list[str] = []
    if hasattr(os, "getuid"):
        with contextlib.suppress(Exception):
            import pwd

            pw_dir = pwd.getpwuid(os.getuid()).pw_dir
            if pw_dir:
                raw_candidates.append(pw_dir)
    for env_key in ("HOME", "USERPROFILE"):
        env_val = os.environ.get(env_key, "").strip()
        if env_val:
            raw_candidates.append(env_val)

    homes: list[Path] = []
    seen: set[str] = set()
    for raw in raw_candidates:
        if not raw or not os.path.isabs(raw):
            continue
        normed = _lexical_norm_path(raw)
        for variant in (
            normed,
            *(
                [_lexical_norm_path(f"/private{normed}")]
                if str(normed).startswith("/var/")
                else []
            ),
        ):
            key = str(variant)
            if key not in seen:
                seen.add(key)
                homes.append(variant)
    return homes


def _is_within_lexical(root: Path, candidate: Path) -> bool:
    try:
        _lexical_norm_path(candidate).relative_to(_lexical_norm_path(root))
        return True
    except ValueError:
        return False


def _build_macos_seatbelt_profile(library_root: Path, project_root: Path | None) -> str:
    resolved_lib = library_root.resolve()
    lib_escaped = _sbpl_escape(resolved_lib)
    lines = [
        "(version 1)",
        "(allow default)",
        "(deny network*)",
        "(deny appleevent-send)",
        _sbpl_deny_process_exec(_SEATBELT_BRIDGING_HELPERS),
        "(deny file-write*)",
        f'(allow file-write* (subpath "{lib_escaped}") (literal "/dev/null") (literal "/dev/dtracehelper"))',
    ]
    emitted_rules: set[str] = set()

    def _emit_rule(rule: str) -> None:
        if rule not in emitted_rules:
            emitted_rules.add(rule)
            lines.append(rule)

    # Default-deny reads across real host home directories, then explicitly re-allow
    # <LibraryRoot> and the active Python runtime prefix (if located under host home).
    for host_home in _resolve_real_host_homes():
        if _lexical_norm_path(host_home) == _lexical_norm_path(resolved_lib):
            continue
        _emit_rule(f'(deny file-read* (subpath "{_sbpl_escape_str(host_home)}"))')
        for rel_sub in _SENSITIVE_HOST_HOME_SUBPATHS:
            cand_sub = _lexical_norm_path(host_home / rel_sub)
            if _is_within_lexical(cand_sub, resolved_lib) or _is_within_lexical(
                resolved_lib, cand_sub
            ):
                continue
            _emit_rule(f'(deny file-read* (subpath "{_sbpl_escape_str(cand_sub)}"))')
        for rel_lit in _SENSITIVE_HOST_HOME_LITERALS:
            cand_lit = _lexical_norm_path(host_home / rel_lit)
            if cand_lit == _lexical_norm_path(resolved_lib) or _is_within_lexical(
                resolved_lib, cand_lit
            ):
                continue
            _emit_rule(f'(deny file-read* (literal "{_sbpl_escape_str(cand_lit)}"))')

    _emit_rule(f'(allow file-read* (subpath "{lib_escaped}"))')
    for runtime_root_raw in {sys.prefix, sys.base_prefix}:
        if not runtime_root_raw:
            continue
        runtime_root = _lexical_norm_path(runtime_root_raw)
        if any(_is_within_lexical(h, runtime_root) for h in _resolve_real_host_homes()):
            _emit_rule(f'(allow file-read* (subpath "{_sbpl_escape_str(runtime_root)}"))')

    # Keep <ProjectRoot> denied LAST so last-rule-wins SBPL always isolates it.
    if project_root is not None and project_root.resolve() != resolved_lib:
        resolved_proj = project_root.resolve()
        if not _is_within_root(resolved_lib, resolved_proj) and not _is_within_root(
            resolved_proj, resolved_lib
        ):
            proj_escaped = _sbpl_escape(resolved_proj)
            _emit_rule(f'(deny file-read* (subpath "{proj_escaped}"))')

    # Recoverable deletions and protected library areas (Identity/, .trainer/runtime)
    # are never writable inside library_exec; runtime storage is also read-denied.
    _emit_rule(
        _sbpl_deny_file_write_subpaths(
            [_sbpl_escape(resolved_lib / rel) for rel in (*_TRASH_DIRNAMES, *_PROTECTED_LIBRARY_SUBPATHS)]
        )
    )
    _emit_rule(
        _sbpl_deny_file_read_subpaths(
            [_sbpl_escape(resolved_lib / rel) for rel in _PROTECTED_LIBRARY_READ_DENY_SUBPATHS]
        )
    )

    return "\n".join(lines)


def _has_unquoted_shell_operators(command: str) -> bool:
    """Return True if command contains shell control/redirect/expansion operators."""
    in_single = False
    in_double = False
    escaped = False
    length = len(command)
    for idx, ch in enumerate(command):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and not in_single:
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
            continue
        if ch == '"' and not in_single:
            in_double = not in_double
            continue
        if not in_single and ch == "`":
            return True
        if in_double and ch == "$":
            nxt = command[idx + 1] if idx + 1 < length else ""
            if nxt in ("(", "{") or nxt.isalpha() or nxt == "_":
                return True
        if not in_single and not in_double:
            if ch in "|&;<>()\n\r$":
                return True
    return in_single or in_double or escaped


def _build_direct_audited_fallback_argv(command: str) -> tuple[list[str] | None, str]:
    """Build a literal ``echo`` argv for hosts without a kernel sandbox.

    Without sandbox-exec or bwrap nothing constrains an interpreter: the audit
    guard is ordinary Python in the child's own process and its checks live in
    mutable module globals, so ``python -c`` here would run unsandboxed with a
    guard the code it guards can reassign. That would void the read-only
    ``<ProjectRoot>`` guarantee on every such host, so only a bare ``echo``
    (no shell operators, nothing to interpret) is allowed to run this way.
    """
    if _has_unquoted_shell_operators(command):
        return None, "unavailable"
    try:
        tokens = shlex.split(command, posix=True)
    except ValueError:
        return None, "unavailable"
    if not tokens or tokens[0] not in {"echo", "/bin/echo"}:
        return None, "unavailable"

    echo_bin = "/bin/echo" if os.path.exists("/bin/echo") else (shutil.which("echo") or "")
    if not echo_bin:
        return None, "unavailable"
    return [echo_bin, *tokens[1:]], "direct_echo_no_shell"


def _build_sandboxed_exec_argv(
    command: str,
    *,
    library_root: Path,
    project_root: Path | None,
    env: Mapping[str, str] | None = None,
) -> tuple[list[str] | None, str]:
    """Return (argv, sandbox_backend) preferring OS kernel sandboxes and forbidding raw /bin/sh."""
    resolved_lib = library_root.resolve()
    if _macos_sandbox_exec_usable():
        sb = shutil.which("sandbox-exec") or "/usr/bin/sandbox-exec"
        profile = _build_macos_seatbelt_profile(resolved_lib, project_root)
        return [sb, "-p", profile, "/bin/sh", "-c", command], "macos_seatbelt"
    bwrap = _linux_bwrap_bin()
    if bwrap:
        bwrap_env = (
            dict(env)
            if env is not None
            else _build_library_exec_env(
                resolved_lib,
                project_root=project_root,
                inject_audit_guard=True,
            )
        )
        secret_env_names = {name.casefold() for name in SIDECAR_SECRET_ENV_VARS}
        bwrap_env = {
            str(k): str(v)
            for k, v in bwrap_env.items()
            if str(k).casefold() not in secret_env_names
            and not str(k).upper().startswith(("_MEI", "PYINSTALLER_"))
        }
        (resolved_lib / ".trainer-tmp").mkdir(parents=True, exist_ok=True)
        bwrap_env["HOME"] = str(resolved_lib)
        bwrap_env["PWD"] = str(resolved_lib)
        bwrap_env["TMPDIR"] = str(resolved_lib / ".trainer-tmp")
        bwrap_env["TRAINER_LIBRARY_ROOT"] = str(resolved_lib)
        if project_root is not None:
            bwrap_env["TRAINER_PROJECT_ROOT"] = str(project_root.resolve())
        raw_pythonpath = str(bwrap_env.get("PYTHONPATH") or "").strip()
        guard_dir = (
            Path(raw_pythonpath)
            if raw_pythonpath
            else _ensure_python_audit_guard_dir(resolved_lib)
        )
        bwrap_env["PYTHONPATH"] = str(guard_dir)
        bwrap_env.setdefault("PYTHONIOENCODING", "utf-8")
        bwrap_env.setdefault("PYTHONNOUSERSITE", "1")
        bwrap_env.setdefault("LANG", "en_US.UTF-8")
        bwrap_env.setdefault("LC_ALL", "en_US.UTF-8")
        bwrap_env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")

        argv = [
            bwrap,
            "--unshare-net",
            "--unshare-pid",
            "--unshare-ipc",
            "--clearenv",
        ]
        for env_key, env_value in bwrap_env.items():
            argv.extend(["--setenv", env_key, env_value])
        argv.append("--die-with-parent")

        # Minimal-privilege rootfs (NO `--ro-bind / /`): bwrap starts from an empty
        # tmpfs root and ONLY mounts core read-only OS/toolchain directories, /dev,
        # /proc, isolated /tmp, and <LibraryRoot>. Host $HOME, ~/.trainer/ (SQLite DB,
        # Cookie Vault), /home, /root, and unrelated host paths are never mounted.
        mounted_targets: set[str] = set()
        resolved_proj = project_root.resolve() if project_root is not None else None
        host_homes = _resolve_real_host_homes()

        for sys_root in ("/usr", "/bin", "/sbin", "/lib", "/lib64", "/lib32"):
            if sys_root in mounted_targets:
                continue
            if os.path.islink(sys_root):
                with contextlib.suppress(OSError):
                    argv.extend(["--symlink", os.readlink(sys_root), sys_root])
                    mounted_targets.add(sys_root)
            elif os.path.isdir(sys_root):
                argv.extend(["--ro-bind", sys_root, sys_root])
                mounted_targets.add(sys_root)

        for etc_entry in (
            "/etc/alternatives",
            "/etc/ld.so.cache",
            "/etc/ld.so.conf",
            "/etc/ld.so.conf.d",
            "/etc/localtime",
            "/etc/timezone",
            "/etc/ssl",
            "/etc/ca-certificates",
            "/etc/pki",
            "/etc/locale.alias",
            "/etc/default/locale",
            "/etc/terminfo",
            "/etc/protocols",
            "/etc/services",
            "/etc/nsswitch.conf",
            "/etc/magic",
            "/etc/mime.types",
        ):
            if etc_entry in mounted_targets:
                continue
            if os.path.exists(etc_entry):
                argv.extend(["--ro-bind", etc_entry, etc_entry])
                mounted_targets.add(etc_entry)

        # Bind active Python runtime / safe system toolchain prefixes read-only when
        # they live outside /usr (e.g., virtualenv, /opt/hostedtoolcache, /nix/store),
        # never exposing <ProjectRoot>, host $HOME roots, or ~/.trainer/.
        forbidden_runtime_roots = {
            Path("/"),
            Path("/home"),
            Path("/root"),
            Path("/Users"),
            Path("/tmp"),
            Path("/private/tmp"),
            Path("/var"),
            Path("/etc"),
            *(_lexical_norm_path(h) for h in host_homes),
            *(_lexical_norm_path(h / ".trainer") for h in host_homes),
        }
        runtime_prefix_candidates: list[Path] = []
        for raw_prefix in (sys.prefix, sys.base_prefix, "/opt/hostedtoolcache", "/nix/store"):
            if not raw_prefix:
                continue
            cand = _lexical_norm_path(raw_prefix)
            if cand not in runtime_prefix_candidates:
                runtime_prefix_candidates.append(cand)
        for cand in runtime_prefix_candidates:
            cand_str = str(cand)
            if cand_str in mounted_targets or cand in forbidden_runtime_roots:
                continue
            if cand_str == "/usr" or cand_str.startswith("/usr/"):
                continue
            if any(_is_within_lexical(cand, h) for h in host_homes):
                continue
            if any(_is_within_lexical(h / ".trainer", cand) for h in host_homes):
                continue
            if _is_within_lexical(cand, resolved_lib) or _is_within_lexical(resolved_lib, cand):
                continue
            if resolved_proj is not None and (
                _is_within_lexical(cand, resolved_proj) or _is_within_lexical(resolved_proj, cand)
            ):
                continue
            if cand.is_dir():
                argv.extend(["--ro-bind", cand_str, cand_str])
                mounted_targets.add(cand_str)

        argv.extend(
            [
                "--dev",
                "/dev",
                "--proc",
                "/proc",
                "--tmpfs",
                "/tmp",
                "--bind",
                str(resolved_lib),
                str(resolved_lib),
            ]
        )
        mounted_targets.add(str(resolved_lib))

        guard_exists = False
        with contextlib.suppress(OSError):
            guard_exists = guard_dir.exists()
        if guard_exists and str(guard_dir) not in mounted_targets:
            mounted_targets.add(str(guard_dir))
            argv.extend(["--ro-bind", str(guard_dir), str(guard_dir)])
        if resolved_proj is not None and resolved_proj != resolved_lib:
            if (
                not _is_within_root(resolved_lib, resolved_proj)
                and not _is_within_root(resolved_proj, resolved_lib)
                and resolved_proj.exists()
            ):
                mounted_targets.add(str(resolved_proj))
                if resolved_proj.is_dir():
                    empty_readonly_dir = resolved_lib / ".trainer-runtime" / "empty-readonly"
                    empty_readonly_dir.mkdir(parents=True, exist_ok=True)
                    with contextlib.suppress(OSError):
                        os.chmod(empty_readonly_dir, 0o555)
                    argv.extend(["--ro-bind", str(empty_readonly_dir), str(resolved_proj)])
                else:
                    argv.extend(["--ro-bind", "/dev/null", str(resolved_proj)])
        # Private runtime sidecar storage is read- and write-isolated via empty tmpfs;
        # trash stores and Identity/ stay read-only when present.
        for read_deny_rel in _PROTECTED_LIBRARY_READ_DENY_SUBPATHS:
            deny_path = _lexical_norm_path(resolved_lib / read_deny_rel)
            deny_exists = False
            with contextlib.suppress(OSError):
                deny_exists = deny_path.exists()
            if deny_exists and str(deny_path) not in mounted_targets:
                mounted_targets.add(str(deny_path))
                argv.extend(["--tmpfs", str(deny_path)])
        for protected_rel in (*_TRASH_DIRNAMES, *_PROTECTED_LIBRARY_SUBPATHS):
            protected_path = _lexical_norm_path(resolved_lib / protected_rel)
            is_existing = False
            with contextlib.suppress(OSError):
                is_existing = protected_path.exists()
            if is_existing and str(protected_path) not in mounted_targets:
                mounted_targets.add(str(protected_path))
                argv.extend(["--ro-bind", str(protected_path), str(protected_path)])
        argv.extend(["--chdir", str(resolved_lib), "/bin/sh", "-c", command])
        return argv, "linux_bwrap"
    return _build_direct_audited_fallback_argv(command)


def _build_library_exec_env(
    library_root: Path,
    *,
    project_root: Path | None = None,
    inject_audit_guard: bool = False,
) -> dict[str, str]:
    """Build an isolated subprocess environment safe under packaged PyInstaller sidecars."""
    secret_env_names = {name.casefold() for name in SIDECAR_SECRET_ENV_VARS}
    clean_env: dict[str, str] = {}
    for key, value in os.environ.items():
        upper_key = key.upper()
        if (
            upper_key not in _ALLOWED_SUBPROCESS_ENV_KEYS
            or key.casefold() in secret_env_names
            or key in _STRIPPED_SUBPROCESS_ENV_KEYS
            or upper_key in _STRIPPED_SUBPROCESS_ENV_KEYS
            or upper_key.startswith(("_MEI", "PYINSTALLER_"))
        ):
            continue
        clean_env[key] = value

    raw_path_parts = [part.strip() for part in clean_env.get("PATH", "").split(os.pathsep) if part.strip()]
    filtered_parts = [
        part
        for part in raw_path_parts
        if "_MEI" not in part and "PyInstaller" not in part
    ]
    preferred_prefixes = ["/opt/homebrew/bin", "/usr/local/bin"]
    fallback_suffixes = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"]
    merged_path: list[str] = []
    for segment in [*preferred_prefixes, *filtered_parts, *fallback_suffixes]:
        if segment and segment not in merged_path:
            merged_path.append(segment)
    clean_env["PATH"] = os.pathsep.join(merged_path)
    clean_env["HOME"] = str(library_root)
    clean_env["PWD"] = str(library_root)
    clean_env["TMPDIR"] = str(library_root / ".trainer-tmp")
    clean_env["TRAINER_LIBRARY_ROOT"] = str(library_root)
    if project_root is not None:
        clean_env["TRAINER_PROJECT_ROOT"] = str(project_root.resolve())
    if inject_audit_guard:
        guard_dir = _ensure_python_audit_guard_dir(library_root)
        clean_env["PYTHONPATH"] = str(guard_dir)
    clean_env["PYTHONIOENCODING"] = "utf-8"
    clean_env["PYTHONNOUSERSITE"] = "1"
    clean_env.setdefault("LANG", "en_US.UTF-8")
    clean_env.setdefault("LC_ALL", "en_US.UTF-8")
    return clean_env


def _validate_library_exec_command(
    command: str,
    *,
    library_root: Path,
    project_root: Path | None,
) -> str | None:
    cleaned = command.strip()
    if not cleaned:
        return "library_exec requires a non-empty command."
    for pattern, reason in _LIBRARY_EXEC_FORBIDDEN_PATTERNS:
        if pattern.search(cleaned):
            return reason
    resolved_library_root = library_root.resolve()
    resolved_project_root = project_root.resolve() if project_root is not None else None
    if resolved_project_root is not None and resolved_project_root != resolved_library_root:
        project_str = str(resolved_project_root)
        raw_project_str = str(project_root)
        lowered_cmd = cleaned.casefold()
        if (
            (project_str and project_str.casefold() in lowered_cmd)
            or (raw_project_str and raw_project_str.casefold() in lowered_cmd)
        ):
            return "library_exec cannot access <ProjectRoot>; use project_read for read-only codebase inspection."
    candidates, lex_error = _extract_candidate_absolute_paths(cleaned)
    if lex_error is not None:
        return lex_error
    for token in candidates:
        if token == "/dev/null":
            continue
        if _is_windows_absolute_path(token):
            if ".." in PureWindowsPath(token).parts:
                return f"Path traversal in {token!r} escapes <LibraryRoot>."
            if sys.platform != "win32":
                return f"Absolute path {token!r} escapes <LibraryRoot>."
            if _UNC_PREFIX_RE.match(token) and not _UNC_PREFIX_RE.match(
                str(resolved_library_root)
            ):
                return f"Absolute path {token!r} escapes <LibraryRoot>."
        else:
            if ".." in Path(token).parts:
                return f"Path traversal in {token!r} escapes <LibraryRoot>."
            if token.startswith(_ALLOWED_SYSTEM_EXEC_PREFIXES):
                continue
        try:
            candidate = Path(token).resolve()
        except Exception as exc:
            logger.debug("Suppressed exception in tool_primitives: %s", exc)
            return f"Invalid absolute path {token!r} in library_exec."
        if (
            resolved_project_root is not None
            and resolved_project_root != resolved_library_root
            and _is_within_root(resolved_project_root, candidate)
            and not _is_within_root(resolved_library_root, candidate)
        ):
            return "library_exec cannot access <ProjectRoot>; use project_read for read-only codebase inspection."
        if not _is_within_root(resolved_library_root, candidate):
            return f"Absolute path {token!r} escapes <LibraryRoot>."
    return None


async def _handle_library_exec(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    extra = context.extra if isinstance(context.extra, dict) else {}
    raw_cancel = extra.get("_stream_cancel_event") or extra.get("stream_cancel_event")
    cancel_event = raw_cancel if isinstance(raw_cancel, asyncio.Event) else None
    if cancel_event is not None and cancel_event.is_set():
        raise asyncio.CancelledError

    if not _library_mutation_allowed_in_agent_turn(context, "exec"):
        return {
            "ok": False,
            "domain": "library_sandbox",
            "error": "closed_book_library_mutation_blocked",
            "detail": (
                "library_exec is disabled during an active closed-book recall turn."
            ),
        }
    sandbox_service = _sandbox_service(context)
    if sandbox_service is None:
        return {
            "ok": False,
            "error": "service_unavailable",
            "detail": "The managed library sandbox is not configured.",
        }
    command = str(args.get("command") or "").strip()
    library_root = Path(sandbox_service.ensure_operation_root(context.workspace_id)).resolve()
    project_root = _workspace_project_root(context)
    rejection = _validate_library_exec_command(
        command,
        library_root=library_root,
        project_root=project_root,
    )
    if rejection is not None:
        return {
            "ok": False,
            "domain": "library_sandbox",
            "error": "command_blocked",
            "detail": rejection,
        }
    try:
        raw_timeout = float(args.get("timeout_seconds", _DEFAULT_EXEC_TIMEOUT_SECONDS))
        if not math.isfinite(raw_timeout):
            timeout = _DEFAULT_EXEC_TIMEOUT_SECONDS
        else:
            timeout = max(1.0, min(raw_timeout, _MAX_EXEC_TIMEOUT_SECONDS))
    except Exception as exc:
        logger.debug("Suppressed exception in tool_primitives: %s", exc)
        timeout = _DEFAULT_EXEC_TIMEOUT_SECONDS

    from .harness import invalidate_sandbox_operations, truncate_tool_payload

    started_at = time.time()
    exec_env = _build_library_exec_env(
        library_root,
        project_root=project_root,
        inject_audit_guard=True,
    )
    argv, sandbox_backend = _build_sandboxed_exec_argv(
        command,
        library_root=library_root,
        project_root=project_root,
        env=exec_env,
    )
    if argv is None:
        return {
            "ok": False,
            "domain": "library_sandbox",
            "sandbox_backend": sandbox_backend,
            "error": "sandbox_unavailable",
            "detail": (
                "library_exec requires an OS kernel sandbox (macOS Seatbelt sandbox-exec "
                "or Linux bubblewrap bwrap) and fails closed when neither is available; "
                "without one only a bare echo runs."
            ),
        }
    proc = await asyncio.create_subprocess_exec(
        *argv,
        cwd=str(library_root),
        env=exec_env,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
        start_new_session=True,
    )

    def _stop_process_group() -> None:
        _terminate_process_group(proc)

    comm_task = asyncio.create_task(
        _collect_process_output(proc, cap_bytes=_MAX_RAW_CAPTURE_BYTES, on_overflow=_stop_process_group)
    )
    cancel_wait_task: asyncio.Task[bool] | None = (
        asyncio.create_task(cancel_event.wait()) if cancel_event is not None else None
    )
    try:
        waited = {comm_task, cancel_wait_task} if cancel_wait_task is not None else {comm_task}
        # asyncio.wait never cancels the collector on deadline, so the pipes can
        # still be drained after the group is stopped. A cancelled collector
        # (wait_for) turned every plain timeout into a stray CancelledError.
        done, _ = await asyncio.wait(waited, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
        if cancel_wait_task is not None and cancel_wait_task in done:
            raise asyncio.CancelledError
        if comm_task not in done:
            raise asyncio.TimeoutError
        raw_stdout, raw_stderr, output_limit_hit = comm_task.result()
    except asyncio.TimeoutError:
        await _abandon_process_group(proc, comm_task)
        return {
            "ok": False,
            "domain": "library_sandbox",
            "error": "timeout",
            "detail": f"library_exec timed out after {timeout:.1f}s.",
        }
    except BaseException:
        await _abandon_process_group(proc, comm_task)
        raise
    finally:
        if cancel_wait_task is not None and not cancel_wait_task.done():
            cancel_wait_task.cancel()

    decoded_stdout = raw_stdout.decode("utf-8", errors="replace")
    decoded_stderr = raw_stderr.decode("utf-8", errors="replace")
    if output_limit_hit:
        return {
            "ok": False,
            "domain": "library_sandbox",
            "sandbox_backend": sandbox_backend,
            "exit_code": int(proc.returncode or 0),
            "cwd": str(library_root),
            "error": "output_limit_exceeded",
            "detail": (
                "library_exec wrote more than "
                f"{_MAX_RAW_CAPTURE_BYTES * _EXEC_OVERFLOW_FACTOR} bytes to one stream and was "
                "stopped. Print only what you need, or write the full output to a file."
            ),
            "stdout": truncate_tool_payload(decoded_stdout, limit=_MAX_EXEC_OUTPUT_BYTES),
            "stderr": truncate_tool_payload(decoded_stderr, limit=_MAX_EXEC_OUTPUT_BYTES),
            "truncated": True,
            "auto_indexed_paths": [],
        }
    stdout_text = truncate_tool_payload(decoded_stdout, limit=_MAX_EXEC_OUTPUT_BYTES)
    stderr_text = truncate_tool_payload(decoded_stderr, limit=_MAX_EXEC_OUTPUT_BYTES)
    # The collector already capped the raw streams, so "at the cap" means cut.
    was_truncated = (
        len(raw_stdout) >= _MAX_RAW_CAPTURE_BYTES
        or len(raw_stderr) >= _MAX_RAW_CAPTURE_BYTES
        or len(decoded_stdout) > _MAX_EXEC_OUTPUT_BYTES
        or len(decoded_stderr) > _MAX_EXEC_OUTPUT_BYTES
    )
    if proc.returncode == 0:
        invalidate_sandbox_operations(context.runtime, context.workspace_id)
    auto_indexed_paths: list[str] = []
    if proc.returncode == 0 and args.get("auto_index") is not False:
        for dirpath, dirnames, filenames in os.walk(library_root):
            if len(auto_indexed_paths) >= 12:
                break
            dirnames[:] = [
                d
                for d in dirnames
                if not d.startswith(".")
                and d.casefold() not in {"identity", "trash", ".trash", ".trainer-trash"}
            ]
            for filename in filenames:
                if len(auto_indexed_paths) >= 12:
                    break
                file_path = Path(dirpath) / filename
                if file_path.suffix.lower() not in _INDEXABLE_LIBRARY_EXTENSIONS:
                    continue
                try:
                    if file_path.stat().st_mtime >= started_at - 0.5:
                        rel = file_path.resolve().relative_to(library_root).as_posix()
                        info = await _auto_index_library_path(context, rel)
                        if info.get("auto_indexed"):
                            auto_indexed_paths.append(rel)
                except (OSError, ValueError):
                    continue

    return {
        "ok": proc.returncode == 0,
        "domain": "library_sandbox",
        "sandbox_backend": sandbox_backend,
        "exit_code": int(proc.returncode or 0),
        "cwd": str(library_root),
        "stdout": stdout_text,
        "stderr": stderr_text,
        "truncated": was_truncated,
        "auto_indexed_paths": auto_indexed_paths,
    }


# ---------------------------------------------------------------------------
# 6. web_fetch (web search, page fetch, papers, learning materials, evidence)
# ---------------------------------------------------------------------------


async def _handle_web_fetch(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or ("fetch" if args.get("url") else "search")).strip().lower()
    extra = context.extra if isinstance(context.extra, dict) else {}
    if extra.get("formal_plan_mutation") is True and extra.get("_formal_research_synthesizing") is True:
        return {
            "ok": False,
            "error": "research_already_concluded",
            "detail": (
                "Formal plan research has concluded; stop searching and call "
                "learning_action(action='save_formal_plan', ...) to commit the plan."
            ),
        }

    if action == "search":
        result = await _handle_web_search(context, args)
    elif action == "fetch":
        result = await _handle_fetch_web_page(context, args)
    elif action == "papers":
        result = await _handle_search_academic_papers(context, args)
    elif action == "learning_materials":
        result = await _handle_search_learning_materials(context, args)
    elif action == "assess_evidence":
        result = await _handle_assess_research_evidence(context, args)
    elif action == "import_url":
        if not _library_mutation_allowed_in_agent_turn(context, "import_url"):
            return {
                "ok": False,
                "domain": "web_research",
                "action": "import_url",
                "error": "closed_book_library_mutation_blocked",
                "detail": (
                    "Importing a URL into <LibraryRoot> is disabled during an active closed-book recall turn."
                ),
            }
        if not _network_fetch_enabled(context):
            return {
                "ok": False,
                "domain": "web_research",
                "action": "import_url",
                "error": "network_disabled",
                "detail": (
                    "Live URL import is disabled by Trainer settings (`trainer.research.networkEnabled`)."
                ),
            }
        mapped = dict(args)
        if not mapped.get("name") and mapped.get("title"):
            mapped["name"] = mapped["title"]
        result = await _handle_import_resource_url(context, mapped)
    else:
        return {
            "ok": False,
            "error": "invalid_action",
            "detail": (
                f"Unsupported web_fetch action {action!r}. "
                "Use one of: search, fetch, papers, learning_materials, assess_evidence, import_url."
            ),
        }
    if isinstance(result, dict):
        result = dict(result)
        result.setdefault("domain", "web_research")
        result["action"] = action
    return result


# ---------------------------------------------------------------------------
# 7. learning_inspect (plan, truth, memory, skills)
# ---------------------------------------------------------------------------


async def _handle_learning_inspect(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "plan").strip().lower()
    if action == "plan":
        result = await _handle_inspect_plan(context, args)
    elif action == "truth":
        result = await _handle_inspect_learning_truth(context, args)
    elif action == "memory":
        mapped = dict(args)
        if not mapped.get("focus") and mapped.get("query"):
            mapped["focus"] = mapped["query"]
        if not mapped.get("query") and mapped.get("focus"):
            mapped["query"] = mapped["focus"]
        result = await _handle_recall_memory(context, mapped)
    elif action == "personal_memory":
        result = await _handle_inspect_personal_memory(context, args)
    elif action == "skills":
        result = await _handle_list_skills(context, args)
    else:
        return {
            "ok": False,
            "error": "invalid_action",
            "detail": (
                f"Unsupported learning_inspect action {action!r}. "
                "Use one of: plan, truth, memory, personal_memory, skills."
            ),
        }
    if inspect.isawaitable(result):
        result = await result
    if isinstance(result, dict):
        result = dict(result)
        result.setdefault("domain", "learning_state")
        result["action"] = action
    return result


# ---------------------------------------------------------------------------
# 8. learning_action (host-gated mutations: formal plan, note, task, skill, image)
# ---------------------------------------------------------------------------


async def _handle_learning_action(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    action = str(args.get("action") or "").strip().lower()
    if action == "save_formal_plan":
        if not _formal_plan_mutation_allowed(context):
            return {
                "ok": False,
                "error": "formal_plan_mutation_required",
                "detail": "save_formal_plan is only available during an explicit formal plan turn.",
            }
        result = await _handle_save_formal_plan(context, args)
    elif action == "record_note":
        if not _explicit_learning_note_request_allowed(context):
            return {
                "ok": False,
                "error": "explicit_learning_note_request_required",
                "detail": "record_note is only available when the learner explicitly asked to save a note.",
            }
        mapped = dict(args)
        if not mapped.get("note"):
            mapped["note"] = str(mapped.get("content") or mapped.get("observation") or "").strip()
        result = await _handle_record_learning_note(context, mapped)
    elif action == "specify_task":
        if not _task_mint_tool_allowed(context):
            return {
                "ok": False,
                "error": "live_formal_plan_required",
                "detail": "specify_task requires a live-bound formal plan.",
            }
        mapped = dict(args)
        if not mapped.get("natural_language_goal"):
            mapped["natural_language_goal"] = str(
                mapped.get("goal") or mapped.get("prompt") or mapped.get("message") or ""
            ).strip()
        result = await _handle_specify_task(context, mapped)
    elif action == "next_task":
        if not _task_mint_tool_allowed(context):
            return {
                "ok": False,
                "error": "live_formal_plan_required",
                "detail": "next_task requires a live-bound formal plan.",
            }
        mapped = dict(args)
        if not mapped.get("focus_area") and (mapped.get("focus") or mapped.get("goal")):
            mapped["focus_area"] = mapped.get("focus") or mapped.get("goal")
        result = await _handle_next_task(context, mapped)
    elif action == "invoke_skill":
        mapped = dict(args)
        if not mapped.get("skill_id") and mapped.get("skill_name"):
            mapped["skill_id"] = mapped["skill_name"]
        if not mapped.get("task_note") and mapped.get("prompt"):
            mapped["task_note"] = mapped["prompt"]
        result = await _handle_invoke_skill(context, mapped)
    elif action == "remember_personal_memory":
        result = await _handle_remember_personal_memory(context, args)
    elif action == "generate_image":
        result = await _handle_generate_image(context, args)
    else:
        return {
            "ok": False,
            "error": "invalid_action",
            "detail": (
                f"Unsupported learning_action action {action!r}. "
                "Use one of: save_formal_plan, record_note, specify_task, next_task, invoke_skill, remember_personal_memory, generate_image."
            ),
        }
    if inspect.isawaitable(result):
        result = await result
    if isinstance(result, dict):
        result = dict(result)
        result.setdefault("domain", "learning_state")
        result["action"] = action
    return result


# ---------------------------------------------------------------------------
# Tool definitions & dynamic per-turn mounting
# ---------------------------------------------------------------------------


def build_orthogonal_primitive_tools() -> list[ToolDefinition]:
    """Return the 8 dual-domain orthogonal ToolDefinition primitives (slimmed Pi-style schemas)."""
    return [
        ToolDefinition(
            name="project_read",
            description=(
                "Read-only inspection of <ProjectRoot> (never edits code): "
                "'inspect_current', 'list', 'read', 'modules', 'symbol', or 'impact'."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Action.",
                        ["inspect_current", "list", "read", "modules", "symbol", "impact"],
                    ),
                    "path": _string("Relative path in <ProjectRoot> (read/list)."),
                    "directory": _string("Directory in <ProjectRoot> (list)."),
                    "pattern": _string("Glob filter (list)."),
                    "name": _string("Symbol name (symbol)."),
                    "symbol": _string("Alias of name (symbol)."),
                    "file": _string("Path filter (symbol)."),
                    "query": _string("Substring filter (list)."),
                    "start_line": {"type": "integer", "description": "1-based start line."},
                    "end_line": {"type": "integer", "description": "1-based end line."},
                    "max_chars": {"type": "integer", "description": "Char cap."},
                    "limit": {"type": "integer", "description": "Item cap."},
                    "since": _string("Git ref (impact)."),
                    "depth": {"type": "integer", "description": "Caller depth 1-3 (impact)."},
                    "resource_id": _string("Imported-project resource id."),
                },
                "required": ["action"],
            },
            handler=_handle_project_read,
        ),
        ToolDefinition(
            name="project_verify",
            description=(
                "Read-only verification in <ProjectRoot>: 'diagnostics', 'verify_practice', "
                "'rubric_review', or 'compare_anchor'."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Action.",
                        ["diagnostics", "verify_practice", "rubric_review", "compare_anchor"],
                    ),
                    "path": _string("Relative file path."),
                    "acceptance_criteria": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Checks for verify_practice.",
                    },
                    "expected_symbols": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Expected symbols (verify_practice).",
                    },
                    "submission": _string("Learner submission (compare_anchor/rubric_review)."),
                    "anchor_text": _string("Inline anchor text (compare_anchor)."),
                    "resource_id": _string("Library resource id (compare_anchor)."),
                    "anchor_id": _string("Anchor id (compare_anchor)."),
                },
                "required": ["action"],
            },
            handler=_handle_project_verify,
        ),
        ToolDefinition(
            name="library_read",
            description=(
                "Search or read <LibraryRoot>: FTS5 'search', anchored 'excerpt', "
                "'list_resources', 'list_folders', 'list_files', 'read_file', or 'grep'."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Action.",
                        [
                            "search",
                            "excerpt",
                            "list_resources",
                            "list_folders",
                            "list_files",
                            "read_file",
                            "grep",
                        ],
                    ),
                    "query": _string("Search query or grep pattern."),
                    "pattern": _string("Alias for grep pattern."),
                    "path": _string("Relative path in <LibraryRoot>."),
                    "resource_id": _string("Resource id (excerpt)."),
                    "resource_ids": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Filter resource IDs (search).",
                    },
                    "anchor_id": _string("Paragraph ¶ anchor id (excerpt)."),
                    "version_id": _string("Pinned version id (excerpt)."),
                    "content_hash": _string("Pinned content hash (excerpt)."),
                    "mode": _enum("Search mode.", ["broad", "narrow", "verify"]),
                    "start_line": {"type": "integer", "description": "1-based start line."},
                    "end_line": {"type": "integer", "description": "1-based end line."},
                    "limit": {"type": "integer", "description": "Max items."},
                    "max_chars": {"type": "integer", "description": "Max chars."},
                    "chars": {"type": "integer", "description": "Alias of max_chars."},
                    "include_trash": {"type": "boolean", "description": "Include .trash/."},
                },
                "required": ["action"],
            },
            handler=_handle_library_read,
        ),
        ToolDefinition(
            name="library_write",
            description=(
                "Manage files/resources inside <LibraryRoot> (auto-FTS5 indexed; soft_delete uses .trash/): "
                "write, edit, mkdir, rename, move, soft_delete, restore, import_url, import_workspace, "
                "organize, curate, save_lecture_note, refresh_index."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Action.",
                        [
                            "write",
                            "edit",
                            "mkdir",
                            "rename",
                            "move",
                            "soft_delete",
                            "restore",
                            "import_url",
                            "import_workspace",
                            "organize",
                            "curate",
                            "save_lecture_note",
                            "refresh_index",
                        ],
                    ),
                    "path": _string("Relative path in <LibraryRoot> (or workspace path for import_workspace)."),
                    "paths": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Batch workspace paths (import_workspace).",
                    },
                    "directory": _string("Workspace directory (import_workspace)."),
                    "new_path": _string("Target path in <LibraryRoot> (rename/move)."),
                    "restore_path": _string("Target path (restore)."),
                    "content": _string("Text content (write/save_lecture_note)."),
                    "markdown_content": _string("Alias of content (save_lecture_note)."),
                    "folder": _string("Target folder."),
                    "old_text": _string("Exact text to replace (edit)."),
                    "new_text": _string("Replacement text (edit)."),
                    "replace_all": {"type": "boolean", "description": "Replace all matches (edit)."},
                    "url": _string("Source URL (import_url)."),
                    "resource_id": _string("Resource id."),
                    "title": _string("Title."),
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "curate_action": _enum(
                        "Sub-action for curate.",
                        [
                            "create_folder",
                            "rename_folder",
                            "move_to_folder",
                            "rename_resource",
                            "tag_resource",
                        ],
                    ),
                    "folder_path": _string("Folder path (curate)."),
                    "new_folder_path": _string("New folder path (curate)."),
                    "operations": {
                        "type": "array",
                        "items": {"type": "object"},
                        "description": "Batch ops (organize).",
                    },
                    "undo_id": _string("Undo history id (organize)."),
                },
                "required": ["action"],
            },
            handler=_handle_library_write,
        ),
        ToolDefinition(
            name="library_exec",
            description=(
                "Run a bounded command strictly inside cwd=<LibraryRoot> (blocks rm/escapes; auto-indexes new files)."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "command": _string("Shell command in <LibraryRoot>."),
                    "timeout_seconds": {"type": "number", "description": "Timeout 1-30s (default 15)."},
                    "auto_index": {"type": "boolean", "description": "Auto-index modified files (default true)."},
                },
                "required": ["command"],
            },
            handler=_handle_library_exec,
        ),
        ToolDefinition(
            name="web_fetch",
            description=(
                "External research: 'search', 'fetch', 'papers', 'learning_materials', "
                "'assess_evidence', or 'import_url' (into <LibraryRoot>)."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Action.",
                        [
                            "search",
                            "fetch",
                            "papers",
                            "learning_materials",
                            "assess_evidence",
                            "import_url",
                        ],
                    ),
                    "query": _string("Search query."),
                    "url": _string("Target URL (fetch/import_url)."),
                    "limit": {"type": "integer", "description": "Max results."},
                    "max_chars": {"type": "integer", "description": "Char cap (fetch)."},
                    "include_github": {"type": "boolean", "description": "Include GitHub repos (papers)."},
                    "focus_area": _string("Focus label (learning_materials)."),
                    "required_facets": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "2-8 facets (learning_materials).",
                    },
                    "preferred_domains": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "Preferred domains.",
                    },
                    "verdict": _enum(
                        "Sufficiency verdict (assess_evidence).",
                        ["sufficient", "gaps_remain", "exhausted_with_gaps"],
                    ),
                    "evidence_standard": {
                        "type": "object",
                        "properties": {
                            "risk_level": _enum("Risk.", ["exploratory", "normal", "high_stakes"]),
                            "minimum_independent_sources": {"type": "integer"},
                            "requires_authoritative_source": {"type": "boolean"},
                            "claim_types": {"type": "array", "items": {"type": "string"}},
                            "freshness_requirement": _enum(
                                "Freshness.", ["historical", "stable", "current", "latest"]
                            ),
                            "applicability_scope": _string("Scope (>=16 chars)."),
                            "stopping_rule": _string("Stop rule (>=20 chars)."),
                            "unresolved_uncertainties": {"type": "array", "items": {"type": "string"}},
                            "quality_checks": {"type": "array", "items": {"type": "object"}},
                        },
                        "description": "Evidence standard (assess_evidence).",
                    },
                    "facet_assessments": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "facet": _string("Facet."),
                                "status": _enum("Status.", ["covered", "partial", "missing"]),
                                "source_ids": {"type": "array", "items": {"type": "string"}},
                                "evidence_quotes": {"type": "array", "items": {"type": "object"}},
                                "rationale": _string("Rationale (>=16 chars)."),
                            },
                        },
                        "description": "Per-facet judgments (assess_evidence).",
                    },
                    "title": _string("Title (import_url)."),
                    "name": _string("Alias of title."),
                    "folder": _string("Folder (import_url)."),
                    "tags": {"type": "array", "items": {"type": "string"}},
                },
                "required": ["action"],
            },
            handler=_handle_web_fetch,
        ),
        ToolDefinition(
            name="learning_inspect",
            description="Inspect learning state: 'plan', 'truth', 'memory', 'personal_memory', or 'skills'.",
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum("Target.", ["plan", "truth", "memory", "personal_memory", "skills"]),
                    "query": _string("Lookup query."),
                    "focus": _string("Focus topic (memory)."),
                    "section": _enum(
                        "Section (truth).",
                        ["all", "profile", "plan", "goal", "evidence", "progress", "mastery", "review", "practice"],
                    ),
                    "scope": _string("Memory scope filter (e.g. 'global', 'workspace')."),
                    "limit": {"type": "integer"},
                    "evidence_limit": {"type": "integer"},
                    "kind": _string("Skill kind or personal memory kind filter."),
                },
                "required": ["action"],
            },
            handler=_handle_learning_inspect,
        ),
        ToolDefinition(
            name="learning_action",
            description=(
                "Governed learning actions: 'save_formal_plan', 'record_note', "
                "'specify_task', 'next_task', 'invoke_skill', 'remember_personal_memory', or 'generate_image'."
            ),
            parameters={
                "type": "object",
                "properties": {
                    "action": _enum(
                        "Action.",
                        [
                            "save_formal_plan",
                            "record_note",
                            "specify_task",
                            "next_task",
                            "invoke_skill",
                            "remember_personal_memory",
                            "generate_image",
                        ],
                    ),
                    "title": _string("Plan/image title."),
                    "summary": _string("Plan summary."),
                    "stages": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": _string("Stage id."),
                                "title": _string("Stage title."),
                                "goal": _string("Stage goal."),
                                "outcomes": {"type": "array", "items": {"type": "string"}},
                                "resources": {"type": "array", "items": {"type": "string"}},
                                "status": _enum("Status.", ["pending", "active", "completed"]),
                            },
                            "required": ["title", "goal"],
                        },
                        "description": "Plan stages.",
                    },
                    "cadence": _string("Review cadence."),
                    "current_step": _string("First concrete step."),
                    "why_now": _string("Why now."),
                    "verify_method": {"type": "array", "items": {"type": "string"}},
                    "blocked_reason": _string("Blocker."),
                    "next_after_current": _string("Next step."),
                    "note": _string("Note text (record_note / remember_personal_memory)."),
                    "content": _string("Alias of note."),
                    "kind": _string(
                        "Note or personal memory kind (preference, cognitive_habit, shared_episode, coach_correction, teaching_insight)."
                    ),
                    "scope": _string("Memory scope (e.g. 'global' or 'project:<id>')."),
                    "evidence_summary": _string("Evidence summary for remember_personal_memory."),
                    "natural_language_goal": _string("Task objective (specify_task)."),
                    "goal": _string("Alias of natural_language_goal."),
                    "focus_area": _string("Focus area (next_task)."),
                    "skill_id": _string("Skill id/name (invoke_skill)."),
                    "skill_name": _string("Alias of skill_id."),
                    "task_note": _string("Task context (invoke_skill)."),
                    "prompt": _string("Image description (generate_image) or task prompt."),
                    "style": _string("Image style (default 'diagram')."),
                    "aspect_ratio": _string("Aspect ratio (default '16:9')."),
                    "save_to_library": {"type": "boolean"},
                },
                "required": ["action"],
            },
            handler=_handle_learning_action,
        ),
    ]


def register_orthogonal_primitives(registry: ToolRegistry) -> None:
    """Register all 8 dual-domain orthogonal primitives on a ToolRegistry."""
    for tool in build_orthogonal_primitive_tools():
        if registry.get(tool.name) is None:
            registry.register(tool)


def select_orthogonal_tools_for_turn(
    extra: dict[str, Any],
    learner_message: str | None = None,
) -> list[str]:
    """Mount the clean 8 orthogonal primitives on open turns; restrict closed-book recall turns."""
    _ = learner_message
    if is_closed_book_turn(extra):
        return ["project_read", "library_read", "learning_inspect"]
    return list(ORTHOGONAL_PRIMITIVE_NAMES)


__all__ = [
    "ORTHOGONAL_PRIMITIVE_NAMES",
    "ORTHOGONAL_PRIMITIVE_SET",
    "build_orthogonal_primitive_tools",
    "register_orthogonal_primitives",
    "select_orthogonal_tools_for_turn",
]
