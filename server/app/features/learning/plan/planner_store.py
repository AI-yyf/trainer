"""PlannerStore — plan persistence, domain/API conversion and stage arithmetic.

Owns the trainer planner handle, the domain <-> API plan conversions and the
stage/verify-method helpers every later layer mutates plans through.
"""

from __future__ import annotations

import re
from typing import Any, cast
from uuid import uuid4

from ....core.models import (
    EvidenceItem,
    PlanGenerateRequest,
    PlanStage,
    SubPlan,
    UserProfile,
)
from ....core.models import (
    LearningPlan as ApiLearningPlan,
)
from ....core.workspace_scope_runtime import (
    live_plan_next_after_current,
)
from ...repository import TrainerRepository
from .models import (
    LearningPlan,
    PlanPhase,
)
from .training import TrainingPlannerService


class PlannerStore:
    """Plan persistence and stage arithmetic."""

    def __init__(
        self,
        planner: TrainingPlannerService | None = None,
        repository: TrainerRepository | None = None,
    ) -> None:
        self._planner = planner or TrainingPlannerService(repository=repository)


    def _normalize_token(self, value: str) -> str:
        lowered = str(value or "").strip().lower()
        tokens = re.findall(r"[a-z0-9]+", lowered)
        return " ".join(tokens)


    def get_subplans_for_plan(self, plan_id: str) -> list[SubPlan]:
        return self._planner.get_subplans_for_plan(plan_id)


    def get_subplan(self, plan_id: str, subplan_id: str) -> SubPlan | None:
        return self._planner.get_subplan(plan_id, subplan_id)


    def create_subplan(self, plan_id: str, subplan: SubPlan) -> SubPlan:
        return self._planner.create_subplan(plan_id, subplan)


    def update_subplan(self, plan_id: str, subplan_id: str, subplan: SubPlan) -> SubPlan | None:
        return self._planner.update_subplan(plan_id, subplan_id, subplan)


    def delete_subplan(self, plan_id: str, subplan_id: str) -> bool:
        return self._planner.delete_subplan(plan_id, subplan_id)


    def evaluate_subplan_progress(self, subplan: SubPlan, evidence_items: list[EvidenceItem]) -> SubPlan:
        return self._planner.evaluate_subplan_progress(subplan, evidence_items)


    def generate_plan(self, request: PlanGenerateRequest) -> ApiLearningPlan:
        profile = request.profile
        goal = request.goals[0] if request.goals else profile.long_term_goal
        plan = self._planner.generate_plan(
            goal=goal,
            weekly_hours=profile.weekly_hours,
            teaching_style=profile.teaching_style,
            direct_answer_policy=profile.answer_policy,
            resources=cast(list[object], list(request.resource_ids)),
        )
        return self._domain_plan_to_api(
            plan,
            resource_ids=list(request.resource_ids),
            summary=self._plan_summary(goal, profile.weekly_hours),
        )


    def _build_domain_phase(
        self, phase_id: str, title: str, objective: str, source_text: str, outcomes: list[str], budget: int,
    ) -> PlanPhase:
        extracted = [c for c in self._planner._extract_concepts(source_text) if c not in {"foundation", "practice", "integration"}]
        return PlanPhase(
            id=phase_id,
            title=title,
            objective=objective,
            concepts=extracted[: max(1, budget)] or ["implementation"],
            success_criteria=outcomes,
        )


    def _api_plan_to_domain(self, plan: ApiLearningPlan, profile: UserProfile) -> LearningPlan:
        budget = self._planner._concept_budget(profile.weekly_hours)
        if plan.phases:
            phases = [
                self._build_domain_phase(
                    plan.stages[i].id if i < len(plan.stages) else f"phase_{i}",
                    p.title, p.objective,
                    " ".join([p.title, p.objective, *p.exercises]).strip(),
                    list(p.exercises or ([p.completion_signal] if p.completion_signal else [])),
                    budget,
                )
                for i, p in enumerate(plan.phases)
            ]
        elif plan.stages:
            phases = [
                self._build_domain_phase(
                    s.id, s.title, s.goal,
                    " ".join([s.title, s.goal, *s.outcomes]).strip(),
                    list(s.outcomes),
                    budget,
                )
                for s in plan.stages
            ]
        else:
            return self._planner.generate_plan(
                goal=plan.objective or plan.summary or profile.long_term_goal,
                weekly_hours=profile.weekly_hours,
                teaching_style=profile.teaching_style,
                direct_answer_policy=profile.answer_policy,
            )
        return LearningPlan(
            id=plan.id or plan.plan_id or f"plan_{uuid4().hex}",
            title=plan.title,
            objective=plan.objective or plan.summary or profile.long_term_goal,
            weekly_hours=profile.weekly_hours,
            direct_answer_policy=profile.answer_policy,
            teaching_style=profile.teaching_style,
            phases=phases,
            frozen=plan.frozen,
            current_phase_id=plan.current_stage_id or (phases[0].id if phases else None),
            metadata={
                "source": "api-plan",
                "current_step": plan.current_step,
                "why_now": plan.why_now,
                "verify_method": list(plan.verify_method),
                "blocked_reason": plan.blocked_reason,
                "next_after_current": plan.next_after_current,
            },
        )


    def _domain_plan_to_api(
        self,
        plan: LearningPlan,
        *,
        resource_ids: list[str],
        summary: str,
    ) -> ApiLearningPlan:
        current_phase = plan.phases[next(
            (index for index, phase in enumerate(plan.phases) if phase.id == plan.current_phase_id),
            0,
        )] if plan.phases else None
        next_phase = None
        if current_phase and plan.phases:
            current_index = next(
                (index for index, phase in enumerate(plan.phases) if phase.id == current_phase.id),
                0,
            )
            if current_index + 1 < len(plan.phases):
                next_phase = plan.phases[current_index + 1]
        return ApiLearningPlan(
            id=plan.id,
            title=plan.title,
            summary=summary,
            stages=[
                PlanStage(
                    id=phase.id,
                    title=phase.title,
                    goal=phase.objective,
                    outcomes=phase.success_criteria or [f"Practice {concept}" for concept in phase.concepts],
                    resources=list(resource_ids),
                    status="active" if phase.id == plan.current_phase_id else "pending",
                )
                for phase in plan.phases
            ],
            cadence=f"{plan.weekly_hours} hours/week",
            frozen=plan.frozen,
            current_stage_id=plan.current_phase_id,
            current_step=str(
                plan.metadata.get("current_step")
                or (current_phase.success_criteria[0] if current_phase and current_phase.success_criteria else current_phase.objective if current_phase else summary)
            ),
            why_now=str(plan.metadata.get("why_now") or summary),
            verify_method=list(plan.metadata.get("verify_method") or (current_phase.success_criteria if current_phase else [])),
            blocked_reason=str(plan.metadata.get("blocked_reason") or ""),
            next_after_current=str(
                plan.metadata.get("next_after_current")
                or (next_phase.objective if next_phase else "Review the result and decide whether to widen scope.")
            ),
        )


    def _plan_summary(self, goal: str, weekly_hours: int) -> str:
        if weekly_hours <= 3:
            return (
                f"Keep the plan for '{goal[:48]}' intentionally narrow: land one thin slice, verify it, then expand only after review."
            )
        if weekly_hours >= 8:
            return (
                f"Use the plan for '{goal[:48]}' to alternate fast implementation, review, and project-shaped integration without losing patch discipline."
            )
        return (
            f"Move '{goal[:48]}' forward through thin implementation slices, repeated checks, and staged integration."
        )


    def _active_stage_index(self, plan: ApiLearningPlan) -> int:
        if not plan.stages:
            return 0
        return next(
            (
                index
                for index, stage in enumerate(plan.stages)
                if stage.id == plan.current_stage_id or stage.status == "active"
            ),
            0,
        )


    def _stage_verify_method(
        self, stage: PlanStage | None, *, fallback: list[str] | None = None,
    ) -> list[str]:
        stage_outcomes = [item.strip() for item in (stage.outcomes if stage else []) if item and item.strip()]
        if stage_outcomes:
            return stage_outcomes[:3]
        return [item.strip() for item in (fallback or []) if item and item.strip()] or ["Run the smallest relevant check."]


    def _default_next_after_current(
        self,
        plan: ApiLearningPlan,
        *,
        stage_index: int,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> str:
        candidate = plan.stages[stage_index + 1].goal.strip() if plan.stages and stage_index + 1 < len(plan.stages) else ""
        return live_plan_next_after_current(
            plan=plan, runtime=runtime, existing=existing, next_after_current=candidate, next_stage_goal=candidate,
        )


    def _recovery_verify_method(self, *, blocker: str, fallback: list[str], repeated_failure: bool) -> list[str]:
        lines = ([f"Reproduce the blocker directly: {blocker}"] if blocker else []) + [
            "Run the smallest relevant check before widening again.",
        ]
        if repeated_failure:
            lines.append("Do not broaden the patch until this reduced recovery step passes once.")
        return list(dict.fromkeys(item for item in lines if item))[:3] or fallback or ["Run the smallest relevant check."]

