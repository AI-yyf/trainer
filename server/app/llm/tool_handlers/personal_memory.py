"""Personal-memory tool handlers.

Split out of ``workspace_memory_and_plan`` so that module keeps clear of the 2600-line
backend ceiling: the personal-memory lane (strict project-scope isolation, FTS5-backed
inspection, explicit learner writes) is one self-contained responsibility with its own
helpers, and nothing else in the tool layer reaches into it.
"""

from __future__ import annotations

import inspect
import logging
import re
from typing import Any

from .registry_core import ToolContext

logger = logging.getLogger("trainer.llm.tools")


_PERSONAL_MEMORY_KIND_ALIASES = {
    "correction": "coach_correction",
}
_VALID_PERSONAL_MEMORY_KINDS = frozenset(
    {
        "preference",
        "cognitive_habit",
        "shared_episode",
        "coach_correction",
        "teaching_insight",
    }
)


def _normalize_personal_memory_kind(raw: object | None, *, default: str = "preference") -> str:
    cleaned = str(raw or "").strip().lower()
    if not cleaned:
        return default
    mapped = _PERSONAL_MEMORY_KIND_ALIASES.get(cleaned, cleaned)
    return mapped if mapped in _VALID_PERSONAL_MEMORY_KINDS else default


def _serialize_personal_memory_item(item: Any) -> dict[str, Any] | None:
    if item is None:
        return None
    # Unwrap PersonalMemorySearchHit(item=..., score=..., matched_via=...) cleanly.
    score: float | None = None
    matched_via: str | None = None
    if isinstance(item, dict) and "item" in item and "content" not in item:
        raw_score = item.get("score")
        if raw_score is not None:
            try:
                score = float(raw_score)
            except (TypeError, ValueError):
                score = None
        matched_via = str(item.get("matched_via") or item.get("matchedVia") or "").strip() or None
        item = item.get("item")
    elif not isinstance(item, dict) and hasattr(item, "item") and not hasattr(item, "content"):
        raw_score = getattr(item, "score", None)
        if raw_score is not None:
            try:
                score = float(raw_score)
            except (TypeError, ValueError):
                score = None
        matched_via = str(getattr(item, "matched_via", "") or "").strip() or None
        item = getattr(item, "item", None)
    if item is None:
        return None
    if isinstance(item, dict):
        content = str(item.get("content") or item.get("summary") or "").strip()
        title = str(item.get("title") or "").strip()
        if not (content or title):
            return None
        payload: dict[str, Any] = {
            "id": str(item.get("id") or ""),
            "kind": str(item.get("kind") or "preference"),
            "scope": str(item.get("scope") or "global"),
            "title": title,
            "content": content,
            "evidence_summary": str(
                item.get("evidence_summary") or item.get("evidenceSummary") or ""
            ),
            "provenance": str(item.get("provenance") or "explicit_user"),
            "confidence": float(item.get("confidence", 1.0) or 1.0),
            "status": str(item.get("status") or "active"),
        }
        if score is not None:
            payload["score"] = score
        if matched_via:
            payload["matched_via"] = matched_via
        return payload
    if hasattr(item, "model_dump"):
        serialized = _serialize_personal_memory_item(item.model_dump(mode="json"))
        if serialized is not None:
            if score is not None and "score" not in serialized:
                serialized["score"] = score
            if matched_via and "matched_via" not in serialized:
                serialized["matched_via"] = matched_via
        return serialized
    content = str(getattr(item, "content", "") or getattr(item, "summary", "") or "").strip()
    title = str(getattr(item, "title", "") or "").strip()
    if not (content or title):
        return None
    payload = {
        "id": str(getattr(item, "id", "") or ""),
        "kind": str(getattr(item, "kind", "preference") or "preference"),
        "scope": str(getattr(item, "scope", "global") or "global"),
        "title": title,
        "content": content,
        "evidence_summary": str(getattr(item, "evidence_summary", "") or ""),
        "provenance": str(getattr(item, "provenance", "explicit_user") or "explicit_user"),
        "confidence": float(getattr(item, "confidence", 1.0) or 1.0),
        "status": str(getattr(item, "status", "active") or "active"),
    }
    if score is not None:
        payload["score"] = score
    if matched_via:
        payload["matched_via"] = matched_via
    return payload


