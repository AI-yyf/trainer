"""Persistence for practice verification results.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: writing the verified payload back onto the training card, resolving the
card identity that a leftover training write must land on, and summarizing which
checks failed are one write-side responsibility.
"""

from __future__ import annotations

import logging
from typing import Any

from .registry_core import ToolContext, _leftover_training_persist_identity

logger = logging.getLogger("trainer.llm.tools")


def _persist_practice_verification_result(
    context: ToolContext,
    *,
    payload: dict[str, Any],
    args: dict[str, Any],
    current_file: dict[str, Any],
    missing_results: list[dict[str, Any]],
    verified_by_evaluator: bool = False,
) -> dict[str, Any]:
    runtime = context.runtime
    memory_service = getattr(runtime, "memory_service", None) if runtime is not None else None
    if memory_service is None or not hasattr(memory_service, "record_training_practice_evaluation_result"):
        return {}

    workspace_id = context.workspace_id
    card_id, card_title, focus_area = _training_card_context_for_persistence(
        context,
        args=args,
        current_file=current_file,
    )
    if not card_id and not card_title:
        return {}

    failed_checks = _practice_failed_checks(payload)
    missing_requirements = [
        str(item.get("text") or "").strip()
        for item in missing_results
        if str(item.get("text") or "").strip()
    ]
    if not missing_requirements and payload.get("passed") is False:
        missing_requirements = [
            str(item).strip()
            for item in [
                *(payload.get("blocking_diagnostics") or []),
                *(payload.get("warning_diagnostics") or []),
            ]
            if str(item).strip()
        ]
    raw_assistance = args.get("assistance_level") or current_file.get("assistance_level")
    from ...features.learning.training.evidence import resolve_recall_assistance_level

    assistance_level = (
        resolve_recall_assistance_level(runtime, workspace_id, card_id, raw_assistance)
        if runtime is not None and card_id
        else (
            str(raw_assistance).strip()
            if isinstance(raw_assistance, str) and str(raw_assistance).strip()
            else None
        )
    )
    try:
        from ...features.learning.training.attempt_store import content_hash
        from ...features.learning.training.skill_evidence import persist_skill_projection

        passed = bool(payload.get("passed"))
        batch_ctx = (
            memory_service.structured_write_batch(workspace_id)
            if callable(getattr(memory_service, "structured_write_batch", None))
            else None
        )

        def _commit_practice_outcome() -> dict[str, Any]:
            update = memory_service.record_training_practice_evaluation_result(
                workspace_id=workspace_id,
                card_id=card_id,
                card_title=card_title,
                passed=passed,
                summary=str(payload.get("summary") or ""),
                next_step=str(payload.get("next_step") or ""),
                focus_area=focus_area or str(current_file.get("path") or "practice verification"),
                failed_checks=failed_checks,
                missing_requirements=missing_requirements,
                evidence_source=str(payload.get("evidence_source") or "ide_current_file"),
                verified_by_evaluator=verified_by_evaluator,
                assistance_level=assistance_level,
            )
            if hasattr(memory_service, "record_evaluation_feedback") and not passed:
                memory_service.record_evaluation_feedback(
                    workspace_id=workspace_id,
                    concepts=[focus_area or card_title],
                    failed_checks=failed_checks,
                    missing_requirements=missing_requirements,
                )
            if hasattr(memory_service, "record_learning_outcome"):
                memory_service.record_learning_outcome(
                    workspace_id=workspace_id,
                    concepts=[focus_area or card_title],
                    outcome="verified_pass" if (passed and verified_by_evaluator) else "practice_failed" if not passed else "verification_pending",
                    summary=str(payload.get("summary") or ""),
                    checks=[],
                    missing_requirements=missing_requirements,
                    action_type="project_verify_practice",
                    focus_area=focus_area or card_title,
                    verified_by_evaluator=bool(passed and verified_by_evaluator),
                    assistance_level=assistance_level or "independent",
                )
            return update

        if batch_ctx is not None:
            with batch_ctx:
                workspace_update = _commit_practice_outcome()
        else:
            workspace_update = _commit_practice_outcome()
        store = getattr(runtime, "attempt_store", None) if runtime is not None else None
        if store is not None and card_id:
            file_text = str(current_file.get("content") or payload.get("summary") or "")
            file_path = str(current_file.get("path") or "practice")
            artifact_hash = content_hash(file_text)
            attempt = store.find_active_attempt(workspace_id, card_id)
            if attempt is None:
                attempt = store.start_attempt(
                    workspace_id=workspace_id,
                    card_id=card_id,
                    file_path=file_path,
                    file_hash=artifact_hash,
                    assistance_level=assistance_level or "independent",
                )
            store.record_evidence(
                attempt_id=attempt["attempt_id"],
                caller_workspace_id=workspace_id,
                artifact_hash=artifact_hash,
                result="passed" if (passed and verified_by_evaluator) else "failed" if not passed else "partial",
                trust_level="controlled_check" if (verified_by_evaluator or not passed) else "static_analysis",
                runner_version="trainer-project-verify-tool",
                execution_location="workspace",
                dimension="implementation",
                evidence_kind="controlled_evaluation",
                failure_reason=None if passed else (str(payload.get("summary") or "") or "Practice verification failed."),
            )
            persist_skill_projection(runtime, workspace_id, attempt["attempt_id"])
    except Exception as exc:
        logger.debug("Suppressed exception in practice_persistence: %s", exc)
        return {
            "persisted_training_evidence": False,
            "training_evidence_error": exc.__class__.__name__,
            "training_evidence_detail": str(exc),
        }
    from ...features.learning.training.reliability import busy_marker

    busy = busy_marker(workspace_update)
    if busy is not None:
        # Another training save held this workspace's slot for the whole
        # bounded wait: the result was NOT recorded. Reporting persistence
        # here would tell the coach a save landed that never ran.
        return {
            "persisted_training_evidence": False,
            "training_evidence_error": "training_reliability_busy",
            "training_evidence_detail": (
                "Another training save is still running in this workspace, so this "
                "verification result was not recorded. Verify again once it finishes."
            ),
            "training_reliability_busy": busy,
        }
    if card_id and (verified_by_evaluator or payload.get("passed") is False) and hasattr(
        memory_service, "schedule_live_training_card_fsrs_after_verify"
    ):
        try:
            memory_service.schedule_live_training_card_fsrs_after_verify(
                workspace_id,
                training_card_id=card_id,
                passed=bool(payload.get("passed") and verified_by_evaluator),
                assistance_level=assistance_level,
            )
        except Exception as exc:
            logger.debug("Practice tool FSRS schedule skipped: %s", exc)
    return {
        "persisted_training_evidence": True,
        "training_card_id": card_id,
        "training_card_title": card_title,
        "training_workspace_update": workspace_update,
    }


