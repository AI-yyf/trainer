"""Learning slice persistence: plans/goals, global state, profiles, personal memory."""

from __future__ import annotations

from .global_plans import GLOBAL_PLANS_SCHEMA, LearningGlobalPlanRepository
from .global_state import GLOBAL_STATE_SCHEMA, LearningGlobalStateRepository
from .memory_migration import LearningMemoryMigrationRepository
from .personal_memory import PERSONAL_MEMORY_SCHEMA, LearningPersonalMemoryRepository
from .personal_memory_search import LearningPersonalMemorySearchRepository
from .plans import PLANS_SCHEMA, LearningPlanRepository
from .profiles import PROFILES_SCHEMA, LearningProfileRepository
from .subplans import SUBPLANS_SCHEMA, LearningSubplanRepository

LEARNING_SCHEMA: tuple[str, ...] = (
    *PLANS_SCHEMA,
    *SUBPLANS_SCHEMA,
    *GLOBAL_STATE_SCHEMA,
    *GLOBAL_PLANS_SCHEMA,
    *PROFILES_SCHEMA,
    *PERSONAL_MEMORY_SCHEMA,
)


class LearningRepository(
    LearningPlanRepository,
    LearningSubplanRepository,
    LearningGlobalStateRepository,
    LearningGlobalPlanRepository,
    LearningProfileRepository,
    LearningPersonalMemoryRepository,
    LearningPersonalMemorySearchRepository,
    LearningMemoryMigrationRepository,
):
    """Plans, goals, global state, profiles, and personal memory for learning."""
