"""Requirement grading: join the requirement signals to the submission's symbols.

Provides:
1. ``analyze_semantic_requirements`` — replaces single-token substring checks
   with structural symbol matching, separating explicitly required code symbols
   (fail-closed when no dynamic test passed) from soft prose concepts. It reads
   signals from ``requirement_signals`` and symbols from ``structural_symbols``;
   neither of those modules grades anything.
2. ``StructuredLLMRubricReviewer`` — optional dual-model LLM judge implementing
   ``RubricReviewer`` + ``review_async`` with schema-validated JSON output and
   anti-hallucination quote verification (any ``matched=True`` item whose
   ``evidence_quote`` cannot be found in ``submission`` is rejected). Schema
   violations are repaired by re-asking the model with the validation errors
   (``rubric_agent.run_structured_judge``) instead of discarding the verdict.
   Always degrades gracefully to ``LocalRubricReviewer`` when no usable provider
   is available, and sets ``source="llm_rubric_judge"`` so ``combine_verdict``
   continues enforcing "LLM review alone is not evidence".
"""

from __future__ import annotations

import json
import logging
from collections.abc import Sequence
from typing import Any

from pydantic import BaseModel, Field

from .models import CheckResult, CheckStatus, SemanticReview
from .requirement_signals import _explicit_symbol_candidates, _prose_concept_tokens
from .rubric_agent import run_structured_judge
from .structural_symbols import _extract_structural_symbols
from .verifiers import (
    LocalRubricReviewer,
    RubricReview,
    RubricSpec,
    _normalize_formula_text,
    _normalize_rubric_text,
)

logger = logging.getLogger(__name__)


class RubricJudgeItem(BaseModel):
    index: int = Field(ge=0)
    matched: bool
    evidence_quote: str = ""
    reason: str = ""


class RubricJudgePayload(BaseModel):
    items: list[RubricJudgeItem] = Field(default_factory=list)
    summary: str = ""


def analyze_semantic_requirements(
    requirements: Sequence[Any],
    code: str,
    checks: Sequence[CheckResult],
    *,
    dynamic_check_names: frozenset[str],
    static_check_names: frozenset[str],
) -> SemanticReview:
    """Evaluate task requirements structurally instead of taking the first >=4 char word."""
    items = list(requirements)
    if not items:
        return SemanticReview(
            status=CheckStatus.SKIPPED,
            summary="No task requirements were supplied; only the executable checks were evaluated.",
        )

    exact_syms, lowered_syms = _extract_structural_symbols(code)
    code_lower = code.casefold()
    hard_missing: list[str] = []
    soft_missing: list[str] = []

    for requirement in items:
        req_text = str(getattr(requirement, "text", requirement) or "").strip()
        if not req_text:
            continue
        explicit_syms = _explicit_symbol_candidates(req_text)
        if explicit_syms:
            missing_sym = any(
                sym not in exact_syms and sym.casefold() not in lowered_syms
                for sym in explicit_syms
            )
            if missing_sym:
                hard_missing.append(req_text)
            continue
        concept_tokens = _prose_concept_tokens(req_text)
        if concept_tokens and not any(tok in lowered_syms or tok in code_lower for tok in concept_tokens):
            soft_missing.append(req_text)

    failed_tools = [
        check.name
        for check in checks
        if check.status in {CheckStatus.FAILED, CheckStatus.ERROR}
    ]
    passed_dynamic = any(
        check.name in dynamic_check_names and check.status == CheckStatus.PASSED
        for check in checks
    )
    passed_static = any(
        check.name in static_check_names and check.status == CheckStatus.PASSED
        for check in checks
    )

    recommendations: list[str] = []
    if failed_tools:
        recommendations.append(f"Resolve failing checks first: {', '.join(failed_tools)}.")
    missing_all = [*hard_missing, *soft_missing]
    if missing_all:
        recommendations.append(
            "Implement the requirement gaps before asking for the full answer."
        )

    if not code.strip():
        return SemanticReview(
            status=CheckStatus.FAILED,
            summary="Implementation still misses requirement signals.",
            missing_requirements=missing_all,
            recommendations=recommendations,
        )

    if failed_tools:
        return SemanticReview(
            status=CheckStatus.FAILED,
            summary="Implementation still misses requirement signals.",
            missing_requirements=missing_all,
            recommendations=recommendations,
        )

    # Explicit symbol gaps MUST fail unless real dynamic execution tests passed.
    if hard_missing and not passed_dynamic:
        return SemanticReview(
            status=CheckStatus.FAILED,
            summary="Implementation is missing explicitly required code symbols.",
            missing_requirements=hard_missing,
            recommendations=recommendations,
        )

    # Soft prose gaps do not false-fail when deterministic compiler/test checks passed.
    if (passed_dynamic or passed_static) and not hard_missing:
        return SemanticReview(
            status=CheckStatus.PASSED,
            summary=(
                "Executable checks passed; review any remaining coaching hints."
                if soft_missing
                else "Implementation satisfies the available signals."
            ),
            missing_requirements=[],
            recommendations=recommendations,
        )

    status = CheckStatus.PASSED if not missing_all else CheckStatus.FAILED
    return SemanticReview(
        status=status,
        summary=(
            "Implementation satisfies the available signals."
            if status is CheckStatus.PASSED
            else "Implementation still misses requirement signals."
        ),
        missing_requirements=[] if status is CheckStatus.PASSED else missing_all,
        recommendations=recommendations,
    )


