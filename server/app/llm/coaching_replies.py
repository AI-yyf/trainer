"""Coach reply continuity and relevance guards (§五十二: extracted from provider_service.py).

Keeps coach replies anchored to the learner's current request: strips
internal coach-meta chatter, repairs stale guided-lane summaries/next
steps, re-anchors off-topic continuity, and detects when a reply already
covers practice-verification ground.
"""

from __future__ import annotations

import re
from typing import Any

from .coaching_recovery import (
    _prefers_chinese,
    _trim_sentence,
)
from .prompts import extract_coaching_context
from .provider.redaction import _compact_text
from .provider.text import _contains_cjk, _protocol_prefix_start, _visible_model_text
from .reply_continuity import closing_action_step, visible_next_step

_INTERNAL_COACH_META_MARKERS = (
    "current coaching focus:",
    "current focus:",
    "current focus to continue:",
    "review rhythm:",
    "memory scope is",
    "preferred teaching asset:",
    "reusable teaching asset:",
    "resume the live thread around",
    "evidence to anchor on:",
    "keep the next move as",
    "keep the blocker in view:",
    "build on the verified result:",
    "carry this teaching note forward:",
    "coach confidence:",
    "useful recalled memory:",
    "relevant recalled memory:",
    "continuity evidence:",
    "this follows the teaching lane from",
    "reuse the saved teaching asset",
    "saved teaching asset",
    "\u5f53\u524d\u805a\u7126\uff1a",
    "\u5f53\u524d\u805a\u7126\u70b9\uff1a",
    "\u590d\u4e60\u8282\u594f\uff1a",
    "\u8bb0\u5fc6\u8303\u56f4\u662f",
    # Process narration / self-check lines the model sometimes writes into the
    # visible reply (Learning audit 2026-11-07): the UI already shows tool
    # activity, and an unverified-claim disclaimer belongs in an action, not
    # in the teaching prose.
    "\u636e\u6b64\u786e\u5b9a\u8bb2\u89e3\u91cd\u70b9",
    "\u636e\u6b64\u786e\u5b9a\u8bb2\u89e3",
    "\u8fd8\u6ca1\u6709\u5728\u521a\u624d\u7684\u56de\u590d\u6216\u4ee3\u7801\u91cc\u5f97\u5230\u5370\u8bc1",
    "\u8fd8\u6ca1\u5728\u521a\u624d\u7684\u56de\u590d\u6216\u4ee3\u7801\u91cc\u5f97\u5230\u5370\u8bc1",
    "\u5148\u786e\u8ba4\u518d\u52a8\u624b",
    "this step has not been verified in the reply or code",
    "so i focused the explanation",
)

# Line-leading process narration prefixes: only treated as internal meta when
# they open a line/sentence, never when ordinary words like "已读取 " appear
# naturally mid-sentence.
_INTERNAL_COACH_NARRATION_LINE_PREFIXES = (
    "\u6211\u5df2\u8bfb\u53d6",
    "\u5df2\u8bfb\u53d6 ",
    "\u5df2\u8bfb\u53d6\u5b8c\u6bd5",
    "\u5df2\u8bfb\u53d6\u4ee5\u4e0b\u6587\u4ef6",
    "\u6559\u5b66\u987a\u5e8f\uff1a",
    "\u6559\u5b66\u987a\u5e8f:",
    "\u6559\u5b66\u91cd\u70b9\uff1a",
    "\u6559\u5b66\u91cd\u70b9:",
    "\u5f53\u524d\u963b\u585e\uff1a",
    "\u5f53\u524d\u963b\u585e:",
)


_INTERNAL_COACH_META_LABELS = {
    "project implementation", "idea implementation guidance", "project idea mining",
    "existing project adaptation", "project adaptation", "principle explanation",
    "review and reflection coaching", "plan and review rhythm", "plan and review",
    "task execution coaching", "next task coaching", "next step after review", "general coaching",
}

_INTERNAL_COACH_META_PREFIXES = (
    "current coaching focus:", "current focus:", "current focus to continue:", "review rhythm:",
    "preferred teaching asset:", "reusable teaching asset:", "resume the live thread around",
    "build on the verified result:", "keep the blocker in view:", "coach confidence:",
    "\u5f53\u524d\u805a\u7126\uff1a", "\u5f53\u524d\u805a\u7126\u70b9\uff1a", "\u590d\u4e60\u8282\u594f\uff1a",
)


_VISIBLE_COACH_PARAGRAPH_SPLIT_PATTERN = re.compile(r"\n\s*\n")


_VISIBLE_COACH_SENTENCE_SPLIT_PATTERN = re.compile(r"(?<=[.!?\u3002\uff01\uff1f])\s+")
_LEAKED_ANCHOR_PATTERN = re.compile(
    r"[（(\[]?\s*¶(?:chunk|page|slide|h|p|spine)[^\s)）\]，。；,.;:]*\s*[)）\]]?",
)
_LEAKED_INTERNAL_ID_PAREN_PATTERN = re.compile(
    r"\s*[（(\[]\s*(?:goal|resource|card|stage|plan|attempt|evidence|session|ctx|ws)-[0-9a-f]{6,}\s*[)）\]]",
    re.IGNORECASE,
)
_LEAKED_INTERNAL_ID_BARE_PATTERN = re.compile(
    r"`?\b(?:goal|resource|card|stage|plan|attempt|evidence|session|ctx)-[0-9a-f]{8,}\b`?",
    re.IGNORECASE,
)
_SAVED_NOTE_PATH_PATTERN = re.compile(
    r"Trainer Library/[^)`\"'，。；：\n]{1,160}?\.md",
)


