"""Single source of truth for canonical assistance_level semantics (Contract v3).

Trainer tracks five canonical assistance levels across every backend store,
evaluator, pedagogy scorer, FSRS scheduler, and frontend view:

    independent | hint | guided | demonstrated | unknown

Severity order is strictly monotonic:
- Missing/ambiguous assistance (``unknown``) never promotes itself to
  ``independent``.
- Once an attempt reaches ``hint``, ``guided``, or ``demonstrated``, no later
  update can downgrade it back toward ``independent``.
- Only ``independent`` verified evidence advances independent mastery, FSRS
  ``good`` progression, weakness resolution, and global skill transfer.
"""

from __future__ import annotations

from typing import Literal

AssistanceLevel = Literal["independent", "hint", "guided", "demonstrated", "unknown"]

CANONICAL_ASSISTANCE_LEVELS: tuple[AssistanceLevel, ...] = (
    "independent",
    "hint",
    "guided",
    "demonstrated",
    "unknown",
)

ASSISTED_LEVELS: frozenset[AssistanceLevel] = frozenset({"hint", "guided", "demonstrated"})

ASSISTANCE_RANK: dict[AssistanceLevel, int] = {
    "unknown": 0,
    "independent": 1,
    "hint": 2,
    "guided": 3,
    "demonstrated": 4,
}

_PENALTY_BY_LEVEL: dict[AssistanceLevel, int] = {
    "independent": 0,
    "hint": -1,
    "guided": -2,
    "demonstrated": -3,
    "unknown": -1,
}

_ALIAS_MAP: dict[str, AssistanceLevel] = {
    "independent": "independent",
    "none": "independent",
    "unassisted": "independent",
    "self": "independent",
    "hint": "hint",
    "light_hint": "hint",
    "minor_hint": "hint",
    "hint_level_1": "hint",
    "hint_level_2": "hint",
    "hint_level_3": "hint",
    "guided": "guided",
    "assisted": "guided",
    "scaffold": "guided",
    "scaffolded": "guided",
    "walkthrough": "guided",
    "partial_solution": "guided",
    "code_help": "guided",
    "demonstrated": "demonstrated",
    "solution": "demonstrated",
    "direct_answer": "demonstrated",
    "full_answer": "demonstrated",
    "revealed": "demonstrated",
    "worked_example": "demonstrated",
    "unknown": "unknown",
}


def normalize_assistance_level(raw: object) -> AssistanceLevel:
    """Map raw/legacy assistance strings into the 5-state canonical enum."""
    key = str(raw or "").strip().lower().replace("-", "_").replace(" ", "_")
    if not key:
        return "unknown"
    return _ALIAS_MAP.get(key, "unknown")


def merge_assistance_level(current: object, incoming: object) -> AssistanceLevel:
    """Monotonic anti-downgrade merge for attempt/evidence assistance state.

    - Any assisted level (``hint`` < ``guided`` < ``demonstrated``) strictly
      dominates ``independent`` and ``unknown``.
    - ``unknown`` never silently promotes to ``independent`` during an update.
    - ``independent`` never downgrades to ``unknown``.
    """
    cur = normalize_assistance_level(current)
    inc = normalize_assistance_level(incoming)
    if inc == "unknown":
        return cur
    if cur == "unknown":
        return inc if inc in ASSISTED_LEVELS else "unknown"
    if ASSISTANCE_RANK[inc] > ASSISTANCE_RANK[cur]:
        return inc
    return cur


def is_independent_mastery_eligible(raw: object) -> bool:
    """Return True only when assistance is explicitly ``independent``."""
    return normalize_assistance_level(raw) == "independent"


def is_assisted_level(raw: object) -> bool:
    """Return True for ``hint``, ``guided``, or ``demonstrated``."""
    return normalize_assistance_level(raw) in ASSISTED_LEVELS


def assistance_penalty(raw: object) -> int:
    """Deterministic score penalty for projected skill diagnostics."""
    return _PENALTY_BY_LEVEL[normalize_assistance_level(raw)]


def fsrs_rating_for_outcome(passed: bool, raw_assistance: object) -> str:
    """Map an outcome + canonical assistance level to an honest FSRS rating."""
    if not passed:
        return "again"
    if is_independent_mastery_eligible(raw_assistance):
        return "good"
    return "hard"
