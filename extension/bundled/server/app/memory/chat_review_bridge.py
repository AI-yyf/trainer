"""Deterministic cross-domain chat-demonstrated -> FSRS pending-verification concept bridge.

Zero LLM calls: inspects a completed, non-closed-book coaching turn and
identifies 1-3 high-value unverified concepts across coding, math/theory,
research/papers, and general study domains so demonstrated explanations enter
FSRS spaced review idempotently without minting speculative formal TrainingCards.
"""

from __future__ import annotations

import re
from datetime import datetime, timedelta
from typing import Any

from ..core.models import utc_now_iso
from .models import utc_now

_CJK_RE = re.compile(r"[\u4e00-\u9fff]+")
_BACKTICK_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_.\-]{1,63})`")
_BOLD_TERM_RE = re.compile(r"\*\*([^\*\n]{2,64})\*\*")
_HEADING_RE = re.compile(r"^\s{0,3}#{1,4}\s+([^\n]{2,72})", re.MULTILINE)
_LATIN_PHRASE_RE = re.compile(r"\b([A-Z][A-Za-z0-9_+\-]{2,}(?:\s+[A-Z]?[A-Za-z0-9_+\-]{2,}){0,2})\b")
_CJK_CONCEPT_RE = re.compile(
    r"(?:什么(?:是|叫)|原理(?:是|与)?|理解|解释|实现|推导|复习|考考我|为什么(?:要)?)\s*"
    r"([A-Za-z0-9_+\-\u4e00-\u9fff]{2,24})"
)
_CJK_SPAN_RE = re.compile(r"[\u4e00-\u9fff]{2,14}(?:[A-Za-z0-9_+\-]+[\u4e00-\u9fff]{0,10})?")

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
        "attention",  # kept when paired with qualifier, filtered only as standalone generic if needed
    }
    - {"attention"}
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
    if "```" in text:
        return True
    if any(marker in text for marker in _MATH_MARKERS):
        return True
    cjk_count = sum(len(part) for part in _CJK_RE.findall(text))
    if cjk_count >= 35:
        return True
    return len(text) >= 140


def infer_domain_kind(user_message: str, reply_content: str, *, scenario: str = "") -> str:
    combined = f"{user_message}\n{reply_content}".lower()
    if "```" in reply_content or scenario in {"debug_loop", "function_guidance", "idea_implementation"}:
        return "code"
    if any(marker.lower() in combined for marker in _MATH_MARKERS):
        return "math_theory"
    if any(marker in combined for marker in _RESEARCH_MARKERS):
        return "literature_research"
    return "general_study"


def _build_cross_domain_recall_prompt(
    concept: str,
    *,
    domain_kind: str,
    chinese: bool,
) -> str:
    if domain_kind == "code":
        return (
            f"不看刚才的示例，独立写出或说出「{concept}」的关键实现步骤与边界条件，并在新场景验证。"
            if chinese
            else f"Without looking back at the example, reproduce the key implementation and edge cases for {concept} on a fresh case."
        )
    if domain_kind == "math_theory":
        return (
            f"不看笔记，自己从前提假设重新推导一遍「{concept}」并解释物理/直觉意义。"
            if chinese
            else f"Derive {concept} from its starting assumptions without notes and explain what breaks if a premise changes."
        )
    if domain_kind == "literature_research":
        return (
            f"用自己的话总结「{concept}」的核心方法、关键对比基线与适用前提。"
            if chinese
            else f"Summarize from memory the core mechanism, baseline contrast, and assumptions behind {concept}."
        )
    return (
        f"合上资料，从记忆中讲清「{concept}」的核心原理，并举一个你自己的新例子。"
        if chinese
        else f"Explain {concept} from memory without peeking, then apply it to one new example of your own."
    )


def _clean_candidate(raw: str) -> str:
    cleaned = str(raw or "").strip().strip("`'\".,:;!?()[]{}<>，。：；！？（）【】")
    if not cleaned:
        return ""
    lowered = cleaned.casefold()
    if lowered in _STOPWORDS_EN or cleaned in _STOPWORDS_ZH:
        return ""
    if len(cleaned) < 2 or len(cleaned) > 64:
        return ""
    if cleaned.isdigit():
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

    for match in _BACKTICK_RE.findall(f"{user_message}\n{reply_content}"):
        candidates.append(match)
    for match in _BOLD_TERM_RE.findall(reply_content):
        candidates.append(match)
    for match in _HEADING_RE.findall(reply_content):
        candidates.append(match)
    for match in _CJK_CONCEPT_RE.findall(user_message):
        for piece in re.split(r"[与和及、，,]+", match):
            candidates.append(piece)
    for match in _LATIN_PHRASE_RE.findall(f"{user_message}\n{reply_content}"):
        candidates.append(match)
    if not candidates or len(candidates) < max_concepts:
        for match in _CJK_SPAN_RE.findall(user_message):
            candidates.append(match)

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
                "task_hint": _build_cross_domain_recall_prompt(
                    concept,
                    domain_kind=domain_kind,
                    chinese=chinese,
                ),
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
