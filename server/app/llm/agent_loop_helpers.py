"""Pure message, signature, and coach_finalize helper utilities for CoachAgentLoop."""

from __future__ import annotations

import inspect
import re
from typing import TYPE_CHECKING, Any

from .agent_loop_copy import (
    _BLOCKER_PREFIX_BY_LOCALE,
    _normalize_loop_locale,
)
from .agent_loop_recovery import _compact_text
from .agent_loop_replies import joined_reply
from .harness import (
    MAX_KEPT_TOOL_RESULT_CHARS as HARNESS_KEPT_TOOL_CHARS,
)
from .harness import (
    RECENT_TOOL_KEEP as HARNESS_RECENT_TOOL_KEEP,
)
from .harness import (
    format_tool_result_for_llm,
    prune_older_tool_results,
    split_tool_result_channels,
)
from .tool_handlers.argument_parsing import (
    canonical_arguments_json,
    coerce_tool_arguments_dict,
    ensure_json_arguments_str,
)

if TYPE_CHECKING:
    from .agent_loop import AgentStep

DEFAULT_MAX_TURN_HISTORY_CHARS = 80_000


_UNFULFILLED_TOOL_PROMISE_RE = re.compile(
    r"^(?:"
    r"(?:好(?:的)?|行|可以|明白|收到|嗯+|对|是的)?[，,。!！\s]*"
    r"(?:我(?:们)?|让我|现在|接下来|下面|先)(?:先|马上去|去|来|马上|直接)?(?:读取|读一下|读一读|查看|查一下|看一眼|看一下|检查|检索|搜索|查阅|打开|追踪|跑一下|运行|验证|整理|写入|保存)"
    r"|"
    r"(?:sure|ok(?:ay)?|alright|got it)?[,.\s!]*"
    r"(?:let me|i(?:'ll| will| am going to)\s+(?:first\s+)?)(?:read|inspect|check|look\s+(?:at|up|into)|search|open|trace|run|verify|list|fetch|save|write)\b"
    r")",
    re.IGNORECASE,
)


def _looks_like_unfulfilled_tool_promise(text: str) -> bool:
    """Detect a brief announcement like '我先读取 datasets.py...' emitted without a tool call."""
    cleaned = str(text or "").strip()
    if not cleaned or len(cleaned) > 120 or "\n" in cleaned:
        return False
    if "```" in cleaned or cleaned.endswith(("?", "？")):
        return False
    if re.search(r"[。！!？?]\s*\S|[.!]\s+\S", cleaned):
        return False
    return bool(_UNFULFILLED_TOOL_PROMISE_RE.search(cleaned))


