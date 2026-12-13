"""Text sanitization for provider responses (§五十二).

Handles reasoning-block stripping, provider control marker removal, and
visible-text normalization. Model replies are passed through as written:
no script, wording, or language heuristic inspects or rewrites them.
"""

from __future__ import annotations

import json
import re
from typing import Any

from .assessment import _as_mapping

_HARD_MOJIBAKE_MARKERS = ("\ufffd", "\ue000", "\ue1ec", "\u951f\u65a4\u62f7")
_GBK_MOJIBAKE_MARKERS = (
    "锟", "闂", "濠", "閻", "缂", "鈧", "鐢", "鍙", "鏂",
    "瀹", "涓", "浣", "璇", "骞", "搴", "绠", "鎴", "灏",
    "鏄", "杩", "鍏", "鐩", "閸", "鐠", "娑",
)
_MOJIBAKE_FALLBACK_MARKERS = (*_HARD_MOJIBAKE_MARKERS, *_GBK_MOJIBAKE_MARKERS)
_LATIN1_MOJIBAKE_PATTERN = re.compile(
    r"(?:[\u00C2\u00C3\u00C4\u00C5\u00C6\u00C7\u00C8\u00C9\u00CF\u00D0"
    r"\u00E2\u00E3\u00E4\u00E5\u00E6\u00E7\u00E8\u00E9\u00EF\u00F0]"
    r"[\u0080-\u00BF]{1,2}){2,}"
)
#: ``<think>``, ``<thinking>``, ``<thought>``, and MiniMax's ``<mm:think>`` are reasoning blocks.
_THINK_TAG_NAME = r"(?:mm:)?(?:think(?:ing)?|thought)"
_THINK_BLOCK_PATTERN = re.compile(
    rf"<(?P<think_tag>{_THINK_TAG_NAME})\b[^>]*>.*?</(?P=think_tag)\s*>", re.IGNORECASE | re.DOTALL
)
# A stream cut mid-reasoning leaves the opening tag without its closing tag.
# Dropping only the tag would publish the raw chain-of-thought as coaching
# text, so an unclosed block consumes everything to the end of the reply.
_OPEN_THINK_BLOCK_PATTERN = re.compile(
    rf"<{_THINK_TAG_NAME}\b[^>]*>.*\Z", re.IGNORECASE | re.DOTALL
)
_THINK_TAG_PATTERN = re.compile(rf"</?{_THINK_TAG_NAME}\b[^>]*>", re.IGNORECASE | re.DOTALL)
_THINK_OPEN_TAG_PATTERN = re.compile(rf"<({_THINK_TAG_NAME})\b[^>]*>", re.IGNORECASE | re.DOTALL)
_THINK_CLOSE_TAG_PATTERN = re.compile(rf"</{_THINK_TAG_NAME}\s*>", re.IGNORECASE | re.DOTALL)
# Provider-internal protocol that must never reach the learner. MiniMax models put
# ``]<]minimax[>[`` in front of special tokens; when they try to call a tool on a request that
# carries none, the attempt arrives as content (seen with a real model on 2026-11-28:
# ``]<]minimax[>[<tool_call><mm:think>Let me read payments.py…</mm:think>]<]minimax[>[…``).
_PROVIDER_CONTROL_MARKER_PATTERN = re.compile(
    r"\]\s*<\]\s*minimax\s*\[>\s*\[", re.IGNORECASE | re.DOTALL,
)
_PSEUDO_TOOL_CALL_BLOCK_PATTERN = re.compile(
    r"<tool_call\b[^>]*>.*?(?:</tool_call\s*>|$)", re.IGNORECASE | re.DOTALL,
)
_PSEUDO_TOOL_CALL_TAG_PATTERN = re.compile(r"</?tool_call\b[^>]*>", re.IGNORECASE | re.DOTALL)
_PSEUDO_TOOL_CALL_OPEN_PATTERN = re.compile(r"<tool_call\b[^>]*>", re.IGNORECASE | re.DOTALL)
_PSEUDO_TOOL_CALL_CLOSE_PATTERN = re.compile(r"</tool_call\s*>", re.IGNORECASE | re.DOTALL)
# DeepSeek V3/V4 DSML markup leaked as content when a relay omits OpenAI tool_call parsing:
# ``<｜DSML｜ calls><｜DSML｜ invoke name="project_read"><｜DSML｜ parameter name="path" string="true">...</｜DSML｜ parameter></｜DSML｜ invoke></｜DSML｜ calls>``
_DSML_BAR = r"[|\uff5c\u2502]"
_DSML_OPEN_CALLS_PATTERN = re.compile(
    rf"<\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*(?:function_)?calls\b[^>]*>",
    re.IGNORECASE,
)
_DSML_CLOSE_CALLS_PATTERN = re.compile(
    rf"</\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*(?:function_)?calls\s*>",
    re.IGNORECASE,
)
_DSML_INVOKE_OPEN_PATTERN = re.compile(
    rf"<\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*invoke\b[^>]*>",
    re.IGNORECASE,
)
_DSML_INVOKE_CLOSE_PATTERN = re.compile(
    rf"</\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*invoke\s*>",
    re.IGNORECASE,
)
_DSML_INVOKE_BLOCK_PATTERN = re.compile(
    rf"<\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*invoke\s+([^>]*)>(.*?)</\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*invoke\s*>",
    re.IGNORECASE | re.DOTALL,
)
_DSML_PARAM_BLOCK_PATTERN = re.compile(
    rf"<\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*parameter\s+([^>]*)>(.*?)</\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*parameter\s*>",
    re.IGNORECASE | re.DOTALL,
)
_DSML_ATTR_PATTERN = re.compile(r"""([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')""")
_DSML_FULL_BLOCK_PATTERN = re.compile(
    rf"<\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*(?:(?:function_)?calls|invoke)\b[^>]*>.*?(?:</\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*(?:(?:function_)?calls|invoke)\s*>|\Z)",
    re.IGNORECASE | re.DOTALL,
)
_DSML_ANY_TAG_PATTERN = re.compile(
    rf"</?\s*{_DSML_BAR}\s*DSML\s*{_DSML_BAR}\s*[^>]*>",
    re.IGNORECASE | re.DOTALL,
)
#: A gateway puts this sentence where a model message has no content of its own — a step that only
#: calls a tool. It is protocol, not text. Left alone it entered the history, and the next turn the
#: model echoed it as the last line of a reply (seen with a real model on 2026-11-28).
PROVIDER_EMPTY_CONTENT_SENTINEL = "[System: Empty message content sanitised to satisfy protocol]"
_PROVIDER_SENTINEL_PATTERN = re.compile(re.escape(PROVIDER_EMPTY_CONTENT_SENTINEL), re.IGNORECASE)
#: Canonical spellings whose beginning may be split across two stream chunks.
_PROTOCOL_TOKEN_PREFIXES = (
    "<think", "</think", "<thinking", "</thinking", "<thought", "</thought",
    "<mm:think", "</mm:think", "<mm:thinking", "</mm:thinking", "<mm:thought", "</mm:thought",
    "]<]minimax[>[", "<tool_call", "</tool_call",
    "<\uff5cdsml", "< \uff5c dsml", "<|dsml", "< | dsml",
    "</\uff5cdsml", "</ \uff5c dsml", "</|dsml", "</ | dsml",
    PROVIDER_EMPTY_CONTENT_SENTINEL,
)
_CLOSE_TAG_TAIL_LIMIT = 32
_DSML_CLOSE_TAIL = 36
_UNCLOSED_PROTOCOL_OPEN_TAG_PATTERN = re.compile(
    r"</?(?:(?:mm:)?(?:think(?:ing)?|thought)|tool_call|\s*[|\uff5c\u2502]\s*dsml\b)[^>]*$",
    re.IGNORECASE,
)
# Hold back any trailing partial DSML opener/closer regardless of arbitrary whitespace
# around the vertical bar (e.g. "<| ", "<  |", "< | DS", "</ | D") across SSE chunk splits.
_DSML_TRAILING_PARTIAL_PATTERN = re.compile(
    r"</?\s*(?:[|\uff5c\u2502]\s*(?:d(?:s(?:m(?:l(?:\s*[|\uff5c\u2502]?)?)?)?)?)?)?$",
    re.IGNORECASE,
)
_VISIBLE_MODEL_PUNCTUATION_MAP = str.maketrans({"…": "...", "\u2013": "-", "\u2014": "-"})

