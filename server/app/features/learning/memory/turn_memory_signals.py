"""Turn-memory signal tables: note/lecture detection, feedback copy and fact specs."""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Any, Literal

from ....core.models import (
    ChatMessage,
)
from ....core.workspace_plan_chrome import (
    ADAPTATION_GUIDE_KEY,
    AFFECT_STATE_KEY,
    COACH_FOCUS_KEY,
    COACH_TURN_KEY,
    COACHING_ADAPTATION_KEY,
    COACHING_FOCUS_KEY,
    CURRENT_TASK_KEY,
    EVALUATION_KEY,
    LEARNER_STATE_KEY,
    NEXT_STEP_HINT_KEY,
    PRINCIPLE_NOTES_KEY,
    PROJECT_SOURCES_KEY,
    TEACHING_DECISION_KEY,
    TONE_DECISION_KEY,
)
from ....core.workspace_runtime_records import (
    normalize_latest_adaptation_guide,
    normalize_latest_affect_state,
    normalize_latest_coach_focus,
    normalize_latest_coach_turn,
    normalize_latest_coaching_adaptation,
    normalize_latest_current_task,
    normalize_latest_learner_state,
    normalize_latest_next_step_hint,
    normalize_latest_principle_notes,
    normalize_latest_project_sources,
    normalize_latest_teaching_decision,
    normalize_latest_tone_decision,
    select_latest_adaptation_guide,
    select_latest_affect_state,
    select_latest_coach_focus,
    select_latest_coach_turn,
    select_latest_coaching_adaptation,
    select_latest_coaching_focus,
    select_latest_current_task,
    select_latest_evaluation,
    select_latest_learner_state,
    select_latest_next_step_hint,
    select_latest_principle_notes,
    select_latest_project_sources,
    select_latest_teaching_decision,
    select_latest_tone_decision,
)
from ....llm.turn_grounding import (
    PROVENANCE_LEARNER_PROVIDED,
    PROVENANCE_TOOL_VERIFIED,
)

ExplanationFeedback = Literal["too_hard", "too_simple"]

_BACKED_PROVENANCES = frozenset({PROVENANCE_TOOL_VERIFIED, PROVENANCE_LEARNER_PROVIDED})

_COACH_DEFAULT_PREF_FIELDS = (
    "memory_scope",
    "working_set_mode",
    "review_cadence",
    "review_reminder_mode",
)

_NOTE_EXPLICIT_REJECTED = (
    r"\b(?:do not|don't|dont|not now|no)\b.{0,48}\b(?:learning\s+)?notes?\b",
    r"(?:\u4e0d\u8981|\u4e0d\u9700\u8981|\u5148\u4e0d\u8981|\u6682\u65f6\u4e0d\u8981).{0,36}(?:\u5b66\u4e60\u7b14\u8bb0|\u5b66\u4e60\u8bb0\u5f55|\u7b14\u8bb0)",
)

_NOTE_EXPLANATION_PREFIXES = (
    "what is",
    "what are",
    "how does",
    "explain",
    "\u4ec0\u4e48\u662f",
    "\u600e\u4e48\u7528",
    "\u5982\u4f55\u4f7f\u7528",
    "\u4ecb\u7ecd",
)

_NOTE_NOUNS = (
    "learning note",
    "learning notes",
    "coach note",
    "teaching note",
    "\u5b66\u4e60\u7b14\u8bb0",
    "\u5b66\u4e60\u8bb0\u5f55",
)

_NOTE_EXPLICIT_EN = (
    r"\b(?:record|save|write\s+down|capture|jot\s+down|log)\s+(?:this\s+as\s+)?(?:a|an|one)?\s*(?:quick\s+|short\s+)?(?:learning|coach|teaching|lecture)?\s*(?:notes?|insight)\b",
    r"\b(?:note|jot)\s+this\s+down\b",
    r"\b(?:add|save|put)\s+this\s+(?:in|into|to)\s+(?:my\s+)?(?:learning\s+)?notes?\b",
    r"\btake\s+a\s+note\s+(?:about|on)\s+this\b",
    r"\bremember\s+this\s+as\s+a\s+(?:learning\s+)?note\b",
    r"\bsave\s+(?:this|that|it|the\s+lecture|the\s+explanation)\s+(?:as\s+a\s+(?:learning|lecture)?\s*note|to\s+(?:my\s+)?(?:library|resources))\b",
)

