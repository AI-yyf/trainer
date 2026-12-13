"""Goal lane of the learning vertical slice.

A goal records a continuous capability focus, its real learning activities
and the resume position. It is deliberately not a mastery score: finishing a
goal ends the focus, it never promotes competency or rewrites evidence.
"""

from .intent import (
    detect_explicit_goal_command,
    detect_goal_candidate,
    normalize_goal_title,
)
from .service import GoalService

__all__ = [
    "GoalService",
    "detect_explicit_goal_command",
    "detect_goal_candidate",
    "normalize_goal_title",
]
