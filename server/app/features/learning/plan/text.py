"""Lexical helpers shared by concept extraction and task localization.

Stopwords, Chinese concept splitting, phrase hints and the zh-CN/en text
switch every localized plan line goes through.
"""

from __future__ import annotations

import re

STOPWORDS = {
    "a",
    "an",
    "and",
    "api",
    "app",
    "backend",
    "behavior",
    "build",
    "coach",
    "coach-first",
    "code",
    "create",
    "deepen",
    "deeper",
    "evolve",
    "for",
    "forward",
    "from",
    "help",
    "idea",
    "implement",
    "implementation",
    "improve",
    "into",
    "learn",
    "make",
    "more",
    "new",
    "plan",
    "please",
    "plugin",
    "push",
    "project",
    "scaffold",
    "ship",
    "side",
    "stabilize",
    "stage",
    "stages",
    "current",
    "first",
    "goal",
    "master",
    "understand",
    "that",
    "the",
    "this",
    "trainer",
    "turn",
    "with",
    "work",
}

_ZH_GOAL_CLEAN_PREFIX = re.compile(
    r"^(?:请)?(?:帮我)?(?:制定|规划|设计|安排|学习|掌握|理解|搞懂|深入理解|系统学习|学会|实现)\s*"
)
_ZH_GOAL_CLEAN_SUFFIX = re.compile(r"(?:的)?(?:学习|成长|能力)?(?:路线|计划|路径|方案)$")
_ZH_CONCEPT_SPLIT = re.compile(r"[、，,；;。/｜|\n]+|(?:\s*(?:以及|并且|还有)\s*|\s+[与和及并跟]\s+|与|和)")
_ZH_FALLBACK_CONCEPTS = ["问题边界与约束", "核心机制实现", "真实环境验证"]

PHRASE_HINTS = [
    "error handling",
    "state management",
    "code review",
    "unit testing",
    "integration testing",
    "review rhythm",
    "long term memory",
    "project adaptation",
    "idea implementation",
    "user interface",
    "design system",
    "context wiring",
]


def localized_text(en: str, zh: str, language: str | None) -> str:
    return zh if language == "zh-CN" else en

