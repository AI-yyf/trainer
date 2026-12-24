"""Shared transactional & idempotent persistence for evaluation outcomes."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from . import assistance
from .reliability import busy_marker
from .skill_evidence import record_executed_training_evidence

if TYPE_CHECKING:
    from ....api.runtime import TrainerRuntime
    from ....core.models import (
        EvaluateCurrentFileRequest,
        EvaluateSnippetRequest,
        EvaluationReport,
    )


def _resolve_active_assistance_level(
    runtime: "TrainerRuntime",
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
    return assistance.normalize_assistance_level(attempt.get("assistance_level"))


def persist_training_practice_outcome_batched(
    runtime: "TrainerRuntime",
    *,
    workspace_id: str,
    training_card: Any,
    training_card_id: str,
    live_request_title: str,
    focus_area: str,
    request: "EvaluateCurrentFileRequest | EvaluateSnippetRequest",
    report: "EvaluationReport",
    failed_checks: list[str],
    missing_requirements: list[str],
    evidence_source: str,
    persisted_evidence_source: str,
    verified_exec_pass: bool,
    return_context: bool,
    persist_card_note_cb: Any,
) -> None:
    """Commit evaluation result, AttemptStore evidence, SkillProjection, and FSRS atomically."""
    memory_service = runtime.memory_service
    assistance_level = _resolve_active_assistance_level(runtime, workspace_id, training_card_id)
    phase = str(getattr(request, "training_phase", "") or "").strip().lower()
    raw_idem = str(
        getattr(request, "idempotency_key", None) or getattr(request, "request_id", None) or ""
    ).strip()

    def _run_once() -> dict[str, Any]:
        with memory_service.structured_write_batch(workspace_id):
            evaluation_workspace = memory_service.record_training_practice_evaluation_result(
                workspace_id=workspace_id,
                card_id=training_card_id,
                card_title=live_request_title,
                passed=bool(report.passed),
                summary=str(report.summary or ""),
                next_step=str(report.next_step or ""),
                focus_area=focus_area,
                failed_checks=failed_checks,
                missing_requirements=missing_requirements,
                evidence_source=persisted_evidence_source,
                verified_by_evaluator=verified_exec_pass,
                assistance_level=assistance_level,
            )
            if busy_marker(evaluation_workspace) is not None:
                return {"busy": True}
            # Persist BOTH current-file and snippet/non-code rubric evaluations into AttemptStore + SkillProjection.
            record_executed_training_evidence(
                runtime,
                workspace_id=workspace_id,
                request=request,
                report=report,
                returned_card=return_context,
            )
            if phase == "verify" or (not phase and verified_exec_pass):
                memory_service.schedule_live_training_card_fsrs_after_verify(
                    workspace_id,
                    training_card_id=training_card_id,
                    passed=verified_exec_pass,
                    assistance_level=assistance_level,
                )
        persist_card_note_cb(
            runtime,
            workspace_id,
            training_card,
            report,
            focus_area=focus_area,
            failed_checks=failed_checks,
            missing_requirements=missing_requirements,
            evidence_source=evidence_source,
        )
        return {"busy": False}

    if raw_idem and callable(getattr(memory_service, "run_training_reliability", None)):
        memory_service.run_training_reliability(
            workspace_id,
            request_id=raw_idem,
            command_id="evaluate_practice",
            card_id=training_card_id,
            idempotency_key=f"eval:{workspace_id}:{training_card_id}:{raw_idem}",
            work=_run_once,
        )
        return
    _run_once()


def sync_rerated_again_evidence(
    runtime: "TrainerRuntime",
    memory: Any,
    *,
    workspace_id: str,
    card_id: str,
    card: Any,
) -> None:
    """When a passed recall is re-rated ``again``, mark evidence failed and record weakness."""
    store = getattr(runtime, "attempt_store", None)
    if store is not None and callable(getattr(store, "list_workspace_evidence", None)):
        latest_row = next(
            (
                ev
                for ev in store.list_workspace_evidence(workspace_id, limit=50)
                if str(ev.get("card_id") or "") == card_id and not ev.get("superseded_by_evidence_id")
            ),
            None,
        )
        if isinstance(latest_row, dict) and latest_row.get("result") == "passed":
            updated_ev = {
                **latest_row,
                "result": "failed",
                "recall_rating": "again",
                "failure_reason": "Learner re-rated recall as again.",
            }
            store._write_evidence_row(str(latest_row["evidence_id"]), updated_ev)
            from .skill_evidence import persist_skill_projection

            persist_skill_projection(runtime, workspace_id, str(latest_row.get("attempt_id") or ""))
    if callable(getattr(memory, "_structured_for", None)):
        structured = memory._structured_for(workspace_id)
        focus = str(getattr(card, "focus_area", "") or getattr(card, "target_skill", "") or getattr(card, "title", "") or card_id).strip()
        if focus:
            structured.record_weakness(
                focus, "Flashcard recall re-rated as again.", severity=1, review_after_days=1, context=card_id
            )
            memory._persist_structured(workspace_id)

