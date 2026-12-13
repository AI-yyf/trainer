"""Proactive-review matching: diagnostics to weaknesses, opportunity evaluation and timing."""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from .proactive_review_budget import (
    _ensure_utc,
    _lang_bucket,
    _parse_utc,
    derive_review_budget,
    review_refusal_signal,
)
from .proactive_review_merge import (
    ProactiveWhisper,
    _budget_state,
)
from .proactive_review_patterns import (
    _CJK_RE,
    _DIAGNOSTIC_WHISPER_TEMPLATES,
    _IGNORED_DIAGNOSTIC_SEVERITIES,
    _LATIN_STOPWORDS,
    _LATIN_TOKEN_RE,
    _PROACTIVE_CJK_SPAN_RE,
    _REVIEW_WHISPER_TEMPLATES,
    DAILY_PROACTIVE_BUDGET,
    MIN_NUDGE_SPACING_MINUTES,
    REVIEW_INTERVENTION_KEY,
)


def _diagnostic_text_and_severity(item: Any) -> tuple[str, str]:
    if isinstance(item, str):
        text = item.strip()
        lowered = text.lower()
        for sev in _IGNORED_DIAGNOSTIC_SEVERITIES:
            if lowered.startswith(f"{sev}:") or lowered.startswith(f"[{sev}]"):
                return text, sev
        return text, ""
    if isinstance(item, dict):
        severity = str(item.get("severity") or item.get("level") or "").strip().lower()
        text = str(item.get("message") or item.get("text") or item.get("detail") or "").strip()
        return text, severity
    return (
        str(getattr(item, "message", "") or getattr(item, "text", "") or "").strip(),
        str(getattr(item, "severity", "") or "").strip().lower(),
    )


def _extract_tokens(text: str) -> tuple[set[str], set[str]]:
    lowered = text.lower()
    latin = {
        tok
        for tok in _LATIN_TOKEN_RE.findall(lowered)
        if tok not in _LATIN_STOPWORDS
    }
    cjk_ngrams: set[str] = set()
    for span in _PROACTIVE_CJK_SPAN_RE.findall(lowered):
        cjk_ngrams.add(span)
        for size in (2, 3):
            if len(span) >= size:
                for idx in range(len(span) - size + 1):
                    cjk_ngrams.add(span[idx : idx + size])
    return latin, cjk_ngrams


def _latin_root_overlap(left: set[str], right: set[str]) -> bool:
    if left & right:
        return True
    for a in left:
        prefix = a[:5] if len(a) >= 5 else a
        for b in right:
            b_prefix = b[:5] if len(b) >= 5 else b
            if len(prefix) >= 5 and prefix == b_prefix:
                return True
            if (len(a) >= 4 and a in b) or (len(b) >= 4 and b in a):
                return True
    return False


def _weakness_concept_and_text(item: Any) -> tuple[str, str]:
    if isinstance(item, str):
        raw = item.strip()
        for sep in (":", "："):
            if sep in raw:
                head, _tail = raw.split(sep, 1)
                return head.strip() or raw, raw
        return raw, raw
    if isinstance(item, dict):
        concept = str(item.get("concept") or item.get("name") or "").strip()
        reason = str(item.get("reason") or item.get("latest_example") or "").strip()
        return concept, f"{concept} {reason}".strip()
    concept = str(getattr(item, "concept", "") or "").strip()
    reason = str(getattr(item, "reason", "") or getattr(item, "latest_example", "") or "").strip()
    return concept, f"{concept} {reason}".strip()


def match_diagnostic_to_weakness(
    diagnostics: Iterable[Any] | None,
    weaknesses: Iterable[Any] | None,
) -> tuple[str, str] | None:
    """Return ``(weakness_concept, diagnostic_text)`` when a live diagnostic hits a recorded weakness."""
    diag_entries: list[str] = []
    for raw_diag in diagnostics or []:
        text, severity = _diagnostic_text_and_severity(raw_diag)
        if not text or severity in _IGNORED_DIAGNOSTIC_SEVERITIES:
            continue
        diag_entries.append(text)
    if not diag_entries:
        return None

    weak_entries: list[tuple[str, set[str], set[str]]] = []
    for raw_weak in weaknesses or []:
        concept, full_text = _weakness_concept_and_text(raw_weak)
        if not concept:
            continue
        latin, cjk = _extract_tokens(full_text)
        if latin or cjk:
            weak_entries.append((concept, latin, cjk))
    if not weak_entries:
        return None

    for diag_text in diag_entries:
        diag_latin, diag_cjk = _extract_tokens(diag_text)
        for concept, weak_latin, weak_cjk in weak_entries:
            if (diag_cjk & weak_cjk) or _latin_root_overlap(diag_latin, weak_latin):
                return concept, diag_text
    return None


