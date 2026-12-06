"""Recovery and continuity copy for :class:`~app.llm.agent_loop.CoachAgentLoop`.

``agent_loop`` owns the tool-use conversation; this module owns the text a turn produces when
the loop has to recover (no progress, runtime failure, step limit, empty response) and the
completion-continuity summary/next-step pair. ``agent_loop`` re-imports these helpers, so
existing call sites and tests keep resolving them from ``app.llm.agent_loop``.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from .agent_loop_copy import (
    _COMPLETION_CONTINUITY_DEFAULTS,
    _EMPTY_RESPONSE_COPY,
    _NO_PROGRESS_COPY,
    _RUNTIME_FAILURE_COPY,
    _STEP_LIMIT_COPY,
    _normalize_loop_locale,
)
from .reply_continuity import closing_action_step, visible_next_step
from .tools import ToolContext

if TYPE_CHECKING:
    from .agent_loop import AgentStep


def _build_no_progress_recovery(
    tool_calls: list[dict[str, Any]],
    *,
    previous_step: AgentStep | None,
    context: ToolContext | None,
    response_language: str | None,
) -> tuple[str, str]:
    locale = _normalize_loop_locale(response_language)
    copy = _NO_PROGRESS_COPY.get(locale, _NO_PROGRESS_COPY["en-US"])
    tool_names = [
        str(call.get("name") or "").strip()
        for call in tool_calls
        if str(call.get("name") or "").strip()
        and str(call.get("name") or "").strip() != "coach_finalize"
    ]
    unique_tool_names = list(dict.fromkeys(tool_names))
    tool_path = " → ".join(unique_tool_names[:3]) if unique_tool_names else ""
    failure_note = _previous_step_failure_note(previous_step)
    focus_note = _recovery_focus_note(context)
    next_step_note = _recovery_next_step_note(context)

    suffix = copy["summary_suffix"].format(tool_path=tool_path) if tool_path else ""
    summary = copy["summary_base"].format(suffix=suffix)
    if focus_note:
        summary = f"{summary}{copy['focus'].format(focus_note=focus_note)}"
    if failure_note:
        summary = f"{summary}{copy['failure'].format(failure_note=failure_note)}"
    next_step = (
        copy["next_plain"]
        if not tool_path
        else copy["next_tool"].format(tool_path=tool_path)
    )
    if next_step_note:
        next_step = f"{next_step}{copy['return_to'].format(next_step_note=next_step_note)}"
    if failure_note:
        next_step = f"{next_step}{copy['fix_first'].format(failure_note=failure_note)}"
    return summary, next_step


def _previous_step_failure_note(previous_step: AgentStep | None) -> str:
    if previous_step is None:
        return ""
    for result in previous_step.tool_results:
        if not isinstance(result, dict):
            continue
        payload = result.get("result")
        if not isinstance(payload, dict):
            continue
        if payload.get("ok") is False or payload.get("error"):
            name = str(result.get("name") or "").strip()
            error = str(payload.get("error") or "").strip()
            detail = str(payload.get("detail") or "").strip()
            parts = [part for part in [name, error, detail] if part]
            return " / ".join(parts)
    return ""


def _build_step_limit_recovery(
    previous_step: AgentStep | None,
    *,
    context: ToolContext | None,
    response_language: str | None,
) -> tuple[str, str]:
    locale = _normalize_loop_locale(response_language)
    copy = _STEP_LIMIT_COPY.get(locale, _STEP_LIMIT_COPY["en-US"])
    failure_note = _previous_step_failure_note(previous_step)
    focus_note = _recovery_focus_note(context)
    next_step_note = _recovery_next_step_note(context)

    summary = copy["summary"]
    if focus_note:
        summary = f"{summary}{copy['focus'].format(focus_note=focus_note)}"
    next_step = copy["next_step"]
    if next_step_note:
        next_step = f"{next_step}{copy['return_to'].format(next_step_note=next_step_note)}"
    if failure_note:
        summary = f"{summary}{copy['failure'].format(failure_note=failure_note)}"
        next_step = f"{next_step}{copy['fix_first'].format(failure_note=failure_note)}"
    return summary, next_step


def _build_runtime_failure_recovery(
    reason: str,
    *,
    context: ToolContext | None,
    response_language: str | None,
    previous_step: AgentStep | None,
) -> tuple[str, str]:
    locale = _normalize_loop_locale(response_language)
    copy = _RUNTIME_FAILURE_COPY.get(locale, _RUNTIME_FAILURE_COPY["en-US"])
    focus_note = _recovery_focus_note(context)
    next_step_note = _recovery_next_step_note(context)
    failure_note = _previous_step_failure_note(previous_step)

    if reason == "timeout":
        summary = copy["timeout_summary"]
        next_step = copy["timeout_next"]
    else:
        summary = copy["error_summary"]
        next_step = copy["error_next"]
    if focus_note:
        summary = f"{summary}{copy['focus'].format(focus_note=focus_note)}"
    if failure_note:
        summary = f"{summary}{copy['failure'].format(failure_note=failure_note)}"
    if next_step_note:
        next_step = f"{next_step}{copy['return_to'].format(next_step_note=next_step_note)}"
    return summary, next_step


def _extract_executed_tool_names(executed_steps: list[AgentStep] | None) -> list[str]:
    tool_names: list[str] = []
    for step in executed_steps or ():
        for call in step.tool_calls:
            if not isinstance(call, dict):
                continue
            name = str(call.get("name") or "").strip()
            if name and name != "coach_finalize":
                tool_names.append(name)
        for result in step.tool_results:
            if not isinstance(result, dict):
                continue
            name = str(result.get("name") or "").strip()
            if name and name != "coach_finalize":
                tool_names.append(name)
    return list(dict.fromkeys(tool_names))


def _build_empty_response_recovery(
    *,
    context: ToolContext | None,
    response_language: str | None,
    executed_steps: list[AgentStep] | None = None,
) -> tuple[str, str]:
    locale = _normalize_loop_locale(response_language)
    copy = _EMPTY_RESPONSE_COPY.get(locale, _EMPTY_RESPONSE_COPY["en-US"])
    focus_note = _recovery_focus_note(context)
    next_step_note = _recovery_next_step_note(context)
    executed_tools = _extract_executed_tool_names(executed_steps)

    summary = copy["summary"]
    if focus_note:
        summary = f"{summary}{copy['focus'].format(focus_note=focus_note)}"
    if executed_tools:
        summary = f"{summary}{copy['tools'].format(tools=', '.join(executed_tools[:5]))}"
    next_step = copy["next_step"]
    if next_step_note:
        next_step = f"{next_step}{copy['return_to'].format(next_step_note=next_step_note)}"
    return summary, next_step


def _build_completion_continuity(
    content: str,
    *,
    context: ToolContext | None,
    response_language: str | None,
    previous_step: AgentStep | None = None,
) -> tuple[str, str]:
    locale = _normalize_loop_locale(response_language)
    default_summary, default_next_step = _COMPLETION_CONTINUITY_DEFAULTS.get(
        locale, _COMPLETION_CONTINUITY_DEFAULTS["en-US"]
    )
    extra = context.extra if context is not None and isinstance(context.extra, dict) else {}

    def first_text(*keys: str) -> str:
        for key in keys:
            value = extra.get(key)
            text = _compact_text(value, 160)
            if text:
                return text
            if isinstance(value, dict):
                for candidate_key in (
                    "title",
                    "label",
                    "next_step",
                    "nextStep",
                    "summary",
                    "current_step",
                    "fallback_step",
                    "blocker",
                    "verified_result",
                ):
                    text = _compact_text(value.get(candidate_key), 160)
                    if text:
                        return text
        return ""

    def tool_result_text(*keys: str) -> str:
        if previous_step is None:
            return ""
        for tool_result in reversed(previous_step.tool_results):
            if not isinstance(tool_result, dict):
                continue
            payload = tool_result.get("result")
            if not isinstance(payload, dict):
                continue
            for key in keys:
                text = _compact_text(payload.get(key), 160)
                if text:
                    return text
            evidence = payload.get("evidence")
            if isinstance(evidence, list):
                compacted = "; ".join(
                    text for text in (_compact_text(item, 80) for item in evidence[:3]) if text
                )
                if compacted:
                    return compacted
            hits = payload.get("hits")
            if isinstance(hits, list):
                snippets: list[str] = []
                for item in hits[:2]:
                    if not isinstance(item, dict):
                        text = _compact_text(item, 80)
                        if text:
                            snippets.append(text)
                        continue
                    for candidate_key in ("summary", "title", "path", "detail"):
                        text = _compact_text(item.get(candidate_key), 80)
                        if text:
                            snippets.append(text)
                            break
                if snippets:
                    return "; ".join(snippets)
        return ""

    summary = first_text(
        "thread_summary",
        "summary",
        "current_focus",
        "continuity_summary",
        "review_queue_summary",
        "project_summary",
    )
    if not summary:
        summary = tool_result_text("summary", "detail", "status")
    if not summary:
        summary = _trim_sentence(content, 140)
    if not summary:
        summary = default_summary

    next_step = visible_next_step(content) or first_text(
        "thread_next_step",
        "resume_hint",
        "next_step_hint",
        "implementation_current_step",
        "exercise_fallback_step",
        "thread_blocker",
        "thread_verified_result",
    )
    if not next_step:
        next_step = tool_result_text("next_step", "nextStep", "fallback_step", "recommended_action")
    # A specific hint from the thread outranks an unlabelled sentence; the reply's closing
    # instruction still beats the neutral default, and the reply's opening prose is never used.
    if not next_step:
        next_step = closing_action_step(content)
    if not next_step:
        next_step = default_next_step
    return summary, next_step


def _recovery_focus_note(context: ToolContext | None) -> str:
    if context is None:
        return ""
    extra = context.extra if isinstance(context.extra, dict) else {}
    for key in ("current_focus", "thread_summary", "thread_focus_area", "scenario"):
        value = str(extra.get(key) or "").strip()
        if value:
            normalized = value.replace("_", " ")
            if _looks_like_recovery_meta_text(normalized):
                continue
            return normalized
    return ""


def _recovery_next_step_note(context: ToolContext | None) -> str:
    if context is None:
        return ""
    extra = context.extra if isinstance(context.extra, dict) else {}
    for key in (
        "thread_next_step",
        "resume_hint",
        "next_step_hint",
        "implementation_current_step",
        "exercise_fallback_step",
    ):
        value = extra.get(key)
        if isinstance(value, str) and value.strip():
            candidate = value.strip()
            if _looks_like_recovery_meta_text(candidate):
                continue
            return candidate
        if isinstance(value, dict):
            for candidate_key in (
                "title",
                "label",
                "next_step",
                "nextStep",
                "summary",
                "fallback_step",
                "current_step",
            ):
                text = str(value.get(candidate_key) or "").strip()
                if text:
                    if _looks_like_recovery_meta_text(text):
                        continue
                    return text
    return ""


def _looks_like_recovery_meta_text(value: str) -> bool:
    normalized = " ".join(value.split()).strip().lower()
    if not normalized:
        return False

    latin_markers = (
        "empty visible answer",
        "no visible answer",
        "turn cannot be treated as complete",
        "retry the turn and require a visible conclusion",
        "resume the live thread around",
        "keep the next move as",
        "respuesta visible vacía",
        "no puede darse por terminado",
        "réponse visible vide",
        "considéré comme terminé",
        "leere sichtbare antwort",
        "nicht als abgeschlossen",
        "resposta visível vazia",
        "tratado como concluído",
    )
    if any(marker in normalized for marker in latin_markers):
        return True

    cjk_markers = (
        "\u7a7a\u5185\u5bb9",
        "\u53ef\u89c1\u7ed3\u8bba",
        "\u91cd\u65b0\u53d1\u8d77\u8fd9\u4e00\u8f6e",
        "\u7ee7\u7eed\u6cbf\u7740\u540c\u4e00\u6761\u4e3b\u7ebf",
        "\u7a7a\u306e\u5fdc\u7b54",
        "\u76ee\u306b\u898b\u3048\u308b\u7d50\u8ad6",
        "\ube48 \uc751\ub2f5\uc744",
        "\ubcf4\uc774\ub294 \uacb0\ub860\uc744",
    )
    return any(marker in value for marker in cjk_markers)


def _compact_text(value: object | None, limit: int = 160) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = " ".join(value.split()).strip()
    if not normalized:
        return None
    if len(normalized) <= limit:
        return normalized
    return f"{normalized[: max(0, limit - 1)].rstrip()}..."


def _trim_sentence(text: str, limit: int) -> str:
    normalized = " ".join(text.split()).strip()
    if not normalized:
        return ""
    if len(normalized) <= limit:
        return normalized
    return f"{normalized[: max(0, limit - 1)].rstrip()}..."