def _resolve_personal_memory_scope_policy(
    context: ToolContext,
) -> tuple[str, set[str]]:
    """Resolve ``(memory_scope, allowed_project_scopes)`` matching ``coach_context.py``."""
    runtime = context.runtime
    ws_clean = str(context.workspace_id or "").strip()
    allowed_project_scopes: set[str] = set()
    if ws_clean:
        allowed_project_scopes.add(f"project:{ws_clean}")
        repo = getattr(runtime, "repository", None) if runtime is not None else None
        resolve_ctx = getattr(repo, "resolve_context_id", None) if repo is not None else None
        if callable(resolve_ctx):
            try:
                resolved_ctx = resolve_ctx(ws_clean)
            except Exception:
                resolved_ctx = None
            if isinstance(resolved_ctx, str) and resolved_ctx.strip():
                allowed_project_scopes.add(f"project:{resolved_ctx.strip()}")

    raw_memory_scope = ""
    extra = context.extra if isinstance(context.extra, dict) else {}
    coach_defaults = extra.get("coach_defaults")
    if isinstance(coach_defaults, dict):
        raw_memory_scope = str(
            coach_defaults.get("memory_scope") or coach_defaults.get("memoryScope") or ""
        ).strip()
    if not raw_memory_scope:
        raw_memory_scope = str(
            extra.get("memory_scope") or extra.get("memoryScope") or ""
        ).strip()
    if not raw_memory_scope and runtime is not None:
        memory_svc = getattr(runtime, "memory_service", None)
        resolve_fn = getattr(memory_svc, "resolve_memory_scope", None) if memory_svc is not None else None
        if callable(resolve_fn):
            try:
                resolved = resolve_fn(ws_clean)
                if isinstance(resolved, str) and resolved.strip():
                    raw_memory_scope = resolved.strip()
            except Exception:
                raw_memory_scope = ""
    return (raw_memory_scope.lower() or "personal"), allowed_project_scopes


