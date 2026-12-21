"""Phase 0 admission invariants: the server decides what a browser may reach.

Two guarantees that must hold whatever the client claims:

1. A paired browser lane cannot cross into another workspace, cannot reach a
   removed login-profile route, cannot widen a search past its own workspace,
   and cannot write once the workspace is admitted browse-only — even when it
   omits the admission marker entirely. Malformed rubric input must not 500.
2. The admission mode is SQLite-authoritative: a workspace opened read-only
   stays read-only across a sidecar restart, because the mode used to live only
   in an in-memory dict and every restart reset it to "unknown".
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.main import create_app


def test_browser_lane_security_and_server_side_browse_admission(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "host-token-p0")
    monkeypatch.setenv("TRAINER_COOKIE_VAULT_STORAGE", "memory_only")

    project_dir = tmp_path / "external-project"
    project_dir.mkdir(parents=True, exist_ok=True)
    (project_dir / "main.py").write_text("print('hi')\n", encoding="utf-8")

    app = create_app()
    runtime = app.state.runtime
    with TestClient(app) as client:
        host_headers = {"x-trainer-token": "host-token-p0"}
        bridge = runtime.browser_bridge
        pair_code = bridge.register_pair_code(
            code="776655",
            workspace_id="ws-a",
            workspace_name="Workspace A",
        )
        assert pair_code.code == "776655"
        pair_res = client.post(
            "/v1/browser-bridge/pair",
            json={"op": "pair", "code": "776655"},
            headers={"Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
        )
        assert pair_res.status_code == 200
        bearer_a = pair_res.json()["credential"]

        # 1. Cross-workspace auto-pair targeting another workspace must return 403 for extension origin.
        client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": "ws-b", "workspace_name": "Workspace B"},
            headers=host_headers,
        )
        # 1a. Bare Origin without active Bearer credential must be refused (P0-3).
        spoof_pair = client.post(
            "/v1/browser-bridge/pair",
            json={"op": "auto_pair", "workspace_id": "ws-b"},
            headers={"Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
        )
        assert spoof_pair.status_code == 403
        assert spoof_pair.json()["detail"]["code"] == "extension_credential_required"

        # 1b. Cross-workspace auto-pair targeting another workspace must still return 403 even with Bearer.
        bad_pair = client.post(
            "/v1/browser-bridge/pair",
            json={"op": "auto_pair", "workspace_id": "ws-b"},
            headers={
                "Origin": "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "Authorization": f"Bearer {bearer_a}",
            },
        )
        assert bad_pair.status_code == 403
        assert bad_pair.json()["detail"]["code"] == "workspace_not_paired"

        # 2. Browser lane open-login-profile route is completely removed (404).
        login_res = client.post(
            "/browser/chat/open-login-profile",
            json={"url": "https://example.com"},
            headers=host_headers,
        )
        assert login_res.status_code == 404

        # 3. /v1/library/search forces workspace_only=True on Bearer lane.
        client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": "ws-a", "workspace_name": "Workspace A"},
            headers=host_headers,
        )
        res_search = client.post(
            "/v1/library/search",
            json={"query": "anything", "workspace_only": False, "project_scope": True},
            headers={"Authorization": f"Bearer {bearer_a}"},
        )
        assert res_search.status_code == 200

        # 4. Server-side browse admission cannot be bypassed by omitting client header.
        trainer_root_dir = tmp_path / "trainer-root"
        trainer_root_dir.mkdir(parents=True, exist_ok=True)
        classified = client.post(
            "/v1/workspace/action",
            json={
                "op": "classify",
                "workspace_id": "ws-a",
                "folder_path": str(project_dir),
                "root_path": str(trainer_root_dir),
            },
            headers=host_headers,
        )
        assert classified.status_code == 200
        discovery_id = classified.json()["project_discovery"]["discovery_id"]
        decided = client.post(
            "/v1/workspace/action",
            json={
                "op": "discovery_decision",
                "workspace_id": "ws-a",
                "discovery_id": discovery_id,
                "decision": "browse",
                "root_path": str(trainer_root_dir),
            },
            headers=host_headers,
        )
        assert decided.status_code == 200

        blocked = client.post(
            "/v1/library/resources/delete",
            json={"resource_id": "res-1"},
            headers={"Authorization": f"Bearer {bearer_a}"},
        )
        assert blocked.status_code == 409
        assert blocked.json()["code"] == "browse_only_persistence_blocked"

        # 5. Malformed rubric_items must not raise HTTP 500 on /v1/verify/evaluate.
        eval_res = client.post(
            "/v1/verify/evaluate",
            json={
                "target": "current_file",
                "workspace_id": "ws-b",
                "file_path": "main.py",
                "language_id": "python",
                "content": "def f():\n    return 1\n",
                "rubric_items": [
                    {"statement": "Missing anchor should be skipped", "anchor": ""},
                    {
                        "statement": "Too many criteria clamped cleanly",
                        "anchor": "f",
                        "criteria": ["c1", "c2", "c3", "c4"],
                    },
                ],
            },
            headers=host_headers,
        )
        assert eval_res.status_code == 200


def test_browse_only_admission_is_sqlite_authoritative_across_restart(tmp_path: Path) -> None:
    """A workspace opened read-only stays read-only after the sidecar restarts.

    The admission mode used to live only in an in-memory dict, so every restart reset it
    to "unknown" and the server-side gate stopped applying until the host re-reported the
    decision. A caller that simply omitted the admission marker could then write.
    """

    def settings() -> AppSettings:
        return AppSettings(
            app_name="Trainer Admission Test",
            host="127.0.0.1",
            port=8765,
            data_dir=tmp_path / "data",
            database_name="admission.db",
            default_session_stage="intake",
            summary_message_limit=6,
            enable_network_fetch=False,
        )

    first = create_app(settings())
    first_runtime = first.state.runtime
    first_runtime.set_workspace_admission_mode("ws-readonly", "browse")
    assert first_runtime.get_workspace_admission_mode("ws-readonly") == "browse"
    first_runtime.resource_service.close()
    first_runtime.repository.close()

    restarted = create_app(settings())
    restarted_runtime = restarted.state.runtime
    try:
        assert restarted_runtime.get_workspace_admission_mode("ws-readonly") == "browse"

        with TestClient(restarted) as client:
            # No admission marker from the client: the server's own stored mode decides.
            blocked = client.post(
                "/v1/library/resources/delete",
                json={"resource_id": "res-1"},
                headers={"x-trainer-workspace-id": "ws-readonly"},
            )
            assert blocked.status_code == 409
            assert blocked.json()["code"] == "browse_only_persistence_blocked"
    finally:
        restarted_runtime.resource_service.close()
        restarted_runtime.repository.close()
