"""Governance boundary gate for one coaching turn.

Trainer separates **deterministic governance** (program authority) from
**pedagogical intelligence** (model autonomy):

- **Program decides**: whether a turn may mint a formal practice task
  (``allow_formal_task``), commit a formal learning plan (``allow_formal_plan``),
  withhold spoilers during closed-book assessment (``closed_book_assessment``),
  monotonically downgrade assistance when revealing a closed-book answer
  (``assessment_revealed_answer``), or suppress quizzes when the learner asks
  for a direct answer / urgent rescue.
- **Model decides**: how to explain, how deep to go, where the learner's
  cognitive gap sits, whether to consult resources/skills, and when to pause
  for learner action.

Quoted text, code spans, meta-questions ("how should I review?"), and negated
clauses ("今天先不要复习，继续给我讲 Transformer" / "don't quiz me, explain X")
are stripped before matching formal governance triggers so natural learner
language never accidentally hijacks the turn into an unwanted workflow.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Literal

TurnMode = Literal["chat", "clarify", "direct_answer", "teach", "practice", "review", "plan"]
TurnSource = Literal[
    "explicit_user",
    "learner_state",
    "goal",
    "evidence",
    "review_due",
    "default",
    "unknown",
]
TurnConfidence = Literal["known", "unknown"]
IntentSource = Literal["explicit", "inferred", "none"]

_DIRECT_ANSWER_PATTERN = re.compile(
    r"(直接(告诉|说|给|回答)|不要反问|别反问|别问我|只要答案|把代码给我|"
    r"just tell me|tell me directly|give me the (direct )?answer|no questions|"
    r"don'?t quiz me|stop asking)",
    re.IGNORECASE,
)
_PRACTICE_PATTERN = re.compile(
    r"(带我练|给我(出|一个)?练习|出一个练习|出题|练习一下|"
    r"give me an exercise|give me a practice|let me practice|quiz me on|"
    r"let'?s practice)",
    re.IGNORECASE,
)
_REVIEW_PATTERN = re.compile(
    r"(复习|间隔重复|考考我|帮我回忆|"
    r"review (me|what i learned)|spaced repetition|quiz me for review|"
    r"help me recall)",
    re.IGNORECASE,
)
CLOSED_BOOK_ENTER_PATTERN = re.compile(
    r"(考考我|闭卷(测试|考|抽查|回忆)?|抽查我|测测我|不看答案|"
    r"quiz me(?: for review)?|closed[- ]book|test me(?: without hints)?)",
    re.IGNORECASE,
)
# "直接看答案" is also the label of the composer's reveal button, so a learner
# who types the button's words is understood the same way.
REVEAL_ANSWER_PATTERN = re.compile(
    r"(直接(告诉我|给答案|看答案|把答案|讲答案|给代码)|告诉我答案|给我看答案|把答案给我|"
    r"我不会|直接讲吧|不考了|"
    r"show me the answer|give me the answer|tell me the answer|reveal the answer|just show the code)",
    re.IGNORECASE,
)
_TEACH_PATTERN = re.compile(
    r"(\?|？|什么|为什么|怎么|如何|解释|原理|区别|学习|研究|方向|项目|实现|调试|错误|"
    r"论文|概念|定义|举例|帮我看看|看看这个|继续讲|给我讲|讲讲|推导|分析|"
    r"\bwhat\b|\bwhy\b|\bhow\b|\bexplain\b|\bimplement\b|\bdebug\b|"
    r"\bproject\b|\bconcept\b|\blearn\b|\bresearch\b|\bpaper\b|\bderive\b|"
    r"\breview this (code|change|file)\b)",
    re.IGNORECASE,
)
_PLAN_PATTERN = re.compile(
    r"(制定.{0,6}(学习)?计划|生成.{0,6}(学习)?计划|重排.{0,6}计划|"
    r"plan my learning|create a learning plan|generate a learning plan|"
    r"build a learning plan)",
    re.IGNORECASE,
)

_CLAUSE_SPLIT_PATTERN = re.compile(r"[,，。！？!?;；\n]+")
_FENCED_CODE_PATTERN = re.compile(r"```[\s\S]*?```")
_INLINE_QUOTE_OR_CODE_PATTERN = re.compile(
    r"`[^`\n]+`|「[^」\n]+」|『[^』\n]+』|“[^”\n]+”|\"[^\"\n]+\""
)

_NEGATED_REVIEW_CLAUSE = re.compile(
    r"(?:不要|先不要|先别|别|不用|无需|暂不|暂时不|不想|不打算|跳过|取消|停止|免了)"
    r"[^,，。！？!?;；\n]{0,14}?(?:复习|间隔重复|考考我|闭卷|抽查|测测我|回忆)|"
    r"(?:如何|怎么|为什么)\s*(?:复习|做间隔重复|闭卷)|"
    r"\b(?:don'?t|do not|never|not|no|skip|without|stop|avoid|postpone|instead of)\b"
    r"[^.!?,;\n]{0,28}\b(?:review|reviewing|spaced repetition|quiz|closed[- ]book|test me|recall)\b|"
    r"\bhow (?:do i|to|should i) (?:review|use spaced repetition)\b",
    re.IGNORECASE,
)
_NEGATED_PRACTICE_CLAUSE = re.compile(
    r"(?:不要|先不要|先别|别|不用|无需|暂不|暂时不|不想|跳过)"
    r"[^,，。！？!?;；\n]{0,14}?(?:带我练|给我.{0,3}练习|出.{0,3}练习|出题|练习)|"
    r"\b(?:don'?t|do not|never|not|no|skip|without|stop|avoid|instead of)\b"
    r"[^.!?,;\n]{0,28}\b(?:exercise|exercises|practice|quiz)\b",
    re.IGNORECASE,
)
_NEGATED_PLAN_CLAUSE = re.compile(
    r"(?:不要|先不要|先别|别|不用|无需|暂不|暂时不|不想|跳过)"
    r"[^,，。！？!?;；\n]{0,14}?(?:制定|生成|重排)?.{0,6}计划|"
    r"(?:如何|怎么)\s*(?:制定|生成|规划).{0,6}计划|"
    r"\b(?:don'?t|do not|never|not|no|skip|without|avoid|instead of)\b"
    r"[^.!?,;\n]{0,28}\b(?:learning )?plan\b|"
    r"\bhow (?:do i|to) (?:create|build|make) a (?:learning )?plan\b",
    re.IGNORECASE,
)


@dataclass(slots=True)
class TurnFacts:
    """Facts supplied by surrounding runtime services. Makes no policy decisions."""

    message: str
    requested_intent: str = "coach"
    intent_source: IntentSource = "explicit"
    answer_mode: str | None = None
    needs_rescue: bool = False
    needs_review: bool = False
    due_review_count: int = 0
    has_active_goal: bool = False
    has_trusted_evidence: bool = False
    activity_in_progress: bool = False
    intervention_allowed: bool = True
    intervention_reason: str = ""
    onboarding_needed: bool = False
    active_closed_book: bool = False


@dataclass(slots=True)
class TurnDecision:
    mode: TurnMode
    source: TurnSource
    confidence: TurnConfidence
    reason: str
    allow_question: bool = False
    allow_formal_task: bool = False
    allow_formal_plan: bool = False
    allow_review: bool = False
    may_interrupt: bool = False
    closed_book_assessment: bool = False
    assessment_revealed_answer: bool = False
    evidence: list[str] = field(default_factory=list)


def _matches(pattern: re.Pattern[str], text: str) -> str | None:
    match = pattern.search(text)
    return match.group(1) if match else None


def _strip_quoted_material(raw_message: str) -> str:
    """Remove blockquotes, code fences, inline code, and quoted citations."""
    text = _FENCED_CODE_PATTERN.sub(" ", str(raw_message or ""))
    non_blockquote = "\n".join(
        line for line in text.splitlines() if not line.lstrip().startswith(">")
    )
    return _INLINE_QUOTE_OR_CODE_PATTERN.sub(" ", non_blockquote)


def _governance_clauses(
    raw_message: str,
) -> tuple[str, str, str, set[str]]:
    """Return clause-filtered text for (review_text, practice_text, plan_text, negations)."""
    unquoted = _strip_quoted_material(raw_message)
    clauses = [
        " ".join(part.split())
        for part in _CLAUSE_SPLIT_PATTERN.split(unquoted)
        if part.strip()
    ]
    review_clauses: list[str] = []
    practice_clauses: list[str] = []
    plan_clauses: list[str] = []
    negations: set[str] = set()
    for clause in clauses:
        if _NEGATED_REVIEW_CLAUSE.search(clause):
            negations.add("review")
        else:
            review_clauses.append(clause)
        if _NEGATED_PRACTICE_CLAUSE.search(clause):
            negations.add("practice")
        else:
            practice_clauses.append(clause)
        if _NEGATED_PLAN_CLAUSE.search(clause):
            negations.add("plan")
        else:
            plan_clauses.append(clause)
    return (
        " ".join(review_clauses),
        " ".join(practice_clauses),
        " ".join(plan_clauses),
        negations,
    )


def decide_turn(facts: TurnFacts) -> TurnDecision:
    """Return the governance boundary decision for one turn.

    ``requested_intent`` is only a fact. An inferred intent is never enough to
    enter a formal practice/plan flow; that needs an un-negated explicit request.
    """

    raw_message = str(facts.message or "")
    message = " ".join(raw_message.split())
    unquoted_message = " ".join(_strip_quoted_material(raw_message).split())
    review_text, practice_text, plan_text, negations = _governance_clauses(raw_message)
    explicit_intent = facts.intent_source == "explicit"
    evidence: list[str] = []

    direct_cue = _matches(_DIRECT_ANSWER_PATTERN, unquoted_message or message)
    explicit_direct = bool(direct_cue) or str(facts.answer_mode or "").strip().lower() == "direct"
    if direct_cue:
        evidence.append(f"direct_answer_request:{direct_cue}")
    elif explicit_direct:
        evidence.append("direct_answer_mode")

    if "practice" in negations:
        evidence.append("negated_intent:practice")
    if "review" in negations:
        evidence.append("negated_intent:review")
    if "plan" in negations:
        evidence.append("negated_intent:plan")

    practice_cue = _matches(_PRACTICE_PATTERN, practice_text)
    explicit_practice = bool(practice_cue) or (
        explicit_intent
        and facts.requested_intent in {"task", "next_task"}
        and "practice" not in negations
    )
    if practice_cue:
        evidence.append(f"explicit_practice_request:{practice_cue}")
    elif explicit_practice:
        evidence.append(f"explicit_practice_intent:{facts.requested_intent}")

    review_cue = _matches(_REVIEW_PATTERN, review_text)
    explicit_review = bool(review_cue) or (
        explicit_intent
        and facts.requested_intent == "review"
        and "review" not in negations
    )
    if review_cue:
        evidence.append(f"explicit_review_request:{review_cue}")
    elif explicit_review:
        evidence.append("explicit_review_intent:review")

    plan_cue = _matches(_PLAN_PATTERN, plan_text)
    explicit_plan = bool(plan_cue) or (
        explicit_intent
        and facts.requested_intent == "plan"
        and "plan" not in negations
    )
    if plan_cue:
        evidence.append(f"explicit_plan_request:{plan_cue}")
    elif explicit_plan:
        evidence.append("explicit_plan_intent:plan")

    closed_book_cue = _matches(CLOSED_BOOK_ENTER_PATTERN, review_text)
    reveal_answer_cue = _matches(REVEAL_ANSWER_PATTERN, unquoted_message or message)
    if facts.active_closed_book and (explicit_direct or reveal_answer_cue):
        evidence.append("closed_book_exited:answer_requested")
        return TurnDecision(
            mode="direct_answer",
            source="explicit_user",
            confidence="known",
            reason="The learner asked for the answer during closed-book assessment; switch to explanation.",
            allow_question=False,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            closed_book_assessment=False,
            assessment_revealed_answer=True,
            evidence=evidence,
        )

    # 1. "Just tell me" is the strongest constraint: answer, no quiz, no task.
    if explicit_direct:
        return TurnDecision(
            mode="direct_answer",
            source="explicit_user",
            confidence="known",
            reason="The learner explicitly asked for a direct answer.",
            allow_question=False,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 2. Formal practice starts only from an explicit request (or explicit
    #    task/next-task action), never from an inferred or negated chat phrase.
    if explicit_practice:
        return TurnDecision(
            mode="practice",
            source="explicit_user",
            confidence="known",
            reason="The learner explicitly asked to practice.",
            allow_question=True,
            allow_formal_task=True,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 3. Formal review / closed-book assessment.
    if explicit_review or closed_book_cue or facts.active_closed_book:
        is_closed_book = bool(closed_book_cue or facts.active_closed_book)
        if closed_book_cue:
            evidence.append(f"closed_book_entered:{closed_book_cue}")
        elif facts.active_closed_book:
            evidence.append("closed_book_continued")
        return TurnDecision(
            mode="review",
            source="explicit_user" if (explicit_review or closed_book_cue) else "learner_state",
            confidence="known",
            reason=(
                "Closed-book assessment is active; withhold the answer until the learner responds or asks to reveal it."
                if is_closed_book
                else "The learner explicitly asked for review."
            ),
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=True,
            may_interrupt=False,
            closed_book_assessment=is_closed_book,
            assessment_revealed_answer=False,
            evidence=evidence,
        )

    # 4. Formal learning plans only from an explicit plan request.
    if explicit_plan:
        return TurnDecision(
            mode="plan",
            source="explicit_user",
            confidence="known",
            reason="The learner explicitly asked for a learning plan.",
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=True,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 5. Rescue is fix-first; it never mints a task/plan and does not quiz.
    if facts.needs_rescue:
        evidence.append("learner_state:needs_rescue")
        return TurnDecision(
            mode="direct_answer",
            source="learner_state",
            confidence="known",
            reason="The learner is blocked; fix the immediate issue before teaching.",
            allow_question=False,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    teach_cue = _matches(_TEACH_PATTERN, unquoted_message or message)
    if facts.due_review_count > 0 and not facts.intervention_allowed:
        evidence.append(
            f"intervention_blocked:{facts.intervention_reason or 'policy'}"
        )

    # 5b. An unbuilt relationship/context needs one intake question before
    #     teaching or review; it must not mint a task or plan.
    if facts.onboarding_needed:
        evidence.append("learner_state:onboarding_needed")
        return TurnDecision(
            mode="clarify",
            source="learner_state",
            confidence="known",
            reason="Build the relationship context with one focused intake question.",
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 6. Proactive review is allowed only when due, not explicitly declined,
    #    affect permits it, and the learner is not asking a teaching question.
    if (
        "review" not in negations
        and not teach_cue
        and facts.needs_review
        and facts.due_review_count > 0
        and facts.intervention_allowed
        and not facts.activity_in_progress
    ):
        evidence.extend(
            [
                "learner_state:needs_review",
                f"review_due:{facts.due_review_count}",
            ]
        )
        return TurnDecision(
            mode="review",
            source="review_due",
            confidence="known",
            reason="A due review can be offered without interrupting a blocked activity.",
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=True,
            may_interrupt=True,
            evidence=evidence,
        )

    # 7. Active goal or trusted evidence supports model-driven teaching.
    if facts.has_active_goal or facts.has_trusted_evidence:
        source: TurnSource = "goal" if facts.has_active_goal else "evidence"
        evidence.append(f"turn_context:{source}")
        return TurnDecision(
            mode="teach",
            source=source,
            confidence="known",
            reason="Model-autonomous teaching with active learning context.",
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 8. Substantive question or discussion: model decides explanation strategy.
    if teach_cue:
        evidence.append(f"turn_context:teach:{teach_cue}")
        return TurnDecision(
            mode="teach",
            source="default",
            confidence="known",
            reason="Model-autonomous teaching response.",
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 9. Conversational turn: stay natural without inventing a formal state.
    evidence.append("turn_context:unknown")
    return TurnDecision(
        mode="chat",
        source="unknown",
        confidence="unknown",
        reason="No explicit governance trigger; converse naturally.",
        allow_question=False,
        allow_formal_task=False,
        allow_formal_plan=False,
        allow_review=False,
        may_interrupt=False,
        evidence=evidence,
    )
