"""Learning vertical slice: plans, goals, training cards, pedagogy, FSRS, and isolated memory.

The goal lane lives in :mod:`app.features.learning.goal`.

`build_learning_v1_router` is deliberately not re-exported here: `app.api.runtime`
imports `app.features.learning.goal.service`, and `.router` imports `app.api.runtime`,
so a package-level router import would run `app.api.runtime` while it is still
initializing. Import it from `.router`, exactly like the `library`, `providers`,
`verify` and `workspace` slices do.
"""

from .schemas import (
    LearningMemoryResponse,
    LearningPlanSummary,
    LearningReviewItem,
    LearningReviewQueueResponse,
)

__all__ = [
    "LearningMemoryResponse",
    "LearningPlanSummary",
    "LearningReviewItem",
    "LearningReviewQueueResponse",
]
