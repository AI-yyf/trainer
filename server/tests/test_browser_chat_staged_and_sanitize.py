"""Staged extension metadata reporting and browser payload sanitization checks."""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest
from fastapi import HTTPException
from test_browser_chat import _pair_browser, _runtime, build_client

from app.features.browser_bridge.v1_bearer_sanitize import apply_browser_message_fields
from app.features.browser_bridge.v1_bearer_tables import USER_ACTION_FIELDS


def test_browser_profile_owner_id_immutable_and_image_limits_enforced() -> None:
    profile_fields = USER_ACTION_FIELDS["profile_put"]
    assert "owner_id" not in profile_fields
    assert "ownerId" not in profile_fields
    att_payload: dict[str, object] = {"message": "inspect"}
    with pytest.raises(HTTPException):
        apply_browser_message_fields(
            att_payload,
            {
                "attachments": [
                    {"kind": "image", "mime_type": "image/png", "data_base64": "not-valid-base64!!!"},
                    {
                        "kind": "image",
                        "mime_type": "image/png",
                        "data_base64": base64.b64encode(b"x" * 200_000).decode("ascii"),
                    },
                ]
            },
            runtime=None,
            workspace_id="ws",
            stream=False,
        )
    assert "attachments" not in att_payload


def test_browser_status_reports_staged_extension_version_and_hash(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sidecar runtime metadata surfaces the staged unpacked extension marker so
    development-mode browser installs can safely self-reload after VS Code syncs."""
    staged_dir = tmp_path / "staged-browser-capture"
    staged_dir.mkdir(parents=True)
    (staged_dir / "manifest.json").write_text(
        json.dumps({"manifest_version": 3, "version": "1.6.8"}),
        encoding="utf-8",
    )
    (staged_dir / "trainer-browser-capture.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "name": "trainer-capture",
                "version": "1.6.8",
                "fileCount": 12,
                "contentHash": "deadbeef1234567890abcdef",
            }
        ),
        encoding="utf-8",
    )
    monkeypatch.setenv("TRAINER_BROWSER_CAPTURE_INSTALL_DIR", str(staged_dir))

    with build_client(tmp_path) as client:
        credential = _pair_browser(client, "ws-staged-auto-reload")
        headers = {"Authorization": f"Bearer {credential}"}

        status_res = client.get("/v1/browser-bridge/status", headers=headers)
        assert status_res.status_code == 200, status_res.text
        status_body = status_res.json()
        assert status_body["staged_extension_version"] == "1.6.8"
        assert status_body["staged_extension_hash"] == "deadbeef1234567890abcdef"

        bootstrap_res = client.get("/v1/coach/snapshot?view=bootstrap", headers=headers)
        assert bootstrap_res.status_code == 200, bootstrap_res.text
        bootstrap_body = bootstrap_res.json()
        assert bootstrap_body["staged_extension_version"] == "1.6.8"
        assert bootstrap_body["staged_extension_hash"] == "deadbeef1234567890abcdef"


def test_a_chat_payload_cannot_move_a_registered_workspace_root(tmp_path: Path) -> None:
    """A chat payload may only confirm the root registered at session start, never replace it."""
    workspace_id = "workspace-chat-root-guard"
    real_root = tmp_path / "real-root"
    elsewhere = tmp_path / "elsewhere"
    real_root.mkdir()
    elsewhere.mkdir()

    with build_client(tmp_path) as client:
        started = client.post(
            "/v1/coach/sessions/action",
            json={
                "op": "start",
                "workspace_id": workspace_id,
                "workspace_name": "Root Guard",
                "workspace_path": str(real_root),
            },
        )
        assert started.status_code == 200, started.text
        session_id = str(started.json()["session_id"])
        runtime = _runtime(client)

        client.post(
            "/v1/coach/messages",
            json={
                "mode": "message",
                "session_id": session_id,
                "message": "hello",
                "workspace_path": str(elsewhere),
                "workspace_file_snapshot": {"root_path": str(elsewhere)},
            },
        )
        assert runtime.resolve_workspace_path(workspace_id) == str(real_root)

        client.post(
            "/v1/coach/messages",
            json={
                "mode": "message",
                "session_id": session_id,
                "message": "hello",
                "workspace_path": str(tmp_path / "real-root" / ".." / "real-root"),
            },
        )
        assert runtime.resolve_workspace_path(workspace_id) == str(real_root)

        moved = tmp_path / "moved-root"
        moved.mkdir()
        client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": "Root Guard", "workspace_path": str(moved)},
        )
        assert runtime.resolve_workspace_path(workspace_id) == str(moved)
