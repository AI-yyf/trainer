"""Verifier-pack review for a practice submission.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: this lane grades a submission against a real verifier pack (native checks
plus the structured rubric reviewer) and never decides how the result is
persisted or which diagnostics the host already cleared.
"""

from __future__ import annotations

import logging
from typing import Any

from ...features.learning.training.card_request import DeliverableKind
from ...features.verify.llm_judge import StructuredLLMRubricReviewer
from ...features.verify.models import CheckStatus
from ...features.verify.verifiers import VerifierPack, verify_submission_with_pack
from .practice_persistence import _persist_practice_verification_result
from .practice_signals import _acceptance_signal_check, _criterion_result
from .registry_core import ToolContext
from .rubric_support import _host_rubric_spec, _workspace_judge_provider

logger = logging.getLogger("trainer.llm.tools")


async def _verify_practice_with_pack(
    pack: VerifierPack,
    *,
    context: ToolContext | None = None,
    content: str,
    args: dict[str, Any],
    current_file: dict[str, Any],
    diagnostics: list[str],
    error_diagnostics: list[str],
    warning_diagnostics: list[str],
    allow_warnings: bool,
    deliverable_kind: DeliverableKind = "file_based",
) -> dict[str, Any]:
    """Non-command practice lane (P1 #9): hooks + anchor-forced rubric.

    Blocking IDE diagnostics gate every family, so a text submission sitting in
    a file the language server flags is not verified either. The verdict is
    reported honestly — ``needs_review`` whenever deterministic evidence is
    missing — and evidence minting stays behind ``pack.persists_practice_evidence``
    so a pack whose source is not whitelisted can never write training evidence.
    """
    path = str(current_file.get("path") or "unknown")
    language_id = str(current_file.get("language_id") or "unknown")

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

    try:
        max_evidence = max(1, min(int(args.get("max_evidence", 8) or 8), 20))
    except Exception as exc:
        logger.debug("Suppressed exception in practice_pack_review: %s", exc)
        max_evidence = 8

    card_config = current_file.get("card_config")
    rubric = _host_rubric_spec(current_file)
    human_adopted = current_file.get("human_adopted") is True
    locale = str(current_file.get("locale") or "").strip() or None
    judge_provider = _workspace_judge_provider(context)
    precomputed_reviewer = None
    if judge_provider is not None and rubric is not None:
        config = getattr(judge_provider, "_config", None)
        judge_model = str(getattr(config, "judge_model", "") or "").strip() or None
        llm_review = await StructuredLLMRubricReviewer(
            judge_provider, model=judge_model
        ).review_async(rubric, content)

        class _PrecomputedReviewer:
            source = llm_review.source

            def review(self, spec: Any, submission: str) -> Any:
                del spec, submission
                return llm_review

        precomputed_reviewer = _PrecomputedReviewer()
    verdict = verify_submission_with_pack(
        pack,
        submission=content,
        card_config=card_config if isinstance(card_config, dict) else None,
        rubric=rubric,
        reviewer=precomputed_reviewer,
        human_adopted=human_adopted,
        locale=locale,
        extra_deterministic=(_acceptance_signal_check(criterion_results, missing_results),),
    )

    evidence = [
        f"Read active IDE file {path} ({language_id}) for subject family '{pack.subject_family}'.",
        f"Submission length: {len(content)} characters.",
        f"Deterministic checks run: {len(verdict.hook_results)}.",
    ]
    for result in verdict.hook_results:
        evidence.append(f"{result.name}: {result.status.value} — {result.summary}")
    if verdict.rubric_review is not None:
        review = verdict.rubric_review
        graded = len(review.matched) + len(review.missing)
        evidence.append(
            f"Rubric review ({review.source}): {len(review.matched)}/{graded} items matched."
            if graded
            else f"Rubric review ({review.source}): {review.summary}"
        )
    for item in criterion_results:
        if item.get("status") == "matched":
            evidence.append(f"Matched: {item.get('text')}")

    hook_errors = [
        result for result in verdict.hook_results if result.status == CheckStatus.ERROR
    ]
    if error_diagnostics:
        status = "blocked"
        passed = False
        reason = "error_diagnostics"
        summary = "Practice verification is blocked by VS Code error diagnostics."
        next_step = "Fix the error diagnostics in the active file, then run Verify current file again."
    elif warning_diagnostics and not allow_warnings:
        status = "needs_review"
        passed = False
        reason = "warning_diagnostics"
        summary = "The submission was read, but warning diagnostics need review before it can pass."
        next_step = "Review the warning diagnostics or rerun verification with warnings explicitly allowed."
    elif hook_errors:
        status = "blocked"
        passed = False
        reason = "verifier_error"
        summary = f"A deterministic check crashed: {hook_errors[0].name} — {hook_errors[0].summary}."
        next_step = "Fix the card's verification declaration, then run Verify current file again."
    elif verdict.status == CheckStatus.PASSED:
        status = "passed"
        passed = True
        reason = "pack_checks_passed"
        summary = verdict.summary
        next_step = "Return to Training and mark the practice result as verified evidence."
    elif verdict.status == CheckStatus.FAILED:
        status = "needs_review"
        passed = False
        reason = "failed_deterministic_checks"
        failed_names = [
            result.name
            for result in verdict.hook_results
            if result.status == CheckStatus.FAILED
        ]
        if failed_names:
            summary = f"{verdict.summary} Failing checks: {', '.join(failed_names[:3])}."
        else:
            summary = verdict.summary
        next_step = "Revise the submission to satisfy the failing checks, then run Verify current file again."
    else:
        status = "needs_review"
        passed = False
        reason = "deterministic_evidence_required"
        summary = verdict.summary
        next_step = (
            "Semantic review alone cannot verify a submission; satisfy at least one "
            "deterministic check or have the card adopted explicitly, then verify again."
        )

    payload: dict[str, Any] = {
        "ok": True,
        "tool": "verify_practice_current_file",
        "status": status,
        "passed": passed,
        "reason": reason,
        "subject_family": pack.subject_family,
        "deliverable_kind": deliverable_kind,
        "evidence_source": pack.evidence_source,
        "path": path,
        "language_id": language_id,
        "diagnostics_count": len(diagnostics),
        "blocking_diagnostics": error_diagnostics[:8],
        "warning_diagnostics": warning_diagnostics[:8],
        "criteria": criterion_results,
        "matched_signal_count": max(0, len(criterion_results) - len(missing_results)),
        "total_signal_count": len(criterion_results),
        "deterministic_checks": [
            {"name": result.name, "status": result.status.value, "summary": result.summary}
            for result in verdict.hook_results
        ],
        "rubric_review": (
            {
                "status": verdict.rubric_review.status.value,
                "summary": verdict.rubric_review.summary,
                "matched": list(verdict.rubric_review.matched),
                "missing": list(verdict.rubric_review.missing),
                "source": verdict.rubric_review.source,
            }
            if verdict.rubric_review is not None
            else None
        ),
        "evidence": evidence[:max_evidence],
        "summary": summary,
        "next_step": next_step,
        "practice_evidence_persisted": False,
    }
    if not pack.persists_practice_evidence:
        payload["evidence_trust_note"] = (
            f"'{pack.evidence_source}' is not yet a host-trusted verification source, "
            "so this verdict informs coaching but cannot mint training evidence."
        )
    elif context is not None:
        persistence = _persist_practice_verification_result(
            context,
            payload=payload,
            args=args,
            current_file=current_file,
            missing_results=missing_results,
            verified_by_evaluator=bool(
                passed and reason == "pack_checks_passed" and verdict.hook_results
            ),
        )
        if persistence:
            payload.update(persistence)
            payload["practice_evidence_persisted"] = bool(
                passed and persistence.get("persisted_training_evidence")
            )
    return payload