def _quote_is_grounded(quote: str, submission: str) -> bool:
    cleaned = str(quote or "").strip()
    if len(cleaned) < 4:
        return False
    if cleaned.lower() in {"this", "that", "with", "from", "have", "will", "true", "false", "none"}:
        return False
    if cleaned in submission:
        return True
    norm_quote = _normalize_rubric_text(cleaned)
    norm_sub = _normalize_rubric_text(submission)
    if norm_quote and norm_quote in norm_sub:
        return True
    formula_quote = _normalize_formula_text(cleaned)
    formula_sub = _normalize_formula_text(submission)
    return bool(formula_quote and formula_quote in formula_sub)


class StructuredLLMRubricReviewer:
    """Dual-model structured LLM rubric judge with hallucination-proof quote checks."""

    source = "llm_rubric_judge"

    def __init__(
        self,
        provider_service: Any | None = None,
        *,
        fallback: LocalRubricReviewer | None = None,
        model: str | None = None,
    ) -> None:
        self._provider_service = provider_service
        self._fallback = fallback or LocalRubricReviewer()
        self._model = model

    def review(self, spec: RubricSpec, submission: str) -> RubricReview:
        """Synchronous protocol entry point (delegates to deterministic fallback)."""
        return self._fallback.review(spec, submission)

    async def review_async(self, spec: RubricSpec, submission: str) -> RubricReview:
        """Grade ``submission`` via a dual-model LLM judge and verify every quote."""
        if not spec.items:
            return RubricReview(
                status=CheckStatus.SKIPPED,
                summary="No rubric items were supplied.",
                source=self.source,
            )
        cleaned_submission = str(submission or "")
        if not cleaned_submission.strip():
            return RubricReview(
                status=CheckStatus.FAILED,
                summary=f"0/{len(spec.items)} rubric items matched; submission is empty.",
                matched=[],
                missing=[item.statement for item in spec.items],
                source=self.source,
            )
        provider = self._provider_service
        has_cred = getattr(provider, "has_usable_credential", None)
        if provider is None or (callable(has_cred) and not has_cred()):
            return self._fallback.review(spec, cleaned_submission)

        rubric_lines = [
            {
                "index": idx,
                "statement": item.statement,
                "anchor_hint": item.anchor,
                "criteria": list(item.criteria),
            }
            for idx, item in enumerate(spec.items)
        ]
        system_prompt = (
            "You are a strict rubric judge. Grade ONLY the learner's submission text. "
            "Do NOT credit reference text. For each rubric item, decide matched=true ONLY "
            "if the learner's submission genuinely demonstrates that requirement AND supply "
            "an exact verbatim `evidence_quote` copied from the learner's submission. "
            "Return valid JSON only: "
            '{"items":[{"index":0,"matched":true,"evidence_quote":"...","reason":"..."}],"summary":"..."}'
        )
        user_prompt = json.dumps(
            {
                "rubric": rubric_lines,
                "submission": cleaned_submission[:12000],
            },
            ensure_ascii=False,
        )
        try:
            chat_fn = getattr(provider, "chat_completion", None)
            if not callable(chat_fn):
                return self._fallback.review(spec, cleaned_submission)
            kwargs: dict[str, Any] = {"temperature": 0.0, "max_tokens": 900}
            if self._model:
                kwargs["model"] = self._model
            validated = await run_structured_judge(
                chat_fn,
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                output_type=RubricJudgePayload,
                request_kwargs=kwargs,
            )
        except Exception as exc:
            logger.debug("LLM rubric judge failed; falling back to local reviewer: %s", exc)
            return self._fallback.review(spec, cleaned_submission)

        by_index: dict[int, RubricJudgeItem] = {entry.index: entry for entry in validated.items}

        matched: list[str] = []
        missing: list[str] = []
        for idx, item in enumerate(spec.items):
            verdict_item = by_index.get(idx)
            if (
                verdict_item is not None
                and verdict_item.matched is True
                and _quote_is_grounded(verdict_item.evidence_quote, cleaned_submission)
            ):
                matched.append(item.statement)
            else:
                missing.append(item.statement)

        if missing:
            return RubricReview(
                status=CheckStatus.FAILED,
                summary=f"{len(matched)}/{len(spec.items)} rubric items verified by grounded judge.",
                matched=matched,
                missing=missing,
                source=self.source,
            )
        return RubricReview(
            status=CheckStatus.PASSED,
            summary=f"All {len(spec.items)} rubric items verified with grounded submission quotes.",
            matched=matched,
            source=self.source,
        )