_CJK_CHAR_PATTERN = re.compile(r"[\u3400-\u9fff]")


def _contains_cjk(text: str | None) -> bool:
    if not text:
        return False
    return bool(_CJK_CHAR_PATTERN.search(text))


def _looks_like_mojibake_text(value: object) -> bool:
    text = str(value or "")
    if not text:
        return False
    if any(marker in text for marker in _HARD_MOJIBAKE_MARKERS):
        return True
    if _LATIN1_MOJIBAKE_PATTERN.search(text):
        return True
    # Single characters like "浣", "璇", "灏", "娑" appear in legitimate Chinese
    # text; require at least 2 distinct GBK-as-UTF-8 markers to flag mojibake.
    return sum(1 for marker in _GBK_MOJIBAKE_MARKERS if marker in text) >= 2


def _parse_dsml_attrs(raw_attrs: str) -> dict[str, str]:
    attrs: dict[str, str] = {}
    for match in _DSML_ATTR_PATTERN.finditer(raw_attrs or ""):
        key = match.group(1).strip().lower()
        val = match.group(2) if match.group(2) is not None else (match.group(3) or "")
        attrs[key] = val
    return attrs


def extract_dsml_tool_calls(text: object | None) -> list[dict[str, Any]]:
    """Extract tool calls encoded in DeepSeek DSML markup when a relay leaks them into content."""
    if not isinstance(text, str) or "dsml" not in text.lower():
        return []
    calls: list[dict[str, Any]] = []
    for idx, invoke_match in enumerate(_DSML_INVOKE_BLOCK_PATTERN.finditer(text), start=1):
        invoke_attrs = _parse_dsml_attrs(invoke_match.group(1))
        name = str(invoke_attrs.get("name") or "").strip()
        if not name:
            continue
        body = invoke_match.group(2) or ""
        params: dict[str, Any] = {}
        for param_match in _DSML_PARAM_BLOCK_PATTERN.finditer(body):
            param_attrs = _parse_dsml_attrs(param_match.group(1))
            param_name = str(param_attrs.get("name") or "").strip()
            if not param_name:
                continue
            raw_val = param_match.group(2)
            is_string = param_attrs.get("string", "true").strip().lower() != "false"
            if is_string:
                params[param_name] = raw_val
            else:
                stripped = raw_val.strip()
                try:
                    params[param_name] = json.loads(stripped)
                except (ValueError, TypeError):
                    params[param_name] = raw_val
        calls.append(
            {
                "id": f"dsml_call_{idx}",
                "name": name,
                "arguments": json.dumps(params, ensure_ascii=False),
            }
        )
    return calls


