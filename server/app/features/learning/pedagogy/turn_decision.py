"""Turn governance: the composed public surface.

Implementation lives in `turn_facts`, `turn_decide`, `teaching_depth` and
`turn_smalltalk`. This module keeps the historical `...pedagogy.turn_decision`
import surface stable.
"""

from __future__ import annotations

from .teaching_depth import (
    TeachingDepthDecision,
    resolve_teaching_depth,
    resolve_teaching_depth_skill_state,
)
from .turn_decide import decide_turn
from .turn_facts import TurnDecision, TurnFacts
from .turn_smalltalk import (
    is_bogus_smalltalk_step,
    is_casual_greeting_or_smalltalk,
    is_exploratory_or_research_query,
)

__all__ = [
    "TeachingDepthDecision",
    "TurnDecision",
    "TurnFacts",
    "decide_turn",
    "is_bogus_smalltalk_step",
    "is_casual_greeting_or_smalltalk",
    "is_exploratory_or_research_query",
    "resolve_teaching_depth",
    "resolve_teaching_depth_skill_state",
]
