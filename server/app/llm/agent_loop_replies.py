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
    return ""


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