_INLINE_CODE_SPLIT_RE = re.compile(r"(`+[^`]*`+)")
_TRAINER_IMAGE_TAIL_RE = re.compile(
    r"!\[[^\]]*\]\(\s*t(?:r(?:a(?:i(?:n(?:e(?:r(?:-i(?:m(?:a(?:g(?:e(?::(?:/(?:/[^\s)]*)?)?)?)?)?)?)?)?)?)?)?)?)?)?$",
    re.IGNORECASE,
)


def _collapse_prose_spaces_preserving_code(text: str) -> str:
    if "`" not in text:
        collapsed = re.sub(r"[ \t]{2,}", " ", text)
        return re.sub(r"\s+([,.;:!?，。；：！？])", r"\1", collapsed)
    parts = _INLINE_CODE_SPLIT_RE.split(text)
    for idx in range(0, len(parts), 2):
        seg = re.sub(r"[ \t]{2,}", " ", parts[idx])
        parts[idx] = re.sub(r"\s+([,.;:!?，。；：！？])", r"\1", seg)
    return "".join(parts)


def _strip_leaked_internal_prose_tokens(text: str) -> str:
    """Remove raw internal anchors, opaque entity IDs, and schema enums from visible prose."""
    cleaned = _LEAKED_ANCHOR_PATTERN.sub("", text)
    cleaned = _LEAKED_INTERNAL_ID_PAREN_PATTERN.sub("", cleaned)
    cleaned = _LEAKED_INTERNAL_ID_BARE_PATTERN.sub("", cleaned)
    use_zh = _contains_cjk(cleaned)
    cleaned = re.sub(
        r"`?evidence_records`?\s*[:：]\s*\[\s*\]",
        "暂无已验证证据记录" if use_zh else "no verified evidence records yet",
        cleaned,
        flags=re.IGNORECASE,
    )
    cleaned = re.sub(
        r"`?\binsufficient_evidence\b`?",
        "暂无足够验证证据" if use_zh else "not enough verified evidence yet",
        cleaned,
    )
    cleaned = re.sub(
        r"`?\bno_recall_evidence\b`?",
        "尚未进行回想检验" if use_zh else "no recall check recorded yet",
        cleaned,
    )
    cleaned = re.sub(r"(?<![A-Za-z0-9_.\]`])(?:\(\s*\)|（\s*）|\[\s*\])", "", cleaned)
    return _collapse_prose_spaces_preserving_code(cleaned).strip()


def _extract_saved_lecture_note_path(tool_events: list[dict[str, Any]] | None) -> str:
    if not tool_events:
        return ""
    saved_path = ""
    for event in tool_events:
        if str(event.get("type") or "") != "tool_result":
            continue
        name = str(event.get("name") or "").strip()
        raw_result = event.get("result")
        payload = raw_result if isinstance(raw_result, dict) else None
        if payload is None or payload.get("ok") is not True:
            continue
        is_lecture_save = name == "save_lecture_note" or (
            name == "library_write"
            and str(payload.get("action") or "").strip().lower() == "save_lecture_note"
        )
        if not is_lecture_save:
            continue
        candidate = str(payload.get("saved_path") or "").strip()
        if candidate:
            saved_path = candidate
    return saved_path


def enforce_truthful_saved_note_path(
    reply: str,
    tool_events: list[dict[str, Any]] | None,
) -> str:
    """Replace any guessed `Trainer Library/*.md` path with the real saved lecture note path."""
    if not reply or not tool_events:
        return reply
    saved_path = _extract_saved_lecture_note_path(tool_events)
    if not saved_path:
        return reply
    return _SAVED_NOTE_PATH_PATTERN.sub(saved_path, reply)


def preserve_streamed_reply_prefix(
    streamed_prefix: str,
    candidate_final: str,
    raw_full_content: str = "",
    *,
    tool_events: list[dict[str, Any]] | None = None,
    response_language: str | None = None,
) -> str:
    """Guarantee zero post-stream mutation of any prefix already emitted to SSE chunks."""
    if not streamed_prefix:
        return enforce_truthful_saved_note_path(candidate_final, tool_events)
    if (
        "trainer-image://" in streamed_prefix
        and "trainer-image://" not in candidate_final
        and "data:image/" in candidate_final
    ):
        return enforce_truthful_saved_note_path(candidate_final, tool_events)

    trimmed_prefix = streamed_prefix.rstrip()
    active_prefix = (
        streamed_prefix
        if candidate_final.startswith(streamed_prefix)
        else (trimmed_prefix if trimmed_prefix and candidate_final.startswith(trimmed_prefix) else "")
    )
    if active_prefix:
        patched = enforce_truthful_saved_note_path(candidate_final, tool_events)
        if patched.startswith(active_prefix):
            return patched
        base = candidate_final
    else:
        source_full = raw_full_content if raw_full_content else streamed_prefix
        matched_source = ""
        matched_prefix = ""
        for candidate_src in (
            source_full,
            _streamable_visible_prefix(source_full),
            _visible_model_text(source_full),
        ):
            if candidate_src.startswith(streamed_prefix):
                matched_source, matched_prefix = candidate_src, streamed_prefix
                break
            if trimmed_prefix and candidate_src.startswith(trimmed_prefix):
                matched_source, matched_prefix = candidate_src, trimmed_prefix
                break
        if matched_source:
            raw_tail = matched_source[len(matched_prefix) :]
            raw_tail = re.sub(
                r"<system-reminder>.*?</system-reminder>",
                "",
                raw_tail,
                flags=re.IGNORECASE | re.DOTALL,
            )
            leading_ws = raw_tail[: len(raw_tail) - len(raw_tail.lstrip())]
            cleaned_tail = _strip_internal_coach_meta(raw_tail)
            base = (
                f"{matched_prefix}{leading_ws}{cleaned_tail}"
                if cleaned_tail
                else matched_prefix.rstrip()
            )
        else:
            base = streamed_prefix.rstrip() or streamed_prefix

    saved_path = _extract_saved_lecture_note_path(tool_events)
    if saved_path and saved_path not in base:
        patched_base = enforce_truthful_saved_note_path(base, tool_events)
        check_prefix = trimmed_prefix or streamed_prefix
        if patched_base.startswith(check_prefix):
            return patched_base
        lang = str(response_language or "").strip().lower()
        note_suffix = (
            f"\n\n（实际保存路径：`{saved_path}`）"
            if lang.startswith("zh")
            else f"\n\n(Actual saved path: `{saved_path}`)"
        )
        return f"{base.rstrip()}{note_suffix}"
    return base