async def _handle_inspect_personal_memory(
    context: ToolContext,
    args: dict[str, Any],
) -> dict[str, Any]:
    """Query FTS5-backed personal memory items through the unified Memory Service with strict project isolation."""
    runtime = context.runtime
    query = str(args.get("query") or args.get("focus") or "").strip()
    raw_kind = str(args.get("kind") or "").strip()
    kind = _normalize_personal_memory_kind(raw_kind) if raw_kind else None
    requested_scope = str(args.get("scope") or "").strip() or None
    try:
        limit = max(1, min(int(args.get("limit") or 8), 25))
    except (TypeError, ValueError):
        limit = 8

    memory_scope, allowed_project_scopes = _resolve_personal_memory_scope_policy(context)
    if requested_scope and requested_scope.lower() in {"workspace", "current_workspace", "project"}:
        if allowed_project_scopes:
            requested_scope = sorted(allowed_project_scopes)[0]
        elif context.workspace_id:
            requested_scope = f"project:{context.workspace_id}"
    sorted_allowed_projects = sorted(allowed_project_scopes)

    # Enforce strict project-scope isolation: model-supplied `scope` can NEVER read another project's memory.
    if memory_scope == "project":
        if requested_scope is not None and requested_scope not in allowed_project_scopes:
            return {
                "ok": False,
                "error": "scope_not_allowed",
                "detail": (
                    f"Scope {requested_scope!r} is outside the active project memory isolation boundary."
                ),
                "query": query,
                "count": 0,
                "items": [],
            }
        if not allowed_project_scopes:
            return {"ok": True, "query": query, "count": 0, "items": []}
    elif requested_scope is not None and requested_scope.startswith("project:"):
        if requested_scope not in allowed_project_scopes:
            return {
                "ok": False,
                "error": "scope_not_allowed",
                "detail": (
                    f"Cross-project memory scope {requested_scope!r} cannot be inspected from workspace "
                    f"{context.workspace_id!r}."
                ),
                "query": query,
                "count": 0,
                "items": [],
            }

    def _item_allowed(serialized: dict[str, Any]) -> bool:
        item_scope = str(serialized.get("scope") or "").strip()
        if requested_scope is not None and item_scope != requested_scope:
            return False
        if memory_scope == "project":
            return bool(allowed_project_scopes) and item_scope in allowed_project_scopes
        if item_scope.startswith("project:"):
            return item_scope in allowed_project_scopes
        return True

    effective_scope = requested_scope
    sql_scope_kwargs: dict[str, Any]
    if memory_scope == "project":
        if requested_scope is not None:
            sql_scope_kwargs = {"scope": requested_scope}
        elif len(sorted_allowed_projects) == 1:
            effective_scope = sorted_allowed_projects[0]
            sql_scope_kwargs = {"scope": effective_scope, "allowed_scopes": sorted_allowed_projects}
        else:
            sql_scope_kwargs = {"scope": None, "allowed_scopes": sorted_allowed_projects}
    elif requested_scope is not None:
        sql_scope_kwargs = {"scope": requested_scope}
    else:
        sql_scope_kwargs = {"scope": None, "allowed_project_scopes": sorted_allowed_projects}

    items: list[dict[str, Any]] = []
    if runtime is not None:
        memory_svc = getattr(runtime, "memory_service", None)
        personal_svc = getattr(runtime, "personal_memory_service", None) or getattr(
            memory_svc, "personal_memory_service", None
        )
        repo = getattr(runtime, "repository", None)
        # Prefer the unified Memory Service; only fall back when absent on minimal test stubs.
        candidate_services = (
            (memory_svc,)
            if memory_svc is not None
            else tuple(svc for svc in (personal_svc, repo) if svc is not None)
        )
        method_order = (
            (
                "search_personal_memories",
                "search",
                "search_personal_memory_items",
                "list_personal_memories",
                "list_items",
                "list_personal_memory_items",
            )
            if query
            else (
                "list_personal_memories",
                "list_items",
                "list_personal_memory_items",
                "search_personal_memories",
                "search",
            )
        )
        for svc in candidate_services:
            for method_name in method_order:
                fn = getattr(svc, method_name, None)
                if not callable(fn):
                    continue
                is_list = "list" in method_name
                attempts: tuple[tuple[tuple[Any, ...], dict[str, Any]], ...] = (
                    (
                        ((), {"kind": kind, "status": "active", "limit": limit, **sql_scope_kwargs}),
                        ((), {"kind": kind, "scope": effective_scope, "status": "active", "limit": limit}),
                        ((), {"kind": kind, "scope": effective_scope, "limit": limit}),
                    )
                    if is_list
                    else (
                        (
                            (query,),
                            {
                                "kind": kind,
                                "workspace_id": context.workspace_id,
                                "limit": limit,
                                **sql_scope_kwargs,
                            },
                        ),
                        (
                            (query,),
                            {
                                "kind": kind,
                                "scope": effective_scope,
                                "workspace_id": context.workspace_id,
                                "limit": limit,
                            },
                        ),
                        ((query,), {"limit": limit}),
                    )
                )
                raw: Any = None
                invoked = False
                for pos, kw in attempts:
                    try:
                        raw = fn(*pos, **kw)
                        invoked = True
                        break
                    except TypeError:
                        continue
                    except Exception:
                        raw = None
                        invoked = True
                        break
                if not invoked:
                    continue
                if inspect.isawaitable(raw):
                    try:
                        raw = await raw
                    except Exception as exc:
                        logger.debug("Async personal memory query failed: %s", exc)
                        continue
                if isinstance(raw, list):
                    for entry in raw:
                        serialized = _serialize_personal_memory_item(entry)
                        if serialized is None:
                            continue
                        if kind and serialized["kind"] != kind:
                            continue
                        if not _item_allowed(serialized):
                            continue
                        items.append(serialized)
                    break
            if items:
                break

    if not items and isinstance(context.extra, dict):
        for raw_key in ("personal_memory_items", "recalled_personal_memories"):
            extra_items = context.extra.get(raw_key)
            if isinstance(extra_items, list):
                for entry in extra_items:
                    if (s := _serialize_personal_memory_item(entry)) is None:
                        continue
                    if kind and s["kind"] != kind:
                        continue
                    if not _item_allowed(s):
                        continue
                    if query and query.casefold() not in f"{s['title']} {s['content']}".casefold():
                        continue
                    items.append(s)

    profile_payload: dict[str, Any] | None = None
    if runtime is not None:
        memory_svc = getattr(runtime, "memory_service", None)
        repo = getattr(runtime, "repository", None)
        raw_profile = None
        if memory_svc is not None and callable(getattr(memory_svc, "global_user_profile", None)):
            raw_profile = memory_svc.global_user_profile()
        elif repo is not None and callable(getattr(repo, "get_global_user_profile", None)):
            raw_profile = repo.get_global_user_profile()
        if raw_profile is not None:
            dump_fn = getattr(raw_profile, "model_dump", None)
            dumped = dump_fn(mode="json") if callable(dump_fn) else raw_profile
            if isinstance(dumped, dict) and dumped:
                profile_payload = dumped

    return {
        "ok": True,
        "query": query,
        "count": len(items[:limit]),
        "items": items[:limit],
        **({"profile": profile_payload} if profile_payload is not None else {}),
    }


#: A memory counts as the learner's own statement only when the tool can prove it:
#: the quote must appear verbatim in this turn's learner message. The coach-context
#: gate treats ``explicit_user`` (or confidence >= 0.7) as confirmed, so an
#: unverified write has to stay below both.
_MIN_LEARNER_QUOTE_CHARS = 4
_UNVERIFIED_MEMORY_CONFIDENCE = 0.5


def _normalize_learner_text(value: str) -> str:
    return re.sub(r"[\W_]+", "", value.casefold())