_NOTE_EXPLICIT_ZH = (
    "\u8bb0\u4e0b\u4e00\u6761\u5b66\u4e60\u7b14\u8bb0",
    "\u8bb0\u5f55\u4e00\u6761\u5b66\u4e60\u8bb0\u5f55",
    "\u4fdd\u5b58\u4e00\u6761\u5b66\u4e60\u7b14\u8bb0",
    "\u5e2e\u6211\u8bb0\u4e00\u6761\u7b14\u8bb0",
    "\u8bb0\u4e00\u6761\u5b66\u4e60\u7b14\u8bb0",
    "\u5e2e\u6211\u8bb0\u4e0b\u6765",
    "\u8bb0\u4e0b\u6765",
    "\u8bb0\u4e00\u4e0b",
    "\u8bb0\u5230\u6211\u7684\u7b14\u8bb0",
    "\u52a0\u8fdb\u5b66\u4e60\u7b14\u8bb0",
    "\u5e2e\u6211\u8bb0\u4e2a\u7b14\u8bb0",
    "\u5199\u4e2a\u7b14\u8bb0",
    "\u5b58\u6210\u5b66\u4e60\u7b14\u8bb0",
    "\u5b58\u5230\u7b14\u8bb0\u91cc",
    "\u505a\u6210\u7b14\u8bb0",
    "\u6574\u7406\u6210\u7b14\u8bb0",
    "\u6574\u7406\u6210\u8bb2\u7a3f",
    "\u5b58\u8fdb\u8d44\u6599\u5e93",
    "\u5b58\u5165\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u5230\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u4e3a\u8bb2\u7a3f",
    "\u4fdd\u5b58\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u5230\u8d44\u6599\u5e93",
)

_LECTURE_SAVE_REJECTED = (
    r"\b(?:do not|don't|dont|not now|no)\b.{0,48}\b(?:save|store|write)\b.{0,32}\b(?:note|lecture|library|resources?)\b",
    r"\b(?:no\s+guardes|ne\s+sauvegarde\s+pas|nicht\s+speichern|não\s+salve)\b",
    r"(?:保存しない|저장하지\s*마)",
    r"(?:\u4e0d\u8981|\u4e0d\u9700\u8981|\u5148\u4e0d\u8981|\u6682\u65f6\u4e0d\u8981).{0,36}(?:\u5b58\u8fdb|\u5b58\u5165|\u4fdd\u5b58|\u6c89\u6dc0|\u7b14\u8bb0|\u8bb2\u7a3f|\u8d44\u6599\u5e93)",
)

_LECTURE_SAVE_MULTILINGUAL = (
    r"\b(?:save|store|export|turn|put)\s+(?:this|that|it|the\s+(?:lecture|explanation|summary|guide)|above)\b.{0,48}\b(?:library|resources?|notes?|markdown|\.md|lecture\s+note)\b",
    r"\b(?:save|create|write)\s+(?:a|an|this)?\s*(?:lecture|study)\s+(?:note|guide)\b",
    r"\bwrite\s+a\s+note\s+in\s+(?:my\s+)?library\b",
    r"\b(?:guardar|guarda|almacenar)\b.{0,36}\b(?:nota|apunte|recursos|biblioteca|markdown|\.md)\b",
    r"\b(?:enregistrer|enregistre|sauvegarder|sauvegarde)\b.{0,36}\b(?:note|fiche|ressources|bibliothèque|markdown|\.md)\b",
    r"\b(?:speichern|speichere|ablegen)\b.{0,36}\b(?:notiz|mitschrift|ressourcen|bibliothek|markdown|\.md)\b",
    r"\b(?:notiz|mitschrift|markdown)\b.{0,24}\b(?:speichern|ablegen)\b",
    r"(?:ノート|講義メモ|資料|マークダウン|markdown|\.md).{0,16}(?:保存|残し|まとめ)",
    r"(?:노트|강의\s*메모|자료실|마크다운|markdown|\.md).{0,16}(?:저장|정리)",
    r"\b(?:salvar|salve|guardar)\b.{0,36}\b(?:nota|anotação|recursos|biblioteca|markdown|\.md)\b",
    r"(?:保存|存成|存为|存进|存入|存到|整理成|沉淀为|沉淀到|写成).{0,16}(?:资料库|笔记|讲稿|markdown|\.md)",
)

