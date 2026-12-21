"""card_router helpers: _compute_factors, _weighted_score, _top_factor_labels."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    TrainingCardCandidateSnapshot,
    TrainingCardScoreFactors,
)
from ....features.learning.pedagogy.material_recommendation import (
    apply_material_bias_to_factors,
    routing_from_learner_state,
)
from ....platform.text import prefers_chinese as _prefers_chinese
from .card_router_scoring import (
    FACTOR_LABELS,
    FACTOR_LABELS_ZH,
    FACTOR_WEIGHTS,
    _clamp,
)


def _compute_factors(
    card: TrainingCardCandidateSnapshot,
    learner_state: dict[str, Any],
    plan_state: dict[str, Any],
) -> TrainingCardScoreFactors:
    """Compute all 9 weighted score factors for a single card.

    Each factor is in [0.0, 1.0].  The algorithm is deterministic and
    purely rule-based — no ML, no randomness.
    """

    # --- plan_relevance (0.19) ---
    # Does the card map to the active plan stage?
    plan_relevance = 0.3  # baseline
    active_stage_id = plan_state.get("active_stage_id", "")
    active_stage_skills = plan_state.get("active_stage_skills", [])
    if isinstance(active_stage_skills, list) and card.target_skill:
        if card.target_skill in active_stage_skills:
            plan_relevance = 1.0
        else:
            plan_relevance = 0.4
    if card.plan_links and active_stage_id:
        if active_stage_id in card.plan_links:
            plan_relevance = 1.0
    if card.created_from == "plan":
        plan_relevance = max(plan_relevance, 0.85)
    if not plan_state:
        plan_relevance = 0.5  # no plan context, neutral

    # --- blocking_power (0.17) ---
    # Does this card represent an unresolved blocker to progression?
    blocking_power = 0.2  # baseline
    if card.created_from == "dependency_mastery":
        blocking_power = 0.9  # unmastered prerequisite blocks advancement
    if card.created_from == "practice_feedback":
        blocking_power = max(blocking_power, 0.6)
    blockers = learner_state.get("active_blockers", [])
    if isinstance(blockers, list) and card.target_skill:
        if card.target_skill in blockers:
            blocking_power = 1.0

    # --- evidence_gap (0.17) ---
    # What evidence is missing?  Cards targeting knowledge gaps score higher.
    evidence_gap = 0.3
    weaknesses = learner_state.get("weaknesses", [])
    if isinstance(weaknesses, list) and card.focus_area:
        if card.focus_area in weaknesses:
            evidence_gap = 0.9
        elif card.target_skill and card.target_skill in weaknesses:
            evidence_gap = 0.85
    if card.created_from == "conversation":
        evidence_gap = max(evidence_gap, 0.5)  # conversation gaps are moderate evidence gaps
    if card.created_from == "resource":
        evidence_gap = max(evidence_gap, 0.5)

    # --- recency_need (0.12) ---
    # Due review or recent errors boost this factor.
    recency_need = 0.2
    if card.created_from == "review_due":
        recency_need = 1.0
    if card.created_from == "practice_feedback":
        recency_need = max(recency_need, 0.8)
    recent_errors = learner_state.get("recent_errors", [])
    if isinstance(recent_errors, list) and card.focus_area:
        if card.focus_area in recent_errors:
            recency_need = max(recency_need, 0.85)

    # --- resource_trust (0.08) ---
    # Source credibility.  Directly from trust_state if available.
    resource_trust = 0.5  # baseline neutral
    if card.trust_state == "trusted":
        resource_trust = 1.0
    elif card.trust_state == "fresh":
        resource_trust = 0.8
    elif card.trust_state == "unknown":
        resource_trust = 0.5
    elif card.trust_state == "stale":
        resource_trust = 0.3
    elif card.trust_state == "untrusted":
        resource_trust = 0.0
    # Cards not from resource sources get moderate trust
    if card.created_from not in ("resource",):
        resource_trust = 0.6

    # --- difficulty_fit (0.10) ---
    # Does the card difficulty match the learner's state?
    difficulty_fit = 0.5
    learner_level = learner_state.get("difficulty_preference", "medium")
    card_difficulty = card.difficulty or "medium"
    diff_map = {"easy": 1, "medium": 2, "hard": 3}
    learner_idx = diff_map.get(str(learner_level), 2)
    card_idx = diff_map.get(str(card_difficulty), 2)
    # Perfect match = 1.0, off by 1 = 0.6, off by 2 = 0.2
    gap = abs(learner_idx - card_idx)
    if gap == 0:
        difficulty_fit = 1.0
    elif gap == 1:
        difficulty_fit = 0.6
    else:
        difficulty_fit = 0.2
    # If learner is blocked/frustrated, prefer easy cards
    if learner_state.get("needs_rescue"):
        if card_difficulty == "easy":
            difficulty_fit = 1.0
        elif card_difficulty == "medium":
            difficulty_fit = 0.5
        else:
            difficulty_fit = 0.1

    # --- project_fit (0.08) ---
    # Does this card belong to the current project training lane?
    project_fit = 0.5
    active_project = plan_state.get("active_project_id", "")
    if card.project_id and active_project:
        if card.project_id == active_project:
            project_fit = 1.0
        else:
            project_fit = 0.3  # different project, deprioritize
    elif card.project_id and not active_project:
        project_fit = 0.3  # card wants a project but we don't have one
    elif not card.project_id:
        project_fit = 0.6  # cross-project card, moderate

    # --- transfer_value (0.04) ---
    # Cross-project benefit.
    transfer_value = 0.3
    if card.created_from == "resource":
        transfer_value = 0.8  # resource knowledge transfers well
    if card.knowledge_type in ("engineering_concept", "principle"):
        transfer_value = max(transfer_value, 0.7)
    if card.focus_area and card.created_from == "conversation":
        transfer_value = max(transfer_value, 0.5)

    # --- recovery_priority (0.05) ---
    # Post-failure recovery card.
    recovery_priority = 0.1
    if card.created_from == "recovery":
        recovery_priority = 1.0
    if card.created_from == "practice_feedback":
        recovery_priority = max(recovery_priority, 0.7)
    if learner_state.get("needs_rescue") and card.difficulty == "easy":
        recovery_priority = max(recovery_priority, 0.8)

    routing = routing_from_learner_state(learner_state)
    difficulty_fit, project_fit, transfer_value, recovery_priority = apply_material_bias_to_factors(
        created_from=str(card.created_from or ""),
        difficulty=str(card.difficulty or "medium"),
        project_id=str(card.project_id or ""),
        active_project_id=str(active_project or ""),
        knowledge_type=str(card.knowledge_type or ""),
        routing=routing,
        difficulty_fit=difficulty_fit,
        project_fit=project_fit,
        transfer_value=transfer_value,
        recovery_priority=recovery_priority,
    )

    return TrainingCardScoreFactors(
        plan_relevance=_clamp(plan_relevance),
        blocking_power=_clamp(blocking_power),
        evidence_gap=_clamp(evidence_gap),
        recency_need=_clamp(recency_need),
        resource_trust=_clamp(resource_trust),
        difficulty_fit=_clamp(difficulty_fit),
        project_fit=_clamp(project_fit),
        transfer_value=_clamp(transfer_value),
        recovery_priority=_clamp(recovery_priority),
    )


def _weighted_score(factors: TrainingCardScoreFactors) -> float:
    """Compute weighted sum of factors. Returns value in [0, 100]."""
    total = 0.0
    for key, weight in FACTOR_WEIGHTS.items():
        total += getattr(factors, key, 0.0) * weight
    # Scale to 0-100 range for readability
    return round(total * 100, 1)


def _top_factor_labels(
    factors: TrainingCardScoreFactors,
    limit: int = 3,
    response_language: str | None = None,
) -> list[str]:
    """Return labels for the strongest scoring factors."""
    factor_values = {
        key: getattr(factors, key, 0.0)
        for key in FACTOR_WEIGHTS
    }
    sorted_keys = sorted(factor_values, key=lambda k: factor_values[k], reverse=True)
    if _prefers_chinese(response_language):
        return [FACTOR_LABELS_ZH.get(k, FACTOR_LABELS.get(k, k)) for k in sorted_keys[:limit]]
    return [FACTOR_LABELS.get(k, k) for k in sorted_keys[:limit]]
