"""Regression: a recall answer must not claim more independence than the learner has.

The webview answer lane posts ``/training/flashcard/answer`` without
``assistance_level``, and the route used to fall back to ``"independent"``. Help
the learner had already received on that card — a hint ladder reveal, or a chat
turn that demonstrates the answer and marks the card's active attempt
``demonstrated`` — was therefore dropped: the answer was graded ``good``, the
evidence row claimed ``independent``, and the card retired to ``answered``.

``/training/practice-return`` and the host attestation lane already merge the
active attempt's level (Contract v3, monotonic anti-downgrade); the recall lanes
now resolve through the same merge.
"""

from __future__ import annotations

from pathlib import Path

from app.api.runtime import TrainerRuntime
from app.core.models import TrainingCardCandidateSnapshot
from app.features.learning.training.attempt_store import AttemptStore
from tests.client_fixtures import build_client
from tests.client_fixtures import runtime_of as _runtime

EXPECTED_ANSWER = "invalidate the cache"


def _attempt_store(runtime: TrainerRuntime) -> AttemptStore:
    store = runtime.attempt_store
    assert store is not None, "the sidecar runtime must own an attempt store"
    return store


def _start_workspace(client, workspace_id: str) -> None:
    response = client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": workspace_id, "workspace_name": "recall-assistance"},
    )
    assert response.status_code == 200, response.text


def _flash_card(runtime, workspace_id: str, card_id: str) -> None:
    runtime.memory_service.upsert_card(
        workspace_id,
        TrainingCardCandidateSnapshot(
            card_id=card_id,
            card_type="flash",
            title="Cache invalidation",
            focus_area="cache invalidation",
            status="active",
            answer_mode="text",
            expected_answer=EXPECTED_ANSWER,
            dependency_key="cache_invalidation",
        ),
    )


def _answer_like_the_webview(client, workspace_id: str, card_id: str, **extra) -> dict:
    body: dict[str, object] = {
        "workspace_id": workspace_id,
        "card_id": card_id,
        "learner_answer": EXPECTED_ANSWER,
        "selected_option_index": None,
        **extra,
    }
    response = client.post("/v1/learning/training/cards", json={"op": "flashcard_answer", **(body)})
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["correct"] is True
    return payload


def _recall_attempt(runtime: TrainerRuntime, workspace_id: str, card_id: str) -> dict:
    attempts = _attempt_store(runtime).list_attempts(
        workspace_id=workspace_id, card_id=card_id
    )
    recall = [
        item
        for item in attempts
        if str(item.get("attempt_id") or "").startswith("attempt-recall-")
    ]
    assert len(recall) == 1, attempts
    return recall[0]


def test_hint_on_the_active_attempt_downgrades_the_flashcard_recall(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-recall-hint"
        _start_workspace(client, workspace_id)
        _flash_card(runtime, workspace_id, "card-hint")

        started = client.post(
            "/v1/learning/training/attempts",
            json={"op": "start", "workspace_id": workspace_id, "card_id": "card-hint"},
        )
        assert started.status_code == 200, started.text
        hinted = client.post(
            "/v1/learning/training/attempts",
            json={"op": "update", "workspace_id": workspace_id,
                "card_id": "card-hint",
                "assistance_level": "hint_level_2",},
        )
        assert hinted.status_code == 200, hinted.text
        assert hinted.json()["attempt"]["assistance_level"] == "hint"

        payload = _answer_like_the_webview(client, workspace_id, "card-hint")

        assert payload["recall_evidence"]["rating"] == "hard"
        recall = _recall_attempt(runtime, workspace_id, "card-hint")
        assert recall["assistance_level"] == "hint"
        evidence = _attempt_store(runtime).list_evidence(recall["attempt_id"])
        assert [item["recall_rating"] for item in evidence] == ["hard"]
        assert [item["assistance_level"] for item in evidence] == ["hint"]


def test_chat_demonstrated_attempt_cannot_claim_an_independent_recall(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-recall-demonstrated"
        _start_workspace(client, workspace_id)
        _flash_card(runtime, workspace_id, "card-demo")

        started = client.post(
            "/v1/learning/training/attempts",
            json={"op": "start", "workspace_id": workspace_id, "card_id": "card-demo"},
        )
        assert started.status_code == 200, started.text
        attempt_id = started.json()["attempt"]["attempt_id"]
        # Exactly what the chat lane does when the coach reveals the answer for
        # the selected card (session_snapshot chat-demonstrated attribution).
        _attempt_store(runtime).update_attempt_for_workspace(
            attempt_id, workspace_id=workspace_id, assistance_level="demonstrated"
        )

        payload = _answer_like_the_webview(client, workspace_id, "card-demo")

        assert payload["recall_evidence"]["rating"] == "hard"
        recall = _recall_attempt(runtime, workspace_id, "card-demo")
        assert recall["assistance_level"] == "demonstrated"


def test_unassisted_attempt_keeps_the_independent_recall(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-recall-unassisted"
        _start_workspace(client, workspace_id)
        _flash_card(runtime, workspace_id, "card-clean")

        started = client.post(
            "/v1/learning/training/attempts",
            json={"op": "start", "workspace_id": workspace_id, "card_id": "card-clean"},
        )
        assert started.status_code == 200, started.text

        payload = _answer_like_the_webview(client, workspace_id, "card-clean")

        assert payload["recall_evidence"]["rating"] == "good"
        recall = _recall_attempt(runtime, workspace_id, "card-clean")
        assert recall["assistance_level"] == "independent"


def test_declared_level_still_raises_the_claim(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-recall-declared"
        _start_workspace(client, workspace_id)
        _flash_card(runtime, workspace_id, "card-declared")

        started = client.post(
            "/v1/learning/training/attempts",
            json={"op": "start", "workspace_id": workspace_id, "card_id": "card-declared"},
        )
        assert started.status_code == 200, started.text

        payload = _answer_like_the_webview(
            client, workspace_id, "card-declared", assistance_level="hint"
        )

        assert payload["recall_evidence"]["rating"] == "hard"
        recall = _recall_attempt(runtime, workspace_id, "card-declared")
        assert recall["assistance_level"] == "hint"


def test_recall_without_an_active_attempt_keeps_the_declared_default(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-recall-no-attempt"
        _start_workspace(client, workspace_id)
        _flash_card(runtime, workspace_id, "card-review")

        payload = _answer_like_the_webview(client, workspace_id, "card-review")

        assert payload["recall_evidence"]["rating"] == "good"
        recall = _recall_attempt(runtime, workspace_id, "card-review")
        assert recall["assistance_level"] == "independent"