_STREAM_UNSAFE_LINE_TAIL_PREFIXES = (
    "<", "¶", "current focus", "current coaching focus", "review rhythm",
    "preferred teaching asset", "reusable teaching asset", "resume the live thread",
    "build on the verified result", "keep the blocker", "coach confidence",
    "当前聚焦", "复习节奏", "已读取", "我已读取", "教学顺序", "教学重点", "当前阻塞",
)


def _trim_unsafe_stream_tail(text: str) -> str:
    if not text:
        return ""
    if "trainer-image://" in text:
        cut = text.find("trainer-image://")
        bang = text.rfind("![", 0, cut)
        text = text[: bang if bang >= 0 else cut]
    img_tail = _TRAINER_IMAGE_TAIL_RE.search(text)
    if img_tail is not None:
        text = text[: img_tail.start()]
    proto_hold = _protocol_prefix_start(text)
    if proto_hold is not None:
        text = text[:proto_hold]
    return text


def _streamable_visible_prefix(buffered_text: str) -> str:
    """Compute incrementally streamable visible text without breaking code fences.

    Unlike ``_strip_internal_coach_meta`` (which normalizes paragraph spacing
    around fenced code blocks at finalization), this preserves newline layout so
    multi-chunk fenced code blocks keep advancing strictly as prefixes.
    """
    normalized = _trim_unsafe_stream_tail(_visible_model_text(buffered_text))
    if not normalized:
        return ""
    lines = normalized.splitlines(keepends=True)
    if not normalized.endswith(("\n", "\r")) and lines:
        tail = lines[-1].strip()
        tail_lower = tail.casefold()
        if any(
            tail_lower.startswith(prefix) or prefix.startswith(tail_lower)
            for prefix in _STREAM_UNSAFE_LINE_TAIL_PREFIXES
            if tail_lower
        ):
            lines = lines[:-1]
    out: list[str] = []
    fence = ""
    for raw_line in lines:
        match = re.match(r"^[ \t]*(`{3,}|~{3,})", raw_line)
        if fence:
            out.append(raw_line)
            if (
                match
                and match.group(1)[0] == fence[0]
                and len(match.group(1)) >= len(fence)
                and not raw_line[match.end() :].strip()
            ):
                fence = ""
            continue
        if match:
            fence = match.group(1)
            out.append(raw_line)
            continue
        stripped = raw_line.strip()
        if not stripped:
            out.append(raw_line)
            continue
        body_no_eol = raw_line.rstrip("\r\n")
        line_ending = raw_line[len(body_no_eol) :]
        leading_indent = body_no_eol[: len(body_no_eol) - len(body_no_eol.lstrip(" \t"))]
        keep_indent = bool(leading_indent and re.match(r"^(?:[-*+]|\d+[.)]|>)\s+", stripped))
        without_prefix = _strip_leading_coach_meta_prefix(stripped)
        if without_prefix != _normalize_coach_meta_candidate(stripped):
            if without_prefix:
                cleaned_line = _strip_leaked_internal_prose_tokens(without_prefix)
                if cleaned_line:
                    out.append(f"{cleaned_line}{line_ending}")
            continue
        if _looks_like_internal_coach_meta(stripped):
            continue
        sanitized = _strip_leaked_internal_prose_tokens(body_no_eol)
        if sanitized:
            prefix_ws = leading_indent if keep_indent else ""
            out.append(f"{prefix_ws}{sanitized}{line_ending}")
        elif not line_ending:
            continue
    return "".join(out).lstrip()


def _normalize_coach_meta_candidate(text: str) -> str:
    return " ".join(text.strip().split())


def _strip_leading_coach_meta_prefix(text: str) -> str:
    normalized = _normalize_coach_meta_candidate(text)
    lowered = normalized.casefold()
    for prefix in _INTERNAL_COACH_META_PREFIXES:
        if lowered.startswith(prefix):
            return normalized[len(prefix) :].strip()
    return normalized


