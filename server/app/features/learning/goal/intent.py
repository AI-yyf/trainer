"""Goal-intent detection over learner messages.

Recognizes an explicit goal command and derives a goal candidate from a plan
request, in Chinese and English. A goal records a continuous capability focus;
it is deliberately not a mastery score.
"""

from __future__ import annotations

import logging
import re
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    pass

logger = logging.getLogger(__name__)

_ZH_GOAL_INTENT = re.compile(
    r"^(?:请)?(?:我(?:真的|真心|一直|很|想|打算)?(?:要|想|希望|打算)|(?:请)?帮我|我想要)\s*"
    r"(?:真正|认真|好好|彻底)?(?:学会|学懂|掌握|搞懂|弄懂|系统(?:地)?学习|系统学|从零(?:开始)?学习|从头(?:开始)?学)\s*"
    r"(?P<title>.+)$"
)
_ZH_SYSTEMATIC_GOAL = re.compile(
    r"^(?:请)?(?:系统(?:地)?学习|系统学|从零(?:开始)?学习|从头(?:开始)?学)\s*(?P<title>.+)$"
)
_NON_GOAL_AUDIT_PREFIX = re.compile(
    r"^(?:请)?(?:(?:帮我|给我|先帮我|再)?\s*)?(?:检查|核查|查看|看看|查一下|核对|统计|汇总|审计|解释|分析|说明|介绍|告诉我)"
)
_INVALID_GOAL_TITLE_PREFIX = re.compile(
    r"^(?:的|了|着|过|一点|一半)(?:$|[\s，,。]|[\u4e00-\u9fff])|^一下(?:$|.*(?:为什么|如何|多少|怎么|是不是|是否))",
    re.IGNORECASE,
)
_INVALID_GOAL_TITLE_SUFFIX = re.compile(
    r"(?:的程度(?:如何)?|了一半|证据记录|验证记录|掌握程度|掌握进度)$"
)
_INVALID_GOAL_TITLE_EXACT = frozenset(
    {
        "程度",
        "进度",
        "情况",
        "状态",
        "证据",
        "验证证据",
        "具体验证证据记录",
        "什么",
        "为什么",
    }
)
_QUESTION_TAIL = re.compile(r"(?:吗|呢)$")
_ZH_PLAN_REQUEST = re.compile(
    r"^(?:请)?帮我(?:制定|规划|设计|安排)(?:一个|一份|一套)?"
    r"(?P<body>.+?)(?:的)?(?:学习|成长|能力)?(?:路线|计划|路径|方案)$"
)
# An explicit "set a goal" request is unambiguous, even when the title uses
# "能够/会" instead of the learning verbs below.
_ZH_EXPLICIT_GOAL = re.compile(
    r"^(?:请)?(?:帮我|给我|为我)?(?:设定|设置|定下|定为|立下|立)"
    r"(?:一个|个)?(?:长期|阶段|学习|能力|成长)?(?:的)?目标\s*[:：,，]?\s*(?P<title>.+)$"
)
_EN_EXPLICIT_GOAL = re.compile(
    r"^(?:please\s+)?(?:help\s+me\s+)?(?:set|create|define|establish)\s+"
    r"(?:a|an|my)?\s*(?:long-term|learning|capability|growth)?\s*goal\s*[:,\-]?\s*(?P<title>.+)$",
    re.IGNORECASE,
)
_EN_INTENT = re.compile(
    r"^(?:please\s+)?(?:i\s+(?:really\s+|truly\s+)?(?:want|would like|need|hope|plan)\s+to|"
    r"help me)\s+(?P<verb>learn|master|get good at|become good at|study)\s+(?P<title>.+)$",
    re.IGNORECASE,
)
_EN_SYSTEMATIC = re.compile(
    r"^(?:i\s+(?:want|would like|need)\s+to\s+)?(?:systematically|from scratch)\s+"
    r"(?:learn|study|master)\s+(?P<title>.+)$",
    re.IGNORECASE,
)
_TITLE_PREFIX = re.compile(r"^(?:学习|掌握|关于|针对|how to|about)\s+", re.IGNORECASE)
_TITLE_SUFFIX = re.compile(r"(?:的)?(?:学习)?(?:路线|计划|路径|方案)$")



def normalize_goal_title(value: str) -> str:
    """Collapse whitespace and strip conversational punctuation, bounded."""
    cleaned = re.sub(r"\s+", " ", str(value or "")).strip()
    cleaned = cleaned.strip("。.!！?？:：;；,，、 \t\"'“”‘’")
    return cleaned[:160]



_TITLE_REQUEST_CLAUSE = re.compile(
    r"[，,。;；]\s*(?=(?:请|先|帮我|给我|告诉我|并|然后|再|以及|please\b|and\b))",
    re.IGNORECASE,
)



def _clean_candidate_title(value: str) -> str:
    title = normalize_goal_title(value)
    # "实现 PPO Clip，请先判断我该从哪里开始" -> "实现 PPO Clip"
    title = _TITLE_REQUEST_CLAUSE.split(title, maxsplit=1)[0]
    previous = None
    while title and title != previous:
        previous = title
        title = _TITLE_PREFIX.sub("", title)
        title = _TITLE_SUFFIX.sub("", title).strip()
    return normalize_goal_title(title)



def _is_valid_goal_candidate_title(title: str, original_message: str) -> bool:
    if len(title) < 2:
        return False
    if "?" in title or "？" in title:
        return False
    if title in _INVALID_GOAL_TITLE_EXACT:
        return False
    if _INVALID_GOAL_TITLE_PREFIX.search(title):
        return False
    if _INVALID_GOAL_TITLE_SUFFIX.search(title):
        return False
    if re.search(r"(?:为什么存在|什么意思|是什么)$", title):
        return False
    stripped = str(original_message or "").strip()
    if stripped.endswith(("?", "？")):
        return False
    if _QUESTION_TAIL.search(normalize_goal_title(stripped)):
        return False
    return True



def detect_explicit_goal_command(message: str) -> str | None:
    """Return a goal title when the message explicitly commands setting a goal."""
    raw = normalize_goal_title(message)
    if len(raw) < 4 or raw.startswith("/"):
        return None
    explicit_goal = _ZH_EXPLICIT_GOAL.match(raw) or _EN_EXPLICIT_GOAL.match(raw)
    if not explicit_goal:
        return None
    title = _clean_candidate_title(explicit_goal.group("title"))
    return title if _is_valid_goal_candidate_title(title, message) else None



def detect_goal_candidate(message: str) -> str | None:
    """Return a goal title only for an explicit capability-learning statement.

    Ordinary questions, explanations, audits and chat never match. The caller
    still decides whether to persist the candidate.
    """
    original = str(message or "").strip()
    raw = normalize_goal_title(message)
    if len(raw) < 4 or raw.startswith("/"):
        return None
    if original.endswith(("?", "？")) or _QUESTION_TAIL.search(raw):
        return None

    explicit_title = detect_explicit_goal_command(message)
    if explicit_title:
        return explicit_title

    if _NON_GOAL_AUDIT_PREFIX.match(raw):
        return None

    plan_match = _ZH_PLAN_REQUEST.match(raw)
    if plan_match:
        title = _clean_candidate_title(plan_match.group("body"))
        if _is_valid_goal_candidate_title(title, original):
            return title

    for pattern in (_ZH_GOAL_INTENT, _ZH_SYSTEMATIC_GOAL, _EN_INTENT, _EN_SYSTEMATIC):
        match = pattern.match(raw)
        if not match:
            continue
        title = _clean_candidate_title(match.group("title"))
        if _is_valid_goal_candidate_title(title, original):
            return title
    return None

