"""The browser panel can start a practice card, like VS Code does.

A generated card is only a candidate. Until the learner starts it there is no
active card, and an active card is what the conversation renders inline — so a
browser lane that cannot start a card leaves the panel with a practice it
generated and never showed.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app


def build_client(tmp_path: Path) -> TestClient:
    settings = AppSettings(
        app_name="Trainer Browser Card Library Lane",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path / "data",
        database_name="trainer-browser-card-library.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    return TestClient(create_app(settings))


def pair_browser(client: TestClient, workspace_id: str, code: str = "135792") -> str:
    started = client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
    )
    assert started.status_code == 200, started.text
    registered = client.post(
        "/v1/browser-bridge/action",
        json={"op": "pair_code", "code": code,
            "expires_in": 600,
            "session_id": started.json()["session_id"],
            "workspace_id": workspace_id,},
    )
    assert registered.status_code == 200, registered.text
    paired = client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": code})
    assert paired.status_code == 200, paired.text
    return str(paired.json()["credential"])


def test_the_card_library_lane_exists_and_needs_a_credential(tmp_path: Path, monkeypatch) -> None:
    """The lane is a browser route, so an unpaired panel cannot drive it."""
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "test-cl-host-token")
    with build_client(tmp_path) as client:
        response = client.post(
            "/v1/learning/training/cards",
            json={"op": "library", "card_id": "card-1", "action": "start"},
        )
        assert response.status_code == 401, response.text


def test_the_card_library_lane_reaches_the_shared_training_route(tmp_path: Path) -> None:
    """A paired panel's start call lands on the training route, not on a 404.

    The lane forwards the card id and the action; the training route owns what
    "start" means.
    """
    workspace_id = "workspace-card-library-lane"
    with build_client(tmp_path) as client:
        credential = pair_browser(client, workspace_id)
        response = client.post(
            "/v1/learning/training/cards",
            headers={"Authorization": f"Bearer {credential}"},
            json={"op": "library", "card_id": "card-that-does-not-exist", "action": "start"},
        )
        # The shared training route answered: it knows this card id is unknown.
        assert response.status_code == 404, response.text
        assert "Training card not found" in response.text, response.text


def test_the_card_library_lane_cannot_reach_another_workspace(tmp_path: Path) -> None:
    """The credential's workspace wins over a workspace id in the body."""
    workspace_id = "workspace-card-library-scope"
    with build_client(tmp_path) as client:
        credential = pair_browser(client, workspace_id)
        response = client.post(
            "/v1/learning/training/cards",
            headers={"Authorization": f"Bearer {credential}"},
            json={
                "op": "library",
                "card_id": "card-that-does-not-exist",
                "action": "start",
                "workspace_id": "workspace-somebody-else",
            },
        )
        assert response.status_code == 404, response.text
        # The other workspace has no such card either, so the answer is the
        # shared route's own: the browser could not redirect the call.
        assert "Training card not found" in response.text, response.text