_LECTURE_SAVE_PHRASES = (
    "\u6574\u7406\u6210\u7b14\u8bb0",
    "\u6574\u7406\u6210\u8bb2\u7a3f",
    "\u5b58\u8fdb\u8d44\u6599\u5e93",
    "\u5b58\u5165\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u5230\u8d44\u6599\u5e93",
    "\u4fdd\u5b58\u4e3a\u8bb2\u7a3f",
    "\u4fdd\u5b58\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u4e3a\u7b14\u8bb0",
    "\u6c89\u6dc0\u5230\u8d44\u6599\u5e93",
    "\u5b58\u6210\u7b14\u8bb0",
    "\u5b58\u6210\u8bb2\u7a3f",
    "\u5b58\u4e00\u4e0b",
    "\u590d\u4e60\u6587\u6863",
    "\u5b66\u4e60\u6307\u5357",
    "\u6559\u7a0b\u653e\u8fdb",
    "\u5f52\u6863\u8d77\u6765",
    "备课简报",
    "生成备课",
    "做一份备课",
    "帮我备课",
    "自主备课",
    "生成讲稿",
    "准备讲稿",
    "写成讲稿",
    "prepare a lesson",
    "lesson plan",
    "teaching brief",
    "lecture note",
)

_HARD_FEEDBACK = re.compile(
    r"(?:你(?:这次|刚才|上次)?(?:的)?(?:讲解|解释|回答)(?:得)?|"
    r"(?:这个|这次|刚才的)(?:讲解|解释|回答))\s*(?:太|有点太)(?:复杂|难懂|抽象|晦涩)"
    r"|(?:(?:your|that|the previous|this)\s+(?:explanation|answer)\s+(?:was|is|felt)\s+"
    r"|you explained (?:it|that)\s+)(?:a (?:bit|little)\s+)?too\s+"
    r"(?:complicated|complex|abstract|technical|hard to (?:understand|follow))\b",
    re.IGNORECASE,
)

_EASY_FEEDBACK = re.compile(
    r"(?:你(?:这次|刚才|上次)?(?:的)?(?:讲解|解释|回答)(?:得)?|"
    r"(?:这个|这次|刚才的)(?:讲解|解释|回答))\s*(?:太|有点太)(?:简单|浅显|基础)"
    r"|(?:your|that|the previous|this)\s+(?:explanation|answer)\s+(?:was|is|felt)\s+"
    r"(?:a (?:bit|little)\s+)?too\s+(?:simple|basic|shallow)\b",
    re.IGNORECASE,
)

_PRESSURE_NORMALIZER_SPECS: tuple[tuple[str, str, Any], ...] = (
    ("current_task", CURRENT_TASK_KEY, normalize_latest_current_task),
    ("affect_state", AFFECT_STATE_KEY, normalize_latest_affect_state),
    ("learner_state", LEARNER_STATE_KEY, normalize_latest_learner_state),
    ("teaching_decision", TEACHING_DECISION_KEY, normalize_latest_teaching_decision),
    ("tone_decision", TONE_DECISION_KEY, normalize_latest_tone_decision),
    ("adaptation_guide", ADAPTATION_GUIDE_KEY, normalize_latest_adaptation_guide),
    ("project_sources", PROJECT_SOURCES_KEY, normalize_latest_project_sources),
    ("principle_notes", PRINCIPLE_NOTES_KEY, normalize_latest_principle_notes),
    ("coach_focus", COACH_FOCUS_KEY, normalize_latest_coach_focus),
    ("coach_turn", COACH_TURN_KEY, normalize_latest_coach_turn),
    ("next_step_hint", NEXT_STEP_HINT_KEY, normalize_latest_next_step_hint),
    ("coaching_adaptation", COACHING_ADAPTATION_KEY, normalize_latest_coaching_adaptation),
)

