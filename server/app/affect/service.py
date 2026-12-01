from __future__ import annotations

from ..core.models import (
    AffectState,
    LearnerState,
    MemorySnapshot,
    TeachingDecision,
    ToneDecision,
    UserProfile,
)


class AffectService:
    """Neutral affect and tone adapter.

    Lexical sentiment and frustration/confusion keyword scoring have been
    decommissioned so ordinary questions (for example "为什么", "怎么",
    "why", "how", "explain") never distort pedagogy or trigger rescue
    overrides.
    """

    def infer_state(
        self,
        message: str = "",
        learner_state: LearnerState | None = None,
        memory_snapshot: MemorySnapshot | None = None,
    ) -> AffectState:
        """Return a neutral affect baseline without lexical guesswork."""
        _ = (message, learner_state, memory_snapshot)
        return AffectState(
            frustration_level=0.0,
            confidence_level=0.6,
            momentum_level=0.5,
            needs_reassurance=False,
            urgency_level="medium",
            recovery_signal="steady",
        )

    def decide_tone(
        self,
        profile: UserProfile | None = None,
        learner_state: LearnerState | None = None,
        teaching_decision: TeachingDecision | None = None,
        affect_state: AffectState | None = None,
    ) -> ToneDecision:
        """Return a steady, non-patronizing default tone decision."""
        _ = (profile, learner_state, teaching_decision, affect_state)
        return ToneDecision(
            tone="steady",
            verbosity_bias="medium",
            acknowledge_progress=False,
            avoid_overwhelm=False,
        )
