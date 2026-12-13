"""Pedagogy lane of the learning vertical slice.

Deterministic governance and pedagogical intelligence for one coaching
turn: evidence -> controls, turn facts -> decision, plan stage -> materials.
"""

from .context_pressure import preference_equivalent_from_strategy_bias
from .evidence_controls import (
    PedagogyControls,
    analyze_learning_evidence,
    controls_from_profile,
    resolve_pedagogy_controls,
    routing_learner_overrides,
    streak_adapts_without_inventing_live_objects,
)
from .service import (
    LearnerState,
    PedagogyArtifacts,
    PedagogyService,
    TeachingDecision,
    TeachingMode,
)
from .workspace_understanding import build_workspace_understanding

__all__ = [
    "LearnerState",
    "PedagogyArtifacts",
    "PedagogyControls",
    "PedagogyService",
    "TeachingDecision",
    "TeachingMode",
    "build_workspace_understanding",
    "analyze_learning_evidence",
    "controls_from_profile",
    "preference_equivalent_from_strategy_bias",
    "resolve_pedagogy_controls",
    "routing_learner_overrides",
    "streak_adapts_without_inventing_live_objects",
]
