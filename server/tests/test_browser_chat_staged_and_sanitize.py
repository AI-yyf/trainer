"""Staged extension metadata reporting and browser payload sanitization checks."""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest
from fastapi import HTTPException
from test_browser_chat import _pair_browser, build_client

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

        status_res = client.get("/browser/status", headers=headers)
        assert status_res.status_code == 200, status_res.text
        status_body = status_res.json()
        assert status_body["staged_extension_version"] == "1.6.8"
        assert status_body["staged_extension_hash"] == "deadbeef1234567890abcdef"

        bootstrap_res = client.get("/v1/coach/snapshot?view=bootstrap", headers=headers)
        assert bootstrap_res.status_code == 200, bootstrap_res.text
        bootstrap_body = bootstrap_res.json()
        assert bootstrap_body["staged_extension_version"] == "1.6.8"
        assert bootstrap_body["staged_extension_hash"] == "deadbeef1234567890abcdef"
