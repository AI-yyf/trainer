"""An explanation request is not an implementation task, and internal placeholders never leak into artifacts.

Contract §5: when the learner asks to be told or shown something, the coach tells them and
does not pull them into an exercise or formal plan. On 2026-11-25 the broad
"讲解一下 / 介绍一下" tokens were verified against exploratory-query detection so that plain
explanation requests keep formal task/plan gates closed across all answer modes.

Separately, with no focus, memory or long-term goal, `GENERIC_FOCUS_LABEL` remains strictly an
internal placeholder and never leaks into coaching artifacts.
"""

from __future__ import annotations

import pytest

from app.core.models import CoachRequestAnswerMode, TurnRequest
from app.pedagogy.service import PedagogyService
from app.pedagogy.service_types import GENERIC_FOCUS_LABEL

MODES: tuple[CoachRequestAnswerMode, ...] = ("auto", "guided", "balanced", "coach-first", "direct")


def _analyze(message: str, mode: CoachRequestAnswerMode):
    return PedagogyService().analyze_turn(
        request=TurnRequest(message=message, answer_mode=mode)
    )


def test_casual_greetings_and_exploratory_queries_never_forge_a_patch_step() -> None:
    """Restored from test_autonomous_teacher_and_settings.py at df0a3e2a^."""
    for msg in (
        "你好",
        "hi",
        "hello!",
        "谢谢",
        "讲解一下这个文件夹项目呢",
        "你帮我找找目前的世界模型的研究进展可以吗",
    ):
        for mode in MODES:
            _state, decision, artifacts = _analyze(msg, mode)
            assert not decision.should_generate_exercise, (msg, mode)
            assert not decision.should_produce_plan_artifact, (msg, mode)
            assert not decision.turn_allow_formal_task, (msg, mode)
            assert not decision.turn_allow_formal_plan, (msg, mode)
            assert artifacts.selected_teaching_assets == [], (msg, mode)


@pytest.mark.parametrize(
    "message",
    [
        "介绍一下这个项目",
        "给我讲讲这个项目",
        "讲一下这个仓库",
        "讲解一下整个项目",
        "walk me through this project",
        "introduce this repo",
        "tell me about this codebase",
    ],
)
def test_project_tour_requests_in_every_phrasing_get_no_implementation_guide(message: str) -> None:
    for mode in MODES:
        _state, decision, artifacts = _analyze(message, mode)
        assert not decision.should_generate_exercise, (message, mode)
        assert not decision.should_produce_plan_artifact, (message, mode)
        assert not decision.turn_allow_formal_task, (message, mode)
        assert artifacts.selected_teaching_assets == [], (message, mode)
        assert artifacts.to_payload() == {}, (message, mode)


@pytest.mark.parametrize("message", ["帮我实现一个重试函数", "帮我写一个解析 CSV 的小工具"])
def test_ordinary_chat_implementation_ask_does_not_forge_an_unrequested_guide(
    message: str,
) -> None:
    """Under the retired-micromanagement contract, ordinary turns stay conversational unless requested_scenario opts in."""
    for mode in MODES:
        _state, decision, artifacts = _analyze(message, mode)
        assert not decision.should_generate_exercise, (message, mode)
        assert not decision.should_produce_plan_artifact, (message, mode)
        assert not decision.turn_allow_formal_task, (message, mode)
        assert artifacts.selected_teaching_assets == [], (message, mode)


@pytest.mark.parametrize(
    ("message", "mode"),
    [
        ("帮我实现一个重试函数", "auto"),
        ("帮我实现一个重试函数", "direct"),
        ("这里报错了，帮我看下", "direct"),
    ],
)
def test_explicit_turn_artifacts_never_carry_the_generic_focus_placeholder(
    message: str, mode: CoachRequestAnswerMode
) -> None:
    _state, _decision, artifacts = _analyze(message, mode)
    payload_text = str(artifacts.to_payload())
    assert GENERIC_FOCUS_LABEL not in payload_text, (message, mode, payload_text)
