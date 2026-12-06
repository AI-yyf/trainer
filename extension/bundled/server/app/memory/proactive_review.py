"""Unified proactive coaching budget, review intervention rules, and chat-to-FSRS concept bridge.

Combines:
- Review intervention budgeting (refusal/busy cooldowns, same-session limits, long-absence curation)
- Proactive whisper gating & contextual timing decisions
- Deterministic cross-domain chat-demonstrated -> FSRS pending-verification concept extraction
"""

from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from ..core.models import utc_now_iso
from .models import utc_now

REVIEW_INTERVENTION_KEY = "review_intervention"
LONG_OFFLINE_DAYS = 7.0
OFFER_COOLDOWN_HOURS = 4.0
REFUSAL_COOLDOWN_HOURS = 12.0
NORMAL_VISIBLE_LIMIT = 4
CURATED_VISIBLE_LIMIT = 1

PROACTIVE_BUDGET_KEY = "proactive_budget"
DAILY_PROACTIVE_BUDGET = 2
MIN_NUDGE_SPACING_MINUTES = 45

_REFUSAL_PATTERN = re.compile(
    r"("
    r"not now|not today|maybe later|some other time|skip (the )?review|"
    r"no review|don'?t (want|need) (to )?(review|practice)|stop (the )?review|"
    r"i'?m busy|i am busy|busy right now|in the middle of (something|work|debugging|a bug)|"
    r"i'?m debugging|debugging this|fixing this bug|focus mode|"
    r"debugging right now|focusing on (this|the) (bug|debug|fix)|"
    r"现在(很|太|正)?忙|没空|稍后|待会|晚点|先不(复习|看)|不想复习|不要复习|别复习|先跳过|"
    r"别提醒|别打扰|正在调试|在调试|调试这个|排查这个错误|先专注|正在专注|专注中|回头再说"
    r")",
    re.IGNORECASE,
)

_IGNORED_DIAGNOSTIC_SEVERITIES = {"info", "information", "hint"}
_LATIN_STOPWORDS = {
    "error",
    "warning",
    "line",
    "file",
    "code",
    "type",
    "value",
    "name",
    "function",
    "method",
    "class",
    "module",
    "import",
    "return",
    "variable",
    "undefined",
    "expected",
    "missing",
    "invalid",
    "failed",
    "check",
    "with",
    "from",
    "that",
    "this",
}
_LATIN_TOKEN_RE = re.compile(r"[a-z0-9_]{4,}", re.IGNORECASE)
_PROACTIVE_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]{2,}")

_DIAGNOSTIC_WHISPER_TEMPLATES: dict[str, str] = {
    "zh": "注意到 {diagnostic}，这正好踩到你之前标记过容易混的「{concept}」，先小步看一眼这里？",
    "en": "Noticed {diagnostic} — that touches \"{concept}\", a spot you flagged earlier. Want to look closely at this line first?",
    "es": "Se detectó {diagnostic}; toca «{concept}», un punto que antes costó. ¿Lo revisamos paso a paso?",
    "fr": "Repéré : {diagnostic} — cela touche « {concept} », un point déjà fragile. On regarde cette ligne ensemble ?",
    "de": "Auffällig: {diagnostic} — das berührt „{concept}“, wo es neulich hakte. Wollen wir diese Stelle kurz prüfen?",
    "ja": "{diagnostic} が出ています。以前つまずきやすかった「{concept}」と重なるので、ここを先に確認しますか？",
    "ko": "{diagnostic} 경고가 보입니다. 예전에 헷갈렸던 '{concept}'와 이어지는데, 이 부분부터 잠깐 볼까요?",
    "pt": "Apareceu {diagnostic} — isso toca em \"{concept}\", um ponto que já deu dúvida antes. Quer olhar essa linha primeiro?",
}

