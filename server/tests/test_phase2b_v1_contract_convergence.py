"""Phase 2B regression tests: strongly-typed /v1/ API convergence and legacy route removal."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.models import ChatMessage
from app.main import create_app


def _client(tmp_path: Path) -> tuple[TestClient, dict[str, str], FastAPI]:
    app = create_app(Settings(data_dir=tmp_path / ".trainer" / "runtime"))
    token = getattr(app.state, "instance_token", None)
    headers = {"X-Trainer-Instance-Token": token} if token else {}
    return TestClient(app), headers, app


def test_deleted_legacy_session_routes_return_404_or_405(tmp_path: Path) -> None:
    client, headers, _app = _client(tmp_path)
    assert client.post("/session/fork", json={"session_id": "s1"}, headers=headers).status_code in {404, 405}
    assert client.get(f"/session/blobs/{'a' * 64}?workspace_id=ws", headers=headers).status_code in {404, 405}
    assert client.patch("/session/s1", json={"title": "x"}, headers=headers).status_code in {404, 405}
    assert client.delete("/session/s1?workspace_id=ws", headers=headers).status_code in {404, 405}


def test_v1_coach_fork_blob_tree_rename_delete_end_to_end(tmp_path: Path) -> None:
    client, headers, app = _client(tmp_path)
    rt = app.state.runtime
    src = rt.ensure_session("sess-main", workspace_id="ws-v1")
    src.snapshot.messages = [
        ChatMessage(id="m1", role="user", content="hello"),
        ChatMessage(id="m2", role="assistant", content="world"),
    ]
    rt.save_session_state(src.session_id)

    fork_resp = client.post(
        "/v1/coach/sessions/fork",
        json={"session_id": src.session_id, "workspace_id": src.workspace_id, "anchor_message_id": "m1"},
        headers=headers,
    )
    assert fork_resp.status_code == 200, fork_resp.text
    branch_id = fork_resp.json()["session_id"]

    tree_resp = client.get(
        f"/v1/coach/sessions/{branch_id}/tree",
        params={"workspace_id": src.workspace_id},
        headers=headers,
    )
    assert tree_resp.status_code == 200, tree_resp.text
    tree = tree_resp.json()
    assert tree["session_id"] == branch_id
    assert tree["active_leaf_id"] is not None
    assert [n["kind"] for n in tree["nodes"]] == ["branch_summary"]

    # Wrong workspace cannot read tree.
    assert (
        client.get(
            f"/v1/coach/sessions/{branch_id}/tree",
            params={"workspace_id": "ws-other"},
            headers=headers,
        ).status_code
        == 404
    )

    blob_id = rt.repository.store_turn_blob("lossless payload", workspace_id=src.workspace_id, session_id=src.session_id)
    blob_resp = client.get(f"/v1/coach/blobs/{blob_id}", params={"workspace_id": src.workspace_id}, headers=headers)
    assert blob_resp.status_code == 200
    assert blob_resp.json()["content"] == "lossless payload"

    rename_resp = client.patch(
        f"/v1/coach/sessions/{branch_id}",
        json={"workspace_id": src.workspace_id, "title": "Branch Alpha"},
        headers=headers,
    )
    assert rename_resp.status_code == 200
    rename_body = rename_resp.json()
    assert rename_body["session"]["title"] == "Branch Alpha"
    assert any(item["session_id"] == branch_id for item in rename_body["sessions"])

    del_resp = client.delete(
        f"/v1/coach/sessions/{branch_id}",
        params={"workspace_id": src.workspace_id, "active_session_id": branch_id},
        headers=headers,
    )
    assert del_resp.status_code == 200
    del_body = del_resp.json()
    assert del_body["deleted_session_id"] == branch_id
    assert del_body["active_session_id"] == src.session_id


def test_v1_openapi_contract_has_zero_untyped_json_responses_and_matches_disk(tmp_path: Path) -> None:
    _client_obj, _headers, app = _client(tmp_path)
    live_paths = app.openapi().get("paths", {})
    live_v1 = {p: ops for p, ops in live_paths.items() if str(p).startswith("/v1/")}

    repo_root = Path(__file__).resolve().parents[2]
    committed = json.loads((repo_root / "packages" / "contract" / "openapi.v1.json").read_text(encoding="utf-8"))
    assert set(live_v1.keys()) == set(committed["paths"].keys())

    for route_path, methods in committed["paths"].items():
        for method, op in methods.items():
            json_schema = op.get("responses", {}).get("200", {}).get("content", {}).get("application/json", {}).get("schema")
            if not json_schema:
                continue
            has_ref = isinstance(json_schema.get("$ref"), str) and bool(json_schema["$ref"])
            has_props = bool(json_schema.get("properties"))
            assert has_ref or has_props, f"Untyped 200 JSON schema on {method.upper()} {route_path}: {json_schema}"
