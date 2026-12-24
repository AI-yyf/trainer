"""Helpers bridging PedagogyDecision and EventLedger into productivity convergence."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from .productivity import (
    assess_conversation_productivity,
    recent_ledger_learning_output,
    trailing_unproductive_streak_start,
)


def _resource_composer_mode(context: Mapping[str, Any]) -> str:
    raw_mode = context.get("resource_composer_mode") or context.get("resource_composer_intent")
    if isinstance(raw_mode, str) and raw_mode.strip():
        return raw_mode.strip().lower()
    resource_ctx = context.get("resource_context")
    if isinstance(resource_ctx, Mapping):
        nested = str(resource_ctx.get("composer_intent") or resource_ctx.get("intent") or "").strip().lower()
        if nested in {"analyze", "research", "reading"}:
            return nested
    return ""


def attach_productivity_convergence(
    coach_context: dict[str, Any],
    *,
    messages: Sequence[Any],
    event_ledger: Any,
    workspace_id: str,
    answer_mode: str = "",
    has_completed_return: bool = False,
) -> dict[str, Any]:
    """Compute and attach ``productivity_convergence`` onto ``coach_context`` when appropriate.

    Reads ``turn_mode`` (not ``TeachingMode`` ``.mode``) so ``direct_answer``,
    ``chat``, and ``clarify`` turns are accurately exempted, and never treats
    an IDE-inferred ``scenario == "review"`` label as a completed review.
    """
    streak_start = trailing_unproductive_streak_start(messages)
    ledger_attempt, ledger_review = recent_ledger_learning_output(
        event_ledger,
        workspace_id=workspace_id,
        since=streak_start,
    )
    decision_raw = coach_context.get("teaching_decision")
    if isinstance(decision_raw, Mapping):
        raw_turn_mode = str(decision_raw.get("turn_mode") or "")
        direct_override = bool(decision_raw.get("direct_answer_override"))
    else:
        raw_turn_mode = str(getattr(decision_raw, "turn_mode", "") or "")
        direct_override = bool(getattr(decision_raw, "direct_answer_override", False))

    raw_policy = str(answer_mode or coach_context.get("answer_policy") or coach_context.get("answer_mode") or "").strip().lower()
    if not raw_policy:
        profile = coach_context.get("profile")
        if isinstance(profile, Mapping):
            raw_policy = str(profile.get("answer_policy") or "").strip().lower()
        elif profile is not None:
            raw_policy = str(getattr(profile, "answer_policy", "") or "").strip().lower()

    active_view = str(coach_context.get("active_view") or "").strip().lower()
    is_resource_reading = active_view == "resources" or bool(_resource_composer_mode(coach_context))
    closed_book = bool(
        coach_context.get("closed_book_assessment") is True
        and coach_context.get("assessment_revealed_answer") is not True
    )
    topic_thread_raw = coach_context.get("topic_thread_state")
    if isinstance(topic_thread_raw, Mapping):
        topic_state = str(topic_thread_raw.get("state") or topic_thread_raw.get("thread_state") or "").strip().lower()
    else:
        topic_state = str(topic_thread_raw or "").strip().lower()
    topic_switched = topic_state == "fresh_topic" or str(coach_context.get("history_mode") or "").strip().lower() == "fresh_lane"

    effective_turn_mode = "direct_answer" if raw_policy == "direct" or direct_override else (raw_turn_mode or "teach")
    productivity = assess_conversation_productivity(
        messages=messages,
        turn_mode=effective_turn_mode,
        direct_answer_override=direct_override or raw_policy == "direct",
        closed_book_assessment=closed_book,
        is_resource_reading=is_resource_reading,
        topic_switched=topic_switched,
        has_recent_attempt_or_evidence=bool(has_completed_return) or ledger_attempt,
        has_recent_review_action=ledger_review,
    )
    if productivity.should_converge:
        coach_context["productivity_convergence"] = productivity.to_payload()
    else:
        coach_context.pop("productivity_convergence", None)
    return coach_context