def _strip_provider_control_markers(text: str) -> str:
    if not text:
        return ""
    cleaned = _PROVIDER_CONTROL_MARKER_PATTERN.sub("", text)
    cleaned = _PSEUDO_TOOL_CALL_BLOCK_PATTERN.sub("", cleaned)
    cleaned = _PSEUDO_TOOL_CALL_TAG_PATTERN.sub("", cleaned)
    if "dsml" in cleaned.lower():
        cleaned = _DSML_FULL_BLOCK_PATTERN.sub("", cleaned)
        cleaned = _DSML_ANY_TAG_PATTERN.sub("", cleaned)
    return cleaned.strip()


def _strip_reasoning_blocks(text: str) -> str:
    if not text:
        return ""
    cleaned = _PROVIDER_SENTINEL_PATTERN.sub("", text)
    cleaned = _THINK_BLOCK_PATTERN.sub("", cleaned)
    cleaned = _OPEN_THINK_BLOCK_PATTERN.sub("", cleaned)
    cleaned = _THINK_TAG_PATTERN.sub("", cleaned)
    return _strip_provider_control_markers(cleaned)


def _visible_model_text(value: object | None) -> str:
    if not isinstance(value, str):
        return ""
    return _strip_reasoning_blocks(value).translate(_VISIBLE_MODEL_PUNCTUATION_MAP)