def _looks_like_internal_coach_meta(text: str) -> bool:
    normalized = _normalize_coach_meta_candidate(text)
    if not normalized:
        return False
    lowered = normalized.casefold()
    if any(marker in lowered for marker in _INTERNAL_COACH_META_MARKERS):
        return True
    stripped_bullet = re.sub(r"^(?:[-*+]|\d+[.)])\s+", "", lowered).strip()
    if any(
        lowered.startswith(prefix) or stripped_bullet.startswith(prefix)
        for prefix in _INTERNAL_COACH_NARRATION_LINE_PREFIXES
    ):
        return True
    label = lowered.strip(" -:*_#>~`[](){}")
    return label in _INTERNAL_COACH_META_LABELS


def _strip_internal_coach_meta(text: str) -> str:
    # Prose cleanup must not rewrite code: indentation, empty lines and strings
    # that happen to contain coach metadata are part of the runnable example.
    normalized_text = _visible_model_text(text)
    segments: list[str] = []
    prose: list[str] = []
    code: list[str] = []
    fence = ""
    for line in normalized_text.splitlines(keepends=True):
        match = re.match(r"^[ \t]*(`{3,}|~{3,})", line)
        if fence:
            code.append(line)
            if (
                match
                and match.group(1)[0] == fence[0]
                and len(match.group(1)) >= len(fence)
                and not line[match.end():].strip()
            ):
                segments.append("".join(code).rstrip("\r\n"))
                code = []
                fence = ""
        elif match:
            if prose:
                segments.append(_strip_internal_coach_prose("".join(prose)))
                prose = []
            fence = match.group(1)
            code.append(line)
        else:
            prose.append(line)
    if code:
        segments.append("".join(code).rstrip("\r\n"))
    if prose:
        segments.append(_strip_internal_coach_prose("".join(prose)))
    return "\n\n".join(segment for segment in segments if segment).strip()


def _strip_internal_coach_prose(normalized_text: str) -> str:
    if not normalized_text.strip():
        return ""

    kept_paragraphs: list[str] = []
    for paragraph in _VISIBLE_COACH_PARAGRAPH_SPLIT_PATTERN.split(normalized_text):
        paragraph_trimmed = paragraph.strip("\r\n")
        if not paragraph_trimmed.strip():
            continue
        kept_lines: list[str] = []
        for line in paragraph_trimmed.splitlines():
            leading_indent = line[: len(line) - len(line.lstrip(" \t"))]
            stripped_line = line.strip()
            if not stripped_line:
                continue
            is_indented_list = bool(
                leading_indent and re.match(r"^(?:[-*+]|\d+[.)])\s+", stripped_line)
            )
            stripped_line_without_prefix = _strip_leading_coach_meta_prefix(stripped_line)
            if (
                stripped_line_without_prefix
                and stripped_line_without_prefix != _normalize_coach_meta_candidate(stripped_line)
            ):
                stripped_line = stripped_line_without_prefix
            elif _looks_like_internal_coach_meta(stripped_line):
                continue
            kept_fragments: list[str] = []
            for fragment in _VISIBLE_COACH_SENTENCE_SPLIT_PATTERN.split(stripped_line):
                stripped_fragment = fragment.strip()
                if not stripped_fragment:
                    continue
                stripped_fragment_without_prefix = _strip_leading_coach_meta_prefix(stripped_fragment)
                if (
                    stripped_fragment_without_prefix
                    and stripped_fragment_without_prefix
                    != _normalize_coach_meta_candidate(stripped_fragment)
                ):
                    stripped_fragment = stripped_fragment_without_prefix
                elif _looks_like_internal_coach_meta(stripped_fragment):
                    continue
                kept_fragments.append(stripped_fragment)
            if not kept_fragments:
                continue
            joined = " ".join(kept_fragments)
            joined = re.sub(r"\s+([,.;:!?])", r"\1", joined).strip()
            if joined:
                sanitized_line = _strip_leaked_internal_prose_tokens(joined)
                if sanitized_line:
                    kept_lines.append(
                        f"{leading_indent}{sanitized_line}" if is_indented_list else sanitized_line
                    )
        if kept_lines:
            kept_paragraphs.append("\n".join(kept_lines))

    cleaned = "\n\n".join(kept_paragraphs).strip("\r\n")
    if not cleaned.strip():
        return ""

    for prefix in _INTERNAL_COACH_META_PREFIXES:
        if cleaned.casefold().startswith(prefix):
            cleaned = cleaned[len(prefix) :].strip()
            break
    return cleaned


