"""CardLifecycleCoordinator part 4/5: _adopted_return_transfer_concepts, _record_adopted_return_transfer, adopt_evidence."""

from __future__ import annotations

from typing import Any

from fastapi import HTTPException

from ....core.event_ledger import (
    EVENT_EVIDENCE_ADOPTED,
)
from ....core.models import (
    EvidenceAdoptResponse,
    EvidenceItem,
)
from ....core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ....core.workspace_plan_chrome import (
    TRAINING_CHROME_KEY,
    bound_plan_leftover_training_live_identity_updates,
    resolve_skill_scene_key,
)
from ....core.workspace_runtime_records import attest_waiting_verify_on_adopt
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    leftover_formal_training_labels,
    live_coach_stage_label,
    select_plan_runtime_for_scope,
    stamp_workspace_scope,
)
from ....core.workspace_snapshot_overlay import live_memory_snapshot_overlay
from .assistance import is_independent_mastery_eligible
from .card_lifecycle_merge_training_cards import CardLifecycleCoordinatorMergeTrainingCards
from .card_lifecycle_rules import _normalize_dependency_key
from .plan_revision import save_plan_advancing_revision


class CardLifecycleCoordinatorAdoptEvidence(CardLifecycleCoordinatorMergeTrainingCards):

    def _adopted_return_transfer_concepts(self, workspace_id: str, evidence: EvidenceItem) -> list[str]:
        leftover_plan, leftover_runtime, leftover_task = self._memory._leftover_persist_context(workspace_id)
        recovered_step = str(
            (leftover_runtime or {}).get("current_step") or (leftover_runtime or {}).get("currentStep") or ""
        ).strip()
        live_plan = formal_plan_is_live_runtime_identity(
            plan=leftover_plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            current_step=recovered_step,
        )
        leftover_labels = leftover_formal_training_labels(
            plan=leftover_plan,
            task_title=leftover_task,
            live_plan=live_plan,
            live_task=False,
        )
        concepts: list[str] = []
        for item in evidence.concepts:
            text = str(item or "").strip()
            if text and text not in leftover_labels and text not in concepts:
                concepts.append(text)
        return concepts

    def _record_adopted_return_transfer(self, workspace_id: str, evidence: EvidenceItem) -> None:
        """Project-scoped until a second distinct workspace proves the same skill."""
        if (
            evidence.source != "training_handoff_return"
            or not evidence.verified
            or evidence.outcome != "pass"
            or not (evidence.summary or "").strip()
        ):
            return
        raw_assistance = getattr(evidence, "assistance_level", None)
        assistance = (
            raw_assistance
            if str(raw_assistance or "").strip() not in {"", "unknown"}
            else "independent"
        )
        if not is_independent_mastery_eligible(assistance):
            return
        concepts = self._adopted_return_transfer_concepts(workspace_id, evidence)
        if not concepts:
            return
        concept = concepts[0]
        self._memory._transfer._record_verified_skill_scene(
            workspace_id=workspace_id,
            concept=concept,
            scene_key=resolve_skill_scene_key(scenario=evidence.source),
        )
        structured = self._memory._structured_for(workspace_id)
        structured.remember_learning_outcome(
            concept,
            "tests_passed",
            summary=evidence.summary,
            action_type="training_handoff_return",
            verified_by_evaluator=True,
            verified_result=evidence.summary,
        )
        should_promote = self._memory._should_promote_verified_outcome_to_global(
            concepts=[concept],
            workspace_id=workspace_id,
        )
        self._memory._transfer._persist_transfer_skill_state(
            workspace_id=workspace_id,
            concept=concept,
            language=str(structured._workspace.get("response_language") or ""),
            schedule_review=should_promote,
        )
        if should_promote and (evidence.summary or "").strip():
            scenes = self._memory._transfer._verified_scenes_for_concept(concept)
            self._memory._transfer._record_global_verified_outcome(
                [concept],
                "tests_passed",
                workspace_id=workspace_id,
                scene_count=len(scenes),
            )

    def adopt_evidence(self, workspace_id: str, evidence_id: str) -> EvidenceAdoptResponse:
        structured = self._memory._structured_for(workspace_id)
        evidence = structured._evidence_items.get(evidence_id)
        if evidence is None or evidence.adopted or evidence.rejected_at:
            raise HTTPException(status_code=404, detail="Evidence item not found.")
        queue = self.evidence_queue(workspace_id)
        if any(item.id == evidence_id for item in queue.history):
            raise HTTPException(
                status_code=409,
                detail="Historical evidence does not belong to the current step. Verify the current task before adopting evidence.",
            )
        independent_evidence = any(item.id == evidence_id for item in queue.unscoped)
        adopted = evidence.model_copy(
            update={
                "adopted": True,
                "adopted_at": self._memory._now().isoformat(),
                **attest_waiting_verify_on_adopt(evidence),
            }
        )
        structured._evidence_items[evidence_id] = adopted

        if independent_evidence:
            self._record_adopted_return_transfer(workspace_id, adopted)

            def _record_adopted_indep(tx: Any) -> None:
                if self._memory._event_ledger is None:
                    return
                canonical_ws = self._memory._canonical_workspace_id(workspace_id)
                self._memory._event_ledger.record_event(
                    EVENT_EVIDENCE_ADOPTED,
                    actor="learner",
                    scope="training",
                    project_id=canonical_ws,
                    workspace_id=canonical_ws,
                    payload_ref={"evidence_id": adopted.id, "independent": True},
                    idempotency_key=f"evidence_adopted:{adopted.id}",
                    transaction=tx,
                )

            self._memory._persist_structured(
                workspace_id,
                in_tx=_record_adopted_indep if self._memory._event_ledger is not None else None,
            )
            return EvidenceAdoptResponse(
                evidence=adopted,
                plan_updated=False,
                plan_change_summary="Independent evidence adopted without plan or training context changes.",
            )

        plan_updated = False
        plan_change_summary = ""
        plan = self._memory.repository.get_latest_plan(workspace_id)
        recovered_runtime = select_plan_runtime_for_scope(
            structured._workspace.get(PLAN_RUNTIME_KEY),
            workspace_id,
        )
        leftover_plan_is_live = formal_plan_is_live_runtime_identity(
            plan=plan,
            runtime=recovered_runtime,
            existing=recovered_runtime,
        )
        if (
            leftover_plan_is_live
            and plan
            and not plan.frozen
            and adopted.outcome == "pass"
            and adopted.verified
        ):
            target_stage_id = adopted.target_plan_stage_id or plan.current_stage_id
            active_index = next(
                (i for i, stage in enumerate(plan.stages) if stage.id == target_stage_id),
                next((i for i, stage in enumerate(plan.stages) if stage.status == "active"), 0),
            )
            if 0 <= active_index < len(plan.stages):
                active_stage = plan.stages[active_index]
                concept_set = {_normalize_dependency_key(item) for item in adopted.concepts}
                outcome_set = {_normalize_dependency_key(item) for item in active_stage.outcomes}
                if adopted.target_plan_stage_id == active_stage.id or concept_set & outcome_set:
                    active_stage.status = "completed"
                    next_stage = plan.stages[active_index + 1] if active_index + 1 < len(plan.stages) else None
                    if next_stage is not None:
                        next_stage.status = "active"
                        plan.current_stage_id = next_stage.id
                        plan.current_step = next_stage.goal or next_stage.title
                        plan.verify_method = list(next_stage.outcomes)
                        following_stage = plan.stages[active_index + 2] if active_index + 2 < len(plan.stages) else None
                        plan.next_after_current = following_stage.goal if following_stage else ""
                        plan_change_summary = f"Advanced from {active_stage.title} to {next_stage.title}."
                    else:
                        plan.current_stage_id = active_stage.id
                        plan_change_summary = f"Completed {active_stage.title}."
                    plan.blocked_reason = ""
                    plan.why_now = adopted.summary
                    plan.updated_at = self._memory._now().isoformat()
                    from_label = live_coach_stage_label(
                        plan=plan,
                        runtime=recovered_runtime,
                        existing=recovered_runtime,
                        stage_title=active_stage.title,
                    )
                    to_label = (
                        live_coach_stage_label(
                            plan=plan,
                            runtime=recovered_runtime,
                            existing=recovered_runtime,
                            stage_title=next_stage.title,
                        )
                        if next_stage is not None
                        else ""
                    )
                    if from_label and to_label:
                        plan_change_summary = f"Advanced from {from_label} to {to_label}."
                    elif from_label:
                        plan_change_summary = f"Completed {from_label}."
                    else:
                        plan_change_summary = live_memory_snapshot_overlay(
                            plan=plan,
                            runtime=recovered_runtime,
                            existing=recovered_runtime,
                            plan_change_summary=plan_change_summary,
                        )["plan_change_summary"]
                    plan_updated = True
                    save_plan_advancing_revision(self._memory.repository, workspace_id, plan)
        advanced = (
            self._memory.persist_plan_runtime_advance_after_verify(workspace_id, plan, request_id=adopted.id)
            if plan_updated
            else self._memory.persist_plan_runtime_advance_after_adopt(workspace_id, adopted)
        )
        if advanced and leftover_plan_is_live and plan and not plan.frozen:
            plan_updated = True
        self._memory._plan_runtime._refresh_training_next_challenge_after_runtime_advance(
            workspace_id,
            advanced or recovered_runtime,
        )
        if not isinstance(advanced, dict) or not str(advanced.get("current_step") or "").strip():
            leftover_training = bound_plan_leftover_training_live_identity_updates(
                workspace_id=workspace_id,
                generated_step="",
                workspace=structured._workspace if isinstance(structured._workspace, dict) else {},
            )
            if leftover_training:
                structured.update_workspace(**leftover_training)
        self._record_adopted_return_transfer(workspace_id, adopted)
        self._memory._plan_runtime._sync_live_evidence_binding(workspace_id)
        refreshed_runtime = advanced or recovered_runtime
        if isinstance(refreshed_runtime, dict) and str(refreshed_runtime.get("current_step") or "").strip():
            structured = self._memory._structured_for(workspace_id)
            current_title = str(refreshed_runtime["current_step"]).strip()
            current_hop = structured._workspace.get("latest_training_next_hop")
            if isinstance(current_hop, dict):
                structured.update_workspace(
                    latest_training_next_hop=stamp_workspace_scope(
                        {**current_hop, "title": current_title, "card_title": current_title},
                        workspace_id,
                    ),
                    selected_card_title=current_title,
                    **{
                        TRAINING_CHROME_KEY: stamp_workspace_scope(
                            {"selected_card_title": current_title},
                            workspace_id,
                        )
                    },
                )

        def _record_adopted(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_EVIDENCE_ADOPTED,
                actor="learner",
                scope="training",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"evidence_id": adopted.id, "plan_updated": plan_updated},
                idempotency_key=f"evidence_adopted:{adopted.id}",
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_adopted if self._memory._event_ledger is not None else None,
        )
        return EvidenceAdoptResponse(
            evidence=adopted,
            plan_updated=plan_updated,
            plan_change_summary=plan_change_summary or "Evidence adopted without plan stage changes.",
        )
