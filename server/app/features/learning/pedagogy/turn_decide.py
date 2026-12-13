"""Deterministic governance gate for one coaching turn.

Decides what the program may do this turn: mint a formal task, commit a
plan, withhold spoilers, downgrade assistance. The model keeps every
pedagogical choice.
"""

from __future__ import annotations

from .turn_facts import TurnDecision, TurnFacts
from .turn_smalltalk import is_casual_greeting_or_smalltalk


def decide_turn(facts: TurnFacts) -> TurnDecision:
    """Return the structured governance boundary decision for one turn."""

    message = " ".join(str(facts.message or "").split())
    normalized_intent = str(facts.requested_intent or "coach").strip().lower()
    normalized_answer_mode = str(facts.answer_mode or "").strip().lower()
    explicit_intent = facts.intent_source == "explicit"
    evidence: list[str] = []

    if facts.due_review_count > 0 and not facts.intervention_allowed:
        evidence.append(f"intervention_blocked:{facts.intervention_reason or 'policy'}")

    # 1. Explicit reveal or direct-mode exit from closed-book assessment.
    if facts.assessment_revealed_answer or (
        facts.active_closed_book and normalized_answer_mode == "direct"
    ):
        evidence.append("explicit:assessment_revealed_answer")
        return TurnDecision(
            mode="direct_answer",
            source="explicit_user",
            confidence="known",
            reason="Explicit answer reveal requested; exit closed-book mode and explain.",
            allow_question=False,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            closed_book_assessment=False,
            assessment_revealed_answer=True,
            evidence=evidence,
        )

    # 2. Explicit direct-answer policy.
    if normalized_answer_mode == "direct":
        evidence.append("direct_answer_mode")
        return TurnDecision(
            mode="direct_answer",
            source="explicit_user",
            confidence="known",
            reason="Explicit direct answer mode selected.",
            allow_question=False,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            closed_book_assessment=False,
            assessment_revealed_answer=False,
            evidence=evidence,
        )

    # 3. Explicit UI or slash-command formal intents.
    if explicit_intent and normalized_intent in {"review", "plan", "task", "next_task"}:
        if normalized_intent == "review":
            evidence.append("explicit_review_intent:review")
            return TurnDecision(
                mode="review",
                source="explicit_user",
                confidence="known",
                reason="Explicit review mode active.",
                allow_question=True,
                allow_formal_task=False,
                allow_formal_plan=False,
                allow_review=True,
                may_interrupt=False,
                closed_book_assessment=bool(facts.active_closed_book),
                assessment_revealed_answer=False,
                evidence=evidence,
            )
        if normalized_intent == "plan":
            evidence.append("explicit_plan_intent:plan")
            return TurnDecision(
                mode="plan",
                source="explicit_user",
                confidence="known",
                reason="Explicit formal plan action requested.",
                allow_question=True,
                allow_formal_task=False,
                allow_formal_plan=True,
                allow_review=False,
                may_interrupt=False,
                evidence=evidence,
            )
        evidence.append(f"explicit_practice_intent:{normalized_intent}")
        return TurnDecision(
            mode="practice",
            source="explicit_user",
            confidence="known",
            reason="Explicit formal practice action requested.",
            allow_question=True,
            allow_formal_task=True,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    # 4. Active closed-book continuation (must come before non-explicit blockers).
    if facts.active_closed_book:
        evidence.append("closed_book_continued")
        return TurnDecision(
            mode="review",
            source="explicit_user",
            confidence="known",
            reason="Closed-book assessment is active; withhold the answer until revealed.",
            allow_question=True,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=True,
            may_interrupt=False,
            closed_book_assessment=True,
            assessment_revealed_answer=False,
            evidence=evidence,
        )

    # 5. Record blocked inferred formal intents without enabling formal flows.
    if not explicit_intent and normalized_intent in {"review", "plan", "task", "next_task"}:
        evidence.append(f"inferred_intent_blocked:{normalized_intent}")

    # 6. Learner-state rescue / onboarding / due review interruption.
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

    if (
        facts.needs_review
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

    # 7. Active goal / trusted evidence context signals (non-gating).
    if facts.has_active_goal:
        evidence.append("turn_context:goal")
    elif facts.has_trusted_evidence:
        evidence.append("turn_context:evidence")

    # 8. Casual smalltalk / empty turn vs model-autonomous teaching turn.
    if not message or is_casual_greeting_or_smalltalk(message):
        evidence.append("turn_context:smalltalk" if message else "turn_context:unknown")
        return TurnDecision(
            mode="chat",
            source="default" if message else "unknown",
            confidence="known" if message else "unknown",
            reason="No explicit governance trigger; converse naturally.",
            allow_question=False,
            allow_formal_task=False,
            allow_formal_plan=False,
            allow_review=False,
            may_interrupt=False,
            evidence=evidence,
        )

    evidence.append("turn_context:teach")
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
