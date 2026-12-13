"""Rubric models, reviewers and verdict combination.

Split out of ``verifiers`` so that module keeps one lane per file: the rubric
vocabulary (items, spec, review, reviewer protocol), the deterministic local
reviewer, and the rule that combines independent reviewer verdicts into one.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import (
    dataclass,
    field,
)
from typing import (
    Any,
    Protocol,
)

from .hooks import (
    Hook,
    run_hooks,
)
from .models import (
    CheckCommand,
    CheckResult,
    CheckStatus,
    EvaluationRequest,
)

DEFAULT_SUBJECT_FAMILY = "code"

# Evidence sources a pack may declare for its verdicts. ``ide_current_file`` is
# the historical, whitelisted source (``api/routes/learning.py``); the rubric
# source is declared here but stays *unused for evidence minting* until P2 #23
# widens the whitelist.
IDE_CURRENT_FILE_EVIDENCE_SOURCE = "ide_current_file"
RUBRIC_DUAL_REVIEW_EVIDENCE_SOURCE = "rubric_dual_review"


class CheckCommandPlanner(Protocol):
    """Turns an evaluation request into the deterministic commands to run."""

    def plan(self, request: EvaluationRequest) -> tuple[CheckCommand, ...]: ...


@dataclass(frozen=True)
class RubricItem:
    """One rubric entry: an assertion backed by a verbatim source anchor.

    The anchor is mandatory (fail-fast at construction) so template authors
    cannot ship anchor-free criteria; the reviewer additionally treats an
    anchor *absent from the submission* as Missing — an LLM must never grade
    against text it cannot point to.
    """

    statement: str
    anchor: str
    criteria: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if not str(self.statement).strip():
            raise ValueError("rubric item requires a non-empty statement")
        if not str(self.anchor).strip():
            raise ValueError("rubric item requires a non-empty source anchor")
        if len(self.criteria) > 3:
            raise ValueError("rubric item allows at most 3 observable criteria")


@dataclass(frozen=True)
class RubricSpec:
    """Rubric for semantic review, built from a card's acceptance criteria."""

    items: tuple[RubricItem, ...]
    anchor_text: str = ""


@dataclass(slots=True)
class RubricReview:
    """Structured rubric review outcome. ``source`` names the reviewer lane."""

    status: CheckStatus
    summary: str
    matched: list[str] = field(default_factory=list)
    missing: list[str] = field(default_factory=list)
    source: str = "local_rubric"


class RubricReviewer(Protocol):
    """Semantic review lane. LLM judges implement this with a cheap model
    distinct from the coach model (dual-model rule); the default lane is
    deterministic and local."""

    def review(self, spec: RubricSpec, submission: str) -> RubricReview: ...


def _normalize_rubric_text(value: str) -> str:
    """Normalize whitespace, Unicode forms, and smart quotes for anchor checks.

    Never alters semantic content; prevents brittle misses caused solely by
    smart-vs-straight quotes, line wrapping, or case differences while keeping
    anchor-absence strictly fail-closed.
    """
    normalized = unicodedata.normalize("NFKC", value)
    normalized = (
        normalized.replace("\u201c", '"')
        .replace("\u201d", '"')
        .replace("\u2018", "'")
        .replace("\u2019", "'")
    )
    return re.sub(r"\s+", " ", normalized).strip().casefold()


def _normalize_formula_text(value: str) -> str:
    """Normalize mathematical notation, Unicode operators, and LaTeX wrappers."""
    text = _normalize_rubric_text(value)
    for src, dst in (
        ("≤", "<="),
        ("≥", ">="),
        ("≠", "!="),
        ("×", "*"),
        ("·", "*"),
        ("√", "sqrt"),
        ("→", "->"),
        ("\\leq", "<="),
        ("\\geq", ">="),
        ("\\neq", "!="),
        ("\\times", "*"),
        ("\\cdot", "*"),
        ("\\sqrt", "sqrt"),
        ("\\to", "->"),
        ("\\rightarrow", "->"),
        ("\\left", ""),
        ("\\right", ""),
        ("$", ""),
    ):
        text = text.replace(src, dst)
    text = re.sub(r"\s*([=+\-*/^_(),<>!]+)\s*", r"\1", text)
    return re.sub(r"\s+", " ", text).strip()


class LocalRubricReviewer:
    """Anchor-grounded deterministic rubric review.

    A criterion is Matched only when its anchor (or formula-normalized
    equivalent, or all supplied observable ``criteria`` when specified) appears
    in the learner's own ``submission``. ``spec.anchor_text`` is NEVER merged
    into the match corpus — otherwise an empty or unrelated submission would
    inherit anchors from the reference text and fabricate a pass.
    """

    source = "local_rubric"

    def review(self, spec: RubricSpec, submission: str) -> RubricReview:
        if not spec.items:
            return RubricReview(
                status=CheckStatus.SKIPPED,
                summary="No rubric items were supplied.",
                source=self.source,
            )
        cleaned_submission = str(submission or "")
        if not cleaned_submission.strip():
            missing_all = [item.statement for item in spec.items]
            return RubricReview(
                status=CheckStatus.FAILED,
                summary=f"0/{len(spec.items)} rubric items matched; submission is empty.",
                matched=[],
                missing=missing_all,
                source=self.source,
            )
        normalized_submission = _normalize_rubric_text(cleaned_submission)
        formula_submission = _normalize_formula_text(cleaned_submission)
        matched: list[str] = []
        missing: list[str] = []
        for item in spec.items:
            norm_anchor = _normalize_rubric_text(item.anchor)
            formula_anchor = _normalize_formula_text(item.anchor)
            anchor_matched = (
                item.anchor in cleaned_submission
                or (bool(norm_anchor) and norm_anchor in normalized_submission)
                or (bool(formula_anchor) and formula_anchor in formula_submission)
            )
            if not anchor_matched and item.criteria:
                criteria_norms = [_normalize_rubric_text(c) for c in item.criteria if str(c).strip()]
                if criteria_norms and all(
                    crit in normalized_submission or _normalize_formula_text(crit) in formula_submission
                    for crit in criteria_norms
                ):
                    anchor_matched = True
            if anchor_matched:
                matched.append(item.statement)
            else:
                missing.append(item.statement)
        if missing:
            return RubricReview(
                status=CheckStatus.FAILED,
                summary=f"{len(matched)}/{len(spec.items)} rubric items matched; "
                + f"missing anchors for {len(missing)}.",
                matched=matched,
                missing=missing,
                source=self.source,
            )
        return RubricReview(
            status=CheckStatus.PASSED,
            summary=f"All {len(spec.items)} rubric items matched their anchors.",
            matched=matched,
            source=self.source,
        )


