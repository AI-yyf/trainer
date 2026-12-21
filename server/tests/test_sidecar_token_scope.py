"""Verify `/v1/` never forges `x-trainer-token` and enforces Bearer boundaries."""

from __future__ import annotations

import os
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from tests.client_fixtures import build_client


def _app(client: TestClient) -> FastAPI:
    application = client.app
    assert isinstance(application, FastAPI), "test client must wrap the Trainer FastAPI app"
    return application


def test_paired_apps_keep_independent_tokens_and_never_forge_host_token(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "token-of-a")
    with build_client(tmp_path / "a", configure_provider=False) as client_a:
        monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "token-of-b")
        with build_client(tmp_path / "b", configure_provider=False) as client_b:
            app_a = _app(client_a)
            app_b = _app(client_b)
            assert getattr(app_a.state, "instance_token", "") == "token-of-a"
            assert getattr(app_b.state, "instance_token", "") == "token-of-b"

            # Without X-Trainer-Token, auto_pair and auto_pair_candidates must stay refused (403).
            for op in ("auto_pair", "auto_pair_candidates"):
                refused = client_a.post(
                    "/v1/browser-bridge/pair",
                    json={"op": op},
                    headers={"Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop"},
                )
                assert refused.status_code == 403, (op, refused.status_code, refused.text)


def test_paired_v1_bootstrap_works_across_env_change_and_evaluate_stays_non_code(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path / "a", configure_provider=False) as client_a:
        host = {"x-trainer-token": str(getattr(_app(client_a).state, "instance_token", ""))}
        previous = os.environ.get("TRAINER_SIDECAR_TOKEN")
        os.environ["TRAINER_SIDECAR_TOKEN"] = "some-other-token"
        try:
            started = client_a.post(
                "/v1/coach/sessions/action",
                json={"op": "start", "workspace_id": "ws-scope", "workspace_name": "Scope", "force_new_session": True},
                headers=host,
            )
            assert started.status_code == 200, started.text
            session_id = str(started.json()["session_id"])
            registered = client_a.post(
                "/v1/browser-bridge/action",
                json={
                    "op": "pair_code",
                    "code": "135790",
                    "expires_in": 600,
                    "session_id": session_id,
                    "workspace_id": "ws-scope",
                },
                headers=host,
            )
            assert registered.status_code == 200, registered.text
            paired = client_a.post("/v1/browser-bridge/pair", json={"op": "pair", "code": "135790"})
            assert paired.status_code == 200, paired.text
            auth = {"Authorization": f"Bearer {paired.json()['credential']}"}

            bootstrapped = client_a.get("/v1/coach/snapshot?view=bootstrap", headers=auth)
            assert bootstrapped.status_code == 200, bootstrapped.text
            assert bootstrapped.json()["memory"]["workspace"]["workspace_id"] == "ws-scope"

            # Non-code snippet evaluation is permitted on Bearer lane.
            allowed_eval = client_a.post(
                "/v1/verify/evaluate",
                json={
                    "target": "snippet",
                    "non_code_submission": True,
                    "language_id": "markdown",
                    "content": "Theorem proof sketch with clear base case.",
                },
                headers=auth,
            )
            assert allowed_eval.status_code == 200, allowed_eval.text

            # Arbitrary file or code evaluation stays strictly refused on Bearer lane.
            denied_file = client_a.post(
                "/v1/verify/evaluate",
                json={"target": "current_file", "non_code_submission": True, "language_id": "markdown", "content": "x"},
                headers=auth,
            )
            assert denied_file.status_code == 403, denied_file.text

            denied_py = client_a.post(
                "/v1/verify/evaluate",
                json={"target": "snippet", "non_code_submission": True, "language_id": "python", "content": "print(1)"},
                headers=auth,
            )
            assert denied_py.status_code == 403, denied_py.text
        finally:
            if previous is None:
                os.environ.pop("TRAINER_SIDECAR_TOKEN", None)
            else:
                os.environ["TRAINER_SIDECAR_TOKEN"] = previous