def _clean_process_narration(raw: str) -> str:
    """Extract a concise, safe learner-facing step note before a tool batch."""
    text = re.sub(r"<think>.*?</think>", "", str(raw or ""), flags=re.DOTALL | re.IGNORECASE)
    text = re.sub(r"</?(?:tool_call|function_calls|invoke|arg)[^>]*>", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+", " ", text).strip()
    if not text or text.startswith("{") or text.startswith("["):
        return ""
    if len(text) > 260:
        clipped = text[:259].rstrip()
        for sep in ("。", "！", "？", ". ", "! ", "? "):
            idx = clipped.rfind(sep)
            if idx >= 48:
                return clipped[: idx + len(sep)].strip()
        return f"{clipped}…"
    return text


def _assistant_message(
    content: str,
    tool_calls: list[dict[str, Any]],
    *,
    provider_reasoning: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Append an assistant turn to the history in canonical OpenAI format."""
    message: dict[str, Any] = {"role": "assistant", "content": content or ""}
    if tool_calls:
        message["tool_calls"] = [
            {
                "id": str(call.get("id") or call.get("name") or ""),
                "type": "function",
                "function": {
                    "name": str(call.get("name") or ""),
                    "arguments": ensure_json_arguments_str(call.get("arguments")),
                },
            }
            for call in tool_calls
        ]
    if provider_reasoning:
        message["_provider_reasoning"] = dict(provider_reasoning)
    return message


def _tool_message(call_id: str, name: str, result: Any, *, tool_images: list[dict[str, str]] | None = None) -> dict[str, Any]:
    msg: dict[str, Any] = {"role": "tool", "tool_call_id": call_id, "name": name, "content": format_tool_result_for_llm(name, result)}
    if tool_images:
        msg["_tool_images"] = tool_images
    return msg


def _shrink_older_tool_history(history: list[dict[str, Any]]) -> None:
    """Pi/OpenCode within-turn prune: keep recent tool bodies, shrink then stub older ones."""

    prune_older_tool_results(
        history,
        recent_keep=HARNESS_RECENT_TOOL_KEEP,
        kept_chars=HARNESS_KEPT_TOOL_CHARS,
        history_char_budget=DEFAULT_MAX_TURN_HISTORY_CHARS,
    )


def _visible_after_interjections(
    prefix: str, steps: list[AgentStep], summary: str | None, next_step: str | None
) -> str:
    """What the learner keeps when a turn stops without a final reply.

    An answer an interjection reopened was complete when it was shown: it
    stays, in front of whatever the steps after it showed, instead of being
    replaced by a failure notice.
    """

    later = [step for step in steps if step.stop_reason != "steered"]
    return joined_reply(prefix, _visible_text_from_steps(later, summary, next_step))


def _visible_text_from_steps(
    steps: list[AgentStep],
    summary: str | None = None,
    next_step: str | None = None,
) -> str:
    """Keep a visible bubble when the loop stops without a natural final reply."""

    for step in reversed(steps):
        text = str(step.assistant_content or "").strip()
        if text:
            return text
    for step in reversed(steps):
        for item in reversed(step.tool_results):
            if not isinstance(item, dict):
                continue
            payload = item.get("result")
            if not isinstance(payload, dict):
                continue
            for key in ("summary", "content", "detail"):
                value = str(payload.get(key) or "").strip()
                if value:
                    return value[:2000]
    parts = [str(summary or "").strip(), str(next_step or "").strip()]
    return "\n\n".join(part for part in parts if part)


def _ensure_string_args(arguments: Any) -> str:
    return canonical_arguments_json(arguments)


def _tool_calls_signature(tool_calls: list[dict[str, Any]]) -> tuple[tuple[str, str], ...]:
    return tuple(
        (
            str(call.get("name") or ""),
            _ensure_string_args(call.get("arguments")),
        )
        for call in tool_calls
    )


_REFINABLE_SEARCH_TOOLS = frozenset(
    {
        "library_read",
        "project_read",
        "web_fetch",
        "learning_inspect",
        "search_resources",
        "list_workspace_files",
        "list_sandbox",
        "web_search",
        "search_academic_papers",
    }
)
_ARG_DISTINGUISHED_TOOLS = _REFINABLE_SEARCH_TOOLS | frozenset(
    {
        "library_exec",
        "library_write",
        "project_verify",
        "manage_learning_task",
        "update_learning_state",
    }
)
_EMPTY_COLLECTION_KEYS = (
    "items",
    "matches",
    "hits",
    "results",
    "files",
    "resources",
    "entries",
    "folders",
    "memories",
    "personal_memories",
    "skills",
    "cards",
    "review_queue",
)


def _is_empty_search_result_batch(tool_results: list[dict[str, Any]]) -> bool:
    if not tool_results:
        return False
    for entry in tool_results:
        if str(entry.get("name") or "").strip() not in _REFINABLE_SEARCH_TOOLS:
            return False
        res = entry.get("result")
        if not isinstance(res, dict):
            return False
        has_empty_list = any(
            isinstance(res.get(k), list) and len(res[k]) == 0
            for k in _EMPTY_COLLECTION_KEYS
        )
        has_zero_count = any(res.get(k) == 0 for k in ("count", "total", "total_seen"))
        if not (has_empty_list or has_zero_count):
            return False
    return True


def _tool_results_signature(
    tool_results: list[dict[str, Any]],
    tool_calls: list[dict[str, Any]] | None = None,
) -> tuple[tuple[str, str], ...]:
    # Include call arguments for refinable search/read tools even on non-empty
    # hits so refining "foo" -> "foo bar" returning the same doc isn't killed
    # as no_progress, while identical call+result repeats still collapse.
    all_refinable = bool(tool_results) and all(
        str(entry.get("name") or "").strip() in _ARG_DISTINGUISHED_TOOLS
        for entry in tool_results
    )
    if tool_calls and (all_refinable or _is_empty_search_result_batch(tool_results)):
        calls_by_id = {
            str(call.get("id") or ""): call
            for call in tool_calls
            if isinstance(call, dict) and str(call.get("id") or "")
        }
        sig: list[tuple[str, str]] = []
        for idx, result in enumerate(tool_results):
            rid = str(result.get("id") or "")
            matched_call = calls_by_id.get(rid) or (tool_calls[idx] if idx < len(tool_calls) else None)
            arg_str = _ensure_string_args(matched_call.get("arguments")) if isinstance(matched_call, dict) else ""
            sig.append((f"{result.get('name') or ''}:{arg_str}", _ensure_string_args(result.get("result"))))
        return tuple(sig)
    return tuple(
        (
            str(result.get("name") or ""),
            _ensure_string_args(result.get("result")),
        )
        for result in tool_results
    )


def _normalize_coach_finalize_payload(payload: dict[str, Any]) -> dict[str, Any]:
    def text(value: object | None, *, limit: int = 160) -> str:
        if value is None:
            return ""
        return _compact_text(str(value), limit) or ""

    summary = text(payload.get("summary"), limit=240)
    decision = text(payload.get("decision"), limit=240)
    next_step = text(payload.get("next_step"), limit=240)
    blocker = text(payload.get("blocker"), limit=240)
    teaching_note = text(payload.get("teaching_note"), limit=240)
    resume_thread = text(payload.get("resume_thread"), limit=240)
    confidence = text(payload.get("confidence"), limit=80)
    evidence: list[str] = []
    raw_evidence = payload.get("evidence")
    if isinstance(raw_evidence, list):
        for item in raw_evidence:
            item_text = text(item, limit=240)
            if item_text:
                evidence.append(item_text)

    return {
        "summary": summary or decision or None,
        "decision": decision or None,
        "next_step": next_step or None,
        "blocker": blocker or None,
        "teaching_note": teaching_note or None,
        "resume_thread": resume_thread or None,
        "confidence": confidence or None,
        "evidence": evidence or None,
    }


def _visible_coach_finalize_reply(
    payload: dict[str, Any],
    *,
    response_language: str | None,
) -> str:
    """Turn verified finalize metadata into a compact learner-facing close.

    The next step intentionally stays out of the body: it reaches the learner
    through the reply's icon strip (agent_meta.next_step), keeping the reply
    text to the coach's own words.
    """
    locale = _normalize_loop_locale(response_language)
    blocker_label = _BLOCKER_PREFIX_BY_LOCALE.get(locale, _BLOCKER_PREFIX_BY_LOCALE["en-US"])
    parts: list[str] = []

    for key in ("summary", "decision", "teaching_note"):
        value = str(payload.get(key) or "").strip()
        if value and value not in parts:
            parts.append(value)

    blocker = str(payload.get("blocker") or "").strip()
    if blocker:
        parts.append(f"{blocker_label}{blocker}")

    return "\n\n".join(parts)


def _merge_coach_finalize_payload(
    *,
    arguments: dict[str, Any],
    tool_result: dict[str, Any],
) -> dict[str, Any]:
    merged = dict(arguments)
    merged.update(tool_result)
    for key in (
        "summary",
        "next_step",
        "decision",
        "blocker",
        "teaching_note",
        "resume_thread",
        "confidence",
        "evidence",
    ):
        if key in merged and merged.get(key):
            continue
        if arguments.get(key):
            merged[key] = arguments.get(key)
    return merged


def finalize_aborted_tool_batch(
    *,
    tool_calls: list[dict[str, Any]],
    tasks: list[Any],
    ordered_results: list[tuple[str, str, Any, Any, Any, int] | None],
    yielded_positions: set[int],
    step: AgentStep,
    history: list[dict[str, Any]],
    is_cancelled: bool,
    abort_result: dict[str, Any],
    elapsed_ms: int,
) -> list[dict[str, Any]]:
    """Pair every tool_call in ``step.tool_results`` and ``history`` before any yield."""
    pending_events: list[dict[str, Any]] = []
    for idx_pos, call_item in enumerate(tool_calls):
        if idx_pos in yielded_positions:
            if (prior := ordered_results[idx_pos]) is not None:
                p_id, p_name, p_args, p_llm, p_ui, p_dur = prior
                step.tool_results.append({"id": p_id, "name": p_name, "arguments": p_args, "result": p_ui, "duration_ms": p_dur})
                history.append(_tool_message(p_id, p_name, p_llm))
            continue
        task_item = tasks[idx_pos]
        if task_item.done() and not task_item.cancelled() and task_item.exception() is None:
            tid, tname, targs, tres, dur = task_item.result()[1:]
            t_llm, t_ui = split_tool_result_channels(tname, tres)
            pending_events.append({"type": "tool_result", "id": tid, "name": tname, "ok": bool(t_ui.get("ok")) if isinstance(t_ui, dict) else True, "result": t_ui, "step": step.index, "duration_ms": dur})
            step.tool_results.append({"id": tid, "name": tname, "arguments": targs, "result": t_ui, "duration_ms": dur})
            history.append(_tool_message(tid, tname, t_llm))
            continue
        a_name = str(call_item.get("name") or "")
        a_id = str(call_item.get("id") or a_name)
        pending_events.append({"type": "tool_result", "id": a_id, "name": a_name, "ok": False, **({"cancelled": True} if is_cancelled else {}), "result": dict(abort_result), "step": step.index, "duration_ms": elapsed_ms})
        step.tool_results.append({"id": a_id, "name": a_name, "arguments": call_item.get("arguments"), "result": dict(abort_result), "duration_ms": elapsed_ms})
        history.append(_tool_message(a_id, a_name, abort_result))
    return pending_events


def merge_tool_arguments(arguments: Any) -> dict[str, Any]:
    """Parse tool-call arguments the same way the registry does."""
    return coerce_tool_arguments_dict(arguments)


async def _identity(value: Any) -> Any:  # pragma: no cover - convenience
    if inspect.isawaitable(value):
        return await value
    return value
