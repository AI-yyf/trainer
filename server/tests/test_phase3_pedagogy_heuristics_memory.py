"""Phase 3 regression tests: subject profiles, non-code rubric loop, heuristics, async card gen, memory."""

from __future__ import annotations

import threading
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.models import CardGenerationContext, TrainingCardCandidateSnapshot
from app.features.learning.memory.personal_memory_updates import _is_bilingual_near_duplicate
from app.features.learning.pedagogy.turn_smalltalk import is_exploratory_or_research_query
from app.features.learning.training.attest_match import artifact_matches_card_targets
from app.features.learning.training.card_generator_try_llm_generation import (
    CardGenerationServiceTryLlmGeneration,
)
from app.features.learning.training.card_rubric_builder import enrich_non_code_practice_card
from app.features.learning.training.subject_profile import get_subject_profile
from app.features.learning.training.subject_taxonomy import classify_learning_subject
from app.features.verify.verifiers import VERIFIER_REGISTRY
from app.llm.agent_tool_context import _build_agent_tool_context_extra
from app.llm.harness_memory_extraction import (
    _decode_json_array_resilient,
    _record_extraction_stat,
    get_memory_extraction_stats,
    reset_memory_extraction_stats,
)
from app.main import create_app


def test_math_theory_and_research_paper_profiles_load_with_8_locales() -> None:
    expected_locales = {"zh-CN", "en-US", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "pt-BR"}
    for profile_id in ("math_theory", "research_paper"):
        profile = get_subject_profile(profile_id)
        assert profile.id == profile_id
        assert profile.verifier_pack in VERIFIER_REGISTRY
        assert set(profile.dimension_labels.keys()) >= expected_locales


def test_non_code_card_enrichment_produces_anchored_rubric_and_hooks() -> None:
    math_ctx = CardGenerationContext(
        workspace_id="ws-math",
        source="conversation_gap",
        focus_area="Bayes theorem derivation",
        target_skill="Derive posterior probability",
        context_hint="math proof and equation derivation",
        response_language="en-US",
    )
    math_card = enrich_non_code_practice_card(
        TrainingCardCandidateSnapshot(
            card_type="practice",
            title="Bayes Derivation",
            focus_area="Bayes theorem",
            target_skill="Derive posterior",
            scenario="Probability proof",
            problem_statement="Derive P(A|B).",
            deliverable="Write the derivation.",
            grading_rubric=["Apply `P(A|B)` definition correctly", "Show normalization constant"],
        ),
        context=math_ctx,
    )
    math_dump = math_card.model_dump()
    assert math_dump["card_config"] is not None
    assert math_dump["card_config"]["subject_family"] == "math_theory"
    assert "formula" in math_dump["card_config"]
    assert len(math_dump["rubric_items"]) == 2
    assert all(item["anchor"] for item in math_dump["rubric_items"])

    paper_ctx = CardGenerationContext(
        workspace_id="ws-paper",
        source="conversation_gap",
        focus_area="Reading research paper",
        target_skill="Cite evidence from abstract",
        context_hint="article paper reading comprehension",
        response_language="en-US",
    )
    paper_card = enrich_non_code_practice_card(
        TrainingCardCandidateSnapshot(
            card_type="practice",
            title="Paper Reading",
            focus_area="Literature review",
            target_skill="Evidence citation",
            scenario="Analyze the paper",
            problem_statement="Summarize claims with citations.",
            deliverable="Cited summary",
            grading_rubric=["Cite primary finding from abstract"],
        ),
        context=paper_ctx,
    )
    paper_dump = paper_card.model_dump()
    assert paper_dump["card_config"] is not None
    assert paper_dump["card_config"]["subject_family"] == "research_paper"
    assert "citations" in paper_dump["card_config"]
    assert paper_dump["rubric_items"]


