"""Recover/close must read their JSON body, not a required `request` query parameter.

Both request models used to be defined inside ``build_training_attempts_router()``.
Route-handler annotations are resolved from the module globals, so those names
stayed unresolved ForwardRefs: FastAPI fell back to a required ``request`` query
parameter and answered every JSON body with 422. The endpoints were unreachable
— passing ``?request=x`` did reach the handler, but with a string, and raised.

These tests exercise the behaviour the client actually depends on: re-entering a
card resumes the in-flight attempt, and closing retires it.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.main import create_app
from tests.client_fixtures import make_app_settings

WORKSPACE_ID = "ws-attempt-body"
CARD_ID = "card-attempt-body"


def _client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(make_app_settings(tmp_path)))


def _start(client: TestClient) -> str:
    started = client.post(
        "/v1/learning/training/attempts",
        json={"op": "start", "workspace_id": WORKSPACE_ID, "card_id": CARD_ID},
    )
    assert started.status_code == 200, started.text
    return str(started.json()["attempt"]["attempt_id"])


def test_recover_resumes_the_in_flight_attempt(tmp_path: Path) -> None:
    client = _client(tmp_path)
    attempt_id = _start(client)

    recovered = client.post(
        "/v1/learning/training/attempts",
        json={"op": "recover", "workspace_id": WORKSPACE_ID, "card_id": CARD_ID},
    )
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["attempt"]["attempt_id"] == attempt_id


def test_close_retires_the_attempt_so_recover_finds_nothing(tmp_path: Path) -> None:
    client = _client(tmp_path)
    attempt_id = _start(client)

    closed = client.post(
        "/v1/learning/training/attempts",
        json={"op": "close", "attempt_id": attempt_id, "workspace_id": WORKSPACE_ID},
    )
    assert closed.status_code == 200, closed.text

    recovered = client.post(
        "/v1/learning/training/attempts",
        json={"op": "recover", "workspace_id": WORKSPACE_ID, "card_id": CARD_ID},
    )
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["attempt"] is None


def test_missing_fields_are_reported_as_body_errors_not_query_errors(tmp_path: Path) -> None:
    client = _client(tmp_path)
    for op, payload in (
        ("recover", {"card_id": CARD_ID}),
        ("close", {"workspace_id": WORKSPACE_ID}),
    ):
        response = client.post("/v1/learning/training/attempts", json={"op": op, **payload})
        assert response.status_code == 422, response.text
        locations = {tuple(item["loc"]) for item in response.json()["detail"]}
        # The regression signature: FastAPI asking for a query parameter named
        # `request` instead of validating the body.
        assert ("query", "request") not in locations, locations
        assert any(location[0] == "body" for location in locations), locations


def test_openapi_declares_a_request_body_for_both_endpoints(tmp_path: Path) -> None:
    client = _client(tmp_path)
    spec = client.get("/openapi.json")
    assert spec.status_code == 200, spec.text
    paths = spec.json()["paths"]
    assert "requestBody" in paths["/v1/learning/training/attempts"]["post"]


def test_openapi_schema_builds_for_every_route(tmp_path: Path) -> None:
    """The whole route table must be introspectable, not just these two paths.

    FastAPI resolves a handler's annotations against the endpoint's module
    globals. A request model defined inside a router factory therefore stays an
    unresolved ForwardRef, and building the schema raises — which is how the
    recover/close regression was found. Any future endpoint with the same shape
    fails here, with the offending model named in the error.
    """
    client = _client(tmp_path)
    spec = client.get("/openapi.json")
    assert spec.status_code == 200, spec.text
    assert spec.json()["paths"], "the schema must describe at least one route"
