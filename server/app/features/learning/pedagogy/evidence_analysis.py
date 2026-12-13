"""Learning-evidence analysis.

Turns a list of raw outcomes into `LearningEvidenceSignals` and the
confidence score the controls layer consumes.
"""

from __future__ import annotations

from typing import Any

from .evidence_models import FAILURE_OUTCOMES, LearningEvidenceSignals
from .evidence_parsing import (
    _counts_as_success_proof,
    _missing_or_checks,
    _outcome_is_evaluator_verified,
    _outcome_name,
    _outcome_summary,
    _repetition_count,
)


def pedagogy_evidence_confidence(
    *,
    verified_success: bool = False,
    success_count: int = 0,
    outcomes: list[Any] | None = None,
) -> float:
    """Map proof strength to confidence. Unverified success stays low-trust."""

    if verified_success:
        return 0.8
    if int(success_count or 0) > 0:
        return 0.25
    # Client-claimed pass/landed labels without evaluator+verified_result are not proof,
    # but they are still low-trust evidence that must not mint live objects.
    for item in outcomes or []:
        name = _outcome_name(item)
        if name in {"code_landed", "tests_passed"} and not _outcome_is_evaluator_verified(item):
            return 0.25
    return 0.5


def analyze_learning_evidence(outcomes: list[Any] | None, *, limit: int = 6) -> LearningEvidenceSignals:
    recent = list(outcomes or [])[: max(1, limit)]
    success_count = 0
    failure_count = 0
    repeated_failure = False
    concept_success = False
    abandoned = False
    blocked = False
    verified_success = False
    evidence: list[str] = []

    for item in recent:
        name = _outcome_name(item)
        # Overwrite key is concept+outcome+action; streak/count must use
        # repetition_count so identical consecutive signals still pace pedagogy.
        reps = max(1, _repetition_count(item))
        if _counts_as_success_proof(item):
            success_count += reps
        if name in FAILURE_OUTCOMES or _missing_or_checks(item):
            failure_count += reps
        if name in FAILURE_OUTCOMES and reps >= 2:
            repeated_failure = True
        if name == "concept_answered_correctly":
            concept_success = True
        if name == "task_abandoned":
            abandoned = True
        if name == "blocked":
            blocked = True
        if name in {"code_landed", "tests_passed"} and _outcome_is_evaluator_verified(item):
            verified_success = True
        if len(evidence) < 4:
            summary = _outcome_summary(item)
            if summary:
                evidence.append(summary)

    success_streak = 0
    for item in recent:
        if _counts_as_success_proof(item):
            success_streak += max(1, _repetition_count(item))
        else:
            break

    failure_streak = 0
    for item in recent:
        if _outcome_name(item) in FAILURE_OUTCOMES or _missing_or_checks(item):
            failure_streak += max(1, _repetition_count(item))
        else:
            break

    return LearningEvidenceSignals(
        success_streak=success_streak,
        failure_streak=failure_streak,
        success_count=success_count,
        failure_count=failure_count,
        repeated_failure=repeated_failure,
        concept_success=concept_success,
        abandoned=abandoned,
        blocked=blocked,
        verified_success=verified_success,
        historical_error_count=failure_count,
        evidence=tuple(evidence),
    )