_REVIEW_WHISPER_TEMPLATES: dict[str, str] = {
    "zh": "「{concept}」之前练过但到点该回头过一眼了；趁现在手感还在，要不要 2 分钟自测确认一下？",
    "en": "\"{concept}\" is ready for a quick recall check while the context is fresh. Want a 2-minute check?",
    "es": "«{concept}» está listo para un repaso breve mientras lo tienes fresco. ¿Hacemos una comprobación rápida?",
    "fr": "« {concept} » est prêt pour un court rappel tant que c'est frais. On fait une vérification rapide ?",
    "de": "„{concept}“ eignet sich gerade für einen kurzen Rückblick, solange der Kontext frisch ist. Kurz prüfen?",
    "ja": "「{concept}」を軽く思い出すタイミングです。覚えているうちに2分だけ確認しませんか？",
    "ko": "'{concept}' 개념을 가볍게 떠올려 볼 때가 되었습니다. 감이 남아 있을 때 잠깐 확인해 볼까요?",
    "pt": "\"{concept}\" está no ponto para uma checagem rápida enquanto o contexto está fresco. Vamos revisar em 2 minutos?",
}

_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
_BACKTICK_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_.\-]{1,63})`")
_BOLD_TERM_RE = re.compile(r"\*\*([^\*\n]{2,64})\*\*")
_HEADING_RE = re.compile(r"^\s{0,3}#{1,4}\s+([^\n]{2,72})", re.MULTILINE)
_LATIN_PHRASE_RE = re.compile(r"\b([A-Z][A-Za-z0-9_+\-]{2,}(?:\s+[A-Z]?[A-Za-z0-9_+\-]{2,}){0,2})\b")
_CJK_CONCEPT_RE = re.compile(
    r"(?:什么(?:是|叫)|原理(?:是|与)?|理解|解释|实现|推导|复习|考考我|为什么(?:要)?)\s*"
    r"([A-Za-z0-9_+\-\u4e00-\u9fff]{2,24})"
)
_BRIDGE_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff]{2,14}(?:[A-Za-z0-9_+\-]+[\u4e00-\u9fff]{0,10})?")

_STOPWORDS_EN = frozenset(
    {
        "the",
        "and",
        "for",
        "with",
        "this",
        "that",
        "from",
        "into",
        "here",
        "there",
        "note",
        "step",
        "next",
        "example",
        "summary",
        "why",
        "how",
        "what",
        "when",
        "then",
        "else",
        "true",
        "false",
        "none",
        "null",
        "return",
        "import",
        "def",
        "class",
        "function",
        "const",
        "let",
        "var",
        "async",
        "await",
        "self",
        "args",
        "kwargs",
    }
)

_STOPWORDS_ZH = frozenset(
    {
        "为什么",
        "怎么写",
        "什么是",
        "直接给我答案",
        "完整代码",
        "逐行讲解",
        "修改建议",
        "原理解析",
        "状态流",
        "关键解释",
        "注意点",
        "边界条件",
        "常见误区",
        "下一步",
        "总结",
        "示例",
        "问题在于",
        "正确写法",
        "需要注意",
        "你可以",
        "我们先",
        "换句话说",
    }
)

_MATH_MARKERS = ("$$", "\\[", "\\frac", "\\sqrt", "\\operatorname", "\\sum", "Var(", "E[", "∇", "∂", "Σ", "σ(")
_RESEARCH_MARKERS = ("paper", "abstract", "theorem", "lemma", "arxiv", "citation", "论文", "摘要", "定理", "实验", "消融")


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


def _is_substantive_demonstrated_reply(reply_content: str) -> bool:
    text = str(reply_content or "").strip()
    if not text:
        return False
    if "```" in text or any(marker in text for marker in _MATH_MARKERS):
        return True
    cjk_count = sum(len(part) for part in _CJK_RE.findall(text))
    return cjk_count >= 35 or len(text) >= 140


def infer_domain_kind(user_message: str, reply_content: str, *, scenario: str = "") -> str:
    combined = f"{user_message}\n{reply_content}".lower()
    if "```" in reply_content or scenario in {"debug_loop", "function_guidance", "idea_implementation"}:
        return "code"
    if any(marker.lower() in combined for marker in _MATH_MARKERS):
        return "math_theory"
    if any(marker in combined for marker in _RESEARCH_MARKERS):
        return "literature_research"
    return "general_study"


_DOMAIN_RECALL_PROMPTS: dict[str, tuple[str, str]] = {
    "code": (
        "Without looking back at the example, reproduce the key implementation and edge cases for {concept} on a fresh case.",
        "不看刚才的示例，独立写出或说出「{concept}」的关键实现步骤与边界条件，并在新场景验证。",
    ),
    "math_theory": (
        "Derive {concept} from its starting assumptions without notes and explain what breaks if a premise changes.",
        "不看笔记，自己从前提假设重新推导一遍「{concept}」并解释物理/直觉意义。",
    ),
    "literature_research": (
        "Summarize from memory the core mechanism, baseline contrast, and assumptions behind {concept}.",
        "用自己的话总结「{concept}」的核心方法、关键对比基线与适用前提。",
    ),
    "general_study": (
        "Explain {concept} from memory without peeking, then apply it to one new example of your own.",
        "合上资料，从记忆中讲清「{concept}」的核心原理，并举一个你自己的新例子。",
    ),
}