def _agentic_practice_completion_guard(
    *,
    content: str,
    tool_events: list[dict[str, Any]],
    message: str,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
    response_language: str | None,
) -> dict[str, str] | None:
    # A formal-plan mutation may quote prior verified checks while outlining
    # work still to do. It does not close a practice card, and must not have
    # its successful plan-save reply replaced by a practice-verification gate.
    if isinstance(coach_context, dict) and coach_context.get("formal_plan_mutation") is True:
        return None
    if not _agentic_practice_verification_context_active(
        message=message,
        current_file=current_file,
        coach_context=coach_context,
    ):
        return None
    if not _claims_verified_practice_completion(content):
        return None
    verification_result = _current_file_practice_verification_result(tool_events)
    if isinstance(verification_result, dict) and verification_result.get("passed") is True:
        return None
    if verification_result is None and isinstance(coach_context, dict) and coach_context.get("completed_training_return_feedback") is True:
        return None

    chinese = _prefers_chinese(response_language)
    if isinstance(verification_result, dict):
        tool_summary = str(verification_result.get("summary") or "").strip()
        tool_next_step = str(verification_result.get("next_step") or "").strip()
        if chinese:
            summary = tool_summary or "\u5f53\u524d\u6587\u4ef6\u7684\u7ec3\u4e60\u9a8c\u8bc1\u8fd8\u6ca1\u901a\u8fc7\u3002"
            next_step = tool_next_step or "\u5148\u6839\u636e\u9a8c\u8bc1\u7ed3\u679c\u4fee\u8865\u5f53\u524d\u6587\u4ef6\uff0c\u7136\u540e\u518d\u9a8c\u8bc1\u4e00\u6b21\u3002"
            content = f"\u6211\u68c0\u67e5\u4e86 IDE \u91cc\u7684\u5f53\u524d\u6587\u4ef6\uff0c\u4f46\u8fd8\u4e0d\u80fd\u628a\u8fd9\u6b21\u52a8\u624b\u7ec3\u4e60\u6807\u8bb0\u4e3a\u901a\u8fc7\u3002\n\n{summary}\n\n{next_step}"
        else:
            summary = tool_summary or "Current-file practice verification did not pass."
            next_step = tool_next_step or "Patch the current file against the verification result, then verify again."
            content = (
                "I checked the active IDE file, but I cannot mark this practice as passed yet.\n\n"
                f"{summary}\n\n{next_step}"
            )
    elif chinese:
        summary = "\u8fd9\u6b21\u7ec3\u4e60\u8fd8\u6ca1\u6709\u53ef\u7528\u7684 current-file verification evidence\u3002"
        next_step = "\u6253\u5f00 implementation file\uff0c\u8fd0\u884c Verify current file\uff0c\u8ba9 Trainer \u68c0\u67e5\u6587\u4ef6\u3001diagnostics \u548c acceptance signals\u3002"
        content = (
            "\u6211\u8fd8\u4e0d\u80fd\u628a\u8fd9\u6b21\u52a8\u624b\u7ec3\u4e60\u6807\u8bb0\u4e3a\u901a\u8fc7\u3002"
            "Trainer \u8fd8\u9700\u8981\u6765\u81ea VS Code \u7684 current-file verification evidence\uff1a"
            "active file\u3001diagnostics \u548c acceptance signals\u3002\n\n"
            f"{next_step}"
        )
    else:
        summary = "Practice is not marked passed yet because current-file verification evidence is missing."
        next_step = "Open the implementation file and run Verify current file so Trainer can check the file, diagnostics, and acceptance signals."
        content = (
            "I cannot mark this hands-on practice as passed yet. The coach still needs current-file "
            "verification evidence from VS Code: the active file, diagnostics, and acceptance signals.\n\n"
            f"{next_step}"
        )
    return {
        "content": content,
        "summary": summary,
        "next_step": next_step,
        "stop_reason": "practice_verification_required",
    }


def _training_record_has_verification_clues(record: Any) -> bool:
    if not isinstance(record, dict):
        return False
    list_keys = (
        "acceptance_criteria", "acceptanceCriteria", "learner_deliverables", "learnerDeliverables",
        "verification_steps", "verificationSteps", "self_check", "selfCheck",
        "expected_symbols", "expectedSymbols", "api_hints", "apiHints",
    )
    for key in list_keys:
        value = record.get(key)
        if isinstance(value, list) and any(str(item or "").strip() for item in value):
            return True
    scalar_keys = (
        "training_card_id", "trainingCardId", "selected_card_id", "selectedCardId",
        "success_signal", "successSignal", "deliverable",
        "problem_statement", "problemStatement", "suggested_workspace_action", "suggestedWorkspaceAction",
    )
    for key in scalar_keys:
        if str(record.get(key) or "").strip():
            return True
    target_skill = str(record.get("target_skill") or record.get("targetSkill") or "").strip().lower()
    return bool(target_skill) and any(
        token in target_skill for token in ("practice", "current-file", "verification")
    )


def _coach_context_has_active_training_card(coach_context: dict[str, Any] | None) -> bool:
    if not isinstance(coach_context, dict):
        return False
    routing_candidates: list[Any] = [
        coach_context.get("active_training_card_routing"),
        coach_context.get("activeTrainingCardRouting"),
    ]
    memory = coach_context.get("memory")
    if isinstance(memory, dict):
        routing_candidates.extend(
            [
                memory.get("active_training_card_routing"),
                memory.get("activeTrainingCardRouting"),
            ]
        )
    for routing in routing_candidates:
        if not isinstance(routing, dict):
            continue
        selected_card = routing.get("selected_card") or routing.get("selectedCard")
        if _training_record_has_verification_clues(selected_card):
            return True
        if str(routing.get("selected_card_id") or routing.get("selectedCardId") or "").strip():
            return True
    return False


def _current_file_has_training_context(current_file: dict[str, object] | None) -> bool:
    if not isinstance(current_file, dict):
        return False
    if _training_record_has_verification_clues(current_file):
        return True
    return any(
        str(current_file.get(key) or "").strip().lower() == "training"
        for key in ("evaluation_source", "source", "mode")
    )


def _current_file_has_visible_content(current_file: dict[str, object] | None) -> bool:
    if not isinstance(current_file, dict):
        return False
    return any(
        str(current_file.get(key) or "").strip()
        for key in ("path", "content", "content_excerpt")
    )


