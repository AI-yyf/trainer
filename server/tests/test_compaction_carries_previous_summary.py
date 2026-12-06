"""Regression: a chained compaction must carry the previous summary forward.

``compact_history`` summarizes ``history[leading:cut]``, which still holds the
previous ``name="compaction"`` message, but no extractor reads a system message,
so the earlier summary was erased. By the third compaction the new summary was
an empty shell (``## Goal`` / ``Continue the live coaching thread.``) and every
sandbox path, tool outcome and next step recorded before the first compaction was
gone.
"""

from __future__ import annotations

from typing import Any

from app.llm.agent_loop import _tool_message
from app.llm.harness import (
    COMPACTION_CARRIED_CONTEXT_CHARS,
    COMPACTION_SUMMARY_PREAMBLE,
    compact_history,
    structured_compaction_summary,
)

MARKER_PATH = "/sandbox/EARLY-MARKER-001"


def _user(text: str) -> dict[str, Any]:
    return {"role": "user", "content": text}


def _assistant(text: str, tool_calls: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    message: dict[str, Any] = {"role": "assistant", "content": text}
    if tool_calls:
        message["tool_calls"] = [
            {
                "id": str(call.get("id") or ""),
                "type": "function",
                "function": {"name": str(call.get("name") or ""), "arguments": "{}"},
            }
            for call in tool_calls
        ]
    return message


def _history_with_early_tool_evidence() -> list[dict[str, Any]]:
    history: list[dict[str, Any]] = [{"role": "system", "content": "You are Trainer."}]
    history.append(_user("Organize the sandbox notes."))
    history.append(_assistant("", [{"id": "w1", "name": "write_sandbox_file"}]))
    history.append(
        _tool_message("w1", "write_sandbox_file", {"ok": True, "path": MARKER_PATH})
    )
    history.append(_assistant("Wrote the note."))
    for index in range(6):
        history.append(_user(f"follow-up {index} " + ("q" * 400)))
        history.append(_assistant("a" * 400))
    history.append(_user("latest request"))
    history.append(_assistant("latest reply"))
    return history


def _grow(history: list[dict[str, Any]], label: str) -> None:
    for index in range(6):
        history.append(_user(f"{label} {index} " + ("q" * 400)))
        history.append(_assistant("a" * 400))
    history.append(_user(f"{label} latest request"))
    history.append(_assistant(f"{label} latest reply"))


def test_chained_compaction_keeps_the_previous_summary() -> None:
    history = _history_with_early_tool_evidence()
    prefix_before = dict(history[0])

    first = compact_history(
        history,
        extra={"current_focus": "sandbox notes"},
        keep_recent_tokens=200,
        force=True,
    )
    assert first is not None
    assert MARKER_PATH in first.summary

    _grow(history, "second round")
    second = compact_history(
        history,
        extra={"current_focus": "sandbox notes"},
        keep_recent_tokens=200,
        force=True,
    )

    assert second is not None
    assert "## Earlier Compacted Context" in second.summary
    assert MARKER_PATH in second.summary
    # The prior summary is folded into the new one, never stacked as a second
    # compaction message, and the immutable prefix is untouched.
    assert len([item for item in history if item.get("name") == "compaction"]) == 1
    assert history[0] == prefix_before


def test_first_compaction_has_no_carried_section() -> None:
    summary = structured_compaction_summary(
        [_user("Explain the boundary."), _assistant("Here is the boundary.")],
        extra={"thread_summary": "Explain the boundary."},
    )

    assert "## Earlier Compacted Context" not in summary


def test_carried_context_is_bounded_and_drops_the_oldest_tail() -> None:
    head = "## Goal\nKEEP-HEAD-MARKER\n" + ("x" * 200)
    tail = "OLDEST-TAIL-MARKER"
    prior_summary = head + ("y" * (COMPACTION_CARRIED_CONTEXT_CHARS + 2_000)) + tail
    messages = [
        {
            "role": "system",
            "name": "compaction",
            "content": f"{COMPACTION_SUMMARY_PREAMBLE}\n\n{prior_summary}",
        },
        _user("continue"),
    ]

    summary = structured_compaction_summary(messages, extra={})

    assert "## Earlier Compacted Context" in summary
    assert "KEEP-HEAD-MARKER" in summary
    assert "OLDEST-TAIL-MARKER" not in summary
    assert "older compacted context dropped" in summary
    # Only the summary itself is carried, not the wrapper preamble.
    assert COMPACTION_SUMMARY_PREAMBLE not in summary
