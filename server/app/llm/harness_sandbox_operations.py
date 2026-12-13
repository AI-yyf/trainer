"""Sandbox operation log for :mod:`app.llm.harness`.

``harness`` owns the tool-result envelope; this module owns the idempotent sandbox
operation cache: which tools are idempotent, the operation key, the bounded lookup/store
pair, and path-scoped invalidation. ``harness`` re-exports the public helpers so existing
callers keep importing them from ``app.llm.harness``.
"""

from __future__ import annotations

import hashlib
import json
import logging
from typing import Any

logger = logging.getLogger("trainer.llm.harness")

IDEMPOTENT_SANDBOX_TOOLS: frozenset[str] = frozenset(
    {
        "library_write",
        "save_lecture_note",
        "write_sandbox_file",
    }
)


SANDBOX_OPERATION_LOG_LIMIT = 128


def _normalize_sandbox_op_relpath(raw_path: Any) -> str:
    from .tool_handlers.argument_parsing import normalize_relative_posix_path

    return normalize_relative_posix_path(raw_path).rstrip("/")


def sandbox_operation_key(
    workspace_id: str,
    name: str,
    arguments: dict[str, Any] | None,
) -> str | None:
    if name not in IDEMPOTENT_SANDBOX_TOOLS:
        return None
    payload = arguments if isinstance(arguments, dict) else {}
    if name == "library_write":
        action = str(payload.get("action") or "write").strip().lower()
        # Only exact file-content writes are candidates for idempotent replay;
        # refresh_index exists specifically to re-read mutated disk files.
        if action != "write":
            return None
    try:
        encoded = json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)
    except (TypeError, ValueError):
        encoded = str(payload)
    digest = hashlib.sha256(encoded.encode("utf-8", errors="replace")).hexdigest()
    return f"{workspace_id}:{name}:{digest}"


def invalidate_sandbox_operations(
    runtime: Any,
    workspace_id: str,
    *,
    paths: list[str] | tuple[str, ...] | None = None,
) -> int:
    """Evict cached sandbox write entries for a workspace (all paths or specific paths)."""
    if runtime is None or not workspace_id:
        return 0
    log = getattr(runtime, "sandbox_operation_log", None)
    if not isinstance(log, dict) or not log:
        return 0
    prefix = f"{workspace_id}:"
    normalized_targets = {
        _normalize_sandbox_op_relpath(item).casefold()
        for item in (paths or ())
        if _normalize_sandbox_op_relpath(item)
    }
    to_remove: list[str] = []
    for existing_key, entry in list(log.items()):
        if not str(existing_key).startswith(prefix):
            continue
        if not normalized_targets:
            to_remove.append(existing_key)
            continue
        entry_path = (
            _normalize_sandbox_op_relpath(entry.get("path")).casefold()
            if isinstance(entry, dict)
            else ""
        )
        if not entry_path or entry_path in normalized_targets:
            to_remove.append(existing_key)
    for existing_key in to_remove:
        log.pop(existing_key, None)
    return len(to_remove)


def lookup_sandbox_operation(
    runtime: Any,
    key: str | None,
    *,
    workspace_id: str | None = None,
    expected_path: str | None = None,
    expected_content: str | None = None,
    limit: int = SANDBOX_OPERATION_LOG_LIMIT,
) -> dict[str, Any] | None:
    if not key or runtime is None:
        return None
    log = getattr(runtime, "sandbox_operation_log", None)
    if not isinstance(log, dict):
        return None
    cached = log.get(key)
    if not isinstance(cached, dict):
        return None
    # Verify live disk state whenever sandbox_service is attached so prior edits,
    # renames, soft_deletes, or external changes never trigger a stale replay.
    sandbox_service = getattr(runtime, "sandbox_service", None)
    effective_ws = str(workspace_id or key.split(":", 1)[0] or "").strip()
    rel_path = _normalize_sandbox_op_relpath(expected_path or cached.get("path"))
    if sandbox_service is not None and effective_ws and rel_path:
        try:
            from pathlib import Path

            root = Path(sandbox_service.ensure_operation_root(effective_ws)).resolve()
            target = (root / rel_path).resolve()
            target.relative_to(root)
            if not target.is_file():
                log.pop(key, None)
                return None
            if expected_content is not None:
                disk_text = target.read_text(encoding="utf-8", errors="replace")
                if disk_text != str(expected_content):
                    log.pop(key, None)
                    return None
        except Exception as exc:
            logger.debug("Suppressed exception in harness: %s", exc)
            log.pop(key, None)
            return None
    # Touch on hit for true LRU ordering and enforce bound.
    log.pop(key, None)
    log[key] = cached
    while len(log) > max(1, limit):
        log.pop(next(iter(log)), None)
    return dict(cached)


def store_sandbox_operation(
    runtime: Any,
    key: str | None,
    result: dict[str, Any],
    *,
    limit: int = SANDBOX_OPERATION_LOG_LIMIT,
) -> None:
    if not key or runtime is None or not isinstance(result, dict):
        return
    if result.get("ok") is not True:
        return
    # Never cache dry proposals. A later confirmed commit uses the same
    # operations payload and must actually run.
    if result.get("requires_confirmation") is True or result.get("committed") is False:
        return
    log = getattr(runtime, "sandbox_operation_log", None)
    if not isinstance(log, dict):
        return
    workspace_id = key.split(":", 1)[0]
    rel_path = _normalize_sandbox_op_relpath(result.get("path"))
    if workspace_id and rel_path:
        invalidate_sandbox_operations(runtime, workspace_id, paths=[rel_path])
    stored = dict(result)
    stored["idempotent_key"] = key
    log.pop(key, None)
    log[key] = stored
    while len(log) > max(1, limit):
        log.pop(next(iter(log)), None)
    ledger = getattr(runtime, "event_ledger", None)
    record = getattr(ledger, "record_event", None) if ledger is not None else None
    if not callable(record):
        return
    try:
        record(
            "sandbox_command_executed",
            actor="coach_agent",
            scope=str(result.get("path") or key),
            payload_ref={"key": key, "path": result.get("path"), "replayable": True},
            reversibility="append_only",
        )
    except Exception:
        logger.exception("sandbox_operation_ledger_failed")
