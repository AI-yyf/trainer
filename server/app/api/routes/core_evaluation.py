"""Task specification, deterministic file/snippet evaluation, learning signals, and plan candidates."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException

from ...core.models import (
    EvaluateCurrentFileRequest,
    EvaluateSnippetRequest,
    EvaluationCheck,
    EvaluationReport,
    LearningPlan,
    LearningSignalRequest,
    PlanChangeCandidate,
    TaskNextRequest,
    TaskSpec,
    TaskSpecifyRequest,
    UserFeedbackRequest,
    WorkbenchSnapshot,
)
from ...core.workspace_runtime_checkpoints import (
    coach_focus_runtime_from_snapshot,
    live_runtime_stage_id,
)
from ...core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    leftover_formal_plan_is_live_for_fill,
    select_plan_runtime_for_scope,
    stamp_produced_workspace_record,
)
from ...core.workspace_snapshot_overlay import (
    live_plan_mismatch_candidate_plan_id,
    live_plan_mismatch_candidate_step,
    live_task_clean_step_candidates,
)
from ...training.assistance import is_independent_mastery_eligible, normalize_assistance_level
from ...training.reliability import busy_marker
from .._helpers import (
    contains_cjk_text,
    localized_text,
    looks_like_mojibake_text,
    prefers_chinese,
)
from ..coach_text_sanitizer import normalize_visible_coach_text
from ..domains.common import (
    display_focus_label,
    head_plan_revision,
    save_plan_or_conflict,
    teaching_strategy_context_from_snapshot,
)
from ..domains.guided_focus import live_current_task_focus, task_training_concepts
from ..domains.plan_status import attach_plan_runtime_status
from ..domains.session_snapshot import review_aware_next_task
from ..domains.state import scoped_turn_memory_cache, turn_memory_snapshot
from ..domains.training import effective_response_language, workspace_response_language
from ..domains.workspace import (
    current_workspace_id,
    leftover_plan_state_fields,
    leftover_runtime_for_workspace,
    persist_plan_to_sandbox,
    persist_training_card_to_sandbox,
    persist_training_evaluation_note_to_sandbox,
    require_live_formal_plan_for_explicit_task_next,
    require_live_selected_card_for_status,
)
from ..runtime import TrainerRuntime
from ..training_card_identity import (
    prepare_training_file_evaluation,
    training_card_is_live_for_verify,
)
from ..training_skill_evidence import record_executed_training_evidence
from .core_shared import (
    record_goal_evaluation,
    session_messages_for_workspace,
    trigger_memory_distillation,
)

if TYPE_CHECKING:
    from .core import CoreRouteDeps

logger = logging.getLogger(__name__)


def update_snapshot_plan_from_turn(
    runtime: TrainerRuntime,
    *,
    state: Any,
    reply_content: str,
    coach_turn: dict[str, object] | None,
    allow_formal_plan_mutation: bool = False,
) -> None:
    if not allow_formal_plan_mutation:
        return
    current_plan = runtime.repository.get_latest_plan(state.workspace_id)
    if current_plan is None:
        return
    leftover_runtime = leftover_runtime_for_workspace(runtime, state.workspace_id)[1]
    if not leftover_formal_plan_is_live_for_fill(
        plan=current_plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
    ):
        return
    state.snapshot.plan = current_plan


def evaluation_outcome_name(report: EvaluationReport, *, repeated_failure: bool = False) -> str:
    failed_checks = [
        check.label
        for check in [*report.static_checks, *report.dynamic_checks, *report.semantic_checks]
        if check.status == "failed"
    ]
    if report.passed and any(
        check.label == "pytest" for check in report.dynamic_checks if check.status == "passed"
    ):
        return "tests_passed"
    if report.passed:
        return "code_landed"
    if failed_checks:
        return "repeated_error" if repeated_failure else "evaluation"
    return "evaluation"


def report_learning_payload(report: EvaluationReport) -> tuple[list[str], list[str], list[str]]:
    checks = [*report.static_checks, *report.dynamic_checks, *report.semantic_checks]
    failed_checks = [check.label for check in checks if check.status == "failed"]
    learning_checks = [check.label for check in checks if check.status in {"failed", "warning"}]
    missing_requirements: list[str] = []
    for check in checks:
        if check.status not in {"failed", "warning"} or not check.detail:
            continue
        if check.label != "semantic-review":
            continue
        detail_lines = [
            line.strip() for line in str(check.detail).splitlines() if line.strip()
        ]
        detail_lines = [
            line
            for line in detail_lines
            if line.lower() != "implementation still misses requirement signals."
        ]
        missing_requirements.extend(detail_lines)
    deduped_missing: list[str] = []
    seen_missing: set[str] = set()
    for item in missing_requirements:
        lowered = item.lower()
        if lowered not in seen_missing:
            seen_missing.add(lowered)
            deduped_missing.append(item)
    return failed_checks, learning_checks, deduped_missing


def training_practice_blocked_report(
    request: EvaluateSnippetRequest,
    response_language: str | None = None,
) -> EvaluationReport:
    zh = prefers_chinese(response_language)
    blocked_next_step = (
        "Use Verify current file so Trainer can read the active IDE file and diagnostics."
        if not zh
        else "请使用“验证当前文件”，让 Trainer 读取活动 IDE 文件和诊断信息。"
    )
    return EvaluationReport(
        task_spec_id=request.task_spec_id,
        summary=(
            "Training practice verification needs current IDE file evidence before the card can complete."
            if not zh
            else "训练练习验证需要当前 IDE 文件证据，卡片才能完成。"
        ),
        static_checks=[
            EvaluationCheck(
                id="current-file-required",
                label="Current file required",
                status="failed",
                detail=(
                    "Training practice verification requires the active IDE file and diagnostics. "
                    "Snippet-only verification cannot complete this practice card."
                )
                if not zh
                else (
                    "训练练习验证需要活动 IDE 文件和诊断信息。"
                    "仅凭代码片段验证无法完成这张练习卡。"
                ),
            )
        ],
        dynamic_checks=[],
        semantic_checks=[],
        next_step=blocked_next_step,
        reflection=(
            "Snippet-only practice verification cannot complete a training practice card."
            if not zh
            else "仅凭代码片段的练习验证无法完成训练练习卡。"
        ),
        passed=False,
    )


def report_has_executed_pass(report: EvaluationReport) -> bool:
    return any(
        str(getattr(check, "status", "") or "").strip().lower() == "passed"
        for check in report.dynamic_checks
    )


def evaluation_failure_family(
    *,
    focus_area: str,
    failed_checks: list[str],
    missing_requirements: list[str],
) -> str:
    normalized_focus = focus_area.strip().lower() or "evaluation"
    normalized_checks = sorted(
        {item.strip().lower() for item in failed_checks if item and item.strip()}
    )
    normalized_missing = sorted(
        {item.strip().lower() for item in missing_requirements if item and item.strip()}
    )
    return " :: ".join(
        [
            normalized_focus,
            ",".join(normalized_checks) or "no-checks",
            ",".join(normalized_missing) or "no-missing",
        ]
    )


def _same_failure_family_count(
    existing_outcomes: list[dict[str, Any]],
    focus_area: str,
    failed_checks: list[str],
    missing_requirements: list[str],
) -> int:
    target_family = evaluation_failure_family(
        focus_area=focus_area,
        failed_checks=failed_checks,
        missing_requirements=missing_requirements,
    )
    return sum(
        1
        for item in existing_outcomes[:8]
        if str(item.get("outcome", "")).strip().lower() in {"evaluation", "repeated_error"}
        and evaluation_failure_family(
            focus_area=str(item.get("concept", "") or focus_area),
            failed_checks=[str(v) for v in item.get("checks", []) if str(v).strip()],
            missing_requirements=[
                str(v) for v in item.get("missing_requirements", []) if str(v).strip()
            ],
        )
        == target_family
    )


def evaluation_requires_verification(report: EvaluationReport) -> bool:
    dynamic_checks = list(getattr(report, "dynamic_checks", []) or [])
    if any(str(check.status).strip().lower() == "passed" for check in dynamic_checks):
        return False
    summary_text = " ".join(
        part for part in [str(report.summary or ""), str(report.next_step or "")] if part
    ).lower()
    if any(
        phrase in summary_text
        for phrase in (
            "verification is still required",
            "run at least one dynamic verifier",
            "verify current file",
            "current ide file evidence",
            "current-file evidence",
            "仍需验证",
            "动态验证器",
            "验证当前文件",
            "当前 ide 文件证据",
            "当前文件证据",
        )
    ):
        return True
    return any(
        str(check.status).strip().lower() in {"skipped", "pending"}
        for check in dynamic_checks
    )


def _resolve_active_assistance_level(
    runtime: TrainerRuntime,
    workspace_id: str,
    card_id: str | None = None,
) -> str:
    store = getattr(runtime, "attempt_store", None)
    cleaned_card = str(card_id or "").strip()
    if store is None or not cleaned_card:
        return "independent"
    attempt = store.find_active_attempt(workspace_id, cleaned_card)
    if attempt is None:
        return "independent"
    return normalize_assistance_level(attempt.get("assistance_level"))


def record_training_practice_evaluation(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    state: Any,
    request: EvaluateCurrentFileRequest | EvaluateSnippetRequest,
    report: EvaluationReport,
    evidence_source: str,
) -> None:
    if str(request.evaluation_source or "").strip().lower() != "training":
        return
    training_card_id = str(request.training_card_id or "").strip()
    if not training_card_id:
        return
    training_card = runtime.memory_service.get_card(workspace_id, training_card_id)
    if training_card is None:
        return
    return_context = (
        str(getattr(training_card, "learning_phase", "") or "").strip().lower() == "return"
    )
    if not training_card_is_live_for_verify(runtime, workspace_id, training_card_id):
        return
    live_request_title = (
        str(getattr(training_card, "title", "") or "").strip()
        or str(request.training_card_title or "").strip()
    )
    focus_area = (
        str(getattr(training_card, "focus_area", "") or "").strip() or "practice verification"
    )
    failed_checks, _, missing_requirements = report_learning_payload(report)
    assistance_level = _resolve_active_assistance_level(runtime, workspace_id, training_card_id)
    evaluation_workspace = runtime.memory_service.record_training_practice_evaluation_result(
        workspace_id=workspace_id,
        card_id=training_card_id,
        card_title=live_request_title,
        passed=bool(report.passed),
        summary=str(report.summary or ""),
        next_step=str(report.next_step or ""),
        focus_area=focus_area,
        failed_checks=failed_checks,
        missing_requirements=missing_requirements,
        evidence_source=evidence_source,
        verified_by_evaluator=bool(report.passed) and report_has_executed_pass(report),
        assistance_level=assistance_level,
    )
    if busy_marker(evaluation_workspace) is not None:
        return
    if isinstance(request, EvaluateCurrentFileRequest):
        record_executed_training_evidence(
            runtime,
            workspace_id=workspace_id,
            request=request,
            report=report,
            returned_card=return_context,
        )
    phase = str(getattr(request, "training_phase", "") or "").strip().lower()
    if phase == "verify" or (not phase and bool(report.passed)):
        runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            workspace_id,
            training_card_id=training_card_id,
            passed=bool(report.passed),
            assistance_level=assistance_level,
        )
    persist_training_card_to_sandbox(runtime, workspace_id, training_card, mark_current=True)
    persist_training_evaluation_note_to_sandbox(
        runtime,
        workspace_id=workspace_id,
        card=training_card,
        passed=bool(report.passed),
        summary=str(report.summary or ""),
        next_step=str(report.next_step or ""),
        focus_area=focus_area,
        failed_checks=failed_checks,
        missing_requirements=missing_requirements,
        evidence_source=evidence_source,
    )


def persist_evaluation_learning_loop(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    state: Any,
    report: EvaluationReport,
    action_type: str,
    fallback_focus_area: str,
    training_card_id: str | None = None,
    assistance_level: str | None = None,
) -> None:
    task = state.snapshot.current_task
    bound_to_task = bool(task and report.task_spec_id and report.task_spec_id == task.id)
    resolved_assistance = (
        normalize_assistance_level(assistance_level)
        if assistance_level is not None
        else _resolve_active_assistance_level(runtime, workspace_id, training_card_id)
    )
    concepts = (
        task_training_concepts(
            state.snapshot.current_task,
            snapshot=state.snapshot,
            plan=state.snapshot.plan,
        )
        if bound_to_task
        else []
    )
    focus_area = (
        live_current_task_focus(state.snapshot, fallback=fallback_focus_area)
        if bound_to_task
        else fallback_focus_area
    )
    if not concepts and focus_area:
        concepts = [focus_area]
    selected_teaching_asset_ids = [
        item.id
        for item in state.snapshot.selected_teaching_assets
        if getattr(item, "id", "")
    ]
    if evaluation_requires_verification(report):
        runtime.memory_service.record_learning_outcome(
            workspace_id=workspace_id,
            concepts=concepts,
            outcome="verification_pending",
            summary=report.summary,
            checks=[],
            missing_requirements=[],
            action_type=action_type,
            repetition_count=1,
            focus_area=focus_area,
            scenario="review_reflection",
            verified_result="",
            blocked_reason=report.next_step,
            selected_teaching_asset_ids=selected_teaching_asset_ids,
            teaching_strategy_context=teaching_strategy_context_from_snapshot(state.snapshot),
            verified_by_evaluator=False,
            bind_evidence_to_current_plan=bound_to_task,
            assistance_level=resolved_assistance,
        )
        return
    failed_checks, learning_checks, missing_requirements = report_learning_payload(report)
    runtime.memory_service.record_evaluation_feedback(
        workspace_id=workspace_id,
        concepts=concepts,
        failed_checks=failed_checks,
        missing_requirements=missing_requirements,
    )
    existing_outcomes = turn_memory_snapshot(runtime, workspace_id).learning_outcomes
    repetition_count = (
        _same_failure_family_count(existing_outcomes, focus_area, failed_checks, missing_requirements)
        + 1
    )
    runtime.memory_service.record_learning_outcome(
        workspace_id=workspace_id,
        concepts=concepts,
        outcome=evaluation_outcome_name(report, repeated_failure=repetition_count >= 2),
        summary=report.summary,
        checks=learning_checks,
        missing_requirements=missing_requirements,
        action_type=action_type,
        repetition_count=repetition_count,
        focus_area=focus_area,
        scenario="review_reflection",
        verified_result=report.summary if report.passed else "",
        blocked_reason=report.next_step if not report.passed else "",
        selected_teaching_asset_ids=selected_teaching_asset_ids,
        teaching_strategy_context=teaching_strategy_context_from_snapshot(state.snapshot),
        verified_by_evaluator=bool(report.passed) and report_has_executed_pass(report),
        bind_evidence_to_current_plan=bound_to_task,
        assistance_level=resolved_assistance,
    )


def advance_plan_after_evaluation(
    runtime: TrainerRuntime,
    *,
    workspace_id: str,
    state: Any,
    report: EvaluationReport,
    training_card_id: str | None = None,
    assistance_level: str | None = None,
) -> None:
    def stamp_verify_plan_advance(
        *,
        advanced: bool,
        what: str,
        why: str,
        next_step: str,
        plan_id: str = "",
    ) -> None:
        existing = (
            state.snapshot.plan_runtime_status
            if isinstance(state.snapshot.plan_runtime_status, dict)
            else {}
        )
        status = dict(existing)
        status["verify_plan_advance"] = {
            "advanced": advanced,
            "what": what,
            "why": why,
            "next": next_step,
            "plan_id": plan_id or None,
        }
        state.snapshot.plan_runtime_status = status
        runtime.memory_service.persist_verify_plan_advance_stamp(
            workspace_id,
            status["verify_plan_advance"],
        )

    task = state.snapshot.current_task
    if task is None or not report.task_spec_id or report.task_spec_id != task.id:
        stamp_verify_plan_advance(
            advanced=False,
            what="Plan progress unchanged",
            why="This file evaluation is not bound to the current formal task.",
            next_step=str(report.next_step or "").strip(),
            plan_id=str(getattr(state.snapshot.plan, "id", "") or ""),
        )
        return
    if evaluation_requires_verification(report):
        stamp_verify_plan_advance(
            advanced=False,
            what="Plan progress unchanged",
            why="Evaluator still requires a dynamic verifier before plan progress can move.",
            next_step=str(report.next_step or "").strip(),
        )
        return
    leftover_plan, leftover_runtime = leftover_runtime_for_workspace(runtime, workspace_id)
    plan = leftover_plan or state.snapshot.plan or runtime.repository.get_latest_plan(workspace_id)
    plan_revision_at_load = (
        head_plan_revision(runtime, workspace_id, plan.id) if plan is not None else 0
    )
    if plan is None:
        stamp_verify_plan_advance(
            advanced=False,
            what="No live formal plan",
            why="Evaluator-acked project evidence was recorded, but no formal plan is bound to advance.",
            next_step=str(report.next_step or "").strip(),
        )
        return
    if not leftover_formal_plan_is_live_for_fill(
        plan=plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
    ):
        carried = str(
            (leftover_runtime or {}).get("plan_id")
            or (leftover_runtime or {}).get("planId")
            or ""
        ).strip()
        formal = str(getattr(plan, "id", "") or getattr(plan, "plan_id", "") or "").strip()
        stamp_verify_plan_advance(
            advanced=False,
            what="Plan progress unchanged",
            why=(
                "Recovered plan_runtime identity does not match the formal plan "
                f"(runtime plan_id={carried or 'none'}, formal plan_id={formal or 'none'})."
            ),
            next_step="Resume or re-bind the live plan before verify can advance it.",
            plan_id=formal,
        )
        return
    memory_snapshot = turn_memory_snapshot(runtime, workspace_id)
    existing_outcomes = memory_snapshot.learning_outcomes
    workspace = memory_snapshot.workspace if isinstance(memory_snapshot.workspace, dict) else {}
    recovered_runtime = select_plan_runtime_for_scope(
        workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
        workspace_id,
    )
    failed_checks, _learning_checks, missing_requirements = report_learning_payload(report)
    focus_area = live_current_task_focus(state.snapshot, fallback="evaluation")
    repetition_count = _same_failure_family_count(
        existing_outcomes, focus_area, failed_checks, missing_requirements
    ) + (0 if report.passed else 1)
    resolved_assistance = (
        normalize_assistance_level(assistance_level)
        if assistance_level is not None
        else _resolve_active_assistance_level(runtime, workspace_id, training_card_id)
    )
    if report.passed and not is_independent_mastery_eligible(resolved_assistance):
        stamp_verify_plan_advance(
            advanced=False,
            what="Engineering check passed with coaching assistance",
            why="Checks passed with assistance; verify independently without spoilers before advancing mastery.",
            next_step=str(report.next_step or "").strip(),
            plan_id=str(getattr(plan, "id", "") or getattr(plan, "plan_id", "") or "").strip(),
        )
        return
    if report.passed:
        updated = runtime.planner_service.advance_plan_after_success(
            plan,
            state.snapshot.current_task,
            passed=True,
            verified_result=report.summary,
            summary=report.summary,
            next_step=report.next_step,
            runtime=recovered_runtime,
            existing=recovered_runtime,
        )
    else:
        updated = runtime.planner_service.replan_after_failure(
            plan,
            state.snapshot.current_task,
            blocker=report.next_step,
            summary=report.summary,
            next_step=report.next_step,
            repeated_failure=repetition_count >= 2,
            focus_area=focus_area,
            runtime=recovered_runtime,
            existing=recovered_runtime,
        )
    if updated is None:
        stamp_verify_plan_advance(
            advanced=False,
            what="Plan progress unchanged",
            why="Planner returned no updated plan after evaluation.",
            next_step=str(report.next_step or "").strip(),
            plan_id=str(getattr(plan, "id", "") or getattr(plan, "plan_id", "") or "").strip(),
        )
        return
    state.snapshot.plan = updated
    formal_id = str(getattr(updated, "id", "") or getattr(updated, "plan_id", "") or "").strip()
    if updated.model_dump() != plan.model_dump():
        save_plan_or_conflict(runtime, workspace_id, updated, expected_revision=plan_revision_at_load)
        persist_plan_to_sandbox(runtime, workspace_id, updated, reason="evaluation")
    synced = runtime.memory_service.persist_plan_runtime_advance_after_verify(
        workspace_id,
        updated,
        request_id=formal_id,
        replanned_after_failure=not report.passed,
    )
    state.snapshot.memory = turn_memory_snapshot(runtime, workspace_id, refresh=True)
    response_language = None
    if isinstance(state.snapshot.memory.workspace, dict):
        response_language = (
            str(state.snapshot.memory.workspace.get("response_language") or "").strip() or None
        )
    state.snapshot.plan_runtime_status = attach_plan_runtime_status(
        runtime,
        workspace_id=workspace_id,
        snapshot=state.snapshot,
        response_language=response_language,
        profile=state.snapshot.profile,
    )
    if synced is None:
        stamp_verify_plan_advance(
            advanced=False,
            what="Formal plan updated without runtime sync",
            why=(
                "Evaluator advanced the formal plan, but recovered plan_runtime could not "
                "be synced fail-closed to the same plan_id."
            ),
            next_step=str(getattr(updated, "current_step", "") or report.next_step or "").strip(),
            plan_id=formal_id,
        )
        return
    stamp_verify_plan_advance(
        advanced=True,
        what=str(getattr(updated, "current_step", "") or "").strip(),
        why=str(getattr(updated, "why_now", "") or report.summary or "").strip(),
        next_step=str(getattr(updated, "next_after_current", "") or report.next_step or "").strip(),
        plan_id=formal_id,
    )


def clean_active_thread_task(
    task: TaskSpec,
    response_language: str | None,
    active_thread: object | None,
    *,
    plan: LearningPlan | None = None,
    snapshot: WorkbenchSnapshot | None = None,
    runtime: dict[str, object] | None = None,
) -> TaskSpec:
    if task.metadata.get("source") != "active_thread":
        return task

    def _thread_text(key: str) -> str:
        if active_thread is None:
            return ""
        if isinstance(active_thread, dict):
            return str(active_thread.get(key) or "").strip()
        return str(getattr(active_thread, key, "") or "").strip()

    def _first_clean_step() -> str:
        leftover_runtime = (
            runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
        )
        candidates = live_task_clean_step_candidates(
            plan=plan,
            task=task,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            next_step=_thread_text("next_step"),
            goal=task.natural_language_goal,
            task_title=task.title,
        )
        for candidate in candidates:
            text = normalize_visible_coach_text(candidate)
            if not text:
                continue
            if prefers_chinese(response_language):
                provider_index = text.find("\u5148\u5207\u6362 provider")
                if provider_index >= 0:
                    return text[provider_index:].strip(" \t\r\n:：。") + "\u3002"
                if contains_cjk_text(text) and not looks_like_mojibake_text(text):
                    return text
                continue
            if not looks_like_mojibake_text(text):
                return text
        return localized_text(
            "Return to the current coaching thread and verify one small next move.",
            "\u5148\u5207\u6362 provider \u6216 gateway\uff0c\u518d\u56de\u5230\u5f53\u524d\u6559\u7ec3\u4e3b\u7ebf\u505a\u4e00\u4e2a\u5c0f\u9a8c\u8bc1\u3002",
            response_language,
        )

    needs_cleanup = any(
        looks_like_mojibake_text(value)
        for value in (
            task.title,
            task.natural_language_goal,
            *task.outputs,
            *task.constraints,
            *task.verification_strategy,
        )
    )
    if not prefers_chinese(response_language) and not needs_cleanup:
        return task

    focus = display_focus_label(
        _thread_text("focus_area")
        or (str(task.metadata.get("concepts", [""])[0]) if task.metadata.get("concepts") else ""),
        response_language,
    )
    next_step = _first_clean_step()
    if prefers_chinese(response_language):
        return task.model_copy(
            update={
                "title": f"\u7ee7\u7eed\uff1a{focus}",
                "natural_language_goal": (
                    "\u6cbf\u7740\u5f53\u524d\u6559\u7ec3\u4e3b\u7ebf\u7ee7\u7eed\u63a8\u8fdb\uff1a"
                    f"{next_step}"
                ),
                "inputs": ["\u5f53\u524d project context", "\u5f53\u524d\u6587\u4ef6\uff08\u5982\u679c\u76f8\u5173\uff09"],
                "outputs": [
                    "\u4e00\u4e2a\u56f4\u7ed5\u5f53\u524d\u4e3b\u7ebf\u7684\u5c0f\u4fee\u6539",
                    "\u4e00\u4e2a\u5feb\u901f\u9a8c\u8bc1\u7ed3\u679c",
                ],
                "constraints": ["\u8fd9\u4e00\u6b65\u843d\u5730\u524d\uff0c\u4e0d\u8981\u6269\u5927\u8303\u56f4\u3002"],
                "verification_strategy": [
                    "\u8865\u4e01\u843d\u5730\u540e\uff0c\u53ea\u9a8c\u8bc1\u5f53\u524d\u4e3b\u7ebf\u8fd9\u4e00\u6b65\u662f\u5426\u6210\u7acb\u3002"
                ],
            }
        )
    return task.model_copy(
        update={
            "title": f"Continue: {focus}",
            "natural_language_goal": (
                "Stay on the current coaching thread and finish one small verifiable move: "
                f"{next_step}"
            ),
            "outputs": [
                "One focused change on the active thread",
                "One quick verification result",
            ],
            "constraints": ["Do not widen scope before this move lands."],
            "verification_strategy": [
                "After the patch lands, verify only this active-thread step."
            ],
        }
    )


def _finalize_evaluation_report(
    runtime: TrainerRuntime,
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


def _decide_plan_change_candidate(
    runtime: TrainerRuntime,
    candidate_id: str,
    decision: str,
    payload: dict[str, str] | None,
) -> PlanChangeCandidate:
    candidate = runtime.repository.get_plan_change_candidate(candidate_id)
    if candidate is None:
        raise HTTPException(status_code=404, detail="Plan change candidate not found.")
    workspace_id = str((payload or {}).get("workspace_id") or "").strip()
    if workspace_id and workspace_id != candidate.workspace_id:
        raise HTTPException(status_code=409, detail="Candidate belongs to another workspace.")
    if candidate.status != "pending":
        return candidate
    updated = candidate.model_copy(
        update={
            "status": decision,
            "acknowledged_at": datetime.now(UTC).isoformat(),
            "acknowledgement_note": str((payload or {}).get("note") or "").strip(),
        }
    )
    runtime.repository.save_plan_change_candidate(updated)
    return updated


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
            task = stamp_produced_workspace_record(
                task.model_copy(update={"metadata": meta}), workspace_id
            )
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
            runtime, workspace_id, route="/task/specify"
        )
        plan_id = str(
            getattr(live_plan, "id", "") or getattr(live_plan, "plan_id", "") or ""
        ).strip()
        task = stamp_produced_workspace_record(
            runtime.spec_service.specify(request), workspace_id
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
            training_project_root: str | None = None
            if str(request.evaluation_source or "").strip().lower() == "training":
                training_verification_live = training_card_is_live_for_verify(
                    runtime, workspace_id, str(request.training_card_id or "")
                )
                workspace_payload = turn_memory_snapshot(runtime, workspace_id).workspace
                training_project_root = (
                    str(
                        workspace_payload.get("canonical_project_path")
                        or workspace_payload.get("project_path")
                        or ""
                    ).strip()
                    or None
                )
            leftover = leftover_plan_state_fields(runtime, workspace_id)
            leftover_runtime = leftover.get("leftover_runtime")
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
                runtime,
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
                    runtime, workspace_id, str(request.training_card_id or "")
                )
                report = stamp_produced_workspace_record(
                    training_practice_blocked_report(
                        request,
                        response_language=workspace_response_language(runtime, workspace_id),
                    ),
                    workspace_id,
                )
                return _finalize_evaluation_report(
                    runtime,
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
                runtime,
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
                or [
                    item.id
                    for item in state.snapshot.selected_teaching_assets
                    if getattr(item, "id", "")
                ],
                teaching_strategy_context=teaching_strategy_context_from_snapshot(state.snapshot),
                verified_by_evaluator=False,
            )
            server_repetition_count = int(getattr(adaptation_outcome, "repetition_count", 1) or 1)
            adaptation_snapshot = turn_memory_snapshot(runtime, state.workspace_id, refresh=True)
            adaptation_profile = adaptation_snapshot.coaching_adaptation
            adaptation_workspace = (
                adaptation_snapshot.workspace
                if isinstance(adaptation_snapshot.workspace, dict)
                else {}
            )
            recovered_runtime = select_plan_runtime_for_scope(
                adaptation_workspace.get(PLAN_RUNTIME_KEY)
                or adaptation_workspace.get("latestPlanRuntime"),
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
                    runtime, workspace_id, updated_plan, expected_revision=signal_base_revision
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
        state.snapshot.memory.plan_change_candidates = (
            runtime.repository.list_plan_change_candidates(workspace_id)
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
        return _decide_plan_change_candidate(runtime, candidate_id, "acknowledged", payload)

    @router.post("/plan/change-candidates/{candidate_id}/reject", response_model=PlanChangeCandidate)
    def reject_plan_change_candidate(
        candidate_id: str,
        payload: dict[str, str] | None = None,
    ) -> PlanChangeCandidate:
        return _decide_plan_change_candidate(runtime, candidate_id, "rejected", payload)
