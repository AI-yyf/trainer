"""Regression tests for question generation, training UX, grading, FSRS, and sandbox cache polish."""

from __future__ import annotations

import json
import sys
import tempfile
from datetime import UTC, datetime
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from app.core.subject_taxonomy import classify_learning_subject
from app.features.browser_bridge.v1_bearer_tables import (
    ATTEMPT_ACTION_FIELDS as _TRAINING_ATTEMPT_OPS,
)
from app.features.browser_bridge.v1_bearer_tables import (
    CARD_ACTION_FIELDS as _TRAINING_CARD_OPS,
)
from app.features.learning.pedagogy.controls_card import _resize_hint_ladder
from app.features.learning.training.card_generator import CardGenerationService
from app.features.learning.training.card_generator_parse_llm_json import (
    _has_flash_answer_key,
    _model_card_from_fields,
    parse_llm_cards,
)
from app.features.learning.training.card_templates_match_guided_scenario import (
    _match_guided_scenario_pack,
)
from app.features.learning.training.card_templates_normalize_function_guidance import (
    _normalize_function_guidance_terms,
)
from app.features.learning.training.coach_card_coercion import validate_flash_answer_key
from app.features.learning.training.drills_and_labs_flash_layer_prompts import (
    _cjk_answer_similarity,
    _text_answer_conflicts,
)
from app.features.learning.training.fsrs_scheduler import (
    FSRSTrainerCardScheduler,
    TrainingCardState,
)
from app.features.verify.runner_process import _wrap_readonly_project_sandbox_with_backend


def test_taxonomy_does_not_hijack_math_or_stats_as_code() -> None:
    assert classify_learning_subject("随机变量与概率分布").family == "theory"
    assert classify_learning_subject("二次函数顶点式求法").family == "theory"
    assert classify_learning_subject("损失函数与梯度下降").family == "theory"
    assert classify_learning_subject("definition of p-value in statistics").family == "theory"
    assert classify_learning_subject("Python pytest debugging launch.json").family == "code"


def test_guided_pack_does_not_hijack_math_or_window_functions() -> None:
    for topic in ("loss function", "linear function", "aggregate function", "window function"):
        ctx = CardGenerationContext(
            workspace_id="ws-cda",
            source="conversation_gap",
            card_type="flash",
            focus_area=topic,
            target_skill=topic,
        )
        assert _match_guided_scenario_pack(ctx, source="conversation_gap") is None


def test_normalize_function_guidance_preserves_chinese_prose() -> None:
    text = "自定义函数与引用文献不能混为一谈。"
    normalized = _normalize_function_guidance_terms(text)
    assert "自定义" in normalized
    assert "引用文献" in normalized
    assert "definition" not in normalized
    assert "references" not in normalized


def test_non_code_practice_and_flash_omit_pytest_criteria() -> None:
    ctx = CardGenerationContext(
        workspace_id="ws-cda",
        source="conversation_gap",
        card_type="practice",
        focus_area="回归分析",
        target_skill="解释 p 值与显著性水平",
        response_language="zh-CN",
    )
    card = CardGenerationService().generate_card("conversation_gap", ctx, allow_llm=False)
    joined = " ".join(card.acceptance_criteria)
    assert "pytest" not in joined and "SyntaxError" not in joined
    flash_ctx = ctx.model_copy(update={"card_type": "flash"})
    flash_card = CardGenerationService().generate_card("conversation_gap", flash_ctx, allow_llm=False)
    assert not any("pytest" in c or "SyntaxError" in c for c in flash_card.acceptance_criteria)


def test_parse_llm_cards_multi_question_and_unclosed_think() -> None:
    raw = (
        "<think>drafting two questions {not json}\n"
        '{"cards": ['
        '{"title": "Q1", "question": "What is p?", "answer_mode": "true_false", "expected_answer": true},'
        '{"title": "Q2", "question": "Fill __", "fill_blank_answers": {"1": "alpha", "2": "beta"}}'
        "]}"
    )
    cards = parse_llm_cards(raw)
    assert len(cards) == 0  # unclosed think strips to EOF

    raw_closed = (
        "<think>reasoning {ignored}</think>\n"
        "```json\n"
        + json.dumps([
            {"title": "Q1", "question": "1+1=2?", "answer_mode": "true_false", "expected_answer": True},
            {"title": "Q2", "question": "Fill ___ and ___", "fill_blank_answers": {"1": "alpha", "2": "beta"}},
        ])
        + "\n```"
    )
    parsed = parse_llm_cards(raw_closed)
    assert len(parsed) == 2
    assert _has_flash_answer_key(parsed[0]) is True
    ctx = CardGenerationContext(workspace_id="ws-q", source="conversation_gap", card_type="flash")
    snap = _model_card_from_fields(parsed[1], ctx, "conversation_gap", "flash")
    assert snap.fill_blank_answers == {"0": "alpha", "1": "beta"}


