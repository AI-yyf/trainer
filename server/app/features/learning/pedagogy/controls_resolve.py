"""Pedagogy-control resolution and post-strategy refresh.

Maps evidence, streaks and learner profile into one `PedagogyControls`,
and re-resolves after a strategy change.
"""

from __future__ import annotations

from .context_pressure import (
    normalize_project_complexity,
    normalize_task_urgency,
    normalize_time_budget,
)
from .controls_pressure import (
    _raise_pedagogy_mode,
    _steady_pedagogy_mode,
    apply_context_pressure,
)
from .evidence_models import (
    DEGRADE_PREFERENCES,
    RAISE_PREFERENCES,
    ExplanationMode,
    LearningEvidenceSignals,
    PedagogyControls,
)
from .evidence_parsing import _casefold


def _can_recommend_transfer(*, transfer_scene_count: int, transfer_state: str) -> bool:
    return transfer_scene_count >= 2 or _casefold(transfer_state) == "transferable"


def resolve_pedagogy_controls(
    signals: LearningEvidenceSignals | None = None,
    *,
    success_streak: int | None = None,
    failure_streak: int | None = None,
    repeated_failure: bool = False,
    abandoned: bool = False,
    blocked: bool = False,
    concept_success: bool = False,
    verified_success: bool = False,
    historical_error_count: int = 0,
    transfer_scene_count: int = 0,
    transfer_state: str = "",
    user_preference: str = "",
    preferred_teaching_style: str = "",
    time_budget: str = "",
    task_urgency: str = "",
    evidence_confidence: float = 0.5,
    project_complexity: str = "",
    current_ability: str = "",
    affect_recovery: str = "",
) -> PedagogyControls:
    """Turn evidence into difficulty, hints, code reveal, review, and plan bias."""

    resolved = signals or LearningEvidenceSignals(
        success_streak=success_streak or 0,
        failure_streak=failure_streak or 0,
        success_count=max(success_streak or 0, 1 if concept_success or verified_success else 0),
        failure_count=max(failure_streak or 0, historical_error_count),
        repeated_failure=repeated_failure,
        concept_success=concept_success,
        abandoned=abandoned,
        blocked=blocked,
        verified_success=verified_success,
        historical_error_count=historical_error_count,
    )
    streak_success = resolved.success_streak if success_streak is None else success_streak
    streak_failure = resolved.failure_streak if failure_streak is None else failure_streak
    preference = _casefold(user_preference)
    style = _casefold(preferred_teaching_style)
    ability = _casefold(current_ability)
    urgency = normalize_task_urgency(task_urgency)
    budget = normalize_time_budget(time_budget)
    complexity = normalize_project_complexity(project_complexity)
    affect = _casefold(affect_recovery)
    transferable = _can_recommend_transfer(
        transfer_scene_count=transfer_scene_count,
        transfer_state=transfer_state,
    )

    live_struggle = (
        streak_failure >= 2
        or resolved.abandoned
        or abandoned
        or resolved.blocked
        or blocked
        or preference in DEGRADE_PREFERENCES
        or ability == "struggling"
        or affect == "overloaded"
    )
    lingering_failure = (
        streak_success == 0
        and (
            resolved.repeated_failure
            or repeated_failure
            or resolved.failure_count >= 3
        )
    )
    degrade = live_struggle or lingering_failure
    verified = resolved.verified_success or verified_success
    raise_ok = (
        not live_struggle
        and ability != "struggling"
        and (
            preference in RAISE_PREFERENCES
            or (
                evidence_confidence >= 0.4
                and ((streak_success >= 2 and verified) or (ability == "ahead" and verified))
            )
        )
    )

    if degrade:
        controls = PedagogyControls(
            difficulty="easy",
            hint_count=3,
            explanation_depth="rebuild",
            code_reveal="full",
            practice_type="recover",
            review_frequency="sooner",
            material_recommendation="simpler",
            next_plan_step="shrink",
            should_reveal_code=True,
            challenge_level="lower",
            hint_depth="direct",
            review_urgency="high",
            explanation_mode="rebuild",
            next_step_bias="shrink",
            pedagogy_mode="debug_guide",
            success_streak=streak_success,
            failure_streak=streak_failure,
            transfer_scene_count=transfer_scene_count,
            transferable=False,
        )
    elif raise_ok:
        controls = PedagogyControls(
            difficulty="hard",
            hint_count=1,
            explanation_depth="transfer" if transferable else "grounded",
            code_reveal="withhold",
            practice_type="stretch",
            review_frequency="later",
            material_recommendation="transfer" if transferable else "current",
            next_plan_step="widen",
            should_reveal_code=False,
            challenge_level="raise",
            hint_depth="lighter",
            review_urgency="low",
            explanation_mode="transfer" if resolved.concept_success or streak_success >= 2 else "grounded",
            next_step_bias="widen",
            pedagogy_mode=_raise_pedagogy_mode(style, affect),
            success_streak=streak_success,
            failure_streak=streak_failure,
            transfer_scene_count=transfer_scene_count,
            transferable=transferable,
        )
    else:
        hint_count = 2
        if historical_error_count >= 2 or resolved.failure_count >= 2:
            hint_count = 3
        if complexity == "complex":
            hint_count = min(3, hint_count + 1)
        explanation_mode: ExplanationMode = (
            "transfer" if resolved.concept_success else "grounded"
        )
        controls = PedagogyControls(
            difficulty="medium",
            hint_count=hint_count,
            explanation_depth="transfer" if transferable else "grounded",
            code_reveal="scaffold",
            practice_type="focused",
            review_frequency="normal",
            material_recommendation="transfer" if transferable else "current",
            next_plan_step="hold",
            should_reveal_code=False,
            challenge_level="steady",
            hint_depth="guided",
            review_urgency="low" if resolved.success_count >= 1 else "normal",
            explanation_mode=explanation_mode,
            next_step_bias="steady",
            pedagogy_mode=_steady_pedagogy_mode(style, affect, streak_failure),
            success_streak=streak_success,
            failure_streak=streak_failure,
            transfer_scene_count=transfer_scene_count,
            transferable=transferable,
        )
    return apply_context_pressure(
        controls,
        time_budget=budget,
        task_urgency=urgency,
        project_complexity=complexity,
        transferable=transferable,
    )