def _due_review_concept(item: Any) -> str:
    if isinstance(item, str):
        return item.strip()
    if isinstance(item, dict):
        return str(item.get("concept") or item.get("title") or "").strip()
    return str(getattr(item, "concept", "") or getattr(item, "title", "") or "").strip()


def evaluate_proactive_opportunity(
    workspace: dict[str, Any] | None,
    *,
    now: datetime,
    diagnostics: Iterable[Any] | None = None,
    weaknesses: Iterable[Any] | None = None,
    due_reviews: Iterable[Any] | None = None,
    due_count: int = 0,
    session_id: str = "",
    message: str = "",
    response_language: str = "zh",
    learner_actively_typing: bool = False,
) -> ProactiveWhisper:
    """Decide whether to emit a single calm proactive whisper under daily/spacing/typing budgets."""
    now_utc = _ensure_utc(now)
    budget = _budget_state(workspace, now=now_utc)
    used_today = int(budget["count"])
    remaining = max(0, DAILY_PROACTIVE_BUDGET - used_today)
    lang = _lang_bucket(response_language)

    def blocked(reason: str, *, rem: int | None = None) -> ProactiveWhisper:
        return ProactiveWhisper(
            should_nudge=False,
            kind="",
            reason=reason,
            remaining_daily_budget=remaining if rem is None else rem,
        )

    if learner_actively_typing:
        return blocked("learner_typing")
    if review_refusal_signal(message):
        return blocked("message_refusal")

    intervention = (workspace or {}).get(REVIEW_INTERVENTION_KEY)
    if isinstance(intervention, dict):
        refused_until = _parse_utc(intervention.get("refused_until"))
        if refused_until is not None and refused_until > now_utc:
            return blocked("refused")

    active_thread = (workspace or {}).get("active_thread")
    if isinstance(active_thread, dict) and str(active_thread.get("blocker") or "").strip():
        return blocked("focused_activity")

    if used_today >= DAILY_PROACTIVE_BUDGET:
        return blocked("daily_budget_exhausted", rem=0)

    last_nudge_dt = _parse_utc(budget.get("last_nudge_at"))
    if last_nudge_dt is not None and now_utc - last_nudge_dt < timedelta(minutes=MIN_NUDGE_SPACING_MINUTES):
        return blocked("nudge_spacing_cooldown")

    seen_keys = set(budget.get("seen_keys") or [])
    saw_duplicate_only = False

    diagnostic_hit = match_diagnostic_to_weakness(diagnostics, weaknesses)
    if diagnostic_hit is not None:
        concept, diag_text = diagnostic_hit
        dedup_key = f"diagnostic:{concept.lower()}"
        if dedup_key not in seen_keys:
            trimmed_diag = diag_text[:120].rstrip()
            return ProactiveWhisper(
                should_nudge=True,
                kind="diagnostic_weakness",
                reason="diagnostic_matches_weakness",
                concept=concept,
                message=_DIAGNOSTIC_WHISPER_TEMPLATES[lang].format(
                    diagnostic=trimmed_diag,
                    concept=concept,
                ),
                remaining_daily_budget=max(0, remaining - 1),
                dedup_key=dedup_key,
            )
        saw_duplicate_only = True

    review_list = list(due_reviews or [])
    effective_due_count = max(int(due_count or 0), len(review_list))
    if effective_due_count > 0:
        review_budget = derive_review_budget(
            workspace,
            due_count=effective_due_count,
            now=now_utc,
            session_id=session_id,
            message=message,
            learner_actively_typing=learner_actively_typing,
        )
        if review_budget.allowed:
            concept = next((_due_review_concept(item) for item in review_list if _due_review_concept(item)), "")
            concept_label = concept or ("待回顾内容" if lang == "zh" else "a recent skill")
            dedup_key = f"review:{concept_label.lower()}"
            if dedup_key not in seen_keys:
                return ProactiveWhisper(
                    should_nudge=True,
                    kind="review_gap",
                    reason=review_budget.reason,
                    concept=concept_label,
                    message=_REVIEW_WHISPER_TEMPLATES[lang].format(concept=concept_label),
                    remaining_daily_budget=max(0, remaining - 1),
                    dedup_key=dedup_key,
                )
            saw_duplicate_only = True
        elif not saw_duplicate_only:
            return blocked(review_budget.reason)

    if saw_duplicate_only:
        return blocked("already_nudged_today")
    return blocked("no_nudge_candidate")


