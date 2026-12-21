"""Zero-code pairing must bind the canonical workspace identity.

The host reports focus with whatever identity it currently holds, which can be
a legacy workspace path while the project already runs under its context id. A
credential bound to the alias makes the browser lane read and write a different
scope than the VS Code window it is paired with, so every pairing decision
compares canonical ids.
"""

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app

HOST_TOKEN = "host-loopback-token-auto-pair-identity"
CONTEXT_ID = "context-auto-pair-identity"
LEGACY_PATH = "/tmp/trainer-auto-pair/workspace"
OTHER_WORKSPACE_ID = "ws-other-window"


def _settings(tmp_path: Path) -> AppSettings:
    return AppSettings(
        app_name="Trainer Auto Pair Identity",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-auto-pair-identity.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )


def _seed_alias(db_path: Path, alias: str, context_id: str) -> None:
    with sqlite3.connect(db_path) as connection:
        connection.execute(
            "INSERT OR IGNORE INTO workspace_context_aliases (alias, context_id, created_at)"
            " VALUES (?, ?, ?)",
            (alias, context_id, "2026-12-04T00:00:00Z"),
        )
        connection.commit()


@pytest.fixture()
def host_headers(monkeypatch: pytest.MonkeyPatch) -> dict[str, str]:
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", HOST_TOKEN)
    return {"x-trainer-token": HOST_TOKEN}


def test_auto_pair_binds_the_context_when_focus_reports_a_legacy_alias(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        _seed_alias(settings.database_path, LEGACY_PATH, CONTEXT_ID)
        focus = client.post(
            "/v1/browser-bridge/action",
            json={"op": "host_focus", "workspace_id": LEGACY_PATH},
            headers=host_headers,
        )
        assert focus.status_code == 200, focus.text

        paired = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair"}, headers=host_headers)
        assert paired.status_code == 200, paired.text
        assert paired.json()["workspace_id"] == CONTEXT_ID


def test_focus_wins_over_the_latest_session_of_another_workspace(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        _seed_alias(settings.database_path, LEGACY_PATH, CONTEXT_ID)
        scoped = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": CONTEXT_ID, "workspace_name": "Scoped"},
            headers=host_headers,
        )
        assert scoped.status_code == 200, scoped.text
        other = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": OTHER_WORKSPACE_ID, "workspace_name": "Other"},
            headers=host_headers,
        )
        assert other.status_code == 200, other.text
        focus = client.post(
            "/v1/browser-bridge/action",
            json={"op": "host_focus", "workspace_id": LEGACY_PATH},
            headers=host_headers,
        )
        assert focus.status_code == 200, focus.text

        candidate = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair_candidates"}, headers=host_headers)
        assert candidate.status_code == 200, candidate.text
        body = candidate.json()
        assert body["workspace_id"] == CONTEXT_ID
        assert body["has_session"] is True
        assert body["workspace_name"] == "Scoped"

        paired = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair"}, headers=host_headers)
        assert paired.status_code == 200, paired.text
        assert paired.json()["workspace_id"] == CONTEXT_ID
        assert paired.json()["workspace_name"] == "Scoped"


def test_candidate_reports_no_session_when_only_focus_is_known(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        _seed_alias(settings.database_path, LEGACY_PATH, CONTEXT_ID)
        focus = client.post(
            "/v1/browser-bridge/action",
            json={"op": "host_focus", "workspace_id": LEGACY_PATH},
            headers=host_headers,
        )
        assert focus.status_code == 200, focus.text

        candidate = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair_candidates"}, headers=host_headers)
        assert candidate.status_code == 200, candidate.text
        body = candidate.json()
        assert body["workspace_id"] == CONTEXT_ID
        assert body["has_session"] is False
        assert body["last_host_focus_at"]


def test_focus_recorded_before_the_alias_resolves_still_reports_the_context(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        # Adoption registers the alias after the window already reported focus,
        # so the bridge holds the raw path and the read side has to resolve it.
        focus = client.post(
            "/v1/browser-bridge/action",
            json={"op": "host_focus", "workspace_id": LEGACY_PATH},
            headers=host_headers,
        )
        assert focus.status_code == 200, focus.text
        _seed_alias(settings.database_path, LEGACY_PATH, CONTEXT_ID)

        candidate = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair_candidates"}, headers=host_headers)
        assert candidate.status_code == 200, candidate.text
        body = candidate.json()
        assert body["workspace_id"] == CONTEXT_ID
        assert body["last_host_focus_at"]

        paired = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair"}, headers=host_headers)
        assert paired.status_code == 200, paired.text
        assert paired.json()["workspace_id"] == CONTEXT_ID


def test_requested_context_is_honored_without_a_resident_session(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        _seed_alias(settings.database_path, LEGACY_PATH, CONTEXT_ID)
        other = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": OTHER_WORKSPACE_ID, "workspace_name": "Other"},
            headers=host_headers,
        )
        assert other.status_code == 200, other.text

        paired = client.post(
            "/v1/browser-bridge/pair",
            json={"op": "auto_pair", "workspace_id": LEGACY_PATH},
            headers=host_headers,
        )
        assert paired.status_code == 200, paired.text
        assert paired.json()["workspace_id"] == CONTEXT_ID


def test_pairing_survives_a_restart_before_focus_is_reported(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        _seed_alias(settings.database_path, LEGACY_PATH, CONTEXT_ID)
        started = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": CONTEXT_ID, "workspace_name": "Scoped"},
            headers=host_headers,
        )
        assert started.status_code == 200, started.text

    # A restarted sidecar keeps the stored session and forgets every live
    # signal: no resident session, and no window focus reported yet.
    with TestClient(create_app(settings)) as restarted:
        candidate = restarted.post("/v1/browser-bridge/pair", json={"op": "auto_pair_candidates"}, headers=host_headers)
        assert candidate.status_code == 200, candidate.text
        body = candidate.json()
        assert body["workspace_id"] == CONTEXT_ID
        assert body["has_session"] is False

        paired = restarted.post("/v1/browser-bridge/pair", json={"op": "auto_pair"}, headers=host_headers)
        assert paired.status_code == 200, paired.text
        assert paired.json()["workspace_id"] == CONTEXT_ID
        # The stored session still names the workspace, so the browser lane
        # never falls back to showing a raw context id.
        assert paired.json()["workspace_name"] == "Scoped"


def test_pairing_without_a_project_context_keeps_the_reported_workspace(
    tmp_path: Path,
    host_headers: dict[str, str],
) -> None:
    settings = _settings(tmp_path)
    with TestClient(create_app(settings)) as client:
        focus = client.post(
            "/v1/browser-bridge/action",
            json={"op": "host_focus", "workspace_id": OTHER_WORKSPACE_ID},
            headers=host_headers,
        )
        assert focus.status_code == 200, focus.text

        paired = client.post("/v1/browser-bridge/pair", json={"op": "auto_pair"}, headers=host_headers)
        assert paired.status_code == 200, paired.text
        assert paired.json()["workspace_id"] == OTHER_WORKSPACE_ID