def _agentic_practice_verification_context_active(
    *,
    message: str,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
) -> bool:
    context = extract_coaching_context(message, current_file, coach_context)
    if isinstance(context.get("exercise_prompt"), dict):
        return True

    coaching_state = context.get("coaching_state")
    if isinstance(coaching_state, dict):
        teaching_mode = str(coaching_state.get("teaching_mode") or "").strip().lower()
        if teaching_mode == "practice":
            return True

    if _current_file_has_training_context(current_file):
        return True

    practice_focus_text = " ".join(
        str(value or "")
        for value in (
            message,
            context.get("summary"),
            context.get("current_focus"),
            context.get("next_step_hint"),
        )
    )
    practice_terms_present = _text_has_practice_verification_terms(practice_focus_text)
    if not practice_terms_present:
        return False

    if _current_file_has_visible_content(current_file):
        return True
    if _coach_context_has_active_training_card(coach_context):
        return True
    return False


def _text_has_practice_verification_terms(text: str) -> bool:
    lowered = text.lower()
    return any(
        term in lowered
        for term in ("practice", "training card", "hands-on", "acceptance", "练习", "训练卡片", "验收")
    )


def _claims_verified_practice_completion(content: str) -> bool:
    lowered = content.lower()
    if any(
        phrase in lowered
        for phrase in (
            "not passed",
            "did not pass",
            "does not pass",
            "not verified",
            "cannot mark",
            "can't mark",
            "needs review",
            "need current-file",
            "needs current-file",
            "missing current-file",
            "\u8fd8\u6ca1\u901a\u8fc7",
            "\u4e0d\u80fd\u6807\u8bb0\u4e3a\u901a\u8fc7",
            "\u7f3a\u5c11 current-file",
            "verification evidence",
        )
    ):
        return False
    return any(
        phrase in lowered
        for phrase in (
            "practice passed",
            "you passed",
            "verification passed",
            "practice is verified",
            "verified from the current file",
            "verified by current-file evidence",
            "this passes",
            "meets the acceptance",
            "mark it complete",
            "mark this complete",
            "ready to mark complete",
            "passed the practice",
            "\u5df2\u901a\u8fc7",
            "\u9a8c\u8bc1\u5df2\u901a\u8fc7",
            "\u53ef\u4ee5\u6807\u8bb0\u5b8c\u6210",
        )
    )


def _current_file_practice_verification_result(tool_events: list[dict[str, Any]]) -> dict[str, Any] | None:
    for event in tool_events:
        if str(event.get("type") or "") != "tool_result":
            continue
        name = str(event.get("name") or "")
        result = event.get("result")
        if name == "project_verify" and isinstance(result, dict):
            if str(result.get("action") or "") in {"", "verify_practice"}:
                return result
    return None


def _structured_next_step_from_context(context: dict[str, Any]) -> str:
    adaptation_guide = (
        context.get("project_adaptation_guide")
        if isinstance(context.get("project_adaptation_guide"), dict)
        else context.get("adaptation_guide")
        if isinstance(context.get("adaptation_guide"), dict)
        else {}
    )
    principle_note = (
        context.get("principle_notes")
        if isinstance(context.get("principle_notes"), dict)
        else context.get("principle_note")
        if isinstance(context.get("principle_note"), dict)
        else {}
    )
    project_ideas = (
        [item for item in context.get("project_ideas", []) if isinstance(item, dict)]
        if isinstance(context.get("project_ideas"), list)
        else []
    )
    return _prefer_structured_next_step(
        scenario=str(context.get("scenario") or "general").strip(),
        next_step_hint=_extract_next_step_hint_text(
            context.get("thread_next_step")
            or context.get("resume_hint")
            or context.get("next_step_hint")
        ),
        implementation_guide=(
            context.get("implementation_guide")
            if isinstance(context.get("implementation_guide"), dict)
            else {}
        ),
        adaptation_guide=adaptation_guide,
        principle_note=principle_note,
        project_ideas=project_ideas,
        exercise_prompt=(
            context.get("exercise_prompt")
            if isinstance(context.get("exercise_prompt"), dict)
            else {}
        ),
    )


def _agentic_completion_continuity(
    message: str,
    *,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
    response_language: str | None,
    content: str,
) -> tuple[str, str]:
    context = extract_coaching_context(message, current_file, coach_context)
    chinese = _prefers_chinese(response_language)

    summary_candidates: list[Any] = [
        context.get("thread_summary"),
        context.get("summary"),
        context.get("current_focus"),
        context.get("continuity_summary"),
        context.get("review_queue_summary"),
        context.get("project_summary"),
    ]
    active_thread = context.get("active_thread")
    if isinstance(active_thread, dict):
        summary_candidates.extend(
            [
                active_thread.get("summary"),
                active_thread.get("focus_area"),
                active_thread.get("verified_result"),
            ]
        )
    exercise_prompt = context.get("exercise_prompt")
    if isinstance(exercise_prompt, dict):
        summary_candidates.extend(
            [
                exercise_prompt.get("summary"),
                exercise_prompt.get("prompt"),
                exercise_prompt.get("success_signal"),
            ]
        )
    implementation_guide = context.get("implementation_guide")
    if isinstance(implementation_guide, dict):
        summary_candidates.extend(
            [
                implementation_guide.get("current_step"),
                implementation_guide.get("scope_boundary"),
            ]
        )

    summary = next(
        (
            text
            for text in (_compact_text(candidate, 140) for candidate in summary_candidates)
            if text
        ),
        "",
    )
    if not summary:
        summary = _trim_sentence(content, 140)
    if not summary:
        summary = (
            "This turn is complete; keep the same coaching thread moving."
            if not chinese
            else "\u8fd9\u4e00\u8f6e\u5df2\u7ecf\u6536\u675f\uff0c\u4fdd\u6301\u540c\u4e00\u6761\u6559\u7ec3\u7ebf\u7a0b\u7ee7\u7eed\u5f80\u524d\u8d70\u3002"
        )

    next_step = visible_next_step(content) or _structured_next_step_from_context(context)
    if not next_step and isinstance(active_thread, dict):
        for candidate_key in ("next_step", "blocker", "verified_result"):
            text = _compact_text(active_thread.get(candidate_key), 120)
            if text:
                next_step = text
                break
    if not next_step:
        next_step = _compact_text(context.get("thread_next_step"), 120) or ""
    if not next_step:
        next_step = _compact_text(context.get("resume_hint"), 120) or ""
    # Specific thread hints outrank an unlabelled sentence; the reply's closing instruction
    # still beats the neutral default, and the reply's opening prose is never used.
    if not next_step:
        next_step = closing_action_step(content)
    if not next_step:
        next_step = (
            "Continue from the same thread and verify the smallest concrete result."
            if not chinese
            else "\u6cbf\u7740\u540c\u4e00\u6761\u7ebf\u7a0b\u7ee7\u7eed\uff0c\u5148\u9a8c\u8bc1\u6700\u5c0f\u7684\u5177\u4f53\u7ed3\u679c\u3002"
        )

    return summary, next_step


