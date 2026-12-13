"""Profile-sourced controls and context application.

Derives controls from a stored learner profile, exposes the routing
overrides and writes the resolved controls onto a coach context.
"""

from __future__ import annotations

from typing import Any, Literal

from .context_pressure import (
    normalize_project_complexity,
    normalize_task_urgency,
    normalize_time_budget,
)
from .controls_resolve import _can_recommend_transfer
from .evidence_models import (
    ChallengeLevel,
    CodeReveal,
    Difficulty,
    ExplanationDepth,
    ExplanationMode,
    HintDepth,
    MaterialRecommendation,
    NextPlanStep,
    PedagogyControls,
    PedagogyMode,
    PracticeType,
    ReviewFrequency,
)
from .evidence_parsing import _casefold, _text


def controls_from_profile(profile: Any) -> PedagogyControls | None:
    if profile is None:
        return None
    if isinstance(profile, dict):
        def getter(key: str, default: Any = None) -> Any:
            return profile.get(key, default)
    else:
        def getter(key: str, default: Any = None) -> Any:
            return getattr(profile, key, default)

    def pick(key: str, *aliases: str, default: str = "") -> str:
        for candidate in (key, *aliases):
            value = _casefold(getter(candidate, ""))
            if value:
                return value
        return default

    scene_count_raw = getter("transfer_scene_count", getter("transferSceneCount", 0))
    try:
        scene_count = int(scene_count_raw or 0)
    except (TypeError, ValueError):
        scene_count = 0
    hint_raw = getter("hint_count", getter("hintCount", 2))
    try:
        hint_count = max(1, min(5, int(hint_raw or 2)))
    except (TypeError, ValueError):
        hint_count = 2
    difficulty_value = pick("difficulty", default="medium")
    difficulty: Difficulty = (
        "easy" if difficulty_value == "easy" else "hard" if difficulty_value == "hard" else "medium"
    )
    depth_value = pick("explanation_depth", "explanationDepth", default="grounded")
    explanation_depth: ExplanationDepth = (
        "rebuild" if depth_value == "rebuild" else "transfer" if depth_value == "transfer" else "grounded"
    )
    reveal_value = pick("code_reveal", "codeReveal", default="scaffold")
    code_reveal: CodeReveal = (
        "full" if reveal_value == "full" else "withhold" if reveal_value == "withhold" else "scaffold"
    )
    practice_value = pick("practice_type", "practiceType", default="focused")
    practice_type: PracticeType = (
        "recover" if practice_value == "recover" else "stretch" if practice_value == "stretch" else "focused"
    )
    frequency_value = pick("review_frequency", "reviewFrequency", default="normal")
    review_frequency: ReviewFrequency = (
        "sooner" if frequency_value == "sooner" else "later" if frequency_value == "later" else "normal"
    )
    material_value = pick("material_recommendation", "materialRecommendation", default="current")
    material_recommendation: MaterialRecommendation = (
        "simpler" if material_value == "simpler" else "transfer" if material_value == "transfer" else "current"
    )
    next_plan_value = pick("next_plan_step", "nextPlanStep")
    bias_value = pick("next_step_bias", "nextStepBias", default="steady")
    next_plan_step: NextPlanStep = (
        "shrink"
        if next_plan_value == "shrink" or (not next_plan_value and bias_value == "shrink")
        else "widen"
        if next_plan_value == "widen" or (not next_plan_value and bias_value == "widen")
        else "hold"
    )
    challenge_value = pick("challenge_level", "challengeLevel", default="steady")
    challenge_level: ChallengeLevel = (
        "lower" if challenge_value == "lower" else "raise" if challenge_value == "raise" else "steady"
    )
    hint_value = pick("hint_depth", "hintDepth", default="guided")
    hint_depth: HintDepth = (
        "direct" if hint_value == "direct" else "lighter" if hint_value == "lighter" else "guided"
    )
    urgency_value = pick("review_urgency", "reviewUrgency", default="normal")
    review_urgency: Literal["high", "normal", "low"] = (
        "high" if urgency_value == "high" else "low" if urgency_value == "low" else "normal"
    )
    mode_value = pick("explanation_mode", "explanationMode", default="grounded")
    explanation_mode: ExplanationMode = (
        "rebuild" if mode_value == "rebuild" else "transfer" if mode_value == "transfer" else "grounded"
    )
    next_bias: Literal["shrink", "steady", "widen"] = (
        "shrink" if bias_value == "shrink" else "widen" if bias_value == "widen" else "steady"
    )
    pedagogy_value = pick("pedagogy_mode", "pedagogyMode", default="direct")
    pedagogy_mode: PedagogyMode = (
        "socratic"
        if pedagogy_value == "socratic"
        else "debug_guide"
        if pedagogy_value == "debug_guide"
        else "direct"
    )
    try:
        success_streak = int(getter("success_streak", getter("successStreak", 0)) or 0)
    except (TypeError, ValueError):
        success_streak = 0
    try:
        failure_streak = int(getter("failure_streak", getter("failureStreak", 0)) or 0)
    except (TypeError, ValueError):
        failure_streak = 0
    return PedagogyControls(
        difficulty=difficulty,
        hint_count=hint_count,
        explanation_depth=explanation_depth,
        code_reveal=code_reveal,
        practice_type=practice_type,
        review_frequency=review_frequency,
        material_recommendation=material_recommendation,
        next_plan_step=next_plan_step,
        should_reveal_code=bool(getter("should_reveal_code", getter("shouldRevealCode", False))),
        challenge_level=challenge_level,
        hint_depth=hint_depth,
        review_urgency=review_urgency,
        explanation_mode=explanation_mode,
        next_step_bias=next_bias,
        pedagogy_mode=pedagogy_mode,
        success_streak=success_streak,
        failure_streak=failure_streak,
        transfer_scene_count=scene_count,
        transferable=_can_recommend_transfer(
            transfer_scene_count=scene_count,
            transfer_state=_text(getter("transfer_state", getter("transferState", ""))),
        ),
        time_budget=normalize_time_budget(getter("time_budget", getter("timeBudget", "normal"))),
        project_complexity=normalize_project_complexity(
            getter("project_complexity", getter("projectComplexity", "moderate"))
        ),
        task_urgency=normalize_task_urgency(getter("task_urgency", getter("taskUrgency", "medium"))),
    )


