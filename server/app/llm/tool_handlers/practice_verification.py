"""The ``verify_practice_current_file`` tool handler.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: this handler owns the whole current-file verification flow — snapshot
normalization, verifier-pack dispatch and result assembly — while the signals,
the pack review and the persistence each live in their own module.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from typing import Any

from ...features.verify.models import CheckStatus, EvaluationRequest
from ...features.verify.verifiers import DEFAULT_SUBJECT_FAMILY, verifier_pack_for
from .practice_pack_review import _verify_practice_with_pack
from .practice_persistence import _persist_practice_verification_result
from .practice_signals import (
    _criterion_result,
    _diagnostic_severity,
    _practice_deliverable_kind,
    _practice_subject_family,
)
from .registry_core import ToolContext, _resolve_workspace_root, _safe_path_under

logger = logging.getLogger("trainer.llm.tools")


async def _handle_verify_practice_current_file(
    context: ToolContext,
    args: dict[str, Any],
) -> dict[str, Any]:
    extra = context.extra if isinstance(context.extra, dict) else {}
    current_file = extra.get("current_file")
    requested_path = str(args.get("path") or "").strip()
    text_submission = extra.get("text_submission")
    allow_path_override = isinstance(current_file, dict) or not isinstance(text_submission, (dict, str))
    if requested_path and allow_path_override and context.runtime is not None:
        current_path = str(current_file.get("path") or "").strip() if isinstance(current_file, dict) else ""
        if current_path != requested_path and hasattr(context.runtime, "resolve_workspace_path"):
            ws_root_raw = context.runtime.resolve_workspace_path(context.workspace_id)
            if ws_root_raw:
                try:
                    ws_root = Path(ws_root_raw).resolve()
                    cand = (ws_root / requested_path).resolve()
                    cand.relative_to(ws_root)
                    current_resolved: Path | None = None
                    if current_path:
                        raw_curr = Path(current_path)
                        curr_cand = raw_curr if raw_curr.is_absolute() else (ws_root / raw_curr)
                        current_resolved = curr_cand.resolve()
                    if current_resolved != cand:
                        from ..library_exec_process import sidecar_secret_read_deny_reason

                        if (
                            sidecar_secret_read_deny_reason(cand, access_root=ws_root) is None
                            and cand.is_file()
                            and cand.stat().st_size <= 512 * 1024
                        ):
                            current_file = {
                                "path": cand.relative_to(ws_root).as_posix(),
                                "language_id": cand.suffix.lstrip(".") or "plaintext",
                                "content": cand.read_text(encoding="utf-8", errors="replace"),
                                "diagnostics": [],
                            }
                except (OSError, ValueError):
                    pass
    deliverable_kind = _practice_deliverable_kind(context, current_file if isinstance(current_file, dict) else None)

    if deliverable_kind == "text_payload" and not isinstance(current_file, dict):
        if isinstance(text_submission, dict):
            current_file = {
                "path": str(text_submission.get("path") or "card://text_payload"),
                "language_id": str(text_submission.get("language_id") or "markdown"),
                "content": str(text_submission.get("content") or text_submission.get("text") or ""),
                "diagnostics": text_submission.get("diagnostics") or [],
                "subject_family": text_submission.get("subject_family") or extra.get("subject_family") or "literature",
                "deliverable_kind": "text_payload",
                "card_config": text_submission.get("card_config"),
                "rubric_items": text_submission.get("rubric_items"),
                "anchor_text": text_submission.get("anchor_text"),
                "human_adopted": text_submission.get("human_adopted"),
                "locale": text_submission.get("locale"),
            }
        elif isinstance(text_submission, str):
            current_file = {
                "path": "card://text_payload",
                "language_id": "markdown",
                "content": text_submission,
                "diagnostics": [],
                "subject_family": extra.get("subject_family") or "literature",
                "deliverable_kind": "text_payload",
                "card_config": extra.get("card_config"),
                "rubric_items": extra.get("rubric_items"),
                "anchor_text": extra.get("anchor_text"),
                "human_adopted": extra.get("human_adopted"),
                "locale": extra.get("locale"),
            }

    if not isinstance(current_file, dict):
        return {
            "ok": False,
            "error": "no_current_file",
            "status": "blocked",
            "passed": False,
            "detail": "Practice verification requires the active IDE file snapshot.",
            "next_step": "Open the learner's implementation file and run Verify current file again.",
        }

    content = (
        current_file.get("content")
        or current_file.get("content_excerpt")
        or (current_file.get("text_payload") if deliverable_kind == "text_payload" else "")
        or ""
    )
    if not isinstance(content, str):
        content = str(content)
    if not content.strip():
        return {
            "ok": False,
            "error": "empty_current_file",
            "status": "blocked",
            "passed": False,
            "path": str(current_file.get("path") or "unknown"),
            "detail": "The active IDE file has no readable content.",
            "next_step": "Save or focus the implementation file, then verify the current file again.",
        }

    raw_diagnostics = current_file.get("diagnostics")
    diagnostics = [str(item) for item in raw_diagnostics if str(item).strip()] if isinstance(raw_diagnostics, list) else []
    error_diagnostics = [item for item in diagnostics if _diagnostic_severity(item) == "error"]
    warning_diagnostics = [item for item in diagnostics if _diagnostic_severity(item) == "warning"]
    allow_warnings = bool(args.get("allow_warnings") is True)

    # P1 #9 & #15: subject_family and deliverable_kind routing. The pack decides
    # *how* a practice submission is verified; unknown/absent families fall back
    # to the historical code lane unless deliverable_kind == "text_payload",
    # which routes to the rubric/hook pack lane (§7.2).
    family = _practice_subject_family(context, current_file)
    if family == DEFAULT_SUBJECT_FAMILY and deliverable_kind == "text_payload":
        family = "literature"
    pack = verifier_pack_for(family)
    if pack.subject_family != DEFAULT_SUBJECT_FAMILY or deliverable_kind == "text_payload":
        return await _verify_practice_with_pack(
            pack,
            context=context,
            content=content,
            args=args,
            current_file=current_file,
            diagnostics=diagnostics,
            error_diagnostics=error_diagnostics,
            warning_diagnostics=warning_diagnostics,
            allow_warnings=allow_warnings,
            deliverable_kind=deliverable_kind,
        )

    criteria = [
        str(item).strip()
        for item in args.get("acceptance_criteria", [])
        if isinstance(item, str) and item.strip()
    ] if isinstance(args.get("acceptance_criteria"), list) else []
    expected_symbols = [
        str(item).strip()
        for item in args.get("expected_symbols", [])
        if isinstance(item, str) and item.strip()
    ] if isinstance(args.get("expected_symbols"), list) else []
    check_items = [*criteria, *expected_symbols]
    content_lower = content.lower()
    criterion_results = [_criterion_result(item, content_lower) for item in check_items]
    missing_results = [item for item in criterion_results if item.get("status") != "matched"]

    path = str(current_file.get("path") or "unknown")
    language_id = str(current_file.get("language_id") or "unknown")
    evidence = [
        f"Read active IDE file {path} ({language_id}).",
        f"Current file content length: {len(content)} characters.",
    ]
    if current_file.get("selection_range"):
        evidence.append(f"Selection attached: {current_file.get('selection_range')}.")
    if diagnostics:
        evidence.append(f"VS Code diagnostics attached: {len(diagnostics)}.")
    for item in criterion_results:
        if item.get("status") == "matched":
            evidence.append(f"Matched: {item.get('text')}")

    if error_diagnostics:
        status = "blocked"
        passed = False
        reason = "error_diagnostics"
        summary = "Current-file practice verification is blocked by VS Code error diagnostics."
        next_step = "Fix the error diagnostics in the active file, then run Verify current file again."
    elif warning_diagnostics and not allow_warnings:
        status = "needs_review"
        passed = False
        reason = "warning_diagnostics"
        summary = "The active file was read, but warning diagnostics need review before marking the practice passed."
        next_step = "Review the warning diagnostics or rerun verification with warnings explicitly allowed."
    elif not check_items:
        status = "needs_review"
        passed = False
        reason = "missing_acceptance_criteria"
        summary = "The active file was read, but no acceptance criteria were supplied."
        next_step = "Provide concrete acceptance criteria or expected symbols for this practice card."
    elif missing_results:
        status = "needs_review"
        passed = False
        reason = "missing_acceptance_signals"
        matched_count = len(criterion_results) - len(missing_results)
        missing_texts = [
            str(item.get("text") or "").strip() for item in missing_results
        ]
        missing_texts = [text for text in missing_texts if text]
        missing_preview = "; ".join(missing_texts[:3])
        summary = (
            f"The active file was read: {matched_count}/{len(criterion_results)} "
            "acceptance signals matched."
        )
        if missing_preview:
            summary = f"{summary} Still missing: {missing_preview}."
        else:
            summary = f"{summary} Some signals still need current-file evidence."
        if missing_texts:
            next_step = (
                f"Implement the missing acceptance signals (starting with "
                f"\"{missing_texts[0]}\"), then run Verify current file again."
            )
        else:
            next_step = "Implement the missing acceptance signals, then run Verify current file again."
    else:
        status = "passed"
        passed = True
        reason = "all_signals_matched"
        summary = "The active IDE file matches the supplied practice acceptance signals with no blocking diagnostics."
        next_step = "Return to Training and mark the practice result as verified evidence."

    try:
        max_evidence = max(1, min(int(args.get("max_evidence", 8) or 8), 20))
    except Exception as exc:
        logger.debug("Suppressed exception in practice_verification: %s", exc)
        max_evidence = 8

    pipeline_checks: list[dict[str, Any]] = []
    pipeline_verified_pass = False
    project_root = _resolve_workspace_root(context)
    if project_root is not None and not error_diagnostics and path not in {"", "unknown"}:
        resolved_target = _safe_path_under(project_root, path)
        if resolved_target is not None and resolved_target.is_file():
            runtime_obj = context.runtime
            evaluator_svc = getattr(runtime_obj, "evaluator_service", None) if runtime_obj is not None else None
            pipeline_obj = getattr(evaluator_svc, "pipeline", None)
            if pipeline_obj is not None and hasattr(pipeline_obj, "evaluate"):
                from ...features.learning.training.specs import RequirementItem, TaskSpec

                lib_carrier = (
                    runtime_obj.resolve_library_carrier_root(context.workspace_id)
                    if runtime_obj is not None and hasattr(runtime_obj, "resolve_library_carrier_root")
                    else None
                )
                cache_dir = (
                    str(Path(lib_carrier) / ".trainer" / "runtime" / "verifier-cache")
                    if lib_carrier
                    else None
                )
                try:
                    eval_report = await asyncio.to_thread(
                        pipeline_obj.evaluate,
                        EvaluationRequest(
                            spec=TaskSpec(
                                id="practice-verify",
                                title=Path(path).name,
                                objective="Verify practice implementation",
                                constraints=list(check_items),
                                requirements=[
                                    RequirementItem(category="constraint", text=item)
                                    for item in check_items
                                ],
                            ),
                            target_path=str(resolved_target),
                            code=content,
                            project_root=str(project_root),
                            cache_dir=cache_dir,
                        ),
                    )
                    from ...features.verify.check_names import _EXECUTION_VERIFIED_CHECK_NAMES

                    eval_checks = list(getattr(eval_report, "checks", []) or [])
                    for chk in eval_checks:
                        pipeline_checks.append(
                            {
                                "name": chk.name,
                                "status": chk.status.value,
                                "summary": chk.summary,
                                "sandbox_backend": chk.sandbox_backend,
                            }
                        )
                    pipeline_verified_pass = (
                        eval_report.overall_status == CheckStatus.PASSED
                        and any(
                            chk.name in _EXECUTION_VERIFIED_CHECK_NAMES
                            and chk.status == CheckStatus.PASSED
                            for chk in eval_checks
                        )
                    )
                    if eval_report.overall_status in {CheckStatus.FAILED, CheckStatus.ERROR} and passed:
                        failed_names = [
                            c["name"]
                            for c in pipeline_checks
                            if c["status"] in {CheckStatus.FAILED.value, CheckStatus.ERROR.value}
                        ]
                        status = "needs_review"
                        passed = False
                        reason = "failed_deterministic_checks"
                        summary = (
                            f"Deterministic checks failed ({', '.join(failed_names[:3])}); "
                            "resolve failing compiler/test checks before marking passed."
                        )
                        next_step = "Fix the failing compiler/test checks in the active file, then verify again."
                except Exception as exc:
                    logger.warning("Practice pipeline execution failed: %s", exc)
                    status = "needs_review"
                    passed = False
                    reason = "evaluator_error"
                    summary = f"Deterministic evaluator failed unexpectedly ({exc.__class__.__name__}); re-run verification before marking passed."
                    next_step = "Inspect the active file and rerun verification."

    payload = {
        "ok": True,
        "tool": "verify_practice_current_file",
        "status": status,
        "passed": passed,
        "reason": reason,
        "evidence_source": "ide_current_file",
        "path": path,
        "language_id": language_id,
        "diagnostics_count": len(diagnostics),
        "blocking_diagnostics": error_diagnostics[:8],
        "warning_diagnostics": warning_diagnostics[:8],
        "criteria": criterion_results,
        "matched_signal_count": max(0, len(criterion_results) - len(missing_results)),
        "total_signal_count": len(criterion_results),
        **({"deterministic_checks": pipeline_checks} if pipeline_checks else {}),
        "evidence": evidence[:max_evidence],
        "summary": summary,
        "next_step": next_step,
    }
    persistence = (
        _persist_practice_verification_result(
            context,
            payload=payload,
            args=args,
            current_file=current_file,
            missing_results=missing_results,
            verified_by_evaluator=bool(passed and pipeline_verified_pass),
        )
        if pack.persists_practice_evidence
        else {}
    )
    if persistence:
        payload.update(persistence)
    return payload