def _stream_holdback_chars(response_language: str | None) -> int:
    """Keep a minimal 8/12-char tail so truncation retries stay invisible while deltas stream live."""
    return 8 if _prefers_chinese(response_language) else 12


def _prefer_structured_next_step(
    *,
    scenario: str,
    next_step_hint: str,
    implementation_guide: dict[str, object] | None,
    adaptation_guide: dict[str, object] | None,
    principle_note: dict[str, object] | None,
    project_ideas: list[dict[str, object]],
    exercise_prompt: dict[str, object] | None,
) -> str:
    implementation_guide = implementation_guide or {}
    adaptation_guide = adaptation_guide or {}
    principle_note = principle_note or {}
    exercise_prompt = exercise_prompt or {}
    if scenario == "principle":
        value = principle_note.get("follow_up_exercise") or principle_note.get("apply_now")
        if isinstance(value, str) and value.strip():
            return value.strip()
    if next_step_hint:
        return next_step_hint
    value = exercise_prompt.get("prompt")
    if isinstance(value, str) and value.strip():
        return value.strip()
    if scenario == "idea_implementation":
        value = implementation_guide.get("current_step")
        if isinstance(value, str) and value.strip():
            return value.strip()
    if scenario == "project_adaptation":
        value = adaptation_guide.get("first_migration_step")
        if isinstance(value, str) and value.strip():
            return value.strip()
    if scenario == "project_idea" and project_ideas:
        value = project_ideas[0].get("first_step")
        if isinstance(value, str) and value.strip():
            return value.strip()
    return ""


def _extract_next_step_hint_text(value: object | None) -> str:
    if isinstance(value, str) and value.strip():
        return value.strip()
    if isinstance(value, dict):
        for key in ("title", "label", "next_step", "nextStep", "summary"):
            candidate = value.get(key)
            if isinstance(candidate, str) and candidate.strip():
                return candidate.strip()
    return ""


def _sanitize_agentic_continuity_text(value: str, *, field_kind: str = "summary", **_unused: Any) -> str:
    if field_kind == "resume_thread":
        return _visible_model_text(value).strip()
    return _strip_internal_coach_meta(value).strip()


def _agentic_fallback_continuity(
    message: str,
    *,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
    response_language: str | None,
) -> tuple[str, str]:
    context = extract_coaching_context(message, current_file, coach_context)
    chinese = _prefers_chinese(response_language)
    summary = str(
        context.get("thread_summary")
        or context.get("summary")
        or context.get("current_focus")
        or context.get("continuity_summary")
        or context.get("review_queue_summary")
        or ""
    ).strip()
    if not summary:
        summary = (
            "This turn needs a fresh provider retry, but the same thread can continue."
            if not chinese
            else "这轮需要重新连接模型服务，但同一条学习线可以继续。"
        )

    next_step = str(
        _structured_next_step_from_context(context)
        or context.get("thread_next_step")
        or context.get("resume_hint")
        or context.get("next_step")
        or context.get("continuity_summary")
        or context.get("review_queue_summary")
        or ""
    ).strip()
    if not next_step:
        next_step = (
            "Retry from the smallest verified step after checking the provider connection."
            if not chinese
            else "先检查模型连接，再从已验证的最小步骤继续。"
        )
    return summary, next_step


# ---------------------------------------------------------------------------
# Absorbed execution-state, practice-verification & resume helpers
# ---------------------------------------------------------------------------

def _agent_result_visible_text(result: Any) -> str:
    return _visible_model_text(getattr(result, "final_content", "") or "")


def _agentic_has_grounded_resource_evidence(tool_events: list[dict[str, Any]]) -> bool:
    grounded_tool_names = {
        "library_read",
        "project_read",
        "web_fetch",
        "search_learning_materials",
        "search_resources",
        "read_workspace_file",
    }
    for event in tool_events:
        if not isinstance(event, dict):
            continue
        if str(event.get("name") or "").strip() not in grounded_tool_names:
            continue
        if str(event.get("type") or "").strip() == "tool_result":
            if event.get("ok") is False:
                continue
            result = event.get("result")
            if isinstance(result, dict) and result.get("ok") is False:
                continue
        return True
    return False