_LATEST_FACT_SPECS: tuple[tuple[str, tuple[str, ...], Any], ...] = (
    (CURRENT_TASK_KEY, ("latestCurrentTask", "current_task", "currentTask"), select_latest_current_task),
    (COACHING_FOCUS_KEY, ("latestCoachingFocus",), select_latest_coaching_focus),
    (EVALUATION_KEY, ("latestEvaluation",), select_latest_evaluation),
    (LEARNER_STATE_KEY, ("latestLearnerState",), select_latest_learner_state),
    (TEACHING_DECISION_KEY, ("latestTeachingDecision",), select_latest_teaching_decision),
    (AFFECT_STATE_KEY, ("latestAffectState",), select_latest_affect_state),
    (TONE_DECISION_KEY, ("latestToneDecision",), select_latest_tone_decision),
    (ADAPTATION_GUIDE_KEY, ("latestAdaptationGuide",), select_latest_adaptation_guide),
    (PROJECT_SOURCES_KEY, ("latestProjectSources",), select_latest_project_sources),
    (PRINCIPLE_NOTES_KEY, ("latestPrincipleNotes",), select_latest_principle_notes),
    (COACH_FOCUS_KEY, ("latestCoachFocus",), select_latest_coach_focus),
    (COACH_TURN_KEY, ("latestCoachTurn",), select_latest_coach_turn),
    (NEXT_STEP_HINT_KEY, ("latestNextStepHint",), select_latest_next_step_hint),
    (COACHING_ADAPTATION_KEY, ("latestCoachingAdaptation",), select_latest_coaching_adaptation),
)


def message_requests_explicit_learning_note(message: str | None) -> bool:
    """Return True only when the learner explicitly asks to record a learning note."""
    lowered = " ".join(str(message or "").strip().lower().split())
    if not lowered or any(re.search(pattern, lowered) for pattern in _NOTE_EXPLICIT_REJECTED):
        return False
    if any(noun in lowered for noun in _NOTE_NOUNS) and (
        lowered.startswith(_NOTE_EXPLANATION_PREFIXES)
        or re.match(r"^(?:can|could|would)\s+you\s+(?:explain|describe|tell\s+me)\b", lowered)
    ):
        return False
    if any(re.search(pattern, lowered) for pattern in _NOTE_EXPLICIT_EN):
        return True
    return any(phrase in lowered for phrase in _NOTE_EXPLICIT_ZH)


def message_requests_lecture_note_save(message: str | None) -> bool:
    """Return True when the learner explicitly asks to save a lecture/note into Resources."""
    lowered = " ".join(str(message or "").strip().lower().split())
    if not lowered or any(re.search(pattern, lowered) for pattern in _LECTURE_SAVE_REJECTED):
        return False
    if any(re.search(pattern, lowered) for pattern in _LECTURE_SAVE_MULTILINGUAL):
        return True
    return any(phrase in lowered for phrase in _LECTURE_SAVE_PHRASES)


def _feedback_destination_scope(active_view: object) -> str:
    return "resources" if str(active_view or "").strip().lower() == "resources" else "coach"


def explanation_feedback(
    messages: Sequence[ChatMessage],
    *,
    message: str,
    active_view: str | None,
) -> tuple[ExplanationFeedback, str] | None:
    """Return the feedback kind and the reply it refers to, in the same conversation."""
    if not messages or messages[-1].role != "user" or messages[-1].content != message:
        return None
    stripped = message.strip()
    if _HARD_FEEDBACK.search(stripped):
        feedback: ExplanationFeedback = "too_hard"
    elif _EASY_FEEDBACK.search(stripped):
        feedback = "too_simple"
    else:
        return None

    scope = _feedback_destination_scope(active_view)
    reply_id = ""
    for entry in reversed(messages[:-1]):
        if _feedback_destination_scope(entry.metadata.get("active_view")) != scope or not entry.content.strip():
            continue
        if entry.role == "assistant" and not reply_id:
            if entry.metadata.get("intent") not in {None, "", "coach", "resources", "plan"} or entry.metadata.get("stream_state") in {
                "interrupted",
                "failed",
                "in_progress",
            }:
                return None
            reply_id = entry.id
        elif entry.role == "user":
            return (feedback, reply_id) if reply_id else None
    return None
