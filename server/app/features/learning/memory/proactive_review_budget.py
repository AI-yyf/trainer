"""Proactive-review intervention budget: refusal signals, budget derivation and curation."""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from .proactive_review_patterns import (
    _REFUSAL_PATTERN,
    CURATED_VISIBLE_LIMIT,
    LONG_OFFLINE_DAYS,
    NORMAL_VISIBLE_LIMIT,
    OFFER_COOLDOWN_HOURS,
    REVIEW_INTERVENTION_KEY,
)


def _ensure_utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


def _parse_utc(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return _ensure_utc(value)
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return _ensure_utc(parsed)


def _lang_bucket(language: str | None) -> str:
    lowered = str(language or "").strip().lower()
    for prefix in ("zh", "en", "es", "fr", "de", "ja", "ko", "pt"):
        if lowered.startswith(prefix):
            return prefix
    return "en"


def review_refusal_signal(message: str) -> str:
    """Return a refusal/busy marker from the learner's actual message, or ''."""
    text = " ".join(str(message or "").split())
    if not text:
        return ""
    match = _REFUSAL_PATTERN.search(text)
    if not match:
        return ""
    marker = match.group(1).lower()
    if any(
        token in marker
        for token in ("busy", "忙", "没空", "调试", "debug", "focus", "专注", "middle of")
    ):
        return "busy"
    return "decline"


def _intervention_state(workspace: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(workspace, dict):
        return {}
    raw = workspace.get(REVIEW_INTERVENTION_KEY)
    return dict(raw) if isinstance(raw, dict) else {}


@dataclass(slots=True)
class ReviewInterventionBudget:
    allowed: bool
    reason: str
    visible_limit: int
    total_due: int
    deferred_count: int = 0
    offline_days: float = 0.0
    refused_until: str | None = None
    last_offer_at: str | None = None
    last_offer_session_id: str = ""
    message_refusal: str = ""
    last_active_at: str | None = None

    def to_payload(self) -> dict[str, Any]:
        return {
            "allowed": self.allowed,
            "reason": self.reason,
            "visible_limit": self.visible_limit,
            "total_due": self.total_due,
            "deferred_count": self.deferred_count,
            "offline_days": round(self.offline_days, 2),
            "refused_until": self.refused_until,
            "last_offer_at": self.last_offer_at,
            "last_offer_session_id": self.last_offer_session_id,
            "message_refusal": self.message_refusal,
            "last_active_at": self.last_active_at,
        }


def derive_review_budget(
    workspace: dict[str, Any] | None,
    *,
    due_count: int,
    now: datetime,
    session_id: str = "",
    message: str = "",
    learner_actively_typing: bool = False,
) -> ReviewInterventionBudget:
    """Decide whether this turn may proactively surface review."""
    now_utc = _ensure_utc(now)
    state = _intervention_state(workspace)
    total_due = max(0, int(due_count))
    last_active = _parse_utc((workspace or {}).get("last_active_at"))
    offline_days = (
        max(0.0, (now_utc - last_active).total_seconds() / 86400)
        if last_active is not None
        else 0.0
    )
    message_refusal = review_refusal_signal(message)
    refused_until_dt = _parse_utc(state.get("refused_until"))
    refused_until = refused_until_dt.isoformat() if refused_until_dt else None
    last_offer_dt = _parse_utc(state.get("last_offer_at"))
    last_offer_at = last_offer_dt.isoformat() if last_offer_dt else None
    last_offer_session = str(state.get("last_offer_session_id") or "")

    def budget(allowed: bool, reason: str, limit: int) -> ReviewInterventionBudget:
        visible = min(max(0, limit), total_due)
        return ReviewInterventionBudget(
            allowed=allowed,
            reason=reason,
            visible_limit=visible,
            total_due=total_due,
            deferred_count=max(0, total_due - visible),
            offline_days=offline_days,
            refused_until=refused_until,
            last_offer_at=last_offer_at,
            last_offer_session_id=last_offer_session,
            message_refusal=message_refusal,
            last_active_at=last_active.isoformat() if last_active else None,
        )

    if total_due <= 0:
        return budget(False, "no_due_reviews", 0)
    if message_refusal:
        return budget(False, f"message_{message_refusal}", CURATED_VISIBLE_LIMIT)
    if refused_until_dt is not None and refused_until_dt > now_utc:
        return budget(False, "refused", CURATED_VISIBLE_LIMIT)
    if learner_actively_typing:
        return budget(False, "learner_typing", NORMAL_VISIBLE_LIMIT)
    active_thread = (workspace or {}).get("active_thread")
    if isinstance(active_thread, dict) and str(active_thread.get("blocker") or "").strip():
        return budget(False, "focused_activity", NORMAL_VISIBLE_LIMIT)
    if last_offer_dt is not None:
        if session_id and last_offer_session == session_id:
            return budget(False, "same_session_interruption", CURATED_VISIBLE_LIMIT)
        if now_utc - last_offer_dt < timedelta(hours=OFFER_COOLDOWN_HOURS):
            return budget(False, "offer_cooldown", CURATED_VISIBLE_LIMIT)
    if offline_days >= LONG_OFFLINE_DAYS:
        return budget(True, "long_offline_curated", CURATED_VISIBLE_LIMIT)
    return budget(True, "due_reviews", NORMAL_VISIBLE_LIMIT)


def curate_review_items(items: Iterable[Any], budget: ReviewInterventionBudget) -> list[Any]:
    """Keep the already-ranked head that the intervention budget allows."""
    materialized = list(items)
    if budget.visible_limit <= 0:
        return []
    head = materialized[: budget.visible_limit]
    if budget.reason == "long_offline_curated" and head:
        first = head[0]
        if hasattr(first, "model_copy"):
            head[0] = first.model_copy(update={"surface_mode": "due"})
    return head