def _agent_loop_max_steps(
    coach_context: dict[str, Any] | None,
    requested: int | None = None,
) -> int:
    """Resolve the last-resort safety ceiling for one agent turn."""
    _ = coach_context
    if requested is not None:
        return max(1, int(requested))
    from .agent_loop import SAFETY_MAX_STEPS

    return SAFETY_MAX_STEPS


def _practice_verification_arguments(
    *,
    current_file: dict[str, object],
    coach_context: dict[str, Any] | None,
) -> dict[str, Any]:
    criteria: list[str] = []
    expected_symbols: list[str] = []

    def add_unique(target: list[str], value: Any) -> None:
        text = str(value or "").strip()
        if text and text not in target:
            target.append(text)

    def add_list(target: list[str], value: Any) -> None:
        if isinstance(value, list):
            for item in value:
                add_unique(target, item)

    def collect_from_record(record: Any) -> None:
        if not isinstance(record, dict):
            return
        for list_key in (
            "acceptance_criteria", "acceptanceCriteria",
            "learner_deliverables", "learnerDeliverables",
            "verification_steps", "verificationSteps",
            "self_check", "selfCheck", "constraints",
        ):
            add_list(criteria, record.get(list_key))
        for key in (
            "success_signal", "successSignal", "deliverable",
            "problem_statement", "problemStatement",
            "suggested_workspace_action", "suggestedWorkspaceAction",
        ):
            add_unique(criteria, record.get(key))
        for sym_key in ("expected_symbols", "expectedSymbols", "api_hints", "apiHints"):
            add_list(expected_symbols, record.get(sym_key))

    collect_from_record(current_file)
    if isinstance(coach_context, dict):
        collect_from_record(coach_context.get("exercise_prompt"))
        collect_from_record(coach_context)
        routing = coach_context.get("active_training_card_routing") or coach_context.get("activeTrainingCardRouting")
        if isinstance(routing, dict):
            collect_from_record(routing.get("selected_card") or routing.get("selectedCard"))
        memory = coach_context.get("memory")
        if isinstance(memory, dict):
            routing = memory.get("active_training_card_routing") or memory.get("activeTrainingCardRouting")
            if isinstance(routing, dict):
                collect_from_record(routing.get("selected_card") or routing.get("selectedCard"))
            ledger = memory.get("training_event_ledger") or memory.get("trainingEventLedger")
            if isinstance(ledger, list):
                for item in ledger[-4:]:
                    collect_from_record(item)

    return {
        "acceptance_criteria": criteria[:12],
        "expected_symbols": expected_symbols[:12],
        "max_evidence": 8,
    }


def _learner_file_name(file_path: str | None) -> str | None:
    """The file as the learner names it, never the absolute path the host sends."""
    if not file_path:
        return None
    name = file_path.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1].strip()
    return name or None


def _practice_verification_requested_or_claimed(*, message: str, content: str) -> bool:
    if _claims_verified_practice_completion(content):
        return True
    lowered = message.lower()
    return any(
        phrase in lowered
        for phrase in (
            "can i mark", "mark it", "mark this", "verify", "verification",
            "passed", "complete", "done", "review my practice",
            "验证", "核验", "验收", "通过", "完成",
            "评估我的练习", "评审我的练习", "检查我的训练",
        )
    )


async def _maybe_auto_verify_practice_current_file(
    *,
    registry: Any,
    context: Any,
    tool_events: list[dict[str, Any]],
    message: str,
    content: str,
    current_file: dict[str, object] | None,
    coach_context: dict[str, Any] | None,
) -> list[dict[str, Any]]:
    if isinstance(coach_context, dict) and coach_context.get("completed_training_return_feedback") is True:
        return []
    if _current_file_practice_verification_result(tool_events) is not None:
        return []
    if not _agentic_practice_verification_context_active(
        message=message,
        current_file=current_file,
        coach_context=coach_context,
    ):
        return []
    if not _practice_verification_requested_or_claimed(message=message, content=content):
        return []
    if not isinstance(current_file, dict):
        return []
    file_content = current_file.get("content") or current_file.get("content_excerpt") or ""
    if not str(file_content).strip():
        return []
    arguments = _practice_verification_arguments(
        current_file=current_file,
        coach_context=coach_context,
    )
    if not arguments.get("acceptance_criteria") and not arguments.get("expected_symbols"):
        return []

    tool_id = "auto_project_verify_practice"
    verify_args = {"action": "verify_practice", **arguments}
    tool_call = {
        "type": "tool_call",
        "id": tool_id,
        "name": "project_verify",
        "arguments": verify_args,
        "step": "auto",
        "auto": True,
    }
    tool_result = await registry.invoke(context, "project_verify", verify_args)
    return [
        tool_call,
        {
            "type": "tool_result",
            "id": tool_id,
            "name": "project_verify",
            "ok": bool(tool_result.get("ok")) if isinstance(tool_result, dict) else False,
            "result": tool_result,
            "step": "auto",
            "auto": True,
        },
    ]


def _normalize_visible_resume_thread_text(text: str, *, chinese: bool) -> str:
    normalized = _strip_internal_coach_meta(text).strip()
    if not normalized:
        return ""
    if chinese:
        return re.sub(r"(下一步[:：]\s*){2,}", "下一步：", normalized).strip()
    return re.sub(r"(?i)(Next step:\s*){2,}", "Next step: ", normalized).strip()
