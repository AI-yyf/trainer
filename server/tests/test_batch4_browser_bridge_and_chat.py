"""Batch 4 regressions: Gitee/GitLab bridge kinds, Side Panel parity routes, and goal sync."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.models import CapabilityFlags, ProviderConfig
from app.features.browser_bridge.service import BrowserBridgeService, build_coach_draft_text
from app.llm.provider_service import ProviderService
from app.main import create_app
from tests.client_fixtures import make_app_settings
from tests.client_fixtures import runtime_of as _runtime


def _build_client(tmp_path: Path) -> TestClient:
    settings = make_app_settings(
        tmp_path,
        app_name="Trainer batch4",
        database_name="trainer-batch4.db",
        enable_network_fetch=False,
    )
    return TestClient(create_app(settings))


def _pair_browser(client: TestClient, workspace_id: str, code: str = "246810") -> str:
    started = client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": workspace_id, "workspace_name": "Batch4 Workspace"},
    )
    assert started.status_code == 200, started.text
    session_id = started.json()["session_id"]
    registered = client.post(
        "/v1/browser-bridge/action",
        json={"op": "pair_code", "code": code,
            "expires_in": 600,
            "session_id": session_id,
            "workspace_id": workspace_id,},
    )
    assert registered.status_code == 200, registered.text
    paired = client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": code})
    assert paired.status_code == 200, paired.text
    return str(paired.json()["credential"])


def test_browser_bridge_preserves_gitee_and_gitlab_source_kinds(tmp_path: Path) -> None:
    bridge = BrowserBridgeService(tmp_path)
    gitee_draft = bridge.enqueue_draft(
        workspace_id="ws-repo",
        selection="README section",
        url="https://gitee.com/acme/project",
        title="",
        source_kind="gitee_repo",
        client_id="bd-gitee-1",
    )
    gitlab_draft = bridge.enqueue_draft(
        workspace_id="ws-repo",
        selection="CI pipeline",
        url="https://gitlab.com/acme/group/project",
        title="",
        source_kind="gitlab_repo",
        client_id="bd-gitlab-1",
    )

    assert gitee_draft["ok"] is True
    assert gitlab_draft["ok"] is True
    assert gitee_draft["draft_id"]
    assert gitlab_draft["draft_id"]
    pending = bridge.pending_drafts("ws-repo")
    assert [entry["id"] for entry in pending] == [
        gitee_draft["draft_id"],
        gitlab_draft["draft_id"],
    ]
    assert [entry["source_kind"] for entry in pending] == ["gitee_repo", "gitlab_repo"]

    en_gitee = build_coach_draft_text(
        selection="README section",
        url="https://gitee.com/acme/project",
        source_kind="gitee_repo",
        language="en-US",
    )
    zh_gitlab = build_coach_draft_text(
        selection="CI pipeline",
        url="https://gitlab.com/acme/group/project",
        source_kind="gitlab_repo",
        language="zh-CN",
    )
    assert "Gitee repository" in en_gitee
    assert "GitLab 仓库" in zh_gitlab


def test_browser_chat_local_usage_and_skill_draft_parity(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "test-b4-host-token")
    workspace_id = "ws-batch4-parity"
    with _build_client(tmp_path) as client:
        # Both routes enforce bearer auth.
        assert client.get("/v1/learning/state?kind=insights_local_usage").status_code == 401
        assert client.post("/v1/providers/action", json={"op": "skill_draft", "description": "help"}).status_code == 401
        client.headers["x-trainer-token"] = "test-b4-host-token"

        credential = _pair_browser(client, workspace_id)
        headers = {"Authorization": f"Bearer {credential}"}

        # Read-only local usage insights.
        usage = client.get("/v1/learning/state?kind=insights_local_usage&window_days=14", headers=headers)
        assert usage.status_code == 200, usage.text
        usage_body = usage.json()
        assert usage_body["window_days"] == 14
        assert "total_events" in usage_body
        assert "daily" in usage_body

        # Validation on too-short description.
        bad_desc = client.post(
            "/v1/providers/action",
            headers=headers,
            json={"op": "skill_draft", "description": "x"},
        )
        assert bad_desc.status_code == 422

        # Unconfigured workspace provider returns 409 cleanly.
        no_provider = client.post(
            "/v1/providers/action",
            headers=headers,
            json={"op": "skill_draft", "description": "Guide me through debugging tests"},
        )
        assert no_provider.status_code == 409

        # Once workspace has a configured provider, skill draft succeeds without browser passing secrets.
        runtime = _runtime(client)
        provider_cfg = ProviderConfig(
            name="test-provider",
            baseUrl="https://api.example.com/v1",
            apiKeyRef="test.batch4.key",
            model="gpt-4.1-mini",
            capabilities=CapabilityFlags(chat=True, streaming=True),
        )
        runtime.remember_workspace_provider(
            workspace_id,
            provider_cfg,
            "test-server-only-token",
        )

        async def _fake_chat(self: ProviderService, *_: Any, **__: Any) -> str:
            return json.dumps(
                {
                    "trigger": "$debug-guide",
                    "title": "Debug Guide",
                    "detail": "Walk through reproducing and isolating a bug.",
                    "prompt": "Help the learner form a minimal reproduction before proposing fixes.",
                }
            )

        monkeypatch.setattr(ProviderService, "chat_completion", _fake_chat)

        draft_res = client.post(
            "/v1/providers/action",
            headers={**headers, "x-trainer-admission-mode": "browse"},
            json={"op": "skill_draft", "description": "Walk through reproducing and isolating a bug", "response_language": "en-US"},
        )
        assert draft_res.status_code == 200, draft_res.text
        draft_body = draft_res.json()
        assert draft_body["trigger"] == "$debug-guide"
        assert draft_body["source"] == "model"


def test_browser_chat_goal_start_and_complete_roundtrip(tmp_path: Path) -> None:
    workspace_id = "ws-batch4-goal"
    with _build_client(tmp_path) as client:
        credential = _pair_browser(client, workspace_id)
        headers = {"Authorization": f"Bearer {credential}"}

        started = client.post(
            "/v1/learning/goal/action",
            headers=headers,
            json={"action": "start", "title": "Understand async cancellation"},
        )
        assert started.status_code == 200, started.text
        assert started.json()["goal"]["title"] == "Understand async cancellation"

        boot_active = client.get("/v1/coach/snapshot?view=bootstrap", headers=headers)
        assert boot_active.status_code == 200, boot_active.text
        assert boot_active.json()["goal"]["title"] == "Understand async cancellation"
        assert boot_active.json()["goal"]["status"] == "active"

        completed = client.post(
            "/v1/learning/goal/action",
            headers=headers,
            json={"action": "complete"},
        )
        assert completed.status_code == 200, completed.text
        assert completed.json()["goal"]["status"] == "completed"

        boot_after = client.get("/v1/coach/snapshot?view=bootstrap", headers=headers)
        assert boot_after.status_code == 200, boot_after.text
        assert boot_after.json().get("goal") is None


def test_gitlab_nested_group_and_gitee_capture_canonical_and_version_check(
    tmp_path: Path,
) -> None:
    from app.core.models import ResourceRecord
    from app.features.library.resources.canonical import build_canonical_document
    from app.features.library.resources.capture import parse_source_repo
    from app.features.library.resources.version_check import compare_captured_source

    assert parse_source_repo("https://gitlab.com/org/team/repo") == (
        "gitlab_repo",
        "org/team",
        "repo",
        "https://gitlab.com/org/team/repo",
    )
    assert parse_source_repo("https://gitlab.com/org/team/repo/-/issues/5") == (
        "gitlab_repo",
        "org/team",
        "repo",
        "https://gitlab.com/org/team/repo",
    )
    assert parse_source_repo("https://gitlab.com/users/sign_in") is None
    assert parse_source_repo("https://gitee.com/acme/project.git") == (
        "gitee_repo",
        "acme",
        "project",
        "https://gitee.com/acme/project",
    )

    snapshot_md = (
        "---\n"
        "title: acme/project\n"
        "source: https://gitee.com/acme/project\n"
        "captured_at: 2026-12-02T00:00:00+00:00\n"
        "capture_kind: gitee_repo\n"
        "selection: false\n"
        "---\n\n"
        "# acme/project\n\n"
        "README body for gitee project.\n"
    )
    md_path = tmp_path / "gitee-project.md"
    md_path.write_text(snapshot_md, encoding="utf-8")
    canonical = build_canonical_document(
        md_path,
        resource_id="res-gitee",
    )
    assert canonical.source_url == "https://gitee.com/acme/project"

    record = ResourceRecord(
        id="res-gitee",
        name="acme/project",
        kind="markdown",
        source=str(md_path),
        tags=["trainer-capture:gitee_repo", "captured-from:https://gitee.com/acme/project"],
    )
    status, basis = compare_captured_source(
        record,
        "gitee_repo",
        snapshot_md,
        network_enabled=False,
    )
    assert status == "network_disabled"
    assert basis == "repository"

    gitlab_snapshot_md = snapshot_md.replace(
        "https://gitee.com/acme/project",
        "https://gitlab.com/org/team/repo",
    ).replace("capture_kind: gitee_repo", "capture_kind: gitlab_repo")
    gitlab_record = ResourceRecord(
        id="res-gitlab",
        name="org/team/repo",
        kind="markdown",
        source=str(md_path),
        tags=["trainer-capture:gitlab_repo", "captured-from:https://gitlab.com/org/team/repo"],
    )
    gl_status, gl_basis = compare_captured_source(
        gitlab_record,
        "gitlab_repo",
        gitlab_snapshot_md,
        network_enabled=False,
    )
    assert gl_status == "network_disabled"
    assert gl_basis == "repository"
