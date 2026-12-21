"""Shared intent cues and human labels for learning-management coach tools.

Keeps autonomous tool activation, short-follow-up protection, read-only downgrade
prevention, and 1-Glance activity labels aligned across VS Code and Browser Side
Panel turns without creating upward imports into ``app.api``.
"""

from __future__ import annotations

import re

_ZH_ACTION_WORDS = (
    "清理|清空|清除|删掉|删除|移除|重置|取消|去掉|作废|归档|跳过|忘掉|忘记|忽略|"
    "重新制定|重新生成|重新规划|重做|更新|修改|调整|设置|设定|切换|安排|加入|创建|新建|生成|出几道|出几张|出一道|出一张"
)
_ZH_OBJECT_WORDS = (
    "计划|学习计划|训练|训练内容|训练卡|练习|练习卡|练习题|复习|复习卡|复习队列|待复习|"
    "卡片|阶段|记忆|偏好|习惯|目标|学习目标"
)

_ZH_LEARNING_MGMT_RE = re.compile(
    rf"(?:(?:{_ZH_ACTION_WORDS}).{{0,14}}(?:{_ZH_OBJECT_WORDS})"
    rf"|(?:{_ZH_OBJECT_WORDS}).{{0,12}}(?:{_ZH_ACTION_WORDS}|不要了|都不合理|全删|全清|重来|重新开始)"
    rf"|重新开始(?:学习|训练|计划)|清空(?:所有|全部)?(?:计划|训练|卡片|复习|内容)"
    rf"|清理(?:掉)?(?:目前|当前|现有|旧)?(?:的)?(?:计划|训练|卡片|复习|内容)"
    rf"|忘掉我(?:之前|以前)?说|记住我的(?:偏好|习惯|目标))",
    re.IGNORECASE,
)

_EN_LEARNING_MGMT_RE = re.compile(
    r"(?:\b(?:clear|clean|delete|remove|reset|wipe|drop|purge|archive|skip|dismiss|cancel|forget)\b"
    r".{0,24}\b(?:plan|plans|training|practice|card|cards|flashcard|flashcards|review|reviews|queue|stage|stages|memory|memories|preference|preferences|goal|goals)\b"
    r"|\b(?:remake|rebuild|regenerate|replan|update|change|set|create|make|generate|schedule)\b"
    r".{0,24}\b(?:learning\s+plan|study\s+plan|plan|review\s+card|practice\s+card|flashcard|review|goal|learning\s+goal)\b"
    r"|\b(?:start\s+over|start\s+fresh)\b)",
    re.IGNORECASE,
)

_EXPLICIT_FORMAL_PLAN_CREATE_RE = re.compile(
    r"(?:(?:重新|帮我|请|给我|现在)?(?:制定|重新制定|重新生成|生成|重新规划|重建|新建|创建|重做)"
    r"(?:一个|一份|一套)?(?:新的|新)?(?:正式)?(?:学习|训练)?计划"
    r"|\b(?:create|generate|build|make|remake|rebuild|regenerate|replace)\s+"
    r"(?:a\s+|an\s+|my\s+)?(?:new\s+|fresh\s+|formal\s+)?(?:learning|study)\s+plan\b)",
    re.IGNORECASE,
)

_MUTATION_CUE_TOKENS = (
    "清理",
    "清空",
    "清除",
    "重置",
    "归档",
    "跳过",
    "忘掉",
    "忘记",
    "删掉",
    "删除",
    "移除",
    "训练",
    "卡片",
    "复习卡",
    "练习卡",
    "复习队列",
    "学习目标",
    "偏好",
    "阶段",
    "重新制定",
    "重新生成",
    "clear",
    "reset",
    "wipe",
    "delete",
    "remove",
    "archive",
    "skip",
    "dismiss",
    "forget",
    "flashcard",
    "review card",
    "practice card",
    "remake",
    "replan",
)

