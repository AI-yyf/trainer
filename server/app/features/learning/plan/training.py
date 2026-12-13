"""TrainingPlannerService — the composed public entry point.

The chain `TrainingPlannerStore -> TrainingPlannerProgression ->
TrainingPlannerRecommend -> TrainingPlannerService` keeps one repository handle
exactly as the single-class version did, while each file stays readable.
"""

from __future__ import annotations

from .training_progression import TrainingPlannerProgression
from .training_recommend import TrainingPlannerRecommend
from .training_store import TrainingPlannerStore


class TrainingPlannerService(TrainingPlannerRecommend):
    """Plan generation and next-task recommendation."""


__all__ = [
    "TrainingPlannerProgression",
    "TrainingPlannerRecommend",
    "TrainingPlannerService",
    "TrainingPlannerStore",
]