def refresh_controls_after_strategy(
    controls: PedagogyControls,
    *,
    challenge_level: str,
    hint_depth: str,
    review_urgency: str,
    explanation_mode: str,
    next_step_bias: str,
) -> PedagogyControls:
    """Keep strategy preference, then re-materialize structured training controls."""

    blended = resolve_pedagogy_controls(
        LearningEvidenceSignals(
            success_streak=controls.success_streak,
            failure_streak=controls.failure_streak,
            success_count=max(controls.success_streak, 1 if challenge_level == "raise" else 0),
            failure_count=max(controls.failure_streak, 1 if challenge_level == "lower" else 0),
            repeated_failure=challenge_level == "lower" and controls.failure_streak >= 1,
            concept_success=explanation_mode == "transfer",
            abandoned=next_step_bias == "shrink" and challenge_level == "lower",
            verified_success=challenge_level == "raise",
            historical_error_count=controls.failure_streak,
        ),
        transfer_scene_count=controls.transfer_scene_count,
        transfer_state="transferable" if controls.transferable else "",
        user_preference="too_hard" if challenge_level == "lower" else "too_simple" if challenge_level == "raise" else "",
        time_budget=controls.time_budget,
        task_urgency=controls.task_urgency,
        project_complexity=controls.project_complexity,
    )
    return apply_context_pressure(
        PedagogyControls(
            difficulty=blended.difficulty,
            hint_count=blended.hint_count,
            explanation_depth=blended.explanation_depth,
            code_reveal=blended.code_reveal,
            practice_type=blended.practice_type,
            review_frequency=blended.review_frequency,
            material_recommendation=blended.material_recommendation,
            next_plan_step=blended.next_plan_step,
            should_reveal_code=blended.should_reveal_code,
            challenge_level=(
                "lower" if challenge_level == "lower" else "raise" if challenge_level == "raise" else "steady"
            ),
            hint_depth="direct" if hint_depth == "direct" else "lighter" if hint_depth == "lighter" else "guided",
            review_urgency="high" if review_urgency == "high" else "low" if review_urgency == "low" else "normal",
            explanation_mode=(
                "rebuild"
                if explanation_mode == "rebuild"
                else "transfer"
                if explanation_mode == "transfer"
                else "grounded"
            ),
            next_step_bias="shrink" if next_step_bias == "shrink" else "widen" if next_step_bias == "widen" else "steady",
            pedagogy_mode=blended.pedagogy_mode,
            success_streak=controls.success_streak,
            failure_streak=controls.failure_streak,
            transfer_scene_count=controls.transfer_scene_count,
            transferable=blended.transferable,
            time_budget=controls.time_budget,
            project_complexity=controls.project_complexity,
            task_urgency=controls.task_urgency,
        ),
        time_budget=controls.time_budget,
        task_urgency=controls.task_urgency,
        project_complexity=controls.project_complexity,
        transferable=blended.transferable,
    )


