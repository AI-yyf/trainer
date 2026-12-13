"""Context-pressure adaptation of pedagogy controls.

Shifts difficulty, hints and explanation depth from the learner's time
budget, urgency and project complexity, then picks the pedagogy mode.
"""

from __future__ import annotations

from .context_pressure import (
    normalize_project_complexity,
    normalize_task_urgency,
    normalize_time_budget,
)
from .evidence_models import PedagogyControls, PedagogyMode


def apply_context_pressure(
    controls: PedagogyControls,
    *,
    time_budget: str = "normal",
    task_urgency: str = "medium",
    project_complexity: str = "moderate",
    transferable: bool | None = None,
) -> PedagogyControls:
    """Shorten scope and add scaffolding from real budget/complexity/urgency.

    Urgency and a tight budget never unlock transfer. High complexity refuses a
    huge next step. Low complexity plus a success streak can still stretch locally.
    """

    budget = normalize_time_budget(time_budget)
    urgency = normalize_task_urgency(task_urgency)
    complexity = normalize_project_complexity(project_complexity)
    can_transfer = controls.transferable if transferable is None else transferable
    compressed = budget == "tight" or urgency == "high"
    simple_stretch = complexity == "simple" and controls.success_streak >= 2 and not compressed

    difficulty = controls.difficulty
    hint_count = controls.hint_count
    explanation_depth = controls.explanation_depth
    code_reveal = controls.code_reveal
    practice_type = controls.practice_type
    review_frequency = controls.review_frequency
    material_recommendation = controls.material_recommendation
    next_plan_step = controls.next_plan_step
    should_reveal_code = controls.should_reveal_code
    challenge_level = controls.challenge_level
    hint_depth = controls.hint_depth
    review_urgency = controls.review_urgency
    explanation_mode = controls.explanation_mode
    next_step_bias = controls.next_step_bias
    pedagogy_mode = controls.pedagogy_mode

    if material_recommendation == "transfer" and not can_transfer:
        material_recommendation = "current"
        explanation_depth = "grounded" if explanation_depth == "transfer" else explanation_depth

    if compressed:
        next_plan_step = "shrink"
        next_step_bias = "shrink"
        hint_count = min(3, max(hint_count, 2))
        if hint_depth == "lighter":
            hint_depth = "guided"
        if code_reveal == "withhold":
            code_reveal = "scaffold"
            should_reveal_code = False
        if practice_type == "stretch":
            practice_type = "focused"
        if challenge_level == "raise":
            challenge_level = "steady"
        if difficulty == "hard":
            difficulty = "medium"
        if material_recommendation == "transfer":
            material_recommendation = "current"
        if urgency == "high":
            review_frequency = "sooner"
            review_urgency = "high"
            if pedagogy_mode == "socratic":
                pedagogy_mode = "direct"

    if complexity == "complex" and not simple_stretch:
        if next_plan_step == "widen":
            next_plan_step = "shrink" if compressed else "hold"
        if next_step_bias == "widen":
            next_step_bias = "shrink" if compressed else "steady"
        hint_count = min(3, max(hint_count, 2))
        if code_reveal == "withhold":
            code_reveal = "scaffold"
            should_reveal_code = False
        if material_recommendation == "transfer" and not can_transfer:
            material_recommendation = "current"

    return PedagogyControls(
        difficulty=difficulty,
        hint_count=hint_count,
        explanation_depth=explanation_depth,
        code_reveal=code_reveal,
        practice_type=practice_type,
        review_frequency=review_frequency,
        material_recommendation=material_recommendation,
        next_plan_step=next_plan_step,
        should_reveal_code=should_reveal_code,
        challenge_level=challenge_level,
        hint_depth=hint_depth,
        review_urgency=review_urgency,
        explanation_mode=explanation_mode,
        next_step_bias=next_step_bias,
        pedagogy_mode=pedagogy_mode,
        success_streak=controls.success_streak,
        failure_streak=controls.failure_streak,
        transfer_scene_count=controls.transfer_scene_count,
        transferable=can_transfer,
        time_budget=budget,
        project_complexity=complexity,
        task_urgency=urgency,
    )


def _raise_pedagogy_mode(style: str, affect: str) -> PedagogyMode:
    if affect in {"fragile", "overloaded"}:
        return "direct"
    if style in {"direct", "hands-on"}:
        return "direct"
    return "socratic"


def _steady_pedagogy_mode(style: str, affect: str, failure_streak: int) -> PedagogyMode:
    if affect == "overloaded" or failure_streak >= 1 and affect == "fragile":
        return "debug_guide"
    if style in {"socratic", "guided", "concept-first"}:
        return "socratic"
    if style in {"direct", "hands-on"}:
        return "direct"
    return "direct"


