"""A session start that names a session must return that session."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app


def build_client(tmp_path: Path) -> TestClient:
    settings = AppSettings(
        app_name="Trainer Session Start By Id",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path / "data",
        database_name="trainer-session-start-by-id.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    return TestClient(create_app(settings))


def start_session(client: TestClient, workspace_id: str, **extra: object) -> str:
    payload = {
        "workspace_id": workspace_id,
        "workspace_name": workspace_id,
        **extra,
    }
    response = client.post("/v1/coach/sessions/action", json={"op": "start", **(payload)})
    assert response.status_code == 200, response.text
    return str(response.json()["session_id"])


def test_a_named_session_is_restored_instead_of_the_latest_one(tmp_path: Path) -> None:
    """The browser history asks for one session and must get that one.

    Without this, selecting an older conversation in the browser history
    restored the workspace's most recent session instead: the side panel
    showed another conversation than the one the learner picked.
    """
    workspace_id = "workspace-named-session"
    with build_client(tmp_path) as client:
        first = start_session(client, workspace_id)
        # A second session becomes the workspace's latest one.
        second = start_session(client, workspace_id, force_new=True)
        assert second != first

        restored = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": workspace_id,
                "session_id": first,},
        )
        assert restored.status_code == 200, restored.text
        assert restored.json()["session_id"] == first

        # An unnamed start resumes the workspace's latest session — which is
        # the one just restored, because restoring it made it the latest.
        latest = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        assert latest.status_code == 200, latest.text
        assert latest.json()["session_id"] == first


def test_a_session_of_another_workspace_is_not_restored(tmp_path: Path) -> None:
    """A named session stays inside its own workspace."""
    with build_client(tmp_path) as client:
        other = start_session(client, "workspace-other")
        mine = start_session(client, "workspace-mine")

        response = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": "workspace-mine",
                "workspace_name": "workspace-mine",
                "session_id": other,},
        )
        assert response.status_code == 200, response.text
        # The foreign session is refused, so the workspace's own session is
        # used instead — never somebody else's conversation.
        assert response.json()["session_id"] != other
        assert response.json()["session_id"] == mine