def routing_learner_overrides(controls: PedagogyControls | None) -> dict[str, object]:
    if controls is None:
        return {"difficulty_preference": "medium", "needs_rescue": False}
    return {
        "difficulty_preference": controls.difficulty,
        "needs_rescue": controls.challenge_level == "lower" or controls.practice_type == "recover",
        "preferred_practice_type": controls.practice_type,
        "review_frequency": controls.review_frequency,
        "material_recommendation": controls.material_recommendation,
        "time_budget": controls.time_budget,
        "project_complexity": controls.project_complexity,
        "task_urgency": controls.task_urgency,
    }


def review_after_days_for_frequency(frequency: str, *, default: int = 2) -> int:
    normalized = _casefold(frequency)
    if normalized == "sooner":
        return 1
    if normalized == "later":
        return 4
    return default


def apply_controls_to_context(context: Any, controls: PedagogyControls | None) -> Any:
    if context is None or controls is None:
        return context
    update = {
        "difficulty": controls.difficulty,
        "hint_count": controls.hint_count,
        "code_reveal": controls.code_reveal,
        "practice_type": controls.practice_type,
        "review_frequency": controls.review_frequency,
        "material_recommendation": controls.material_recommendation,
        "next_plan_step": controls.next_plan_step,
        "should_reveal_code": controls.should_reveal_code,
        "pedagogy_mode": controls.pedagogy_mode,
    }
    copier = getattr(context, "model_copy", None)
    if callable(copier):
        return copier(update=update)
    for key, value in update.items():
        setattr(context, key, value)
    return context