def _clean_candidate(raw: str) -> str:
    cleaned = str(raw or "").strip().strip("`'\".,:;!?()[]{}<>，。：；！？（）【】")
    if not cleaned:
        return ""
    if cleaned.casefold() in _STOPWORDS_EN or cleaned in _STOPWORDS_ZH:
        return ""
    if len(cleaned) < 2 or len(cleaned) > 64 or cleaned.isdigit():
        return ""
    return cleaned


def extract_unverified_concepts_from_turn(
    user_message: str,
    reply_content: str,
    *,
    scenario: str = "",
    active_focus: str = "",
    response_language: str | None = None,
    max_concepts: int = 3,
) -> list[dict[str, Any]]:
    """Deterministically extract 1-3 domain-agnostic concepts after a substantive explanation."""
    if not _is_substantive_demonstrated_reply(reply_content):
        return []

    chinese = _prefers_chinese(user_message, reply_content, response_language)
    domain_kind = infer_domain_kind(user_message, reply_content, scenario=scenario)
    candidates: list[str] = []
    if active_focus:
        candidates.append(active_focus)
    combined = f"{user_message}\n{reply_content}"
    candidates.extend(_BACKTICK_RE.findall(combined))
    candidates.extend(_BOLD_TERM_RE.findall(reply_content))
    candidates.extend(_HEADING_RE.findall(reply_content))
    for match in _CJK_CONCEPT_RE.findall(user_message):
        candidates.extend(re.split(r"[与和及、，,]+", match))
    candidates.extend(_LATIN_PHRASE_RE.findall(combined))
    if not candidates or len(candidates) < max_concepts:
        candidates.extend(_BRIDGE_CJK_SPAN_RE.findall(user_message))

    en_tpl, zh_tpl = _DOMAIN_RECALL_PROMPTS.get(domain_kind, _DOMAIN_RECALL_PROMPTS["general_study"])
    selected: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    limit = max(1, min(3, int(max_concepts)))

    for raw in candidates:
        concept = _clean_candidate(raw)
        if not concept:
            continue
        key = normalize_review_concept_key(concept)
        if not key or key in seen_keys or len(key) < 2:
            continue
        seen_keys.add(key)
        selected.append(
            {
                "concept": concept,
                "concept_key": key,
                "domain_kind": domain_kind,
                "task_hint": (zh_tpl if chinese else en_tpl).format(concept=concept),
            }
        )
        if len(selected) >= limit:
            break

    return selected


def build_pending_verification_concept_entry(
    workspace_id: str,
    *,
    concept: str,
    concept_key: str,
    task_hint: str,
    domain_kind: str,
    turn_key: str,
    existing: dict[str, Any] | None = None,
    due_at: datetime | None = None,
) -> dict[str, Any]:
    """Merge/upsert a chat-demonstrated concept for FSRS verification without inflating mastery."""
    now = utc_now()
    next_due = due_at or (now + timedelta(days=1))
    prev = dict(existing) if isinstance(existing, dict) else {}
    seen_turns = [
        str(item).strip()
        for item in (prev.get("seen_turn_keys") or [])
        if str(item).strip()
    ]
    cleaned_turn = str(turn_key or "").strip()
    view_count = int(prev.get("demonstrated_view_count") or 0)
    if cleaned_turn and cleaned_turn not in seen_turns:
        seen_turns.append(cleaned_turn)
        seen_turns = seen_turns[-16:]
        view_count += 1
    elif not prev:
        view_count = 1
    return {
        "workspace_id": workspace_id,
        "concept": str(prev.get("concept") or concept).strip() or concept,
        "concept_key": concept_key,
        "domain_kind": str(prev.get("domain_kind") or domain_kind or "general_study").strip(),
        "assistance_level": "demonstrated",
        "independent_verified": False,
        "demonstrated_view_count": view_count,
        "seen_turn_keys": seen_turns,
        "task_hint": str(task_hint or prev.get("task_hint") or "").strip(),
        "fsrs_state": str(prev.get("fsrs_state") or "new").strip(),
        "next_review_at": str(prev.get("next_review_at") or next_due.isoformat()),
        "updated_at": utc_now_iso(),
    }


