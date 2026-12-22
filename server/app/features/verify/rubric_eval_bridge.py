"""Bridge connecting deterministic subject hooks and StructuredLLMRubricReviewer to evaluation."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any, Literal

from ...core.models import EvaluationCheck, EvaluationReport
from .hooks import Hook, run_hooks
from .llm_judge import StructuredLLMRubricReviewer
from .models import CheckResult, CheckStatus
from .rubric_review import RubricItem, RubricSpec, combine_verdict
from .verifiers import verifier_pack_for

_NON_CODE_LANGUAGE_IDS = frozenset({"markdown", "md", "text", "plaintext", "txt", "latex", "tex", "rst"})


def resolve_non_code_subject_family(request: Any) -> str:
    """Return non-code subject family string, or empty string for code evaluation."""
    raw_cfg = getattr(request, "card_config", None)
    cfg_family = raw_cfg.get("subject_family") if isinstance(raw_cfg, Mapping) else None
    family = str(cfg_family or getattr(request, "subject_family", None) or "").strip().lower()
    return family if family and family != "code" else ""


def is_non_code_evaluation_request(request: Any) -> bool:
    """True when a snippet request should skip code toolchains (ruff/pyright/pytest)."""
    if resolve_non_code_subject_family(request):
        return True
    lang = str(getattr(request, "language_id", "") or "").strip().lower()
    return lang in _NON_CODE_LANGUAGE_IDS and bool(parse_safe_rubric_items(getattr(request, "rubric_items", None)))


def build_non_code_initial_report(request: Any, *, subject_family: str) -> EvaluationReport:
    """Placeholder report before async non-code deterministic hooks and rubric review run."""
    label = subject_family or "non_code"
    return EvaluationReport(
        task_spec_id=getattr(request, "task_spec_id", None),
        summary=f"Non-code submission ({label}) awaiting rubric and deterministic hook checks.",
        next_step="Complete rubric checks and deterministic hooks.",
        passed=False,
    )


def parse_safe_rubric_items(raw_items: object) -> tuple[RubricItem, ...]:
    """Parse raw request rubric dicts into validated ``RubricItem`` instances."""
    if not isinstance(raw_items, (list, tuple)):
        return ()
    parsed: list[RubricItem] = []
    for item in raw_items:
        if not isinstance(item, Mapping):
            continue
        statement = str(item.get("statement") or item.get("text") or "").strip()
        anchor = str(item.get("anchor") or "").strip()
        if not statement or not anchor:
            continue
        raw_criteria = item.get("criteria")
        if isinstance(raw_criteria, str):
            criteria = tuple(c.strip() for c in (raw_criteria,) if c.strip())[:3]
        elif isinstance(raw_criteria, (list, tuple)):
            criteria = tuple(str(c).strip() for c in raw_criteria if str(c).strip())[:3]
        else:
            criteria = ()
        try:
            parsed.append(RubricItem(statement=statement, anchor=anchor, criteria=criteria))
        except ValueError:
            continue
    return tuple(parsed)


def _check_result_to_api(result: CheckResult) -> EvaluationCheck:
    status_map: dict[CheckStatus, Literal["passed", "failed", "warning", "skipped"]] = {
        CheckStatus.PASSED: "passed",
        CheckStatus.FAILED: "failed",
        CheckStatus.ERROR: "failed",
    }
    api_status = status_map.get(result.status, "skipped")
    detail = str(result.summary or result.stdout or result.stderr or "").strip()
    return EvaluationCheck(id=result.name, label=result.name, status=api_status, detail=detail)


async def apply_non_code_rubric_and_hooks(
    runtime_obj: Any,
    *,
    workspace_id: str,
    request: Any,
    report: EvaluationReport,
) -> EvaluationReport:
    """Run deterministic subject hooks + anchor-grounded LLM rubric review via combine_verdict."""
    parsed_items = parse_safe_rubric_items(getattr(request, "rubric_items", None))
    raw_cfg = getattr(request, "card_config", None)
    card_config = dict(raw_cfg) if isinstance(raw_cfg, Mapping) else None
    subject_family = resolve_non_code_subject_family(request)
    is_non_code = bool(subject_family) or is_non_code_evaluation_request(request)
    if not parsed_items and not (is_non_code and card_config):
        return report

    submission = str(getattr(request, "content", "") or "")
    hook_results: tuple[CheckResult, ...] = ()
    if subject_family and card_config:
        pack = verifier_pack_for(subject_family)
        hooks: list[Hook] = []
        for builder in pack.deterministic_hooks:
            try:
                hooks.extend(builder(card_config))
            except Exception:
                continue
        locale_val = card_config.get("locale")
        hook_results = tuple(
            run_hooks(tuple(hooks), submission, locale=str(locale_val) if locale_val else None)
        )

    rubric_review = None
    if parsed_items:
        judge_svc = runtime_obj.workspace_provider_service(workspace_id)
        judge_cfg = getattr(judge_svc, "_config", None) if judge_svc is not None else None
        judge_model = str(getattr(judge_cfg, "judge_model", "") or "").strip() or None
        rubric_review = await StructuredLLMRubricReviewer(judge_svc, model=judge_model).review_async(
            RubricSpec(
                items=parsed_items,
                anchor_text=str(getattr(request, "anchor_text", "") or ""),
            ),
            submission,
        )

    is_training = str(getattr(request, "evaluation_source", "") or "").strip().lower() == "training"
    if (
        is_non_code
        and is_training
        and not hook_results
        and rubric_review is not None
        and rubric_review.status == CheckStatus.PASSED
    ):
        non_empty = bool(submission.strip())
        hook_results = (
            CheckResult(
                name="submission_non_empty",
                status=CheckStatus.PASSED if non_empty else CheckStatus.FAILED,
                summary=(
                    "Submission is non-empty and anchor-grounded rubric review passed."
                    if non_empty
                    else "Submission is empty."
                ),
            ),
        )

    verdict = combine_verdict(
        hook_results,
        rubric_review,
        human_adopted=bool(getattr(request, "human_adopted", False)),
    )
    static_checks = [
        *list(report.static_checks),
        *[_check_result_to_api(r) for r in hook_results],
    ]
    semantic_checks = list(report.semantic_checks)
    reflection = str(report.reflection or "").strip()

    if rubric_review is not None:
        note = f"Rubric ({rubric_review.source}): {rubric_review.summary}"
        reflection = f"{reflection}\n{note}".strip() if reflection else note
        semantic_checks = [c for c in semantic_checks if c.id != "semantic-review"]
        if rubric_review.status == CheckStatus.FAILED:
            detail = "\n".join(
                str(x).strip()
                for x in (list(rubric_review.missing or []) or [rubric_review.summary])
                if str(x).strip()
            )
            semantic_checks.append(
                EvaluationCheck(id="semantic-review", label="semantic-review", status="failed", detail=detail)
            )
        elif rubric_review.status == CheckStatus.PASSED:
            semantic_checks.append(
                EvaluationCheck(id="semantic-review", label="semantic-review", status="passed", detail=rubric_review.summary)
            )

    updates: dict[str, Any] = {
        "static_checks": static_checks,
        "semantic_checks": semantic_checks,
        "reflection": reflection or None,
    }
    if verdict.status != CheckStatus.PASSED:
        updates["passed"] = False
        updates["summary"] = verdict.summary
        updates["next_step"] = "Address the failed or pending rubric and deterministic checks, then resubmit."
    elif is_non_code and not any(c.status == "failed" for c in static_checks):
        updates["passed"] = True
        updates["summary"] = verdict.summary
        updates["next_step"] = "All deterministic and rubric checks passed."
    return report.model_copy(update=updates)


def resolve_practice_verification(
    report: EvaluationReport,
    evidence_source: str,
    *,
    has_executed_pass: bool,
) -> tuple[bool, str]:
    """Return ``(verified_by_evaluator, persisted_evidence_source)`` for practice persistence."""
    checks = (*report.static_checks, *report.semantic_checks)
    has_non_code_pass = (
        evidence_source == "non_code_rubric"
        and bool(report.passed)
        and not any(str(getattr(c, "status", "") or "").strip().lower() == "failed" for c in checks)
        and any(str(getattr(c, "status", "") or "").strip().lower() == "passed" for c in checks)
    )
    verified = bool(report.passed) and (has_executed_pass or has_non_code_pass)
    persisted_source = (
        "rubric_dual_review" if evidence_source == "non_code_rubric" else evidence_source
    )
    return verified, persisted_source


def snippet_training_context(request: Any) -> tuple[bool, bool]:
    """Return ``(is_training, is_non_code)`` for ``/evaluate/snippet`` routing."""
    is_training = str(getattr(request, "evaluation_source", "") or "").strip().lower() == "training"
    return is_training, is_non_code_evaluation_request(request)
