"""PlannerLive — live workspace identity and evidence evaluation.

Decides whether the formal plan is still live for the current runtime
identity, and scores learner evidence against it.
"""

from __future__ import annotations

from typing import Any

from ....core.models import (
    EvidenceAdoptResponse,
    EvidenceItem,
)
from ....core.models import (
    LearningPlan as ApiLearningPlan,
)
from ....core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ....core.workspace_scope_runtime import (
    live_coach_stage_label,
)
from ....core.workspace_snapshot_overlay import live_memory_snapshot_overlay
from .planner_store import PlannerStore


class PlannerLive(PlannerStore):
    """Runtime-identity checks and evidence evaluation."""

    def _live_plan_change_summary(
        self,
        *,
        plan: ApiLearningPlan,
        from_title: str,
        to_title: str = "",
        complete: bool = False,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> str:
        from_label = live_coach_stage_label(
            plan=plan,
            runtime=runtime,
            existing=existing,
            stage_title=from_title,
        )
        to_label = (
            live_coach_stage_label(
                plan=plan,
                runtime=runtime,
                existing=existing,
                stage_title=to_title,
            )
            if to_title
            else ""
        )
        if complete:
            raw = f"Complete {from_title}; the plan is now complete."
            if from_label:
                return f"Complete {from_label}; the plan is now complete."
            return live_memory_snapshot_overlay(
                plan=plan,
                runtime=runtime,
                existing=existing,
                plan_change_summary=raw,
            )["plan_change_summary"]
        raw = f"Advance from {from_title} to {to_title}."
        if from_label and to_label:
            return f"Advance from {from_label} to {to_label}."
        return live_memory_snapshot_overlay(
            plan=plan,
            runtime=runtime,
            existing=existing,
            plan_change_summary=raw,
        )["plan_change_summary"]


    def _live_chrome_text(
        self,
        *,
        plan: ApiLearningPlan,
        text: str,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> str:
        return live_memory_snapshot_overlay(
            plan=plan,
            runtime=runtime,
            existing=existing,
            plan_change_summary=text,
        )["plan_change_summary"]


    def _live_recovered_step(
        self,
        *,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> str:
        runtime = runtime if isinstance(runtime, dict) else {}
        existing = existing if isinstance(existing, dict) else {}
        return str(runtime.get("current_step") or existing.get("current_step") or "").strip()


    def _formal_plan_is_live(
        self,
        *,
        plan: ApiLearningPlan,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> bool:
        return formal_plan_is_live_runtime_identity(
            plan=plan,
            runtime=runtime,
            existing=existing,
            current_step=self._live_recovered_step(runtime=runtime, existing=existing),
        )


    def evaluate_evidence_for_plan(
        self,
        evidence: EvidenceItem,
        plan: ApiLearningPlan,
        *,
        runtime: dict[str, Any] | None = None,
        existing: dict[str, Any] | None = None,
    ) -> EvidenceAdoptResponse:
        if plan.frozen:
            return EvidenceAdoptResponse(
                evidence=evidence,
                plan_updated=False,
                plan_change_summary="Plan is frozen, so evidence cannot advance it right now.",
            )
        if not plan.stages:
            return EvidenceAdoptResponse(
                evidence=evidence,
                plan_updated=False,
                plan_change_summary="Plan has no stages to evaluate.",
            )

        active_index = next(
            (
                index
                for index, stage in enumerate(plan.stages)
                if stage.id == plan.current_stage_id or stage.status == "active"
            ),
            0,
        )
        active_stage = plan.stages[active_index]
        if evidence.target_plan_stage_id and evidence.target_plan_stage_id != active_stage.id:
            return EvidenceAdoptResponse(
                evidence=evidence,
                plan_updated=False,
                plan_change_summary="Evidence targets a stage that is not the active stage.",
            )

        evidence_concepts = {self._normalize_token(item) for item in evidence.concepts if item}
        stage_outcomes = {self._normalize_token(item) for item in active_stage.outcomes if item}
        if evidence_concepts and not (evidence_concepts & stage_outcomes):
            return EvidenceAdoptResponse(
                evidence=evidence,
                plan_updated=False,
                plan_change_summary="Evidence concepts do not match the active stage outcomes.",
            )

        if evidence.outcome != "pass":
            if evidence.outcome == "partial":
                return EvidenceAdoptResponse(
                    evidence=evidence,
                    plan_updated=False,
                    plan_change_summary="Evidence suggests more review is needed before advancing.",
                )
            return EvidenceAdoptResponse(
                evidence=evidence,
                plan_updated=False,
                plan_change_summary="Evidence did not demonstrate a passing result.",
            )

        active_stage.status = "completed"
        if active_index + 1 < len(plan.stages):
            next_stage = plan.stages[active_index + 1]
            next_stage.status = "active"
            plan.current_stage_id = next_stage.id
            return EvidenceAdoptResponse(
                evidence=evidence,
                plan_updated=True,
                plan_change_summary=self._live_plan_change_summary(
                    plan=plan,
                    from_title=active_stage.title,
                    to_title=next_stage.title,
                    runtime=runtime,
                    existing=existing,
                ),
            )
        plan.current_stage_id = active_stage.id
        return EvidenceAdoptResponse(
            evidence=evidence,
            plan_updated=True,
            plan_change_summary=self._live_plan_change_summary(
                plan=plan,
                from_title=active_stage.title,
                complete=True,
                runtime=runtime,
                existing=existing,
            ),
        )