def _compact_visible_text(value: object | None, limit: int = 220) -> str:
    visible = _visible_model_text(value)
    normalized = " ".join(visible.split()).strip()
    if len(normalized) <= limit:
        return normalized
    return f"{normalized[: max(0, limit - 1)].rstrip()}..."


def _has_hidden_reasoning(value: object | None) -> bool:
    if isinstance(value, str):
        return bool(value.strip()) and bool(_THINK_TAG_PATTERN.search(value)) and not _visible_model_text(value)
    if isinstance(value, list):
        return any(_has_hidden_reasoning(item) for item in value)

    record = _as_mapping(value) or {}

    for field_name in (
        "reasoning",
        "reasoning_content",
        "reasoningContent",
        "thinking",
        "thinking_content",
        "thinkingContent",
    ):
        field_value = record.get(field_name, getattr(value, field_name, None))
        if isinstance(field_value, str) and field_value.strip():
            return True
        if isinstance(field_value, (dict, list)) and field_value:
            return True

    if str(record.get("type", getattr(value, "type", "")) or "").strip().lower() in {
        "reasoning",
        "thinking",
    }:
        return True
    if record.get("thought", getattr(value, "thought", None)) is True and str(
        record.get("text", getattr(value, "text", "")) or ""
    ).strip():
        return True

    for field_name in ("content", "output", "parts", "text"):
        field_value = record.get(field_name, getattr(value, field_name, None))
        if isinstance(field_value, (dict, list)) and _has_hidden_reasoning(field_value):
            return True
        if isinstance(field_value, str) and _has_hidden_reasoning(field_value):
            return True
    return False


def _protocol_prefix_start(text: str) -> int | None:
    """Start of a trailing fragment that may be the beginning of a tag or provider marker.

    A tag or marker can be split across two stream chunks. Whatever might still turn into one
    stays in the buffer; everything before it is released.
    """
    lowered = text.lower()
    best: int | None = None
    unclosed = _UNCLOSED_PROTOCOL_OPEN_TAG_PATTERN.search(text)
    if unclosed is not None:
        best = unclosed.start()
    dsml_partial = _DSML_TRAILING_PARTIAL_PATTERN.search(text)
    if dsml_partial is not None and dsml_partial.group(0):
        start = dsml_partial.start()
        if best is None or start < best:
            best = start
    for token in _PROTOCOL_TOKEN_PREFIXES:
        for length in range(len(token), 0, -1):
            if lowered.endswith(token[:length].lower()):
                start = len(text) - length
                if best is None or start < best:
                    best = start
                break
    return best


def _prefers_chinese(response_language: str | None) -> bool:
    return bool(response_language and response_language.lower().startswith("zh"))


def extract_think_blocks_text(value: object | None) -> str:
    """Extract inner text of ``<think>`` / ``<mm:think>`` blocks without leaking tags."""
    if not isinstance(value, str) or not value:
        return ""
    parts: list[str] = []
    pos = 0
    for match in _THINK_BLOCK_PATTERN.finditer(value):
        raw_block = match.group(0)
        inner = _THINK_OPEN_TAG_PATTERN.sub("", raw_block, count=1)
        inner = _THINK_CLOSE_TAG_PATTERN.sub("", inner, count=1)
        if inner:
            parts.append(inner)
        pos = match.end()
    remainder = value[pos:]
    open_match = _THINK_OPEN_TAG_PATTERN.search(remainder)
    if open_match:
        tail = remainder[open_match.end() :]
        if tail:
            parts.append(tail)
    return "".join(parts).strip()


