"""(s) Web research, background references, research hints, and literature verification.

Guarantees covered:
  * background references deduplicate and maintain evidence summaries in SQLite;
  * research hints distill safely and reach stage material composition prompts;
  * literature verification layers are deterministic locally and honest about what was not verified.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from app.db.research_repository import ResearchRepository
from app.evaluator.hooks import (
    BannedPhrasesHook,
    ParagraphStructureHook,
    QuoteBalanceHook,
    WordCountHook,
    hooks_from_card_config,
    unit_count,
)
from app.evaluator.models import CheckStatus
from app.evaluator.verifiers import LocalRubricReviewer, RubricItem, RubricSpec, combine_verdict
from app.pedagogy.research_hints import collect_research_hints
from app.pedagogy.stage_material_composer import StageMaterialComposer
from app.research.service import ResearchOrchestratorService


@pytest.fixture
def research_service(tmp_path: Path) -> ResearchOrchestratorService:
    """Create a research service backed by a temporary SQLite database."""
    return ResearchOrchestratorService(repository=ResearchRepository(tmp_path / "research.db"))


class TestBackgroundReferences:
    def test_background_reference_dedupes_minor_variations(self, research_service: ResearchOrchestratorService) -> None:
        """Test that near-identical grounding is stored once."""
        workspace_id = "workspace-background-dedupe"
        research_service.record_background_reference(
            workspace_id=workspace_id,
            focus_area="boundary discipline",
            source="https://example.com/boundary-note",
            content="Keep one verified boundary before widening scope.",
            trust_score=0.9,
            tags=["background", "grounding"],
        )
        research_service.record_background_reference(
            workspace_id=workspace_id,
            focus_area="boundary discipline",
            source="https://example.com/boundary-note",
            content="Keep the verified boundary before widening the scope!",
            trust_score=0.88,
            tags=["background", "grounding"],
        )

        references = research_service.recent_background_references(
            workspace_id=workspace_id,
            focus_area="boundary discipline",
            min_confidence=0.3,
            limit=10,
        )

        assert len(references) == 1
        assert references[0]["duplicate_key"]

    def test_recent_background_references_exposes_evidence_summary(self, research_service: ResearchOrchestratorService) -> None:
        """Test that the first-screen projection can avoid repeating the raw lead."""
        workspace_id = "workspace-background-evidence"
        research_service.record_background_reference(
            workspace_id=workspace_id,
            focus_area="evidence projection",
            source="https://example.com/evidence-note",
            content="Evidence note: one narrow boundary is enough.\nThis line explains the concrete proof path.",
            trust_score=0.91,
            tags=["background", "grounding"],
        )

        references = research_service.recent_background_references(
            workspace_id=workspace_id,
            focus_area="evidence projection",
            min_confidence=0.3,
            limit=10,
        )

        assert len(references) == 1
        assert references[0]["snippet"].startswith("Evidence note:")
        assert references[0]["evidence_summary"]
        assert references[0]["evidence_summary"] != references[0]["snippet"]
        assert "proof path" in references[0]["evidence_summary"].lower()

    def test_record_background_reference_upgrades_existing_entry_summary(self, research_service: ResearchOrchestratorService) -> None:
        """Test that re-recording an existing grounding entry backfills the summary projection."""
        workspace_id = "workspace-background-upgrade"
        first = research_service.record_background_reference(
            workspace_id=workspace_id,
            focus_area="upgrade path",
            source="https://example.com/upgrade-note",
            content="Upgrade note: one narrow boundary is enough.\nThe concrete proof path is here.",
            trust_score=0.9,
            tags=["background", "grounding"],
        )
        assert first.evidence_summary
        first.evidence_summary = ""

        second = research_service.record_background_reference(
            workspace_id=workspace_id,
            focus_area="upgrade path",
            source="https://example.com/upgrade-note",
            content="Upgrade note: one narrow boundary is enough.\nThe concrete proof path is here.",
            trust_score=0.88,
            tags=["background", "grounding"],
        )

        assert second.id == first.id
        assert second.evidence_summary


class _FakeResearchService:
    def __init__(self, references: list[dict[str, Any]]) -> None:
        self._references = references

    def recent_background_references(self, **kwargs: Any) -> list[dict[str, Any]]:
        return list(self._references)


_REFERENCES = [
    {
        "title": "Attention Is All You Need",
        "source": "https://arxiv.org/abs/1706.03762",
        "snippet": "Self-attention maps a query and key-value pairs...",
        "summary": "Introduces the transformer architecture.",
        "trust_score": 0.9,
        "why_it_matters": "Motivates why mask semantics matter in coaching examples.",
        "source_type": "paper",
    },
    {
        "title": "HF causal masking docs",
        "source": "https://huggingface.co/docs",
        "snippet": "Causal masks prevent attending to future tokens...",
        "summary": "Official docs on causal masking.",
        "trust_score": 0.8,
        "why_it_matters": "Current-practice anchor for the stage material.",
        "source_type": "doc",
    },
]


class TestCollectResearchHints:
    def test_empty_references_yield_no_hints(self) -> None:
        assert (
            collect_research_hints(
                research_service=_FakeResearchService([]),
                workspace_id="ws",
                topic="Attention masks",
            )
            == []
        )

    def test_missing_reader_yields_no_hints(self) -> None:
        assert (
            collect_research_hints(
                research_service=object(),
                workspace_id="ws",
                topic="Attention masks",
            )
            == []
        )

    def test_references_distill_into_bounded_hints(self) -> None:
        hints = collect_research_hints(
            research_service=_FakeResearchService(_REFERENCES),
            workspace_id="ws",
            topic="Attention masks",
        )
        assert hints, "expected distilled hints"
        assert len(hints) <= 8
        assert all(len(hint) <= 220 for hint in hints)
        joined = " ".join(hints)
        assert "Attention Is All You Need" in joined

    def test_hints_are_deduplicated(self) -> None:
        duplicated = _FakeResearchService([*_REFERENCES, *_REFERENCES])
        hints = collect_research_hints(
            research_service=duplicated,
            workspace_id="ws",
            topic="Attention masks",
        )
        assert len(hints) == len({hint.lower() for hint in hints})


class _RecordingComposerProvider:
    def __init__(self) -> None:
        self.seen: list[list[dict[str, str]]] = []

    async def chat_completion(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
        self.seen.append(messages)
        return (
            '{"materials":[{"kind":"study_guide","title":"Guide",'
            '"concept_card":"Grounded content."}]}'
        )


class TestComposerResearchHints:
    async def _compose(self, research_hints: list[str] | None) -> tuple[list[Any], list[list[dict[str, str]]]]:
        provider = _RecordingComposerProvider()
        composer = StageMaterialComposer(provider_service=provider)
        assets = await composer.compose_stage_materials(
            workspace_id="ws",
            plan_title="Plan",
            stage_id="stage-1",
            stage_title="Attention masks",
            stage_goal="Understand masking",
            stage_outcomes=["Outcome"],
            stage_exercises=["Exercise"],
            research_hints=research_hints,
            response_language="en-US",
        )
        return assets, provider.seen

    def test_hints_reach_llm_prompt(self) -> None:
        import asyncio

        assets, seen = asyncio.run(self._compose(["Lane: read the official docs first."]))
        assert assets, "LLM materials should be used when provider succeeds"
        user_prompt = seen[0][1]["content"]
        assert "Background preparation collected for this stage" in user_prompt
        assert "Lane: read the official docs first." in user_prompt

    def test_absent_hints_keep_prompt_unchanged(self) -> None:
        import asyncio

        _assets, seen = asyncio.run(self._compose(None))
        user_prompt = seen[0][1]["content"]
        assert "Background preparation collected for this stage" not in user_prompt


# ---------------------------------------------------------------------------
# Restored from test_literature_verifier.py (commit df0a3e2a^)
# ---------------------------------------------------------------------------


def test_unit_counts_cjk_chars_and_latin_words() -> None:
    assert unit_count("白描手法") == 4
    assert unit_count("plain words here") == 3
    # 2 CJK characters + 3 whitespace-separated latin words.
    assert unit_count("白描 with two words") == 5


def test_word_count_hook_window() -> None:
    hook = WordCountHook(min_units=10, max_units=20)
    inside = hook.run("一" * 15)
    below = hook.run("一" * 3)
    assert inside.status is CheckStatus.PASSED
    assert below.status is CheckStatus.FAILED
    with pytest.raises(ValueError):
        WordCountHook(min_units=20, max_units=10)


def test_banned_phrases_hook_hits_any_language() -> None:
    hook = BannedPhrasesHook(phrases=("非常", "amazing"))
    hit = hook.run("这片景色非常美丽")
    clean = hook.run("这片景色很美")
    latin = hook.run("This is amazing work")
    assert hit.status is CheckStatus.FAILED
    assert clean.status is CheckStatus.PASSED
    assert latin.status is CheckStatus.FAILED
    with pytest.raises(ValueError):
        BannedPhrasesHook(phrases=("  ", ""))


def test_paragraph_structure_hook_counts_blank_line_blocks() -> None:
    hook = ParagraphStructureHook(min_paragraphs=2)
    ok = hook.run("第一段。\n\n第二段。")
    single = hook.run("只有一段。")
    assert ok.status is CheckStatus.PASSED
    assert single.status is CheckStatus.FAILED


def test_quote_balance_hook_detects_stray_quotes() -> None:
    hook = QuoteBalanceHook()
    balanced = hook.run("他说：“来了。”然后就走了。")
    stray = hook.run("他说：“来了。然后就走了。")
    assert balanced.status is CheckStatus.PASSED
    assert stray.status is CheckStatus.FAILED


def test_hooks_from_card_config_builds_declared_set() -> None:
    hooks = hooks_from_card_config(
        {
            "word_count": {"min": 50, "max": 150},
            "banned_phrases": ["众所周知"],
            "min_paragraphs": 2,
            "quote_balance": True,
        }
    )
    names = [getattr(hook, "name", "") for hook in hooks]
    assert names == ["word-count", "banned-phrases", "paragraph-structure", "quote-balance"]
    assert hooks_from_card_config({}) == ()
    with pytest.raises(ValueError):
        hooks_from_card_config({"word_count": {"min": 200, "max": 100}})


def test_rubric_item_requires_anchor_and_caps_criteria() -> None:
    with pytest.raises(ValueError, match="anchor"):
        RubricItem(statement="用白描手法", anchor="  ")
    with pytest.raises(ValueError, match="statement"):
        RubricItem(statement="", anchor="原文")
    with pytest.raises(ValueError, match="at most 3"):
        RubricItem(statement="s", anchor="a", criteria=("1", "2", "3", "4"))
    item = RubricItem(statement="s", anchor="a", criteria=("1", "2", "3"))
    assert item.criteria == ("1", "2", "3")


def test_local_rubric_reviewer_matches_only_anchored_items() -> None:
    spec = RubricSpec(
        items=(
            RubricItem(statement="提到小伙计视角", anchor="小伙计"),
            RubricItem(statement="引用原文句子", anchor="孔乙己是站着喝酒而穿长衫的唯一的人"),
        )
    )
    review = LocalRubricReviewer().review(
        spec,
        "从“孔乙己是站着喝酒而穿长衫的唯一的人”可见叙述者是旁观的小伙计。",
    )
    assert review.status is CheckStatus.PASSED
    assert len(review.matched) == 2

    partial = LocalRubricReviewer().review(spec, "小伙计是旁观者，但我记不清原文了。")
    assert partial.status is CheckStatus.FAILED
    assert partial.matched == ["提到小伙计视角"]
    assert "引用原文句子" in partial.missing


def test_local_rubric_reviewer_skips_empty_spec() -> None:
    review = LocalRubricReviewer().review(RubricSpec(items=()), "任意提交")
    assert review.status is CheckStatus.SKIPPED


def test_combine_verdict_never_lets_llm_review_verify_alone() -> None:
    from app.evaluator.models import CheckResult

    passing_rubric = LocalRubricReviewer().review(
        RubricSpec(items=(RubricItem(statement="s", anchor="a"),)),
        "包含 a 的提交",
    )
    assert passing_rubric.status is CheckStatus.PASSED
    # No deterministic hooks ran at all → PENDING, never PASSED.
    verdict = combine_verdict((), passing_rubric)
    assert verdict.status is CheckStatus.PENDING
    assert "not evidence" in verdict.summary
    # Human adoption breaks the tie explicitly.
    adopted = combine_verdict((), passing_rubric, human_adopted=True)
    assert adopted.status is CheckStatus.PASSED
    # A failed hook still blocks even with adoption.
    blocked = combine_verdict(
        (CheckResult(name="x", status=CheckStatus.FAILED, summary="no"),),
        passing_rubric,
        human_adopted=True,
    )
    assert blocked.status is CheckStatus.FAILED


def test_literature_submission_verifier_end_to_end() -> None:
    from app.evaluator.verifiers import LiteratureSubmissionVerifier

    hooks = hooks_from_card_config({"word_count": {"min": 4, "max": 50}, "banned_phrases": ["非常"]})
    rubric = RubricSpec(
        items=(
            RubricItem(statement="出现锚点意象", anchor="月亮"),
            RubricItem(statement="引用原句", anchor="月光如水"),
        )
    )
    verifier = LiteratureSubmissionVerifier(hooks=hooks, rubric=rubric)

    good = verifier.verify("他说月光如水，月亮挂在楼角。")
    assert good.status is CheckStatus.PASSED

    banned = verifier.verify("月光如水，月亮很亮，非常安静地照着大地和原野。")
    assert banned.status is CheckStatus.FAILED  # banned phrase wins

    unanchored = verifier.verify("完全无关的一段文字，不算短，也没有任何锚点可用。")
    assert unanchored.status is CheckStatus.FAILED  # rubric missing → FAILED

    llm_only = LiteratureSubmissionVerifier(hooks=(), rubric=rubric)
    pending = llm_only.verify("月光如水，月亮挂在楼角。")
    assert pending.status is CheckStatus.PENDING  # rubric alone is not evidence
