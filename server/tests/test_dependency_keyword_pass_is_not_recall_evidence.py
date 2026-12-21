"""A dependency card passed by naming the dependency is not recall evidence.

Dependency flashcards ask an open question whose answer key is a rubric, so the
dependency name is the only thing a free-text answer can match. The keyword
fallback keeps that pass from being "wrong", but it must not reach the evidence
store, the FSRS schedule, or the capability projection: the card is scheduled
``again`` instead so the next review asks for a concrete answer.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.core.model_domains.resources_and_training import TrainingCardCandidateSnapshot
from tests.client_fixtures import build_client, runtime_of

_WORKSPACE_ID = "ws-keyword-pass"
_RUBRIC_KEY = "Explain when the API belongs and what concrete pressure justifies it."


def _card(runtime: Any, card_id: str, *, expected_answer: str, dependency_key: str) -> str:
    runtime.memory_service.upsert_card(
        _WORKSPACE_ID,
        TrainingCardCandidateSnapshot(
            card_id=card_id,
            card_type="flash",
            title="Dependency card",
            status="active",
            answer_mode="text",
            expected_answer=expected_answer,
            dependency_key=dependency_key,
        ),
    )
    return card_id


def _recall_attempts(runtime: Any, card_id: str) -> list[dict[str, Any]]:
    store = runtime.attempt_store
    assert store is not None, "the sidecar runtime must own an attempt store"
    return [
        item
        for item in store.list_attempts(workspace_id=_WORKSPACE_ID, card_id=card_id)
        if str(item.get("attempt_id") or "").startswith("attempt-recall-")
    ]


def _answer(client: Any, card_id: str, learner_answer: str) -> dict[str, Any]:
    response = client.post(
        "/v1/learning/training/cards",
        json={"op": "flashcard_answer", "workspace_id": _WORKSPACE_ID,
            "card_id": card_id,
            "learner_answer": learner_answer,
            "selected_option_index": None,},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_dependency_keyword_pass_writes_no_recall_evidence(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = runtime_of(client)
        assert client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": _WORKSPACE_ID, "workspace_name": "Keyword"},
        ).status_code == 200
        keyword_card = _card(
            runtime, "flash-keyword", expected_answer=_RUBRIC_KEY, dependency_key="fastapi"
        )

        body = _answer(client, keyword_card, "fastapi is a bad idea here")

        assert body["correct"] is False
        assert body["attempt"]["keyword_fallback"] is False
        assert body["recall_evidence"] is not None
        assert body["recall_evidence"]["delayed_recall"] is False
        assert body["recall_evidence"]["rating"] == "again"
        attempts = _recall_attempts(runtime, keyword_card)
        assert len(attempts) == 1
        assert attempts[0]["status"] == "returned"
        assert runtime.attempt_store is not None
        evidence = runtime.attempt_store.list_evidence(attempts[0]["attempt_id"])
        assert len(evidence) == 1
        assert evidence[0]["result"] == "failed"


def test_real_answer_still_records_recall_evidence(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = runtime_of(client)
        assert client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": _WORKSPACE_ID, "workspace_name": "Keyword"},
        ).status_code == 200
        real_card = _card(
            runtime, "flash-real", expected_answer="invalidate the cache", dependency_key=""
        )

        body = _answer(client, real_card, "invalidate the cache")

        assert body["correct"] is True
        assert body["attempt"]["keyword_fallback"] is False
        assert body["attempt"]["feedback"]["recall_credited"] is True
        assert body["recall_evidence"] is not None
        assert len(_recall_attempts(runtime, real_card)) == 1
