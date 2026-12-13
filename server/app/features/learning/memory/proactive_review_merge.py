"""Proactive-review state merges: offers, refusals, engagement and whisper payloads."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from .proactive_review_budget import _ensure_utc
from .proactive_review_patterns import (
    DAILY_PROACTIVE_BUDGET,
    PROACTIVE_BUDGET_KEY,
    REFUSAL_COOLDOWN_HOURS,
)


def merge_review_offer(
    state: dict[str, Any] | None,
    *,
    now: datetime,
    session_id: str = "",
) -> dict[str, Any]:
    merged = dict(state or {})
    merged["last_offer_at"] = now.isoformat()
    merged["last_offer_session_id"] = str(session_id or "")
    return merged


def merge_review_refusal(
    state: dict[str, Any] | None,
    *,
    now: datetime,
    reason: str,
    session_id: str = "",
) -> dict[str, Any]:
    merged = dict(state or {})
    merged["last_refusal_at"] = now.isoformat()
    merged["refused_until"] = (now + timedelta(hours=REFUSAL_COOLDOWN_HOURS)).isoformat()
    merged["last_refusal_reason"] = str(reason or "decline")
    merged["last_refusal_session_id"] = str(session_id or "")
    return merged


def merge_review_engagement(
    state: dict[str, Any] | None,
    *,
    now: datetime,
    session_id: str = "",
) -> dict[str, Any]:
    merged = dict(state or {})
    merged.pop("refused_until", None)
    merged["last_engaged_at"] = now.isoformat()
    merged["last_engaged_session_id"] = str(session_id or "")
    return merged


@dataclass(frozen=True)
class ProactiveWhisper:
    """Single-whisper proactive decision constrained by learner budget and focus."""

    should_nudge: bool
    kind: str
    reason: str
    concept: str = ""
    message: str = ""
    remaining_daily_budget: int = DAILY_PROACTIVE_BUDGET
    dedup_key: str = ""

    def to_payload(self) -> dict[str, Any]:
        return {
            "should_nudge": self.should_nudge,
            "kind": self.kind,
            "reason": self.reason,
            "concept": self.concept,
            "message": self.message,
            "remaining_daily_budget": self.remaining_daily_budget,
            "dedup_key": self.dedup_key,
        }


def _budget_state(workspace: dict[str, Any] | None, *, now: datetime) -> dict[str, Any]:
    now_utc = _ensure_utc(now)
    today = now_utc.date().isoformat()
    raw = (workspace or {}).get(PROACTIVE_BUDGET_KEY)
    state = dict(raw) if isinstance(raw, dict) else {}
    stored_date = str(state.get("date") or "")
    last_nudge_at = state.get("last_nudge_at")
    if stored_date != today:
        return {
            "date": today,
            "count": 0,
            "seen_keys": [],
            "last_nudge_at": last_nudge_at,
            "last_kind": state.get("last_kind") or "",
            "last_session_id": state.get("last_session_id") or "",
        }
    seen_keys = [
        str(item).strip()
        for item in (state.get("seen_keys") or [])
        if str(item).strip()
    ]
    return {
        "date": today,
        "count": max(0, int(state.get("count") or 0)),
        "seen_keys": seen_keys,
        "last_nudge_at": last_nudge_at,
        "last_kind": str(state.get("last_kind") or ""),
        "last_session_id": str(state.get("last_session_id") or ""),
    }