def test_invalid_structured_answer_keys_rejected() -> None:
    bad = {"title": "Bad", "question": "Pick", "options": ["A", "B"], "correct_option_index": 99}
    assert _has_flash_answer_key(bad) is False
    err = validate_flash_answer_key(
        answer_mode="single_choice",
        options=["A", "B"],
        correct_option_index=None,
        correct_option_indices=[],
        fill_blank_answers={},
        correct_sort_order=[],
    )
    assert err is not None
    sort_err = validate_flash_answer_key(
        answer_mode="sorting",
        options=["A", "B"],
        correct_option_index=None,
        correct_option_indices=[],
        fill_blank_answers={},
        correct_sort_order=[0, 0],
    )
    assert sort_err is not None


def test_cjk_grading_rejects_permutation_and_balanced_negation() -> None:
    assert _cjk_answer_similarity("缓存失效保证数据一致性", "一致性数据保证失效缓存") < 0.60
    assert _cjk_answer_similarity("事件循环是调度协程执行的核心机制", "事件循环负责调度协程的执行") >= 0.60
    assert _cjk_answer_similarity("当数据更新时让缓存失效以保证一致性", "缓存失效") < 0.60
    assert _cjk_answer_similarity("让缓存失效保证一致性", "缓存失效") >= 0.60
    assert _text_answer_conflicts(
        "不要在循环中修改列表，否则会跳过元素",
        "应该在循环中修改列表，不要跳过元素",
        set(),
        set(),
    ) is True
    assert _text_answer_conflicts(
        "lru cache should be used",
        "lru cache should not be used",
        {"lru", "cache", "used"},
        {"lru", "cache", "used"},
    ) is True


def test_non_code_hint_ladder_uses_domain_neutral_hints() -> None:
    hints = _resize_hint_ladder([], 3, "zh-CN", is_code_practice=False)
    assert len(hints) == 3
    assert all("失败检查" not in h for h in hints)


def test_fsrs_handles_review_state_with_zero_stability() -> None:
    scheduler = FSRSTrainerCardScheduler()
    now = datetime.now(UTC)
    state = TrainingCardState(
        card_id="card-zero-stab",
        concept_id="stats",
        stability=0.0,
        difficulty=5.0,
        due=now,
        last_reviewed_at=now,
        reps=2,
        lapses=0,
        state="review",
    )
    scheduler.load_card_states([state])
    card = scheduler._create_fsrs_card(state)
    assert card is not None


def test_seatbelt_regrants_verifier_cache_after_isolated_deny() -> None:
    if sys.platform != "darwin":
        pytest.skip("Seatbelt SBPL check runs on macOS")
    with tempfile.TemporaryDirectory() as proj_dir:
        cache_dir = Path.home() / ".trainer" / "runtime" / "verifier-cache-test"
        wrapped, backend = _wrap_readonly_project_sandbox_with_backend(
            ["/usr/bin/true"],
            project_root=proj_dir,
            cwd=proj_dir,
            env={"GOCACHE": str(cache_dir)},
        )
        if backend != "macos_seatbelt":
            pytest.skip(f"sandbox backend is {backend}")
        profile = wrapped[2]
        deny_idx = profile.rfind('(deny file-read* file-write* (subpath "')
        allow_idx = profile.rfind(f'(allow file-read* file-write* (subpath "{cache_dir.resolve()}"))')
        assert allow_idx > deny_idx >= 0


def test_browser_chat_training_ops_include_full_parity() -> None:
    assert "return" in _TRAINING_CARD_OPS
    assert "handoff_id" in _TRAINING_CARD_OPS["return"]
    for op in ("transition", "reflect", "importance", "priority", "merge"):
        assert op in _TRAINING_CARD_OPS
    for op in ("recover", "close"):
        assert op in _TRAINING_ATTEMPT_OPS


def test_clear_workspace_plan_and_fsrs_clamp(tmp_path: Path) -> None:
    from app.features.learning.memory.service import MemoryService
    from app.features.learning.training.plan_runtime_core import PLAN_RUNTIME_KEY
    from app.features.repository import TrainerRepository

    ws = "ws-plan-clear"
    mem = MemoryService(TrainerRepository(tmp_path / "plan.db"))
    structured = mem.structured_for_workspace(ws)
    structured.update_workspace(**{PLAN_RUNTIME_KEY: {"plan_id": "p-1", "status": "live"}})
    mem.clear_workspace_plan(ws, reason="test_clear")
    assert PLAN_RUNTIME_KEY not in mem.structured_for_workspace(ws)._workspace

    card = mem.upsert_card(
        ws,
        TrainingCardCandidateSnapshot(
            card_id="c-clamp",
            card_type="practice",
            title="Clamp check",
            status="active",
            review_state="saved",
        ),
    )
    from app.core.models import ActiveCardSelectionResult

    mem.persist_active_card_selection(
        ws,
        ActiveCardSelectionResult(selected_card=card, selected_card_id=card.card_id),
    )
    res = mem.schedule_live_training_card_fsrs_after_verify(
        ws,
        training_card_id=card.card_id,
        passed=False,
        rating="easy",
        assistance_level="independent",
    )
    assert res is not None and res["rating"] == "again"