def _training_card_context_for_persistence(
    context: ToolContext,
    *,
    args: dict[str, Any],
    current_file: dict[str, Any],
) -> tuple[str, str, str]:
    from ...core.workspace_live_identity import live_training_card_title

    card_id = str(
        args.get("training_card_id")
        or args.get("card_id")
        or current_file.get("training_card_id")
        or ""
    ).strip()
    card_title = str(
        args.get("training_card_title")
        or args.get("card_title")
        or current_file.get("training_card_title")
        or ""
    ).strip()
    focus_area = str(args.get("focus_area") or current_file.get("focus_area") or "").strip()

    runtime = context.runtime
    memory_service = getattr(runtime, "memory_service", None) if runtime is not None else None
    if memory_service is not None and not (card_id and card_title and focus_area):
        try:
            snapshot = memory_service.snapshot(context.workspace_id)
        except Exception as exc:
            logger.debug("Suppressed exception in practice_persistence: %s", exc)
            snapshot = None
        routing = getattr(snapshot, "active_training_card_routing", None) if snapshot is not None else None
        selected = getattr(routing, "selected_card", None) if routing is not None else None
        if not card_id:
            card_id = str(
                getattr(routing, "selected_card_id", "") or getattr(selected, "card_id", "") or ""
            ).strip()
        if selected is not None:
            if not card_title:
                card_title = str(getattr(selected, "title", "") or "").strip()
            if not focus_area:
                focus_area = str(
                    getattr(selected, "focus_area", "") or getattr(selected, "target_skill", "") or ""
                ).strip()
    leftover_plan, leftover_runtime, leftover_task_title = _leftover_training_persist_identity(context)
    card_title = live_training_card_title(
        plan=leftover_plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        task_title=leftover_task_title,
        card_title=card_title,
    )
    if focus_area:
        focus_area = live_training_card_title(
            plan=leftover_plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            task_title=leftover_task_title,
            card_title=focus_area,
        )
    return card_id, card_title, focus_area


def _practice_failed_checks(payload: dict[str, Any]) -> list[str]:
    if payload.get("passed") is True:
        return []
    reason = str(payload.get("reason") or "").strip()
    checks: list[str] = []
    if reason:
        checks.append(reason)
    if payload.get("blocking_diagnostics"):
        checks.append("vscode-diagnostics")
    if payload.get("warning_diagnostics"):
        checks.append("vscode-warnings")
    return list(dict.fromkeys(checks))
