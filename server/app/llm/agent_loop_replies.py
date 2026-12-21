"""Reply-shaping helpers of the coach agent loop.

One small record and three pure functions: how the parts of a reply that an
interjection reopened are joined, and how a finished reply's unstreamed tail is
emitted exactly once. Kept apart from the loop, which has all it can hold.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .agent_loop import AgentStep


@dataclass
class ReopenedAnswer:
    """A finished answer that an interjection reopened.

    The exchange an interjection opens is the model's next call. When that
    call cannot run to a reply — no step is left, or the model fails on it —
    the turn ends on this answer rather than on a recovery message, and the
    interjections are left marked unread.
    """

    text: str
    interjections: list[str]
    previous_step: AgentStep | None


def joined_reply(before: str, more: str) -> str:
    """Two finished parts of one reply, as the learner reads them in order.

    A lone part is returned as it was written.
    """

    if not before.strip():
        return more
    if not more.strip():
        return before
    return f"{before.strip()}\n\n{more.strip()}"


_PUNCT_NORMALIZE_MAP = str.maketrans({"…": "...", "\u2013": "-", "\u2014": "-"})


def _index_after_normalized_prefix(raw_text: str, normalized_prefix: str) -> int | None:
    """Return index in ``raw_text`` right after ``normalized_prefix`` matches after punctuation folding."""
    if not normalized_prefix:
        return 0
    buf: list[str] = []
    target_len = len(normalized_prefix)
    for idx, ch in enumerate(raw_text):
        buf.append(ch.translate(_PUNCT_NORMALIZE_MAP))
        joined = "".join(buf)
        if len(joined) >= target_len:
            return idx + 1 if joined == normalized_prefix else None
    return None


def unstreamed_suffix(assistant_text: str, streamed_text: str) -> str:
    """The tail of a finished reply that the provider never sent as a delta.

    The provider may omit a tail in its delta sequence and only include it in
    the final frame. A provider may also normalize whitespace/punctuation on
    text already streamed: never take the whole reply again — only a genuine
    unstreamed suffix.
    """

    if not streamed_text:
        return assistant_text
    if assistant_text.startswith(streamed_text):
        return assistant_text[len(streamed_text) :]
    stripped_streamed = streamed_text.strip()
    stripped_final = assistant_text.strip()
    if stripped_streamed and stripped_final.startswith(stripped_streamed):
        idx = assistant_text.find(stripped_streamed)
        return assistant_text[idx + len(stripped_streamed) :] if idx >= 0 else ""
    norm_streamed = stripped_streamed.translate(_PUNCT_NORMALIZE_MAP)
    if norm_streamed:
        leading_ws = len(assistant_text) - len(assistant_text.lstrip())
        end_rel = _index_after_normalized_prefix(stripped_final, norm_streamed)
        if end_rel is not None:
            return assistant_text[leading_ws + end_rel :]
    return ""


TRUNCATION_CONTINUATION_PROMPT = (
    "<system-reminder>\n"
    "Your previous response was cut off before completion. Continue seamlessly from "
    "the exact cutoff point: do not repeat already-written text or restart from the "
    "beginning, close any open Markdown/LaTeX/code blocks cleanly, and finish the answer.\n"
    "</system-reminder>"
)


def _has_cjk(text: str) -> bool:
    return any("\u3400" <= ch <= "\u9fff" for ch in text)


def dedup_continuation_overlap(
    existing: str,
    continuation: str,
    *,
    max_window: int = 160,
) -> str:
    """Trim accidental suffix/prefix repetition when resuming a cut-off reply."""
    if not existing or not continuation:
        return continuation

    window = min(len(existing), len(continuation), max_window)
    for k in range(window, 1, -1):
        candidate = continuation[:k]
        if existing.endswith(candidate):
            if k >= 4 or _has_cjk(candidate):
                return continuation[k:]

    # Also catch continuations that start with a stray newline/space before
    # repeating the tail of the cut-off sentence.
    stripped = continuation.lstrip(" \t\r\n")
    if stripped and len(stripped) < len(continuation):
        swindow = min(len(existing), len(stripped), max_window)
        for k in range(swindow, 1, -1):
            candidate = stripped[:k]
            if existing.endswith(candidate):
                if k >= 6 or (k >= 2 and _has_cjk(candidate)):
                    return stripped[k:]

    if existing.endswith(" ") and continuation.startswith(" "):
        return continuation[1:]
    return continuation


def stitch_continuation(existing: str, continuation: str) -> tuple[str, str]:
    """Join a seamless continuation onto ``existing``, returning ``(combined, delta)``."""
    if not existing:
        return continuation, continuation
    if not continuation:
        return existing, ""
    delta = dedup_continuation_overlap(existing, continuation)
    return f"{existing}{delta}", delta


def suffix_text_events(missing_text: str, *, direct: bool, safe: bool) -> list[dict[str, Any]]:
    """That tail as stream events, under the contract of the stream it ends."""

    if not missing_text:
        return []
    if direct:
        return [{"type": "text", "delta": missing_text}]
    event: dict[str, Any] = {"type": "text", "delta": missing_text}
    if safe:
        event["safe_to_stream"] = True
    return [event]


def clip_before_trainer_image_ref(visible: str) -> str:
    """Hold back complete or partial ``![...](trainer-image://...)`` refs until final resolution."""
    scheme = "trainer-image://"
    if scheme in visible:
        cut_idx = visible.find(scheme)
        bang_idx = visible.rfind("![", 0, cut_idx)
        return visible[: bang_idx if bang_idx >= 0 else cut_idx].rstrip()
    bang_idx = visible.rfind("![")
    if bang_idx >= 0:
        tail = visible[bang_idx:]
        if ")" not in tail:
            if "](" in tail:
                url_part = tail.split("](", 1)[1].lstrip()
                if not url_part or scheme.startswith(url_part):
                    return visible[:bang_idx].rstrip()
            elif len(tail) <= 96:
                return visible[:bang_idx].rstrip()
    for prefix_len in range(min(len(visible), len(scheme) - 1), 6, -1):
        if visible.endswith(scheme[:prefix_len]):
            return visible[:-prefix_len].rstrip()
    return visible
