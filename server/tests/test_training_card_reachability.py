"""A minted practice card has to reach the learner's card list.

The workbench scopes the practice card by the training state that arrives with
a snapshot. If the candidate list never leaves the server, the learner asked
for a practice, the server minted one, and no surface in the product can show
it: the card exists only in the ledger.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.core.model_domains.resources_and_training import TrainingCardCandidateSnapshot
from app.main import create_app
from tests.client_fixtures import runtime_of


def build_client(tmp_path: Path) -> TestClient:
    settings = AppSettings(
        app_name="Trainer Card Reachability",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path / "data",
        database_name="trainer-card-reachability.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    return TestClient(create_app(settings))


def test_a_pending_candidate_reaches_the_snapshot_the_workbench_reads(tmp_path: Path) -> None:
    """The card list the workbench renders is built from the snapshot."""
    workspace_id = "workspace-card-reachability"
    with build_client(tmp_path) as client:
        started = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        assert started.status_code == 200, started.text
        runtime = runtime_of(client)
        runtime.memory_service.upsert_card(
            workspace_id,
            TrainingCardCandidateSnapshot(
                card_id="card-reachability-1",
                card_type="practice",
                title="Check the workspace boundary",
                status="candidate",
                review_state="pending",
            ),
        )

        summary = client.get(
            "/v1/learning/memory",
            params={"view": "summary", "workspace_id": workspace_id},
        )
        assert summary.status_code == 200, summary.text
        payload = summary.json()
        candidates = payload.get("memory", {}).get("training_card_candidates")
        assert isinstance(candidates, list), payload.get("memory", {}).keys()
        card_ids = [str(card.get("card_id") or card.get("cardId")) for card in candidates]
        assert "card-reachability-1" in card_ids, candidates


def test_a_candidate_is_not_active_until_the_learner_accepts_it(tmp_path: Path) -> None:
    """A candidate is a candidate: it becomes the practice only after it is saved.

    The workbench renders the active card inline. Anything else has to be
    offered as a candidate, because a card the learner never accepted must not
    be practiced silently.
    """
    workspace_id = "workspace-card-acceptance"
    with build_client(tmp_path) as client:
        client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        runtime = runtime_of(client)
        runtime.memory_service.upsert_card(
            workspace_id,
            TrainingCardCandidateSnapshot(
                card_id="card-acceptance-1",
                card_type="practice",
                title="Explain the boundary check",
                status="candidate",
                review_state="pending",
            ),
        )

        started = client.post(
            "/v1/learning/training/cards",
            json={"op": "library", "workspace_id": workspace_id,
                "card_id": "card-acceptance-1",
                "action": "start",},
        )
        # The card is still pending: the learner has to accept it first.
        assert started.status_code >= 400, started.text

        accepted = client.post(
            "/v1/learning/training/cards",
            json={"op": "library", "workspace_id": workspace_id,
                "card_id": "card-acceptance-1",
                "action": "save",},
        )
        assert accepted.status_code == 200, accepted.text

        summary = client.get(
            "/v1/learning/memory",
            params={"view": "summary", "workspace_id": workspace_id},
        )
        assert summary.status_code == 200, summary.text
        workspace = summary.json().get("memory", {}).get("workspace", {})
        assert str(workspace.get("selected_card_id") or "") == "", workspace


def test_the_session_snapshot_carries_the_candidate_cards(tmp_path: Path) -> None:
    """The bootstrap the workbench opens on has to list the cards.

    The summary is one route; the session snapshot is the other. A card that
    only the summary knows about is a card the workbench never sees, because
    the workbench opens on the session snapshot.
    """
    workspace_id = "workspace-card-bootstrap"
    with build_client(tmp_path) as client:
        started = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        assert started.status_code == 200, started.text
        runtime = runtime_of(client)
        runtime.memory_service.upsert_card(
            workspace_id,
            TrainingCardCandidateSnapshot(
                card_id="card-bootstrap-1",
                card_type="practice",
                title="Check the workspace boundary",
                status="candidate",
                review_state="pending",
            ),
        )

        reopened = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        assert reopened.status_code == 200, reopened.text
        memory = reopened.json().get("memory", {})
        candidates = memory.get("training_card_candidates")
        assert isinstance(candidates, list), list(memory.keys())
        card_ids = [str(card.get("card_id") or card.get("cardId")) for card in candidates]
        assert "card-bootstrap-1" in card_ids, candidates
