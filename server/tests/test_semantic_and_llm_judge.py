from __future__ import annotations

import importlib.util
import json
from typing import Any

import pytest

from app.features.learning.training.specs import RequirementItem, TaskSpec
from app.features.verify.llm_judge import StructuredLLMRubricReviewer
from app.features.verify.models import CheckResult, CheckStatus
from app.features.verify.service import DefaultSemanticReviewer
from app.features.verify.structural_symbols import _extract_tree_sitter_symbols
from app.features.verify.verifiers import (
    LocalRubricReviewer,
    RubricItem,
    RubricSpec,
    combine_verdict,
)


def test_default_semantic_reviewer_uses_ast_symbols_and_blocks_missing_explicit_symbol() -> None:
    spec = TaskSpec(
        id="spec-ast",
        title="Binary search",
        objective="Implement binary search",
        requirements=[
            RequirementItem(
                category="symbol",
                text="Implement `binary_search` over a sorted array",
            ),
        ],
    )
    # Static check passed (ruff), but explicitly required symbol `binary_search` is absent.
    wrong_code = "def linear_scan(items, target):\n    return target in items\n"
    ruff_only = [CheckResult(name="ruff", status=CheckStatus.PASSED)]
    review_missing = DefaultSemanticReviewer().review(spec, wrong_code, ruff_only)
    assert review_missing.status is CheckStatus.FAILED
    assert "Implement `binary_search` over a sorted array" in review_missing.missing_requirements

    # When `binary_search` IS implemented (even without the English word "implement" in code),
    # it passes cleanly.
    right_code = (
        "def binary_search(nums: list[int], target: int) -> int:\n"
        "    lo, hi = 0, len(nums) - 1\n"
        "    while lo <= hi:\n"
        "        mid = (lo + hi) // 2\n"
        "        if nums[mid] == target:\n"
        "            return mid\n"
        "        if nums[mid] < target:\n"
        "            lo = mid + 1\n"
        "        else:\n"
        "            hi = mid - 1\n"
        "    return -1\n"
    )
    review_ok = DefaultSemanticReviewer().review(spec, right_code, ruff_only)
    assert review_ok.status is CheckStatus.PASSED


def test_local_rubric_reviewer_normalizes_math_and_latex_while_staying_fail_closed() -> None:
    spec = RubricSpec(
        items=(
            RubricItem(
                statement="State scaled attention denominator",
                anchor="$\\sqrt{d_k}$",
                criteria=("sqrt", "d_k"),
            ),
            RubricItem(
                statement="State variance bound",
                anchor="Var <= 1",
            ),
        ),
        anchor_text="Reference: divide by $\\sqrt{d_k}$ so Var <= 1.",
    )
    # Reference text never leaks into unrelated submissions
    assert LocalRubricReviewer().review(spec, "Completely unrelated essay.").status is CheckStatus.FAILED
    # Unicode operators and LaTeX spacing match cleanly
    ok_review = LocalRubricReviewer().review(
        spec,
        "We divide dot products by √{d_k} so that Var ≤ 1 holds.",
    )
    assert ok_review.status is CheckStatus.PASSED


