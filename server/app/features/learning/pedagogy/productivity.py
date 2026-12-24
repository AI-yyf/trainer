"""Conversation productivity convergence check.

Every teaching conversation should produce at least one learning output
(an attempt, verified evidence, or a scheduled review) rather than drifting
into endless explanation. Explicit ``direct_answer`` requests are exempt.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

logger = logging.getLogger(__name__)

# Only explicit learner-authored practice/attempt outcomes reset the explanation streak.
# System-generated metadata (training_card_id, attempt_id, review_scheduled, scenario,
# finalize artifacts) never counts as learner learning output.
_PRODUCTIVE_METADATA_KEYS = (
    "completed_training_return_feedback",
    "practice_return",
    "practice_submitted",
    "verified_practice",
    "flashcard_answered",
    "learner_attempt_recorded",
    "closed_book_attempt_judged",
    "review_completed",
)

_DIRECT_INTENT_RE = re.compile(
    r"(?:直接告诉我|直接给(?:我)?(?:答案|代码|结论)|不用(?:问我|出题|引导)|"
    r"give me the (?:direct )?answer|just tell me|show (?:me )?the (?:full )?(?:answer|code)|"
    r"skip the quiz|no hints?[, ]+just)",
    re.IGNORECASE,
)
_RESEARCH_OR_READING_RE = re.compile(
    r"(?:帮我调研|搜索|查一下|总结这篇|读一下这篇|文献综述|论文(?:解读|总结)|"
    r"research |summarize (?:this |the )?(?:paper|article|doc)|literature review)",
    re.IGNORECASE,
)
_DEFER_OR_REFUSE_PRACTICE_RE = re.compile(
    r"(?:先不(?:练|做|考|测)|暂时不(?:练|做|考|测)|不用出题|别出题|别问我|先讲完|"
    r"等会再练|skip practice|no quiz|not right now|just explain for now|"
    r"don'?t quiz me|defer practice|let me finish reading)",
    re.IGNORECASE,
)


def is_direct_or_research_intent(message: str) -> bool:
    """Return True when the learner explicitly requests a direct answer or reading/research."""
    text = str(message or "").strip()
    if not text:
        return False
    return bool(_DIRECT_INTENT_RE.search(text) or _RESEARCH_OR_READING_RE.search(text))


def is_explicit_practice_deferral(message: str) -> bool:
    """Return True when the learner explicitly defers or declines practice in this turn."""
    text = str(message or "").strip()
    if not text:
        return False
    return bool(_DEFER_OR_REFUSE_PRACTICE_RE.search(text))


def _latest_user_message_text(messages: Sequence[Any]) -> str:
    for message in reversed(messages):
        role = str(_message_field(message, "role", "") or "").strip().lower()
        if role == "user":
            content = _message_field(message, "content", None)
            if content is None:
                content = _message_field(message, "text", "")
            return str(content or "").strip()
    return ""


@dataclass(slots=True)
class ProductivityAssessment:
    """Result of checking whether a thread should converge toward action."""

    should_converge: bool
    consecutive_unproductive_turns: int
    threshold: int
    reason: str

    def to_payload(self) -> dict[str, object]:
        return {
            "should_converge": self.should_converge,
            "consecutive_unproductive_turns": self.consecutive_unproductive_turns,
            "threshold": self.threshold,
            "reason": self.reason,
        }


def _parse_iso(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)


def _message_field(message: object, key: str, default: Any = None) -> Any:
    if isinstance(message, Mapping):
        return message.get(key, default)
    return getattr(message, key, default)


def _is_productive_message(message: object) -> bool:
    raw_metadata = _message_field(message, "metadata", None)
    if not isinstance(raw_metadata, Mapping):
        return False
    for key in _PRODUCTIVE_METADATA_KEYS:
        val = raw_metadata.get(key)
        if val is True or (isinstance(val, str) and bool(val.strip())) or (
            isinstance(val, (list, dict)) and bool(val)
        ):
            return True
    answer_mode = str(raw_metadata.get("answer_mode") or "").strip().lower()
    if answer_mode == "direct":
        return True
    turn_mode = str(raw_metadata.get("turn_mode") or "").strip().lower()
    if turn_mode in {"direct", "direct_answer"}:
        return True
    return False


def trailing_unproductive_streak_start(messages: Sequence[object]) -> datetime | None:
    """Return the earliest timestamp inside the trailing unproductive assistant streak."""
    earliest: datetime | None = None
    saw_assistant = False
    for message in reversed(messages):
        if _is_productive_message(message):
            break
        role = str(_message_field(message, "role", "") or "").strip().lower()
        if role == "assistant":
            saw_assistant = True
        ts = _parse_iso(
            _message_field(message, "created_at", None)
            or _message_field(message, "timestamp", None)
        )
        if ts is not None and (earliest is None or ts < earliest):
            earliest = ts
    return earliest if saw_assistant else None


def recent_ledger_learning_output(
    ledger: Any,
    *,
    workspace_id: str,
    since: datetime | None,
) -> tuple[bool, bool]:
    """Return ``(has_attempt_or_evidence, has_review_action)`` from ledger events since ``since``."""
    if ledger is None or not str(workspace_id or "").strip():
        return (False, False)
    recent_fn = getattr(ledger, "recent_learning_activity", None)
    if not callable(recent_fn):
        return (False, False)
    try:
        entries = recent_fn(workspace_id, limit=25)
    except Exception as exc:
        logger.debug("Failed to read recent productivity entries for %s: %s", workspace_id, exc)
        return (False, False)
    has_attempt_or_evidence = False
    has_review = False
    if not isinstance(entries, Iterable):
        return (False, False)
    for entry in entries:
        event_type = str(getattr(entry, "event_type", "") or "").strip()
        if event_type not in {
            "practice_submission_recorded",
            "training_evidence_recorded",
            "evaluation_feedback_recorded",
            "review_scheduled",
        }:
            continue
        if since is not None:
            occurred_at = _parse_iso(getattr(entry, "occurred_at", None))
            if occurred_at is not None and occurred_at < since:
                continue
        payload_ref = getattr(entry, "payload_ref", None)
        payload = payload_ref if isinstance(payload_ref, Mapping) else {}
        actor = str(getattr(entry, "actor", "") or "").strip().lower()
        if event_type == "review_scheduled":
            # Auto-scheduled concept reviews from AI explanations are NOT learner practice/review output.
            if (
                actor == "system"
                or str(payload.get("source") or "").strip().lower() == "chat_demonstrated"
                or str(payload.get("actor_kind") or "").strip().lower() == "system_auto"
                or str(payload.get("assistance_level") or "").strip().lower() == "demonstrated"
            ):
                continue
            has_review = True
        else:
            # A genuine learner attempt (even if wrong or self-reported reflection) counts as activity.
            has_attempt_or_evidence = True
    return (has_attempt_or_evidence, has_review)


def assess_conversation_productivity(
    *,
    messages: Sequence[Any],
    turn_mode: str = "teach",
    direct_answer_override: bool = False,
    closed_book_assessment: bool = False,
    is_resource_reading: bool = False,
    topic_switched: bool = False,
    has_recent_attempt_or_evidence: bool = False,
    has_recent_review_action: bool = False,
    threshold: int = 4,
) -> ProductivityAssessment:
    """Decide whether a conversation should converge to a concrete micro-attempt or review."""
    normalized_threshold = max(1, int(threshold))
    normalized_mode = str(turn_mode or "").strip().lower()
    if closed_book_assessment:
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="closed_book_active",
        )
    if direct_answer_override or normalized_mode in {"direct", "direct_answer", "chat", "clarify"}:
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="direct_answer_exempt",
        )
    if is_resource_reading:
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="resource_reading",
        )
    if topic_switched:
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="topic_switched",
        )
    last_user_text = _latest_user_message_text(messages)
    if is_direct_or_research_intent(last_user_text):
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="direct_or_research_intent",
        )
    if is_explicit_practice_deferral(last_user_text):
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="learner_deferred_practice",
        )
    if has_recent_attempt_or_evidence or has_recent_review_action:
        return ProductivityAssessment(
            should_converge=False,
            consecutive_unproductive_turns=0,
            threshold=normalized_threshold,
            reason="recent_learning_output",
        )
    consecutive = 0
    for message in reversed(messages):
        if _is_productive_message(message):
            break
        role = str(_message_field(message, "role", "") or "").strip().lower()
        if role == "assistant":
            consecutive += 1
    if consecutive >= normalized_threshold:
        return ProductivityAssessment(
            should_converge=True,
            consecutive_unproductive_turns=consecutive,
            threshold=normalized_threshold,
            reason="converge_to_attempt_or_review",
        )
    return ProductivityAssessment(
        should_converge=False,
        consecutive_unproductive_turns=consecutive,
        threshold=normalized_threshold,
        reason="within_budget",
    )