class ReasoningBlockFilter:
    """Keeps reasoning and provider protocol out of the visible stream.

    Hidden: ``<think>`` / ``<mm:think>`` blocks, the MiniMax control marker ``]<]minimax[>[``,
    and ``<tool_call>`` blocks — a model that tries to call a tool on a request that carries none
    sends the attempt as content. Text before a hidden construct is released at once; a construct
    split across chunks is held until its rest arrives.
    """

    def __init__(self) -> None:
        self._buffer = ""
        self._inside_think = False
        self._think_close_pattern: re.Pattern[str] = _THINK_CLOSE_TAG_PATTERN
        self._inside_tool_call = False
        self._inside_dsml: str | None = None
        self._reasoning_chunks: list[str] = []
        self._captured_dsml_chunks: list[str] = []

    def push(self, chunk: str) -> str:
        self._buffer += chunk
        return self._drain(final=False)

    def flush(self) -> str:
        buffered = self._drain(final=True)
        self._buffer = ""
        return buffered

    def consume_reasoning(self) -> str:
        """Drain any reasoning text captured from ``<think>`` blocks since the last call."""
        if not self._reasoning_chunks:
            return ""
        text = "".join(self._reasoning_chunks)
        self._reasoning_chunks.clear()
        return text

    def consume_captured_tool_calls(self) -> list[dict[str, Any]]:
        """Parse and drain any DSML tool-call blocks withheld from the visible stream."""
        if not self._captured_dsml_chunks:
            return []
        raw = "".join(self._captured_dsml_chunks)
        self._captured_dsml_chunks.clear()
        return extract_dsml_tool_calls(raw)

    @staticmethod
    def _tail(text: str, length: int) -> str:
        return text[-length:] if len(text) > length else text

    @staticmethod
    def _close_tag_tail(text: str, max_len: int = _CLOSE_TAG_TAIL_LIMIT) -> str:
        lt = text.rfind("<")
        if lt < 0:
            return ""
        tail = text[lt:]
        if len(tail) > max_len or ">" in tail:
            return ""
        return tail if len(tail) == 1 or tail.startswith("</") else ""

    def _drain(self, *, final: bool) -> str:
        emitted: list[str] = []

        while self._buffer:
            if self._inside_dsml is not None:
                close_pattern = (
                    _DSML_CLOSE_CALLS_PATTERN
                    if self._inside_dsml == "calls"
                    else _DSML_INVOKE_CLOSE_PATTERN
                )
                close_match = close_pattern.search(self._buffer)
                if close_match:
                    self._captured_dsml_chunks.append(self._buffer[: close_match.end()])
                    self._buffer = self._buffer[close_match.end() :]
                    self._inside_dsml = None
                    continue
                if final:
                    self._captured_dsml_chunks.append(self._buffer)
                    self._buffer = ""
                else:
                    keep = self._tail(self._buffer, _DSML_CLOSE_TAIL)
                    emit_len = len(self._buffer) - len(keep)
                    if emit_len > 0:
                        self._captured_dsml_chunks.append(self._buffer[:emit_len])
                    self._buffer = keep
                break

            if self._inside_tool_call:
                close_match = _PSEUDO_TOOL_CALL_CLOSE_PATTERN.search(self._buffer)
                if close_match:
                    self._buffer = self._buffer[close_match.end() :]
                    self._inside_tool_call = False
                    continue
                # Still inside the block: keep only what could be the start of its closing tag.
                self._buffer = "" if final else self._close_tag_tail(self._buffer)
                break

            if self._inside_think:
                close_match = self._think_close_pattern.search(self._buffer)
                if close_match:
                    if close_match.start() > 0:
                        self._reasoning_chunks.append(self._buffer[: close_match.start()])
                    self._buffer = self._buffer[close_match.end() :]
                    self._inside_think = False
                    self._think_close_pattern = _THINK_CLOSE_TAG_PATTERN
                    continue
                if final:
                    if self._buffer:
                        self._reasoning_chunks.append(self._buffer)
                    self._buffer = ""
                else:
                    keep = self._close_tag_tail(self._buffer)
                    emit_len = len(self._buffer) - len(keep)
                    if emit_len > 0:
                        self._reasoning_chunks.append(self._buffer[:emit_len])
                    self._buffer = keep
                break

            found: list[tuple[int, str, re.Match[str]]] = []
            for kind, pattern in (
                ("block", _THINK_BLOCK_PATTERN),
                ("open", _THINK_OPEN_TAG_PATTERN),
                ("close", _THINK_CLOSE_TAG_PATTERN),
                ("marker", _PROVIDER_CONTROL_MARKER_PATTERN),
                ("sentinel", _PROVIDER_SENTINEL_PATTERN),
                ("tool", _PSEUDO_TOOL_CALL_OPEN_PATTERN),
                ("tool_close", _PSEUDO_TOOL_CALL_CLOSE_PATTERN),
                ("dsml_calls", _DSML_OPEN_CALLS_PATTERN),
                ("dsml_invoke", _DSML_INVOKE_OPEN_PATTERN),
                ("dsml_close", _DSML_ANY_TAG_PATTERN),
            ):
                match = pattern.search(self._buffer)
                if match:
                    found.append((match.start(), kind, match))
            if found:
                start, kind, match = min(found, key=lambda item: item[0])
                emitted.append(self._buffer[:start])
                if kind == "block":
                    raw_block = match.group(0)
                    inner = _THINK_OPEN_TAG_PATTERN.sub("", raw_block, count=1)
                    inner = _THINK_CLOSE_TAG_PATTERN.sub("", inner, count=1)
                    if inner:
                        self._reasoning_chunks.append(inner)
                elif kind in {"dsml_calls", "dsml_invoke"}:
                    self._captured_dsml_chunks.append(match.group(0))
                self._buffer = self._buffer[match.end() :]
                if kind == "open":
                    self._inside_think = True
                    opened_tag = match.group(1)
                    self._think_close_pattern = re.compile(
                        rf"</{re.escape(opened_tag)}\s*>", re.IGNORECASE | re.DOTALL
                    )
                elif kind == "tool":
                    self._inside_tool_call = True
                elif kind == "dsml_calls":
                    self._inside_dsml = "calls"
                elif kind == "dsml_invoke":
                    self._inside_dsml = "invoke"
                continue

            # Nothing hidden in the buffer: release it, but hold a trailing fragment that may
            # still become a tag or marker. At the end of the stream a fragment is just text.
            hold = None if final else _protocol_prefix_start(self._buffer)
            if hold is None:
                emitted.append(self._buffer)
                self._buffer = ""
            elif hold > 0:
                emitted.append(self._buffer[:hold])
                self._buffer = self._buffer[hold:]
            break

        return "".join(emitted)


