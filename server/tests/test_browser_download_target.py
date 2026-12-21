"""Where a browser download lands: the library root, always."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app


def build_client(tmp_path: Path) -> TestClient:
    settings = AppSettings(
        app_name="Trainer Browser Download Target",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path / "data",
        database_name="trainer-browser-download-target.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )
    return TestClient(create_app(settings))


def pair_browser(client: TestClient, workspace_id: str, code: str = "246813") -> str:
    """Pair a browser client with this workspace."""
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


def test_browser_download_target_always_lands_in_the_library_root(
    tmp_path: Path, monkeypatch
) -> None:
    """One place for every capture: the library root.

    The learner asked for one destination. Even when the library holds a
    knowledge base folder named after the project, the browser download target
    stays at the library root instead of drifting into that folder.
    """

    workspace_id = "workspace-download-target"
    project_name = "Trainer"

    class _Groups:
        managed_root = "Trainer Library"
        groups: list[dict[str, Any]] = [
            {"name": project_name, "path": project_name},
        ]

    class _Library:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        def list_groups(self, _workspace_id: str) -> _Groups:
            return _Groups()

    monkeypatch.setattr("app.api.routes.browser.LibraryService", _Library)

    with build_client(tmp_path) as client:
        credential = pair_browser(client, workspace_id)
        status = client.get(
            "/v1/browser-bridge/status", headers={"Authorization": f"Bearer {credential}"}
        )
        assert status.status_code == 200, status.text
        payload = status.json()
        target = str(payload.get("download_target") or "")
        # The library root, never the folder named after the project.
        assert target == "Trainer Library", payload
        assert "/" not in target, payload