@dataclass(slots=True)
class VerifierVerdict:
    """Combined verdict over deterministic hooks + rubric review.

    ``PASSED`` means "verified candidate" — downstream evidence generation
    still routes through the trusted-source whitelist, unchanged.
    """

    status: CheckStatus
    summary: str
    hook_results: tuple[CheckResult, ...] = ()
    rubric_review: RubricReview | None = None


def combine_verdict(
    hook_results: tuple[CheckResult, ...],
    rubric_review: RubricReview | None,
    *,
    human_adopted: bool = False,
) -> VerifierVerdict:
    """Fail-closed combination rule (§2.2 dual-track rule).

    1. Any deterministic hook FAILED/ERROR → FAILED.
    2. Rubric review FAILED/ERROR → FAILED.
    3. A PASSING rubric review **never verifies on its own**: without at least
       one PASSED deterministic hook or an explicit human adoption, the
       verdict stays PENDING ("LLM review alone is not evidence").
    4. Otherwise (all hooks passed + rubric passed or absent) → PASSED.
    """
    failed_hooks = [
        result for result in hook_results if result.status in {CheckStatus.FAILED, CheckStatus.ERROR}
    ]
    if failed_hooks:
        return VerifierVerdict(
            status=CheckStatus.FAILED,
            summary=f"Deterministic hook failed: {failed_hooks[0].name} — {failed_hooks[0].summary}",
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    if rubric_review is not None and rubric_review.status in {CheckStatus.FAILED, CheckStatus.ERROR}:
        return VerifierVerdict(
            status=CheckStatus.FAILED,
            summary=f"Rubric review failed: {rubric_review.summary}",
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    incomplete_hooks = [
        result
        for result in hook_results
        if result.status in {CheckStatus.SKIPPED, CheckStatus.PENDING}
    ]
    if incomplete_hooks and not human_adopted:
        incomplete_names = ", ".join(result.name for result in incomplete_hooks[:4])
        return VerifierVerdict(
            status=CheckStatus.PENDING,
            summary=(
                f"Deterministic check incomplete ({incomplete_names}): all deterministic "
                "checks must pass before verification can succeed."
            ),
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    deterministic_pass = any(result.status == CheckStatus.PASSED for result in hook_results)
    if not deterministic_pass and not human_adopted:
        return VerifierVerdict(
            status=CheckStatus.PENDING,
            summary=(
                "Semantic review passed, but no deterministic check or human "
                "adoption backs it; LLM review alone is not evidence."
            ),
            hook_results=hook_results,
            rubric_review=rubric_review,
        )
    return VerifierVerdict(
        status=CheckStatus.PASSED,
        summary="Deterministic checks and rubric review both satisfied.",
        hook_results=hook_results,
        rubric_review=rubric_review,
    )


@dataclass(frozen=True)
class LiteratureSubmissionVerifier:
    """Bundle of card-driven hooks + reviewer for one literature submission."""

    hooks: tuple[Hook, ...] = ()
    reviewer: RubricReviewer = field(default_factory=LocalRubricReviewer)
    rubric: RubricSpec | None = None
    human_adopted: bool = False
    locale: str | None = None

    def verify(self, submission: str, *, locale: str | None = None) -> VerifierVerdict:
        effective_locale = locale or self.locale
        hook_results = run_hooks(self.hooks, submission, locale=effective_locale)
        rubric_review = self.reviewer.review(self.rubric, submission) if self.rubric is not None else None
        return combine_verdict(hook_results, rubric_review, human_adopted=self.human_adopted)


@dataclass(frozen=True)
class EmptyCommandPlanner:
    """Subject families verified without shell commands (literature, ...)."""

    def plan(self, request: EvaluationRequest) -> tuple[CheckCommand, ...]:
        del request
        return ()


@dataclass(frozen=True)
class VerifierPack:
    """Per-subject verification bundle.

    ``deterministic_hooks`` holds hook *constructors/configurations* the tool
    route (#9) instantiates per card; ``semantic_rubric`` is reserved for the
    literature flow where each card builds its ``RubricSpec`` from acceptance
    criteria. The code pack ships without them so the migration stays
    behavior-identical.

    ``evidence_source`` names the trust source a verdict of this pack may be
    minted under, and ``persists_practice_evidence`` is the fail-closed
    switch: a pack whose source is not yet whitelisted must NOT write
    training evidence through the tool route. Flipping that flag is P2 #23's
    job, together with the whitelist change — never a local decision.
    """

    subject_family: str
    command_planner: CheckCommandPlanner
    deterministic_hooks: tuple[Any, ...] = field(default=())
    semantic_rubric: Any | None = None
    evidence_source: str = IDE_CURRENT_FILE_EVIDENCE_SOURCE
    persists_practice_evidence: bool = True
