"""PlannerService — the composed public entry point.

The chain `PlannerStore -> PlannerLive -> PlannerLocalize -> PlannerTasks ->
PlannerAdvance -> PlannerService` keeps one trainer-planner handle exactly as
the single-class version did, while each file stays readable.
"""

from __future__ import annotations

from .planner_advance import PlannerAdvance
from .planner_live import PlannerLive
from .planner_localize import PlannerLocalize
from .planner_store import PlannerStore
from .planner_tasks import PlannerTasks
from .training import TrainingPlannerService


class PlannerService(PlannerAdvance):
    """Server-owned plan lifecycle over a live workspace."""


__all__ = [
    "PlannerAdvance",
    "PlannerLive",
    "PlannerLocalize",
    "PlannerService",
    "PlannerStore",
    "PlannerTasks",
    "TrainingPlannerService",
]