def test_non_code_evaluate_snippet_runs_hooks_and_enforces_honest_combine_rule(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    client = TestClient(app)
    token = getattr(app.state, "instance_token", None)
    headers = {"X-Trainer-Instance-Token": token} if token else {}

    # 1. Failing deterministic hook (word_count too short) -> passed=False
    fail_resp = client.post(
        "/evaluate/snippet",
        json={
            "workspace_id": "ws-rubric",
            "language_id": "markdown",
            "content": "too short",
            "card_config": {"subject_family": "math_theory", "word_count": {"min": 20, "max": 200}},
            "rubric_items": [{"statement": "Include equation", "anchor": "E = mc^2"}],
            "human_adopted": False,
        },
        headers=headers,
    )
    assert fail_resp.status_code == 200
    assert fail_resp.json()["passed"] is False

    # 2. Passing rubric + passing deterministic hook -> passed=True
    pass_resp = client.post(
        "/evaluate/snippet",
        json={
            "workspace_id": "ws-rubric",
            "language_id": "markdown",
            "content": (
                "By the definition of Bayes rule we derive the full posterior expression "
                "using the normalized likelihood term: $$P(A|B) = P(B|A) P(A) / P(B)$$ "
                "which establishes the exact conditional probability update clearly."
            ),
            "card_config": {
                "subject_family": "math_theory",
                "formula": {"require_delimiters": True},
                "word_count": {"min": 10, "max": 200},
            },
            "rubric_items": [{"statement": "State Bayes rule", "anchor": "P(A|B) = P(B|A)"}],
            "human_adopted": False,
        },
        headers=headers,
    )
    assert pass_resp.status_code == 200
    body = pass_resp.json()
    assert body["passed"] is True
    assert any(c["id"] == "formula-structure" and c["status"] == "passed" for c in body["static_checks"])
    assert not any(c["id"] in {"ruff", "pyright", "pytest"} for c in [*body["static_checks"], *body["dynamic_checks"]])
    assert sum(1 for c in body["semantic_checks"] if c["id"] == "semantic-review") == 1

    # 3. Passing rubric with zero deterministic hooks and human_adopted=False -> honest pending (passed=False)
    pending_resp = client.post(
        "/evaluate/snippet",
        json={
            "workspace_id": "ws-rubric",
            "language_id": "markdown",
            "content": "The key formula is P(A|B) = P(B|A).",
            "rubric_items": [{"statement": "State Bayes rule", "anchor": "P(A|B) = P(B|A)"}],
            "human_adopted": False,
        },
        headers=headers,
    )
    assert pending_resp.status_code == 200
    assert pending_resp.json()["passed"] is False


def test_heuristics_taxonomy_smalltalk_and_dotfiles() -> None:
    for non_code in (
        "sum of digit calculation",
        "capital cities quiz",
        "quantum tunneling barrier derivation",
        "薛定谔波函数推导",
        "隐函数求导练习",
        "核函数正定性证明",
    ):
        assert classify_learning_subject(non_code).family != "code", non_code

    for real_code in (
        "git rebase conflict resolution",
        "REST API endpoint design",
        "remote tunnel ssh setup",
        "写一个递归代码函数",
    ):
        assert classify_learning_subject(real_code).family == "code", real_code

    assert is_exploratory_or_research_query("二分查找怎么写") is False
    assert is_exploratory_or_research_query("帮我推导这篇论文里的定理") is False
    assert is_exploratory_or_research_query("帮我搜一下最新论文") is True
    assert is_exploratory_or_research_query("你帮我找找目前的世界模型的研究进展可以吗") is True

    assert artifact_matches_card_targets("./.env", [".env"]) is True
    assert artifact_matches_card_targets("/repo/.env", [".env"]) is True
    assert artifact_matches_card_targets("env", [".env"]) is False
    assert artifact_matches_card_targets("./.github/workflows/ci.yml", [".github/workflows/ci.yml"]) is True


async def test_try_llm_generation_async_awaits_directly_without_thread_pool() -> None:
    class _FakeProvider:
        async def chat_completion(self, messages: list[dict[str, str]], **kwargs: Any) -> str:
            return '{"title":"T","focus_area":"Math","target_skill":"Proof","scenario":"S","problem_statement":"P","deliverable":"D","grading_rubric":["Check step 1"]}'

    svc = object.__new__(CardGenerationServiceTryLlmGeneration)
    cast(Any, svc)._provider = _FakeProvider()  # noqa: SLF001
    ctx = CardGenerationContext(
        workspace_id="ws-a",
        source="conversation_gap",
        focus_area="Math proof",
        target_skill="Proof",
        context_hint="derive equation",
        response_language="en-US",
    )
    with patch("concurrent.futures.ThreadPoolExecutor", side_effect=AssertionError("must not spawn thread pool")):
        card = await svc._try_llm_generation_async(ctx, "conversation_gap", "practice")
    assert card is not None
    card_dump = card.model_dump()
    assert card_dump["generation_source"] == "model"
    assert card_dump["card_config"] is not None and card_dump["card_config"]["subject_family"] == "math_theory"


def test_memory_bilingual_dedup_non_greedy_json_stats_lock_and_agent_context() -> None:
    assert _is_bilingual_near_duplicate(
        "Prefer checking emu3_base_yyf/model.py RoPE details first",
        "先看 emu3_base_yyf/model.py 里的 RoPE 实现细节",
    )
    assert not _is_bilingual_near_duplicate("Prefer v1.0 release notes", "我喜欢看 v1.0 线性代数")
    assert not _is_bilingual_near_duplicate("Use node.js streams", "学习 node.js 之外的拓扑学")
    assert not _is_bilingual_near_duplicate(
        "Never use recursion in src/app.py",
        "总是优先在 src/app.py 里用递归",
    )

    prose = 'Note [1]: here is the result [{"kind":"preference","content":"Use traces first"}] [done]'
    parsed, ok = _decode_json_array_resilient(prose)
    assert ok is True and parsed == [{"kind": "preference", "content": "Use traces first"}]

    reset_memory_extraction_stats()
    def _bump() -> None:
        for _ in range(100):
            _record_extraction_stat("attempts")

    threads = [threading.Thread(target=_bump) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert get_memory_extraction_stats()["attempts"] == 400

    extra = _build_agent_tool_context_extra(
        coach_context={"__runtime__": SimpleNamespace()},
        attachment_delivery={},
        answer_mode="balanced",
        current_file=None,
    )
    assert extra["enable_async_memory_extraction"] is True