@pytest.mark.asyncio
async def test_structured_llm_rubric_reviewer_grounding_fallback_and_dual_track() -> None:
    spec = RubricSpec(
        items=(
            RubricItem(statement="Explain gradient scaling", anchor="sqrt(d_k)"),
            RubricItem(statement="Identify softmax saturation", anchor="softmax saturation"),
        ),
        anchor_text="Divide by sqrt(d_k) to prevent softmax saturation.",
    )
    submission = "Scaling by 1/sqrt(d_k) stops large logits from causing softmax saturation."

    class _GroundedProvider:
        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(self, _messages: list[dict[str, str]], **_kwargs: Any) -> dict[str, str]:
            return {
                "content": json.dumps(
                    {
                        "items": [
                            {
                                "index": 0,
                                "matched": True,
                                "evidence_quote": "Scaling by 1/sqrt(d_k)",
                                "reason": "Mentions scaling",
                            },
                            {
                                "index": 1,
                                "matched": True,
                                "evidence_quote": "causing softmax saturation",
                                "reason": "Mentions saturation",
                            },
                        ],
                        "summary": "Both criteria satisfied.",
                    }
                )
            }

    grounded = await StructuredLLMRubricReviewer(_GroundedProvider()).review_async(spec, submission)
    assert grounded.status is CheckStatus.PASSED
    assert grounded.source == "llm_rubric_judge"

    # Fail-closed dual-track rule: LLM review alone stays PENDING without deterministic hook or human adoption
    verdict_without_hook = combine_verdict((), grounded, human_adopted=False)
    assert verdict_without_hook.status is CheckStatus.PENDING

    verdict_with_hook = combine_verdict(
        (CheckResult(name="word-count", status=CheckStatus.PASSED),),
        grounded,
        human_adopted=False,
    )
    assert verdict_with_hook.status is CheckStatus.PASSED

    # Hallucinated quote (not present in submission) MUST be rejected
    class _HallucinatingProvider:
        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(self, _messages: list[dict[str, str]], **_kwargs: Any) -> dict[str, str]:
            return {
                "content": json.dumps(
                    {
                        "items": [
                            {
                                "index": 0,
                                "matched": True,
                                "evidence_quote": "completely fabricated quote not in submission",
                                "reason": "Hallucinated",
                            },
                            {
                                "index": 1,
                                "matched": True,
                                "evidence_quote": "causing softmax saturation",
                                "reason": "Present",
                            },
                        ],
                        "summary": "Claimed pass.",
                    }
                )
            }

    hallucinated = await StructuredLLMRubricReviewer(_HallucinatingProvider()).review_async(
        spec, submission
    )
    assert hallucinated.status is CheckStatus.FAILED
    assert "Explain gradient scaling" in hallucinated.missing

    # Provider error degrades gracefully to LocalRubricReviewer
    class _BrokenProvider:
        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(self, _messages: list[dict[str, str]], **_kwargs: Any) -> dict[str, str]:
            raise RuntimeError("upstream timeout")

    fallback = await StructuredLLMRubricReviewer(_BrokenProvider()).review_async(spec, submission)
    assert fallback.status is CheckStatus.PASSED
    assert fallback.source == "local_rubric"


@pytest.mark.asyncio
async def test_structured_llm_rubric_reviewer_repairs_schema_invalid_reply_instead_of_degrading() -> None:
    """A schema-invalid first reply must be repaired, not silently downgraded.

    The reviewer used to hand-roll JSON extraction and, on any validation failure,
    fall straight through to the deterministic local reviewer — discarding a usable
    verdict whenever a model emitted slightly-off JSON. ``pydantic-ai`` now feeds the
    validation errors back and re-asks.
    """
    spec = RubricSpec(
        items=(RubricItem(statement="Explain gradient scaling", anchor="sqrt(d_k)"),),
        anchor_text="Divide by sqrt(d_k).",
    )
    submission = "Scaling by 1/sqrt(d_k) keeps logits small."

    class _RepairingProvider:
        def __init__(self) -> None:
            self.calls: list[list[dict[str, str]]] = []

        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(self, messages: list[dict[str, str]], **_kwargs: Any) -> dict[str, str]:
            self.calls.append(messages)
            if len(self.calls) == 1:
                # Prose-wrapped *and* schema-invalid: `index` must be an int.
                return {
                    "content": 'Sure!\n{"items": [{"index": "zero", "matched": true}], "summary": 1}\nDone.'
                }
            return {
                "content": json.dumps(
                    {
                        "items": [
                            {
                                "index": 0,
                                "matched": True,
                                "evidence_quote": "Scaling by 1/sqrt(d_k)",
                                "reason": "States the scaling",
                            }
                        ],
                        "summary": "Repaired.",
                    }
                )
            }

    provider = _RepairingProvider()
    review = await StructuredLLMRubricReviewer(provider).review_async(spec, submission)
    assert review.status is CheckStatus.PASSED
    assert review.source == "llm_rubric_judge"
    assert len(provider.calls) == 2, "schema-invalid first reply must trigger a repair retry, not a downgrade"
    # The repair turn carries the failed assistant reply plus the validation feedback.
    assert [message["role"] for message in provider.calls[1]] == ["system", "user", "assistant", "user"]