def record_proactive_nudge(
    state: dict[str, Any] | None,
    *,
    now: datetime,
    kind: str,
    dedup_key: str,
    session_id: str = "",
) -> dict[str, Any]:
    """Advance the persisted per-workspace proactive whisper budget after surfacing a whisper."""
    now_utc = _ensure_utc(now)
    today = now_utc.date().isoformat()
    current = dict(state or {}) if isinstance(state, dict) else {}
    if str(current.get("date") or "") != today:
        count = 0
        seen_keys: list[str] = []
    else:
        count = max(0, int(current.get("count") or 0))
        seen_keys = [str(item).strip() for item in (current.get("seen_keys") or []) if str(item).strip()]
    normalized_key = str(dedup_key or "").strip()
    if normalized_key and normalized_key not in seen_keys:
        seen_keys.append(normalized_key)
    return {
        "date": today,
        "count": count + 1,
        "seen_keys": seen_keys[-24:],
        "last_nudge_at": now_utc.isoformat(),
        "last_kind": str(kind or "").strip(),
        "last_session_id": str(session_id or "").strip(),
    }


@dataclass(frozen=True, slots=True)
class ProactiveTimingDecision:
    """Contextual timing recommendation (Contract v3.1): act when helpful, stay quiet when focused."""

    action: Literal[
        "stay_quiet",
        "quiet_prep",
        "targeted_explain",
        "natural_continue",
        "offer_independent_check",
        "propose_recap",
        "idle",
    ]
    suppress_review_nudge: bool
    reason: str
    concept: str = ""


def decide_proactive_timing(
    *,
    active_view: str = "coach",
    is_reading_source: bool = False,
    actively_coding: bool = False,
    repeated_error_count: int = 0,
    repeated_error_concept: str = "",
    hours_since_last_turn: float = 0.0,
    demonstrated_view_count: int = 0,
    unverified_concept: str = "",
    stage_completed: bool = False,
) -> ProactiveTimingDecision:
    """Choose when to speak up and when to remain silent based on learner context."""
    normalized_view = str(active_view or "coach").strip().lower()
    if repeated_error_count >= 2:
        return ProactiveTimingDecision(
            action="targeted_explain",
            suppress_review_nudge=True,
            reason="repeated_same_error",
            concept=str(repeated_error_concept or unverified_concept).strip(),
        )
    if is_reading_source or normalized_view == "resources":
        return ProactiveTimingDecision(
            action="quiet_prep",
            suppress_review_nudge=True,
            reason="learner_reading_source",
            concept=str(unverified_concept or "").strip(),
        )
    if actively_coding:
        return ProactiveTimingDecision(
            action="stay_quiet",
            suppress_review_nudge=True,
            reason="learner_focused_coding",
        )
    if hours_since_last_turn >= 12.0:
        return ProactiveTimingDecision(
            action="natural_continue",
            suppress_review_nudge=False,
            reason="cross_day_continuation",
            concept=str(unverified_concept or "").strip(),
        )
    if stage_completed:
        return ProactiveTimingDecision(
            action="propose_recap",
            suppress_review_nudge=False,
            reason="stage_completed",
            concept=str(unverified_concept or "").strip(),
        )
    if demonstrated_view_count >= 2 and str(unverified_concept or "").strip():
        return ProactiveTimingDecision(
            action="offer_independent_check",
            suppress_review_nudge=False,
            reason="repeated_demonstrated_views",
            concept=str(unverified_concept).strip(),
        )
    return ProactiveTimingDecision(
        action="idle",
        suppress_review_nudge=False,
        reason="no_special_trigger",
    )


def normalize_review_concept_key(text: str) -> str:
    """Normalize a concept string into an idempotent merge key across sources."""
    raw = str(text or "").strip().casefold()
    if not raw:
        return ""
    cleaned = re.sub(r"[\s_\-:：/]+", " ", raw)
    cleaned = re.sub(r"[^a-z0-9\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\s.+]", "", cleaned)
    return " ".join(cleaned.split())[:80]


def _prefers_chinese(user_message: str, reply_content: str, response_language: str | None) -> bool:
    lang = str(response_language or "").strip().lower()
    if lang.startswith("zh"):
        return True
    if lang and "-" in lang and not lang.startswith("zh"):
        return False
    return bool(_CJK_RE.search(user_message) or _CJK_RE.search(reply_content))