_REASONING_FIELD_NAMES = (
    "reasoning_content", "reasoningContent", "reasoning", "thinking",
    "reasoning_summary", "reasoningSummary", "thought", "thoughts",
    "reasoning_details", "reasoningDetails",
)


def _read_reasoning_attr(source: Any, name: str) -> Any:
    if isinstance(source, dict):
        return source.get(name)
    val = getattr(source, name, None)
    if val is not None:
        return val
    extra = getattr(source, "model_extra", None)
    if not isinstance(extra, dict):
        extra = getattr(source, "__pydantic_extra__", None)
    if isinstance(extra, dict):
        return extra.get(name)
    return None


def _stringify_reasoning_value(value: Any) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        for key in ("text", "summary", "content", "thinking", "reasoning"):
            inner = value.get(key)
            if isinstance(inner, str) and inner:
                return inner
        return ""
    if isinstance(value, list):
        parts: list[str] = []
        for item in value:
            piece = _stringify_reasoning_value(item)
            if piece:
                parts.append(piece)
        return "".join(parts)
    return ""


def extract_reasoning_field_text(source: Any) -> str:
    """Extract incremental or final reasoning text from any OpenAI-compatible delta/message."""
    if source is None:
        return ""
    for field_name in _REASONING_FIELD_NAMES:
        val = _read_reasoning_attr(source, field_name)
        if val is None or isinstance(val, bool):
            continue
        extracted = _stringify_reasoning_value(val)
        if extracted:
            return extracted
    return ""