@pytest.mark.asyncio
async def test_structured_llm_rubric_reviewer_accepts_prose_wrapped_json_without_retrying() -> None:
    """Prose around the JSON object must not cost a repair round-trip.

    ``pydantic-ai``'s own output parser recovers a fenced block from surrounding
    prose but rejects a bare object wrapped in prose, so the bridge keeps the
    tolerant narrowing. Dropping it would turn every "Sure! {...} Hope that helps."
    reply into retries and then a downgrade to the deterministic reviewer.
    """
    spec = RubricSpec(
        items=(RubricItem(statement="Explain gradient scaling", anchor="sqrt(d_k)"),),
        anchor_text="Divide by sqrt(d_k).",
    )
    submission = "Scaling by 1/sqrt(d_k) keeps logits small."

    class _ProseProvider:
        def __init__(self) -> None:
            self.calls: list[list[dict[str, str]]] = []

        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(self, messages: list[dict[str, str]], **_kwargs: Any) -> dict[str, str]:
            self.calls.append(messages)
            return {
                "content": (
                    "Sure, here is my grading:\n"
                    '{"items": [{"index": 0, "matched": true, '
                    '"evidence_quote": "Scaling by 1/sqrt(d_k)", "reason": "Stated"}], '
                    '"summary": "Graded."}\n'
                    "Hope that helps."
                )
            }

    provider = _ProseProvider()
    review = await StructuredLLMRubricReviewer(provider).review_async(spec, submission)
    assert review.status is CheckStatus.PASSED
    assert review.source == "llm_rubric_judge"
    assert len(provider.calls) == 1, "prose-wrapped but schema-valid reply must not need a repair retry"


def test_tree_sitter_language_pack_extracts_structural_symbols_without_comment_or_string_leak() -> None:
    # The language pack is a declared dependency. A host that cannot import it has
    # silently degraded multi-language structural review to the regex fallback, which
    # cannot tell an identifier from a word inside a comment or a string literal.
    assert importlib.util.find_spec("tree_sitter_language_pack") is not None

    sources = {
        "typescript": (
            "// comment mentions CommentOnlySymbol\n"
            'const label = "string mentions StringOnlySymbol";\n'
            "export function computeFibonacci(n: number): number { return n; }\n"
            "class WidgetFactory { buildWidget() { return 1; } }\n"
        ),
        "go": (
            "package main\n"
            "// comment mentions CommentOnlySymbol\n"
            'import "fmt"\n'
            "func ComputeTotal(items []int) int { return len(items) }\n"
            "type OrderStore struct{}\n"
        ),
        "rust": (
            "// comment mentions CommentOnlySymbol\n"
            "pub fn build_parser(input: &str) -> usize { input.len() }\n"
            "struct TokenStream {}\n"
        ),
    }
    expected = {
        "typescript": {"computeFibonacci", "WidgetFactory", "buildWidget"},
        "go": {"ComputeTotal", "OrderStore"},
        "rust": {"build_parser", "TokenStream"},
    }

    for language, source in sources.items():
        symbols = _extract_tree_sitter_symbols(source, language_hint=language)
        missing = expected[language] - symbols
        assert not missing, f"{language}: structural symbols not extracted: {sorted(missing)}"
        assert "CommentOnlySymbol" not in symbols, f"{language}: comment text leaked into symbols"
        assert "StringOnlySymbol" not in symbols, f"{language}: string text leaked into symbols"