def _verified_learner_quote(context: ToolContext, raw_quote: str) -> str:
    """Return the quote only when it is the learner's own words from this turn."""
    quote = _normalize_learner_text(raw_quote)
    if sum(2 if "\u3400" <= ch <= "\u9fff" else 1 for ch in quote) < _MIN_LEARNER_QUOTE_CHARS:
        return ""
    extra = context.extra if isinstance(context.extra, dict) else {}
    message = _normalize_learner_text(str(extra.get("learner_message") or ""))
    if not message or quote not in message:
        return ""
    return raw_quote.strip()


async def _handle_remember_personal_memory(
    context: ToolContext,
    args: dict[str, Any],
) -> dict[str, Any]:
    """Persist an explicit learner preference, correction, habit, or episode."""
    content = str(args.get("content") or args.get("note") or "").strip()
    if not content:
        return {"ok": False, "error": "missing_content", "detail": "remember_personal_memory requires non-empty content."}
    title = str(args.get("title") or "").strip() or content[:64]
    kind = _normalize_personal_memory_kind(args.get("kind"), default="preference")
    raw_scope_arg = str(args.get("scope") or "").strip()
    evidence_summary = str(args.get("evidence_summary") or args.get("evidence") or "").strip()
    verified_quote = _verified_learner_quote(context, str(args.get("learner_quote") or ""))
    provenance = "explicit_user" if verified_quote else "model_inferred"
    confidence = 1.0 if verified_quote else _UNVERIFIED_MEMORY_CONFIDENCE
    if verified_quote and not evidence_summary:
        evidence_summary = f"Learner said: {verified_quote}"

    memory_scope, allowed_project_scopes = _resolve_personal_memory_scope_policy(context)
    if raw_scope_arg.lower() in {"workspace", "current_workspace", "project"}:
        if allowed_project_scopes:
            raw_scope_arg = sorted(allowed_project_scopes)[0]
        elif context.workspace_id:
            raw_scope_arg = f"project:{context.workspace_id}"
    if memory_scope == "project":
        if not raw_scope_arg:
            if not allowed_project_scopes:
                return {
                    "ok": False,
                    "error": "scope_not_allowed",
                    "detail": "Cannot write personal memory without an active project scope in project isolation mode.",
                }
            scope = sorted(allowed_project_scopes)[0]
        else:
            scope = raw_scope_arg
            if scope not in allowed_project_scopes:
                return {
                    "ok": False,
                    "error": "scope_not_allowed",
                    "detail": (
                        f"Cannot write personal memory into scope {scope!r} outside the active project "
                        f"memory isolation boundary for workspace {context.workspace_id!r}."
                    ),
                }
    else:
        scope = raw_scope_arg or "global"
        if scope.startswith("project:") and scope not in allowed_project_scopes:
            return {
                "ok": False,
                "error": "scope_not_allowed",
                "detail": (
                    f"Cannot write personal memory into foreign project scope {scope!r} from workspace "
                    f"{context.workspace_id!r}."
                ),
            }

    runtime = context.runtime
    if runtime is None:
        return {"ok": False, "error": "service_unavailable", "detail": "Runtime is unavailable."}

    memory_svc = getattr(runtime, "memory_service", None)
    personal_svc = getattr(runtime, "personal_memory_service", None) or getattr(
        memory_svc, "personal_memory_service", None
    )
    base_kwargs = {
        "kind": kind, "scope": scope, "title": title, "content": content,
        "evidence_summary": evidence_summary, "provenance": provenance, "confidence": confidence,
    }
    for svc in (memory_svc, personal_svc, getattr(runtime, "repository", None)):
        if svc is None:
            continue
        for method_name in ("remember_personal_memory", "save_personal_memory_item", "remember"):
            fn = getattr(svc, method_name, None)
            if not callable(fn):
                continue
            for extra_kw in (
                {"source_workspace_id": context.workspace_id, "source_session_id": context.session_id or ""},
                {"workspace_id": context.workspace_id},
            ):
                try:
                    saved = fn(**base_kwargs, **extra_kw)
                    if inspect.isawaitable(saved):
                        saved = await saved
                    return {
                        "ok": True,
                        "saved": True,
                        "provenance": provenance,
                        "confidence": confidence,
                        "learner_quote_verified": bool(verified_quote),
                        "item": _serialize_personal_memory_item(saved) or {**base_kwargs, "status": "active"},
                    }
                except TypeError:
                    continue
                except Exception as exc:
                    return {"ok": False, "error": exc.__class__.__name__, "detail": str(exc)}

    return {"ok": False, "error": "service_unavailable", "detail": "Personal memory storage service is not yet configured on runtime."}
