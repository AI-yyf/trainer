"""Closed-book assessment: what the learner sees as state, and what a reveal records.

The composer shows a closed-book marker while an assessment is active and
offers one button, 「直接看答案」. That button sends a direct-answer turn; the
turn leaves closed-book mode and the open attempt is recorded as demonstrated,
never as independent work.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.core.models import ActiveCardSelectionResult, TrainingCardCandidateSnapshot
from app.features.learning.pedagogy.turn_decision import TurnFacts, decide_turn
from app.llm.provider_service import ProviderService
from tests.client_fixtures import build_client
from tests.client_fixtures import runtime_of as _runtime

QUESTION_REPLY = "先不看代码：你觉得 KeyError 是在哪一步被抛出的？说出你的判断。"
REVEALED_REPLY = "好，直接看答案：`payments.py:42` 在重试前没有判断键是否存在，所以抛出了 KeyError。"


def test_the_explicit_reveal_signal_exits_closed_book() -> None:
    decision = decide_turn(
        TurnFacts(
            message="显示答案",
            answer_mode="guided",
            active_closed_book=True,
            assessment_revealed_answer=True,
        )
    )

    assert decision.mode == "direct_answer"
    assert decision.closed_book_assessment is False
    assert decision.assessment_revealed_answer is True
    assert "explicit:assessment_revealed_answer" in decision.evidence


@pytest.mark.parametrize(
    "phrase",
    [
        "直接看答案",
        "show me the answer",
        "答えを見せて",
        "정답 보기",
        "mostrar la respuesta",
        "afficher la réponse",
        "Antwort zeigen",
        "mostrar a resposta",
    ],
)
def test_natural_language_phrases_never_hijack_closed_book_across_locales(phrase: str) -> None:
    stay_closed = decide_turn(
        TurnFacts(message=phrase, answer_mode="guided", active_closed_book=True)
    )
    assert stay_closed.closed_book_assessment is True
    assert stay_closed.assessment_revealed_answer is False

    stay_open = decide_turn(
        TurnFacts(message=phrase, answer_mode="guided", active_closed_book=False)
    )
    assert stay_open.closed_book_assessment is False


def test_a_direct_answer_turn_also_exits_closed_book() -> None:
    decision = decide_turn(TurnFacts(message="继续", answer_mode="direct", active_closed_book=True))

    assert decision.closed_book_assessment is False
    assert decision.assessment_revealed_answer is True


def test_an_ordinary_follow_up_stays_in_closed_book() -> None:
    decision = decide_turn(TurnFacts(message="我觉得是在取值的时候", answer_mode="guided", active_closed_book=True))

    assert decision.closed_book_assessment is True
    assert decision.assessment_revealed_answer is False


def _turn(
    client: TestClient,
    session_id: str,
    workspace_id: str,
    message: str,
    *,
    closed_book_assessment: bool | None = None,
    assessment_revealed_answer: bool | None = None,
) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "session_id": session_id,
        "workspace_id": workspace_id,
        "message": message,
        "response_language": "zh-CN",
        "answer_mode": "guided",
        "use_agent_loop": False,
    }
    if closed_book_assessment is not None:
        payload["closed_book_assessment"] = closed_book_assessment
    if assessment_revealed_answer is not None:
        payload["assessment_revealed_answer"] = assessment_revealed_answer
    response = client.post("/v1/coach/messages", json={"mode": "message", **(payload)})
    assert response.status_code == 200, response.text
    return dict(response.json())


@pytest.mark.parametrize("scope", ["sole", "selected", "ambiguous"])
def test_the_snapshot_carries_closed_book_state_and_a_reveal_records_demonstrated(tmp_path: Path, scope: str) -> None:
    workspace_id = "ws-closed-book-reveal"
    replies = iter([QUESTION_REPLY, REVEALED_REPLY])

    async def _reply(self: ProviderService, *_args: object, **_kwargs: object) -> str:
        return next(replies)

    with (
        build_client(tmp_path) as client,
        patch.object(ProviderService, "coaching_reply", new=AsyncMock(side_effect=_reply)),
    ):
        runtime = _runtime(client)
        started = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": "Closed book",
                "profile": {
                    "long_term_goal": "Build a FastAPI trainer",
                    "weekly_hours": 4,
                    "teaching_style": "guided",
                    "answer_policy": "guided",
                },},
        )
        assert started.status_code == 200, started.text
        session_id = str(started.json()["session_id"])

        first = _turn(
            client,
            session_id,
            workspace_id,
            "这个 KeyError 是怎么来的？",
            closed_book_assessment=True,
        )

        assert first["reply"]["content"] == QUESTION_REPLY
        state = runtime.sessions.get(session_id)
        assert state is not None
        decision = state.snapshot.teaching_decision
        assert decision is not None
        assert decision.closed_book_assessment is True
        assert decision.assessment_revealed_answer is False

        # An attempt the learner started during the assessment.
        assert runtime.attempt_store is not None
        attempt = runtime.attempt_store.start_attempt(
            workspace_id=workspace_id,
            card_id="card-1",
            assistance_level="independent",
        )
        assert attempt["assistance_level"] == "independent"

        other = None
        if scope != "sole":
            other = runtime.attempt_store.start_attempt(workspace_id=workspace_id, card_id="other-card")
        if scope == "selected":
            card = TrainingCardCandidateSnapshot(card_id="card-1", title="KeyError", review_state="saved")
            runtime.memory_service.persist_active_card_selection(
                workspace_id, ActiveCardSelectionResult(selected_card=card, selected_card_id=card.card_id),
            )

        revealed = _turn(
            client,
            session_id,
            workspace_id,
            "直接看答案",
            assessment_revealed_answer=True,
        )

        assert revealed["reply"]["content"] == REVEALED_REPLY
        revealed_decision = state.snapshot.teaching_decision
        assert revealed_decision is not None
        assert revealed_decision.closed_book_assessment is False
        assert revealed_decision.assessment_revealed_answer is True
        recorded = runtime.attempt_store.get_attempt(str(attempt["attempt_id"]))
        assert recorded is not None
        # The answer was shown to the learner: the attempt can never pass as independent.
        assert recorded["assistance_level"] == ("independent" if scope == "ambiguous" else "demonstrated")
        if other:
            unrelated = runtime.attempt_store.get_attempt(str(other["attempt_id"]))
            assert unrelated and unrelated["assistance_level"] == other["assistance_level"]
