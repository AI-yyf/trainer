"""Consolidated `evaluation` domain helpers."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from ...core.models import (
    EvaluateCurrentFileRequest,
    EvaluateSnippetRequest,
    EvaluationCheck,
    EvaluationReport,
    LearningPlan,
    TaskSpec,
    WorkbenchSnapshot,
)
from ...core.workspace_runtime_checkpoints import coach_focus_runtime_from_snapshot
from ...core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    leftover_formal_plan_is_live_for_fill,
    select_plan_runtime_for_scope,
)
from ...core.workspace_snapshot_overlay import (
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
from ..coach_text_sanitizer import (
    normalize_visible_coach_text,
)
from ..training_skill_evidence import record_executed_training_evidence
from .common import (
    display_focus_label,
    head_plan_revision,
    save_plan_or_conflict,
    teaching_strategy_context_from_snapshot,
)
from .guided_focus import live_current_task_focus, task_training_concepts
from .plan_status import attach_plan_runtime_status
from .state import turn_memory_snapshot
from .workspace import (
    leftover_runtime_for_workspace,
    persist_plan_to_sandbox,
    persist_training_card_to_sandbox,
    persist_training_evaluation_note_to_sandbox,
    training_card_is_live_for_verify,
)

if TYPE_CHECKING:
    from ..runtime import TrainerRuntime

logger = logging.getLogger(__name__)

def update_snapshot_plan_from_turn(runtime: TrainerRuntime, 
    *,
    state,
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
    # save_formal_plan already committed. Do not rewrite leftover identity from reply prose.
    state.snapshot.plan = current_plan


def evaluation_outcome_name(report, *, repeated_failure: bool = False) -> str:
    failed_checks = [
        check.label
        for check in [*report.static_checks, *report.dynamic_checks, *report.semantic_checks]
        if check.status == "failed"
    ]
    if report.passed and any(check.label == "pytest" for check in report.dynamic_checks if check.status == "passed"):
        return "tests_passed"
    if report.passed:
        return "code_landed"
    if failed_checks:
        return "repeated_error" if repeated_failure else "evaluation"
    return "evaluation"


def report_learning_payload(report) -> tuple[list[str], list[str], list[str]]:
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
            line.strip()
            for line in str(check.detail).splitlines()
            if line.strip()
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
        if lowered in seen_missing:
            continue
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


def record_training_practice_evaluation(runtime: TrainerRuntime, 
    *,
    workspace_id: str,
    state,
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
    # Capture the return context before the evaluation body advances the
    # card phase: a returned card is cross-context transfer evidence.
    return_context = (
        str(getattr(training_card, "learning_phase", "") or "").strip().lower()
        == "return"
    )
    # Leftover-not-live still returns the evaluation report; do not FSRS or persist status.
    if not training_card_is_live_for_verify(runtime, workspace_id, training_card_id):
        return
    live_request_title = (
        str(getattr(training_card, "title", "") or "").strip()
        or str(request.training_card_title or "").strip()
    )
    focus_area = (
        str(getattr(training_card, "focus_area", "") or "").strip()
        or "practice verification"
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
        # Another training save held the workspace slot, so this evaluation
        # never reached the card. Do not record execution evidence for a
        # result the card did not accept.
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
    # Explicit Verify may record AGAIN on failure; without a phase, keep
    # the legacy pass-only rule because Try shares this endpoint.
    if phase == "verify" or (not phase and bool(report.passed)):
        runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            workspace_id,
            training_card_id=training_card_id,
            passed=bool(report.passed),
            assistance_level=assistance_level,
        )
    persist_training_card_to_sandbox(runtime, workspace_id, training_card, mark_current=True)
    persist_training_evaluation_note_to_sandbox(runtime, 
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


def evaluation_failure_family(
    *,
    focus_area: str,
    failed_checks: list[str],
    missing_requirements: list[str],
) -> str:
    normalized_focus = focus_area.strip().lower() or "evaluation"
    normalized_checks = sorted({item.strip().lower() for item in failed_checks if item and item.strip()})
    normalized_missing = sorted({item.strip().lower() for item in missing_requirements if item and item.strip()})
    return " :: ".join(
        [
            normalized_focus,
            ",".join(normalized_checks) or "no-checks",
            ",".join(normalized_missing) or "no-missing",
        ]
    )


def evaluation_requires_verification(report) -> bool:
    dynamic_checks = list(getattr(report, "dynamic_checks", []) or [])
    if any(str(check.status).strip().lower() == "passed" for check in dynamic_checks):
        return False
    summary_text = " ".join(
        part for part in [str(report.summary or ""), str(report.next_step or "")] if part
    ).lower()
    # Bilingual on purpose: the evaluator now localizes these sentences for
    # zh learners, and the honesty rule (no dynamic verifier ran) must hold
    # in every language.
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


def persist_evaluation_learning_loop(runtime: TrainerRuntime, 
    *,
    workspace_id: str,
    state,
    report,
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
    concepts = task_training_concepts(
        state.snapshot.current_task,
        snapshot=state.snapshot,
        plan=state.snapshot.plan,
    ) if bound_to_task else []
    focus_area = (
        live_current_task_focus(state.snapshot, fallback=fallback_focus_area)
        if bound_to_task else fallback_focus_area
    )
    if not concepts and focus_area:
        concepts = [focus_area]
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
            selected_teaching_asset_ids=[
                item.id
                for item in state.snapshot.selected_teaching_assets
                if getattr(item, "id", "")
            ],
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
    failure_family = evaluation_failure_family(
        focus_area=focus_area,
        failed_checks=failed_checks,
        missing_requirements=missing_requirements,
    )
    same_family_count = sum(
        1
        for item in existing_outcomes[:8]
        if str(item.get("outcome", "")).strip().lower() in {"evaluation", "repeated_error"}
        and evaluation_failure_family(
            focus_area=str(item.get("concept", "") or focus_area),
            failed_checks=[str(value) for value in item.get("checks", []) if str(value).strip()],
            missing_requirements=[
                str(value) for value in item.get("missing_requirements", []) if str(value).strip()
            ],
        )
        == failure_family
    )
    repetition_count = same_family_count + 1
    repeated_failure = repetition_count >= 2
    selected_teaching_asset_ids = [
        item.id
        for item in state.snapshot.selected_teaching_assets
        if getattr(item, "id", "")
    ]
    runtime.memory_service.record_learning_outcome(
        workspace_id=workspace_id,
        concepts=concepts,
        outcome=evaluation_outcome_name(report, repeated_failure=repeated_failure),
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


def advance_plan_after_evaluation(runtime: TrainerRuntime, 
    *,
    workspace_id: str,
    state,
    report,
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
    # Lock window: the revision this request based its advance decision on.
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
    failure_family = evaluation_failure_family(
        focus_area=focus_area,
        failed_checks=failed_checks,
        missing_requirements=missing_requirements,
    )
    same_family_count = sum(
        1
        for item in existing_outcomes[:8]
        if str(item.get("outcome", "")).strip().lower() in {"evaluation", "repeated_error"}
        and evaluation_failure_family(
            focus_area=str(item.get("concept", "") or focus_area),
            failed_checks=[str(value) for value in item.get("checks", []) if str(value).strip()],
            missing_requirements=[
                str(value) for value in item.get("missing_requirements", []) if str(value).strip()
            ],
        )
        == failure_family
    )
    repetition_count = same_family_count + (0 if report.passed else 1)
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
        save_plan_or_conflict(runtime, 
            workspace_id, updated, expected_revision=plan_revision_at_load
        )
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
        response_language = str(
            state.snapshot.memory.workspace.get("response_language") or ""
        ).strip() or None
    rebuilt = attach_plan_runtime_status(runtime, 
        workspace_id=workspace_id,
        snapshot=state.snapshot,
        response_language=response_language,
        profile=state.snapshot.profile,
    )
    state.snapshot.plan_runtime_status = rebuilt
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
        leftover_runtime = runtime if isinstance(runtime, dict) else coach_focus_runtime_from_snapshot(snapshot)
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
