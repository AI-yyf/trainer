"""Evidence -> pedagogy controls: the composed public surface.

Implementation lives in `evidence_models`, `evidence_parsing`,
`evidence_analysis`, `controls_pressure`, `controls_resolve`,
`controls_profile` and `controls_card`. This module keeps the historical
`...pedagogy.evidence_controls` import surface stable.
"""

from __future__ import annotations

from .controls_card import (
    _localized,
    _resize_hint_ladder,
    _withhold_code_dump,
    apply_controls_to_card,
    profile_kwargs_from_controls,
    streak_adapts_without_inventing_live_objects,
)
from .controls_pressure import (
    _raise_pedagogy_mode,
    _steady_pedagogy_mode,
    apply_context_pressure,
)
from .controls_profile import (
    apply_controls_to_context,
    controls_from_profile,
    review_after_days_for_frequency,
    routing_learner_overrides,
)
from .controls_resolve import (
    _can_recommend_transfer,
    refresh_controls_after_strategy,
    resolve_pedagogy_controls,
)
from .evidence_analysis import analyze_learning_evidence, pedagogy_evidence_confidence
from .evidence_models import (
    DEGRADE_PREFERENCES,
    FAILURE_OUTCOMES,
    RAISE_PREFERENCES,
    SUCCESS_OUTCOMES,
    ChallengeLevel,
    CodeReveal,
    Difficulty,
    ExplanationDepth,
    ExplanationMode,
    HintDepth,
    LearningEvidenceSignals,
    MaterialRecommendation,
    NextPlanStep,
    PedagogyControls,
    PedagogyMode,
    PracticeType,
    ReviewFrequency,
)
from .evidence_parsing import (
    _casefold,
    _counts_as_success_proof,
    _missing_or_checks,
    _outcome_is_evaluator_verified,
    _outcome_name,
    _outcome_summary,
    _repetition_count,
    _text,
    _truthy_flag,
)

__all__ = [
    "ChallengeLevel",
    "CodeReveal",
    "DEGRADE_PREFERENCES",
    "Difficulty",
    "ExplanationDepth",
    "ExplanationMode",
    "FAILURE_OUTCOMES",
    "HintDepth",
    "LearningEvidenceSignals",
    "MaterialRecommendation",
    "NextPlanStep",
    "PedagogyControls",
    "PedagogyMode",
    "PracticeType",
    "RAISE_PREFERENCES",
    "ReviewFrequency",
    "SUCCESS_OUTCOMES",
    "_can_recommend_transfer",
    "_casefold",
    "_counts_as_success_proof",
    "_localized",
    "_missing_or_checks",
    "_outcome_is_evaluator_verified",
    "_outcome_name",
    "_outcome_summary",
    "_raise_pedagogy_mode",
    "_repetition_count",
    "_resize_hint_ladder",
    "_steady_pedagogy_mode",
    "_text",
    "_truthy_flag",
    "_withhold_code_dump",
    "analyze_learning_evidence",
    "apply_context_pressure",
    "apply_controls_to_card",
    "apply_controls_to_context",
    "controls_from_profile",
    "pedagogy_evidence_confidence",
    "profile_kwargs_from_controls",
    "refresh_controls_after_strategy",
    "resolve_pedagogy_controls",
    "review_after_days_for_frequency",
    "routing_learner_overrides",
    "streak_adapts_without_inventing_live_objects",
]