_ACTION_LABELS: dict[str, tuple[str, str]] = {
    "clear_learning_state": ("Clear plan & training", "清理计划与训练内容"),
    "clear_plan": ("Clear learning plan", "清理当前学习计划"),
    "clear_training": ("Clear training cards", "清理训练卡片"),
    "clear_reviews": ("Clear due reviews", "清空待复习队列"),
    "archive_card": ("Archive training card", "归档训练卡片"),
    "skip_card": ("Skip training card", "跳过训练卡片"),
    "forget_memory": ("Forget personal memory", "移除个人记忆"),
    "update_goal": ("Update learning goal", "更新学习目标"),
    "clear_goal": ("Clear learning goal", "清空学习目标"),
    "specify_task": ("Set focused practice step", "明确当前练习任务"),
    "next_task": ("Advance to next step", "推进到下一步任务"),
    "create_review_card": ("Create review card", "创建复习卡片"),
    "create_practice_card": ("Create practice card", "创建练习卡片"),
    "schedule_review": ("Schedule spaced review", "安排间隔复习"),
}


def message_requests_learning_management(message: str) -> bool:
    """Return True when the learner asks to inspect/change/clear plan, cards, reviews, memory, or goal."""
    cleaned = " ".join(str(message or "").split()).strip()
    if not cleaned:
        return False
    return bool(_ZH_LEARNING_MGMT_RE.search(cleaned) or _EN_LEARNING_MGMT_RE.search(cleaned))


def message_requests_formal_plan_creation(message: str) -> bool:
    """Return True only when the learner explicitly asks to author or remake a formal learning plan."""
    cleaned = " ".join(str(message or "").split()).strip()
    if not cleaned:
        return False
    return bool(_EXPLICIT_FORMAL_PLAN_CREATE_RE.search(cleaned))


def message_has_learning_mutation_cue(message: str) -> bool:
    """Protect short/mixed learning-management messages from tool stripping or read-only downgrade."""
    cleaned = " ".join(str(message or "").split()).strip()
    if not cleaned:
        return False
    if message_requests_learning_management(cleaned):
        return True
    lowered = cleaned.lower()
    return any(token in lowered for token in _MUTATION_CUE_TOKENS)


def learning_task_action_label(action: str, response_language: str | None = None) -> str:
    """Return a plain 1-Glance localized human label for a ``manage_learning_task`` action."""
    normalized = str(action or "").strip().lower()
    english, chinese = _ACTION_LABELS.get(normalized, ("Learning update", "学习管理更新"))
    lang = str(response_language or "").strip().lower()
    is_zh = lang.startswith("zh") or (not lang and False)
    return chinese if is_zh else english


#: Substrings with which a learner asks for something a tool has to fetch or run.
TOOL_SEEKING_TOKENS: frozenset[str] = frozenset(
    {
        # Chinese
        "运行", "跑一", "跑下", "测试", "验证", "检查", "执行", "搜索", "搜一", "查找", "找一", "看看", "看一下",
        "读一", "读下", "打开", "项目", "工程", "文件夹", "目录", "整个", "所有", "其他", "别的", "另外", "资料",
        "讲讲", "讲解", "解释", "分析", "原理", "计划", "复习", "卡片", "笔记", "讲稿", "保存", "生成", "创建",
        "新建", "截图", "图片", "网页", "链接", "对比", "列出", "查", "清理", "清空", "清除", "删掉", "删除",
        "移除", "重置", "归档", "跳过", "忘掉", "忘记", "训练", "目标", "偏好", "阶段",
        # The Latin product languages (English, Spanish, French, German, Portuguese)
        "run", "test", "verif", "verifica", "check", "search", "find", "look", "read", "open", "project",
        "repo", "folder", "file", "explain", "expli", "explique", "erklär", "analy", "analyse", "walk",
        "overview", "plan", "review", "save", "guarda", "speicher", "enregistre", "note", "card",
        "generate", "create", "fetch", "url", "link", "list", "liste", "show", "ejecu", "exécute",
        "ausführen", "prüf", "such", "cherch", "busca", "clear", "delete", "remove", "reset", "wipe",
        "archive", "skip", "forget", "training", "goal", "stage", "memory",
    }
)


def classify_autonomous_tool_gate(cleaned: str) -> bool | None:
    """Return False for smalltalk, True for research/learning-mgmt turns, or None."""
    from ..features.learning.pedagogy.turn_decision import (
        is_casual_greeting_or_smalltalk,
        is_exploratory_or_research_query,
    )

    if not cleaned or is_casual_greeting_or_smalltalk(cleaned):
        return False
    if is_exploratory_or_research_query(cleaned) or message_requests_learning_management(cleaned):
        return True
    return None
