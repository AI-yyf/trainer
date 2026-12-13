"""Teaching-depth resolution: the L0..L5 ladder and its skill-state inputs.

Resolves which rung of the ladder a turn lands on and why, with the
§九 over-teaching suppression that keeps a strong learner unspoiled.
"""

from __future__ import annotations

from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Teaching depth ladder (L0..L5) with §九 over-teaching suppression
# ---------------------------------------------------------------------------

SkillState = str | None
"""One of: needs_review | not_verified | assisted | independent | repeat_verified."""


@dataclass(slots=True)
class TeachingDepthDecision:
    level: int
    label: str
    rationale: str
    direct_answer_override: bool = False
    offer_light_practice: bool = False
    evidence: list[str] = field(default_factory=list)

    def to_payload(self) -> dict[str, object]:
        return {
            "level": self.level,
            "label": self.label,
            "rationale": self.rationale,
            "direct_answer_override": self.direct_answer_override,
            "offer_light_practice": self.offer_light_practice,
            "evidence": list(self.evidence),
        }


_LEVEL_LABELS: dict[int, str] = {
    0: "direct answer",
    1: "explain with an example",
    2: "explain then check",
    3: "guided practice",
    4: "independent practice",
    5: "transfer to a new problem",
}

_SKILL_LADDER: dict[str, int] = {
    "needs_review": 1,
    "not_verified": 2,
    "assisted": 3,
    "independent": 4,
    "repeat_verified": 5,
}
_SKILL_RANKS: dict[str, int] = {
    "needs_review": 0,
    "not_verified": 1,
    "assisted": 2,
    "independent": 3,
    "repeat_verified": 4,
}
_SCENARIO_DIMENSIONS: tuple[tuple[str, str], ...] = (
    ("debug", "debugging"),
    ("debugging", "debugging"),
    ("implementation", "implementation"),
    ("idea", "implementation"),
    ("project_adaptation", "implementation"),
    ("concept", "comprehension"),
    ("principle", "comprehension"),
    ("planning", "comprehension"),
    ("reading", "comprehension"),
    ("transfer", "transfer"),
)
def resolve_teaching_depth_skill_state(
    *,
    skill_projection: object | None,
    scenario: str | None = None,
) -> SkillState:
    """Pick the skill-projection state this turn's depth should anchor on."""
    if not isinstance(skill_projection, dict):
        return None
    dimensions = skill_projection.get("dimensions")
    if not isinstance(dimensions, dict) or not dimensions:
        return None

    def _state(name: str) -> str | None:
        record = dimensions.get(name)
        if not isinstance(record, dict):
            return None
        state = str(record.get("state") or "").strip().lower()
        return state or None

    normalized_scenario = str(scenario or "").strip().lower()
    for cue, dimension in _SCENARIO_DIMENSIONS:
        if cue in normalized_scenario:
            preferred = _state(dimension)
            if preferred:
                return preferred
            break

    ranked = [
        (_SKILL_RANKS.get(state, 1), name, state)
        for name, state in ((name, _state(name)) for name in dimensions)
        if state
    ]
    if not ranked:
        return None
    ranked.sort(key=lambda item: (item[0], item[1]))
    return ranked[0][2]


def resolve_teaching_depth(
    *,
    message: str,
    skill_state: SkillState = None,
    affect_urgency: str | None = None,
    answer_mode: str | None = None,
    needs_rescue: bool = False,
) -> TeachingDepthDecision:
    """Resolve the teaching depth level purely from structured state."""
    _ = message
    evidence: list[str] = []
    normalized_answer_mode = str(answer_mode or "").strip().lower()

    if normalized_answer_mode == "direct":
        evidence.append("direct_answer_mode")
        return TeachingDepthDecision(
            level=0,
            label=_LEVEL_LABELS[0],
            rationale="Explicit direct answer mode selected; quiz-free reply.",
            direct_answer_override=True,
            offer_light_practice=False,
            evidence=evidence,
        )

    urgent_affect = (affect_urgency or "").strip().lower() == "high"
    if urgent_affect or needs_rescue:
        if urgent_affect:
            evidence.append("urgent_rescue:affect_high_urgency")
        if needs_rescue:
            evidence.append("urgent_rescue:learner_state_needs_rescue")
        evidence.append(f"skill_state:{skill_state or 'unknown'}")
        return TeachingDepthDecision(
            level=0,
            label=_LEVEL_LABELS[0],
            rationale="Fix-first rescue: unblock the learner now; optionally offer one short practice afterwards.",
            direct_answer_override=False,
            offer_light_practice=True,
            evidence=evidence,
        )

    ladder_state = (skill_state or "").strip().lower()
    level = _SKILL_LADDER.get(ladder_state, 1)
    evidence.append(f"skill_state:{ladder_state or 'unknown'}")

    return TeachingDepthDecision(
        level=level,
        label=_LEVEL_LABELS[level],
        rationale=f"Skill ladder position for {ladder_state or 'unknown'} evidence.",
        direct_answer_override=False,
        offer_light_practice=False,
        evidence=evidence,
    )
