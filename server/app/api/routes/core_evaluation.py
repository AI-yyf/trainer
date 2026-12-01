"""Task specification, deterministic file/snippet evaluation, learning signals, and plan candidates."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException

from ...core.models import (
    EvaluateCurrentFileRequest,
    EvaluateSnippetRequest,
    LearningSignalRequest,
    PlanChangeCandidate,
    TaskNextRequest,
    TaskSpec,
    TaskSpecifyRequest,
    UserFeedbackRequest,
    WorkbenchSnapshot,
)
from ...core.workspace_runtime_checkpoints import live_runtime_stage_id
from ...core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    select_plan_runtime_for_scope,
    stamp_produced_workspace_record,
)
from ...core.workspace_snapshot_overlay import (
    live_plan_mismatch_candidate_plan_id,
    live_plan_mismatch_candidate_step,
)
from ..domains.common import (
    head_plan_revision,
    save_plan_or_conflict,
    teaching_strategy_context_from_snapshot,
)
from ..domains.evaluation import (
    advance_plan_after_evaluation,
    clean_active_thread_task,
    persist_evaluation_learning_loop,
    record_training_practice_evaluation,
    training_practice_blocked_report,
)
from ..domains.guided_focus import live_current_task_focus, task_training_concepts
from ..domains.session_snapshot import review_aware_next_task
from ..domains.state import scoped_turn_memory_cache, turn_memory_snapshot
from ..domains.training import effective_response_language, workspace_response_language
from ..domains.workspace import (
    current_workspace_id,
    leftover_plan_state_fields,
    leftover_runtime_for_workspace,
    persist_plan_to_sandbox,
    require_live_formal_plan_for_explicit_task_next,
    require_live_selected_card_for_status,
)
from ..runtime import TrainerRuntime
from ..training_card_identity import (
    prepare_training_file_evaluation,
    training_card_is_live_for_verify,
)
from .core_shared import (
    record_goal_evaluation,
    session_messages_for_workspace,
    trigger_memory_distillation,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps


def register_core_evaluation_routes(
    router: APIRouter,
    runtime: TrainerRuntime,
    core: CoreRouteDeps,
) -> None:
    """Register task, evaluation, learning-signal, feedback, and plan-candidate routes."""

    @router.post("/task/next", response_model=TaskSpec)
    def task_next(request: TaskNextRequest) -> TaskSpec:
        with scoped_turn_memory_cache():
            workspace_id = current_workspace_id(
                runtime,
                session_id=request.session_id,
                workspace_id=request.workspace_id,
            )
            live_plan = require_live_formal_plan_for_explicit_task_next(runtime, workspace_id)
            plan_id = str(
                getattr(live_plan, "id", "") or getattr(live_plan, "plan_id", "") or ""
            ).strip()
            profile = runtime.memory_service.effective_profile(workspace_id)
            resolved_response_language = effective_response_language(
                runtime,
                workspace_id,
                request.response_language,
            )
            task = review_aware_next_task(
                runtime,
                workspace_id=workspace_id,
                profile=profile,
                focus_area=request.focus_area,
                response_language=resolved_response_language,
            )
            state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
            task = clean_active_thread_task(
                task,
                resolved_response_language,
                turn_memory_snapshot(runtime, workspace_id).active_thread,
                plan=state.snapshot.plan or live_plan,
                snapshot=state.snapshot,
            )
            meta = dict(task.metadata or {})
            meta["plan_id"] = plan_id
            task = task.model_copy(update={"metadata": meta})
            task = stamp_produced_workspace_record(task, workspace_id)
            state.snapshot.current_task = task
            if state.snapshot.plan is None:
                state.snapshot.plan = stamp_produced_workspace_record(live_plan, workspace_id)
            runtime.memory_service.persist_turn_context_pressure(workspace_id, current_task=task)
            runtime.save_session_state(state.session_id)
            return task

    @router.post("/task/specify", response_model=TaskSpec)
    def task_specify(request: TaskSpecifyRequest) -> TaskSpec:
        workspace_id = current_workspace_id(
            runtime,
            session_id=request.session_id,
            workspace_id=request.workspace_id,
        )
        live_plan = require_live_formal_plan_for_explicit_task_next(
            runtime,
            workspace_id,
            route="/task/specify",
        )
        plan_id = str(getattr(live_plan, "id", "") or getattr(live_plan, "plan_id", "") or "").strip()
        task = stamp_produced_workspace_record(
            runtime.spec_service.specify(request),
            workspace_id,
        )
        meta = dict(task.metadata or {})
        meta["plan_id"] = plan_id
        task = task.model_copy(update={"metadata": meta})
        state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
        state.snapshot.current_task = task
        if state.snapshot.plan is None:
            state.snapshot.plan = stamp_produced_workspace_record(live_plan, workspace_id)
        runtime.memory_service.persist_turn_context_pressure(workspace_id, current_task=task)
        runtime.save_session_state(state.session_id)
        return task

    @router.post("/evaluate/current-file")
    def evaluate_current_file(request: EvaluateCurrentFileRequest):
        with scoped_turn_memory_cache():
            workspace_id = current_workspace_id(
                runtime,
                session_id=request.session_id,
                workspace_id=request.workspace_id,
            )
            state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
            request = prepare_training_file_evaluation(runtime, workspace_id, request)
            training_verification_live = True
            if str(request.evaluation_source or "").strip().lower() == "training":
                training_verification_live = training_card_is_live_for_verify(
                    runtime,
                    workspace_id,
                    str(request.training_card_id or ""),
                )
            leftover = leftover_plan_state_fields(runtime, workspace_id)
            leftover_runtime = leftover.get("leftover_runtime")
            training_project_root: str | None = None
            if str(request.evaluation_source or "").strip().lower() == "training":
                workspace_payload = turn_memory_snapshot(runtime, workspace_id).workspace
                training_project_root = (
                    str(
                        workspace_payload.get("canonical_project_path")
                        or workspace_payload.get("project_path")
                        or ""
                    ).strip()
                    or None
                )
            report = stamp_produced_workspace_record(
                runtime.evaluator_service.evaluate_current_file(
                    request,
                    state.snapshot.current_task,
                    leftover_plan=leftover.get("leftover_plan"),
                    leftover_runtime=leftover_runtime if isinstance(leftover_runtime, dict) else {},
                    leftover_task_title=str(leftover.get("leftover_task_title") or ""),
                    response_language=workspace_response_language(runtime, workspace_id),
                    project_root=training_project_root,
                ),
                workspace_id,
            )
            state.snapshot.evaluation = report
            if not training_verification_live:
                state.snapshot.memory = turn_memory_snapshot(runtime, state.workspace_id)
                runtime.save_session_state(state.session_id)
                return report
            return _finalize_evaluation_report(
                workspace_id=workspace_id,
                state=state,
                request=request,
                report=report,
                action_type="evaluate_current_file",
                fallback_focus_area=Path(str(request.file_path or "")).stem.strip() or "current-file",
                training_card_id=request.training_card_id,
                evidence_source="ide_current_file",
                distill_reason="milestone:evaluation_current_file",
            )

    def _finalize_evaluation_report(
        *,
        workspace_id: str,
        state: Any,
        request: Any,
        report: Any,
        action_type: str,
        fallback_focus_area: str,
        training_card_id: str | None = None,
        evidence_source: str | None = None,
        distill_reason: str | None = None,
    ) -> Any:
        state.snapshot.evaluation = report
        persist_evaluation_learning_loop(
            runtime,
            workspace_id=workspace_id,
            state=state,
            report=report,
            action_type=action_type,
            fallback_focus_area=fallback_focus_area,
            training_card_id=training_card_id,
        )
        advance_plan_after_evaluation(
            runtime,
            workspace_id=workspace_id,
            state=state,
            report=report,
            training_card_id=training_card_id,
        )
        if evidence_source is not None:
            record_training_practice_evaluation(
                runtime,
                workspace_id=workspace_id,
                state=state,
                request=request,
                report=report,
                evidence_source=evidence_source,
            )
        record_goal_evaluation(runtime, workspace_id, request, report)
        state.snapshot.memory = turn_memory_snapshot(runtime, state.workspace_id, refresh=True)
        runtime.save_session_state(state.session_id)
        if distill_reason is not None:
            trigger_memory_distillation(
                runtime,
                messages=session_messages_for_workspace(
                    runtime,
                    workspace_id,
                    session_id=state.session_id,
                    milestone_note=str(getattr(report, "summary", "") or "").strip(),
                ),
                workspace_id=workspace_id,
                session_id=state.session_id,
                reason=distill_reason,
            )
        return report

    @router.post("/evaluate/snippet")
    def evaluate_snippet(request: EvaluateSnippetRequest):
        with scoped_turn_memory_cache():
            workspace_id = current_workspace_id(
                runtime,
                session_id=request.session_id,
                workspace_id=request.workspace_id,
            )
            state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
            if str(request.evaluation_source or "").strip().lower() == "training":
                require_live_selected_card_for_status(
                    runtime,
                    workspace_id,
                    str(request.training_card_id or ""),
                )
                report = stamp_produced_workspace_record(
                    training_practice_blocked_report(
                        request,
                        response_language=workspace_response_language(runtime, workspace_id),
                    ),
                    workspace_id,
                )
                return _finalize_evaluation_report(
                    workspace_id=workspace_id,
                    state=state,
                    request=request,
                    report=report,
                    action_type="evaluate_snippet",
                    fallback_focus_area="snippet",
                    training_card_id=request.training_card_id,
                    evidence_source="snippet_or_selection",
                )
            leftover = leftover_plan_state_fields(runtime, workspace_id)
            leftover_runtime = leftover.get("leftover_runtime")
            report = stamp_produced_workspace_record(
                runtime.evaluator_service.evaluate_snippet(
                    request,
                    state.snapshot.current_task,
                    leftover_plan=leftover.get("leftover_plan"),
                    leftover_runtime=leftover_runtime if isinstance(leftover_runtime, dict) else {},
                    leftover_task_title=str(leftover.get("leftover_task_title") or ""),
                    response_language=workspace_response_language(runtime, workspace_id),
                ),
                workspace_id,
            )
            return _finalize_evaluation_report(
                workspace_id=workspace_id,
                state=state,
                request=request,
                report=report,
                action_type="evaluate_snippet",
                fallback_focus_area="snippet",
                distill_reason="milestone:evaluation_snippet",
            )

    @router.post("/learning/signal", response_model=WorkbenchSnapshot)
    def record_learning_signal(request: LearningSignalRequest) -> WorkbenchSnapshot:
        with scoped_turn_memory_cache():
            workspace_id = current_workspace_id(
                runtime,
                session_id=request.session_id,
                workspace_id=request.workspace_id,
            )
            state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
            concepts = [item.strip() for item in request.concepts if item and item.strip()]
            if not concepts and state.snapshot.current_task is not None:
                concepts = task_training_concepts(
                    state.snapshot.current_task,
                    snapshot=state.snapshot,
                    plan=state.snapshot.plan,
                )
            focus_area = (
                (request.focus_area or "").strip()
                or live_current_task_focus(state.snapshot)
                or "learning-signal"
            )
            adaptation_outcome = runtime.memory_service.record_learning_outcome(
                workspace_id=workspace_id,
                concepts=concepts,
                outcome=request.outcome,
                summary=request.summary,
                checks=request.checks,
                missing_requirements=request.missing_requirements,
                action_type=request.action_type,
                repetition_count=None,
                focus_area=focus_area,
                scenario=request.scenario,
                verified_result=None,
                blocked_reason=request.blocked_reason,
                abandoned_reason=request.abandoned_reason,
                selected_teaching_asset_ids=request.selected_teaching_asset_ids
                or [item.id for item in state.snapshot.selected_teaching_assets if getattr(item, "id", "")],
                teaching_strategy_context=teaching_strategy_context_from_snapshot(state.snapshot),
                verified_by_evaluator=False,
            )
            server_repetition_count = int(getattr(adaptation_outcome, "repetition_count", 1) or 1)
            adaptation_snapshot = turn_memory_snapshot(runtime, state.workspace_id, refresh=True)
            adaptation_profile = adaptation_snapshot.coaching_adaptation
            adaptation_workspace = (
                adaptation_snapshot.workspace if isinstance(adaptation_snapshot.workspace, dict) else {}
            )
            recovered_runtime = select_plan_runtime_for_scope(
                adaptation_workspace.get(PLAN_RUNTIME_KEY) or adaptation_workspace.get("latestPlanRuntime"),
                workspace_id,
            )
            updated_plan = None
            signal_base_plan = state.snapshot.plan or runtime.repository.get_latest_plan(workspace_id)
            signal_base_revision = (
                head_plan_revision(runtime, workspace_id, signal_base_plan.id)
                if signal_base_plan is not None
                else 0
            )
            if request.outcome not in {"code_landed", "tests_passed"}:
                updated_plan = runtime.planner_service.advance_plan_from_learning_signal(
                    signal_base_plan,
                    state.snapshot.current_task,
                    outcome=request.outcome,
                    summary=request.summary,
                    verified_result=None,
                    blocked_reason=request.blocked_reason,
                    abandoned_reason=request.abandoned_reason,
                    repetition_count=server_repetition_count,
                    focus_area=focus_area,
                    next_step_bias=adaptation_profile.next_step_bias if adaptation_profile else None,
                    runtime=recovered_runtime,
                    existing=recovered_runtime,
                )
            if updated_plan is not None:
                state.snapshot.plan = updated_plan
                save_plan_or_conflict(
                    runtime,
                    workspace_id,
                    updated_plan,
                    expected_revision=signal_base_revision,
                )
                persist_plan_to_sandbox(runtime, workspace_id, updated_plan, reason="learning-signal")
            state.snapshot.memory = turn_memory_snapshot(
                runtime, state.workspace_id, refresh=updated_plan is not None
            )
            runtime.save_session_state(state.session_id)
            if request.outcome in {"code_landed", "tests_passed", "concept_answered_correctly"}:
                trigger_memory_distillation(
                    runtime,
                    messages=session_messages_for_workspace(
                        runtime,
                        workspace_id,
                        session_id=state.session_id,
                        milestone_note=str(request.summary or "").strip(),
                    ),
                    workspace_id=workspace_id,
                    session_id=state.session_id,
                    reason=f"milestone:{request.outcome}",
                )
            return state.snapshot

    @router.post("/memory/feedback", response_model=WorkbenchSnapshot)
    def record_user_feedback(request: UserFeedbackRequest) -> WorkbenchSnapshot:
        workspace_id = current_workspace_id(
            runtime,
            session_id=request.session_id,
            workspace_id=request.workspace_id,
        )
        state = runtime.ensure_session(request.session_id, workspace_id=workspace_id)
        focus_area = (request.focus_area or "").strip() or "general"
        runtime.memory_service.record_user_feedback(
            workspace_id=workspace_id,
            kind=request.kind,
            message=request.message,
            focus_area=focus_area,
            scenario=request.scenario or "coach",
            training_card_id=request.training_card_id or "",
            plan_id=request.plan_id or "",
        )
        state.snapshot.memory = turn_memory_snapshot(runtime, workspace_id, refresh=True)
        plan = runtime.repository.get_latest_plan(workspace_id)
        state.snapshot.memory.plan_change_candidates = runtime.repository.list_plan_change_candidates(
            workspace_id
        )
        if request.kind == "plan_mismatch" and plan is not None:
            _, mismatch_runtime = leftover_runtime_for_workspace(runtime, workspace_id)
            mismatch_step = live_plan_mismatch_candidate_step(
                plan=plan,
                runtime=mismatch_runtime,
                existing=mismatch_runtime,
                current_step=plan.current_step,
            )
            candidate = PlanChangeCandidate(
                id=f"plan-change:{uuid4().hex}",
                workspace_id=workspace_id,
                plan_id=live_plan_mismatch_candidate_plan_id(
                    plan=plan,
                    runtime=mismatch_runtime,
                    existing=mismatch_runtime,
                    request_plan_id=request.plan_id or "",
                    current_step=plan.current_step,
                ),
                feedback_id=f"feedback:{uuid4().hex}",
                reason=request.message,
                diff={
                    "current_step": mismatch_step,
                    "suggested_action": "Re-scope or reorder the current plan after explicit review.",
                },
                impact={
                    "stage_id": live_runtime_stage_id(
                        plan=plan,
                        runtime=mismatch_runtime,
                        existing=mismatch_runtime,
                        current_step=mismatch_step,
                    ),
                    "verification": plan.verify_method,
                    "formal_plan_changed": False,
                },
            )
            runtime.repository.save_plan_change_candidate(candidate)
            state.snapshot.memory.plan_change_candidates = (
                runtime.repository.list_plan_change_candidates(workspace_id)
            )
        runtime.save_session_state(state.session_id)
        return state.snapshot

    @router.get("/plan/change-candidates", response_model=list[PlanChangeCandidate])
    def list_plan_change_candidates(
        workspace_id: str,
        plan_id: str | None = None,
    ) -> list[PlanChangeCandidate]:
        return runtime.repository.list_plan_change_candidates(workspace_id, plan_id)

    @router.post("/plan/change-candidates/{candidate_id}/ack", response_model=PlanChangeCandidate)
    def acknowledge_plan_change_candidate(
        candidate_id: str,
        payload: dict[str, str] | None = None,
    ) -> PlanChangeCandidate:
        candidate = runtime.repository.get_plan_change_candidate(candidate_id)
        if candidate is None:
            raise HTTPException(status_code=404, detail="Plan change candidate not found.")
        workspace_id = str((payload or {}).get("workspace_id") or "").strip()
        if workspace_id and workspace_id != candidate.workspace_id:
            raise HTTPException(status_code=409, detail="Candidate belongs to another workspace.")
        if candidate.status != "pending":
            return candidate
        acknowledged = candidate.model_copy(
            update={
                "status": "acknowledged",
                "acknowledged_at": datetime.now(UTC).isoformat(),
                "acknowledgement_note": str((payload or {}).get("note") or "").strip(),
            }
        )
        runtime.repository.save_plan_change_candidate(acknowledged)
        return acknowledged

    @router.post("/plan/change-candidates/{candidate_id}/reject", response_model=PlanChangeCandidate)
    def reject_plan_change_candidate(
        candidate_id: str,
        payload: dict[str, str] | None = None,
    ) -> PlanChangeCandidate:
        candidate = runtime.repository.get_plan_change_candidate(candidate_id)
        if candidate is None:
            raise HTTPException(status_code=404, detail="Plan change candidate not found.")
        workspace_id = str((payload or {}).get("workspace_id") or "").strip()
        if workspace_id and workspace_id != candidate.workspace_id:
            raise HTTPException(status_code=409, detail="Candidate belongs to another workspace.")
        if candidate.status != "pending":
            return candidate
        rejected = candidate.model_copy(
            update={
                "status": "rejected",
                "acknowledged_at": datetime.now(UTC).isoformat(),
                "acknowledgement_note": str((payload or {}).get("note") or "").strip(),
            }
        )
        runtime.repository.save_plan_change_candidate(rejected)
        return rejected
