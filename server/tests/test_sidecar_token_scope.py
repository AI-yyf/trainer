"""The browser lane forwards this app's own instance token.

Two sidecars can live in one process (tests, tooling) while the environment
holds only one ``TRAINER_SIDECAR_TOKEN``. A lane reading the environment would
forward the last value written there, and the other app's guard would refuse
every proxied request. The token is taken from the app the request is on.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.requests import Request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.api.routes.browser_chat import _sidecar_token
from tests.client_fixtures import build_client


def _app(client: TestClient) -> FastAPI:
    application = client.app
    assert isinstance(application, FastAPI), "test client must wrap the Trainer FastAPI app"
    return application


def _forwarded_for(app: FastAPI) -> str:
    """The token the browser lane forwards for a request that arrives on `app`."""
    return _sidecar_token(
        Request(
            {
                "type": "http",
                "method": "GET",
                "path": "/browser/chat/bootstrap",
                "query_string": b"",
                "headers": [],
                "app": app,
            }
        )
    )


def test_the_lane_forwards_the_token_of_the_app_it_is_on(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "token-of-a")
    with build_client(tmp_path / "a", configure_provider=False) as client_a:
        monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "token-of-b")
        with build_client(tmp_path / "b", configure_provider=False) as client_b:
            # The environment now says "b"; app A was created with its own token.
            app_a = _app(client_a)
            app_b = _app(client_b)
            assert getattr(app_a.state, "instance_token", "") == "token-of-a"
            assert getattr(app_b.state, "instance_token", "") == "token-of-b"

            assert _forwarded_for(app_a) == "token-of-a"
            assert _forwarded_for(app_b) == "token-of-b"


def test_without_an_app_token_the_environment_is_still_read(monkeypatch) -> None:
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "env-only")
    bare = Request(
        {"type": "http", "method": "GET", "path": "/", "query_string": b"", "headers": [], "app": FastAPI()}
    )
    assert _sidecar_token(bare) == "env-only"


def test_a_paired_request_is_forwarded_with_the_app_token_across_two_apps(tmp_path: Path) -> None:
    """End to end: app A's lane proxies into app A's core routes, which accept
    A's token — not B's, however the environment reads."""
    with build_client(tmp_path / "a", configure_provider=False) as client_a:
        host = {"x-trainer-token": str(getattr(_app(client_a).state, "instance_token", ""))}
        previous = os.environ.get("TRAINER_SIDECAR_TOKEN")
        os.environ["TRAINER_SIDECAR_TOKEN"] = "some-other-token"
        try:
            started = client_a.post(
                "/session/start",
                json={"workspace_id": "ws-scope", "workspace_name": "Scope", "force_new_session": True},
                headers=host,
            )
            assert started.status_code == 200, started.text
            session_id = str(started.json()["session_id"])
            registered = client_a.post(
                "/browser/pair-code",
                json={
                    "code": "135790",
                    "expires_in": 600,
                    "session_id": session_id,
                    "workspace_id": "ws-scope",
                },
                headers=host,
            )
            assert registered.status_code == 200, registered.text
            paired = client_a.post("/browser/pair", json={"code": "135790"})
            auth = {"Authorization": f"Bearer {paired.json()['credential']}"}

            # The lane proxies in-process to the guarded core route.
            bootstrapped = client_a.get("/browser/chat/bootstrap", headers=auth)
        finally:
            if previous is None:
                os.environ.pop("TRAINER_SIDECAR_TOKEN", None)
            else:
                os.environ["TRAINER_SIDECAR_TOKEN"] = previous
    assert bootstrapped.status_code == 200, bootstrapped.text
    assert bootstrapped.json()["memory"]["workspace"]["workspace_id"] == "ws-scope"