def _has_fsrs_history(structured: Any, concept: str) -> bool:
    """True when a mastery record already carries FSRS review evidence."""
    record = structured._mastery.get(str(concept or "").strip())
    if record is None:
        return False
    return bool(
        record.fsrs_reps > 0
        or record.fsrs_stability > 0.0
        or record.fsrs_last_review_at is not None
        or str(record.fsrs_state or "new").strip().lower() != "new"
    )


def record_chat_demonstrated_concepts(
    memory: Any,
    workspace_id: str,
    *,
    user_message: str,
    reply_content: str,
    turn_key: str,
    scenario: str = "",
    active_focus: str = "",
    closed_book: bool = False,
    response_language: str | None = None,
) -> list[dict[str, Any]]:
    """Extract 1-3 unverified concepts from a substantive explanation and queue for FSRS review."""
    if closed_book:
        return []
    from ..core.event_ledger import EVENT_REVIEW_SCHEDULED

    extracted = extract_unverified_concepts_from_turn(
        user_message,
        reply_content,
        scenario=scenario,
        active_focus=active_focus,
        response_language=response_language,
        max_concepts=3,
    )
    if not extracted:
        return []

    structured = memory._structured_for(workspace_id)
    canonical_ws = memory._canonical_workspace_id(workspace_id)
    mastered_keys = {
        normalize_review_concept_key(m.concept)
        for m in structured._mastery.values()
        if m.score >= 0.72 and m.confidence >= 0.72
    }
    raw_pending = structured._workspace.get("pending_verification_concepts")
    pending_map: dict[str, Any] = dict(raw_pending) if isinstance(raw_pending, dict) else {}

    due_dt = utc_now() + timedelta(days=1)
    cleaned_turn = str(turn_key or "").strip()
    recorded: list[dict[str, Any]] = []
    for item in extracted:
        concept_key = str(item["concept_key"])
        if concept_key in mastered_keys:
            continue
        existing_entry = pending_map.get(concept_key)
        if isinstance(existing_entry, dict) and existing_entry.get("independent_verified") is True:
            continue
        entry = build_pending_verification_concept_entry(
            canonical_ws,
            concept=str(item["concept"]),
            concept_key=concept_key,
            task_hint=str(item["task_hint"]),
            domain_kind=str(item["domain_kind"]),
            turn_key=cleaned_turn,
            existing=existing_entry if isinstance(existing_entry, dict) else None,
            due_at=due_dt,
        )
        pending_map[concept_key] = entry
        # Re-demonstrating a concept the learner already reviewed must not reset
        # its FSRS card. Forcing state="new"/reps=0 onto an existing record keeps
        # stability, difficulty, step and last_review_at while collapsing the
        # schedule back to a minute-scale learning step, so the next recall is
        # scheduled in ~10 minutes instead of days. Only the re-queue date moves.
        if _has_fsrs_history(structured, entry["concept"]):
            structured.schedule_mastery_review(entry["concept"], next_review_at=due_dt)
        else:
            structured.schedule_mastery_review(
                entry["concept"],
                next_review_at=due_dt,
                fsrs_state="new",
                reps=0,
            )
        recorded.append(entry)

    if not recorded:
        return []

    structured.update_workspace(pending_verification_concepts=pending_map)

    def _record_chat_review_events(tx: Any) -> None:
        if memory._event_ledger is None:
            return
        for entry in recorded:
            ck = str(entry["concept_key"])
            memory._event_ledger.record_event(
                EVENT_REVIEW_SCHEDULED,
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                scope="learning",
                idempotency_key=f"chat-review:{canonical_ws}:{ck}:{cleaned_turn or 'turn'}",
                payload_ref={
                    "concept": entry["concept"],
                    "concept_key": ck,
                    "assistance_level": "demonstrated",
                    "next_due": entry["next_review_at"],
                },
                transaction=tx,
            )

    memory._persist_structured(
        workspace_id,
        in_tx=_record_chat_review_events if memory._event_ledger is not None else None,
    )
    return recorded
