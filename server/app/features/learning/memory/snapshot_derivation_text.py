"""Snapshot-derivation text helpers: localization, focus labels and anchor admission."""

from __future__ import annotations

import re
from typing import Any

from ....llm.turn_grounding import (
    is_verbatim_message_prefix,
    looks_like_narration_opening,
)
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .models import _contains_chinese


def _localized_memory_text(en: str, zh: str, context: str = "") -> str:
    normalized_context = context.strip().lower()
    if normalized_context.startswith("zh"):
        return zh
    return zh if _contains_chinese(context) else en

_GENERIC_FOCUS_DISPLAY_LABELS = {
    "implementation": ("implementation slice", "实现切片"),
}


def _display_focus_label(focus: str, context: str = "") -> str:
    cleaned = focus.strip()
    if not cleaned:
        return ""
    localized = _GENERIC_FOCUS_DISPLAY_LABELS.get(cleaned.lower())
    if localized is None:
        return cleaned
    return _localized_memory_text(localized[0], localized[1], context or cleaned)


def _focus_looks_like_request_sentence(value: str) -> bool:
    cleaned = str(value or "").strip()
    if not cleaned:
        return False
    lowered = cleaned.casefold()
    if lowered.startswith(
        (
            "teach me ",
            "help me ",
            "show me ",
            "tell me ",
            "walk me through ",
            "guide me ",
            "how to ",
            "please ",
        )
    ):
        return True
    return len(cleaned.split()) >= 7 and cleaned.endswith((".", "?", "。", "？"))

# Bare scenario/lane names are not concepts: an anchor of "general" carries no
# technical topic (real-model maturity runs observed exactly this drift).
_BARE_SCENARIO_ANCHORS = frozenset(
    {
        "general",
        "review",
        "plan",
        "task",
        "next_task",
        "onboarding",
        "principle",
        "project_idea",
        "idea_implementation",
        "project_adaptation",
        "project_sourcing",
        "remote_workspace",
        "debug_loop",
        "function_guidance",
        "coach-turn",
    }
)


def _latest_user_message_text(lane_snapshot: "LaneMemorySnapshot | None") -> str:
    """Most recent learner message stored for the lane ("user: …" entries)."""
    session = getattr(lane_snapshot, "session", None)
    for entry in reversed(getattr(session, "recent_messages", None) or []):
        text = str(entry or "").strip()
        if text[:5].lower() == "user:":
            return text[5:].strip()
    return ""


def _strip_user_message_echo(text: object) -> str:
    """Drop raw learner-message lines from a rolling summary signal.

    ``current_focus`` is a topic label for the next coaching loop; echoing the
    learner's own sentences back ("user: 我的脚本 assert 失败了…") is the
    message-prefix drift the 2026-10-08 review recorded, not a focus.
    """
    cleaned_lines: list[str] = []
    for line in str(text or "").splitlines():
        if line.strip()[:5].lower() == "user:":
            continue
        cleaned_lines.append(line)
    return "\n".join(cleaned_lines).strip()


def _admissible_anchor_value(
    lane_snapshot: "LaneMemorySnapshot | None",
    candidate: object,
) -> str:
    """Derivation-time anchor filter (2026-10-08 + real-model maturity runs).

    Whatever landed in ``lane_snapshot.workspace`` (persisted before any
    sanitization existed, or by a path without the message at hand), the
    snapshot derivation must never surface:

    - empty or bare scenario names (``general``),
    - narration openings / code fragments ("我的脚本 assert 失败了",
      "我亲自写了下面的修改（用 None 哨兵", "find([1…"),
    - a verbatim prefix of the most recent learner message.
    """
    cleaned = re.sub(r"\s+", " ", str(candidate or "")).strip()
    if not cleaned or cleaned.lower() in _BARE_SCENARIO_ANCHORS:
        return ""
    if looks_like_narration_opening(cleaned):
        return ""
    message = _latest_user_message_text(lane_snapshot)
    if message and is_verbatim_message_prefix(cleaned, message):
        return ""
    return cleaned


def _guided_lane_focus_label(scenario: str, context: str = "") -> str:
    normalized = str(scenario or "").strip().lower()
    if normalized == "remote_workspace":
        return _localized_memory_text(
            "VS Code remote workspace",
            "VS Code 远程工作区",
            context,
        )
    if normalized == "debug_loop":
        return _localized_memory_text(
            "VS Code debug loop",
            "VS Code 调试闭环",
            context,
        )
    if normalized == "function_guidance":
        return _localized_memory_text(
            "function contract reading",
            "\u51fd\u6570\u5951\u7ea6\u5224\u65ad",
            context,
        )
    return ""


def _workspace_language(workspace: dict[str, Any]) -> str:
    for key in ("response_language", "preferred_language"):
        language = str(workspace.get(key) or "").strip()
        if language:
            return language
    return ""


def _memory_language_context(workspace: dict[str, Any], *fallbacks: str) -> str:
    language = _workspace_language(workspace)
    if language:
        return language
    for value in fallbacks:
        text = str(value or "").strip()
        if text:
            return text
    return ""


def _strip_visible_next_step_prefix(value: str) -> str:
    cleaned = str(value or "").strip()
    if not cleaned:
        return ""
    cleaned = re.sub(r"(?i)^(?:next(?: step)?\s*:\s*)+", "", cleaned).strip()
    cleaned = re.sub(r"^(?:\u4e0b\u4e00\u6b65[:\uff1a]\s*)+", "", cleaned).strip()
    return cleaned


def _normalize_text_items(values: Any, *, limit: int = 4) -> list[str]:
    if not isinstance(values, list):
        return []
    items: list[str] = []
    for value in values:
        text = str(value or "").strip()
        if not text or text in items:
            continue
        items.append(text)
        if len(items) >= limit:
            break
    return items

_SYNTHETIC_BOOTSTRAP_CONCEPTS = {
    "new-workspace",
    "plan-discipline",
    "resource-grounding",
}
