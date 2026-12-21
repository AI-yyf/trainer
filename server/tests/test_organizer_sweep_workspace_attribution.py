"""An event-driven organizer sweep must index the workspace that received the upload.

The upload route used to notify the organizer without naming a workspace, so the
pass resolved the runtime's "current" workspace (the latest session's) instead
of the one the learner uploaded into. A resource uploaded into any other
workspace stayed ``pending`` until some unrelated event happened to sweep it.
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api import runtime_resource_organizer as organizer_module
from app.main import create_app
from tests.client_fixtures import make_app_settings

LATEST_WORKSPACE_ID = "ws-latest-session"
UPLOAD_WORKSPACE_ID = "ws-upload-target"


def _settings(data_dir: Path) -> Any:
    return make_app_settings(
        data_dir,
        app_name="Trainer organizer attribution",
        database_name="trainer-organizer-attribution.db",
    )


def _upload(client: TestClient, workspace_id: str, name: str) -> dict[str, Any]:
    response = client.post(
        "/v1/library/resources/upload",
        json={
            "workspace_id": workspace_id,
            "kind": "markdown",
            "name": name,
            "source": f"notes/{name}.md",
            "content": f"# {name}\n\nThe rotation guard runs before the retry queue drains.",
            "source_type": "file",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def _index_status(runtime: Any, workspace_id: str, resource_id: str) -> str:
    listed = runtime.repository.list_resources(workspace_id)
    return next(item for item in listed if item.id == resource_id).index_status


def _wait_for_sweep_task(runtime: Any) -> None:
    deadline = time.monotonic() + 60.0
    while time.monotonic() < deadline:
        task = runtime._organizer_sweep_task
        if task is not None and task.done():
            return
        time.sleep(0.01)
    raise AssertionError("the event organizer sweep never finished")


def test_upload_sweep_indexes_the_uploading_workspace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(organizer_module, "BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS", 0.05)
    app = create_app(_settings(tmp_path / "data"))
    runtime = app.state.runtime
    with TestClient(app) as client:
        # The latest session belongs to another workspace, so a sweep that
        # resolves "the current workspace" would never see the upload below.
        client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": LATEST_WORKSPACE_ID, "workspace_name": "Latest"},
        )
        record = _upload(client, UPLOAD_WORKSPACE_ID, "Rotation guard notes")
        assert record["index_status"] == "pending"
        _wait_for_sweep_task(runtime)

    assert _index_status(runtime, UPLOAD_WORKSPACE_ID, record["id"]) == "indexed"


def test_one_flight_sweeps_every_requested_workspace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(organizer_module, "BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS", 0.05)
    app = create_app(_settings(tmp_path / "data"))
    runtime = app.state.runtime
    client = TestClient(app)
    client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": LATEST_WORKSPACE_ID, "workspace_name": "Latest"},
    )
    first = _upload(client, "ws-first", "First notes")
    second = _upload(client, "ws-second", "Second notes")

    async def scenario() -> None:
        runtime.bind_organizer_loop(asyncio.get_running_loop())
        runtime.request_organizer_sweep("ws-first")
        runtime.request_organizer_sweep("ws-second")
        # request_organizer_sweep() hops through call_soon_threadsafe, so the
        # task attribute is set on a later turn of this loop.
        for _ in range(100):
            if runtime._organizer_sweep_task is not None:
                break
            await asyncio.sleep(0.01)
        for _ in range(4):
            task = runtime._organizer_sweep_task
            if task is None:
                break
            await asyncio.wait_for(task, timeout=60)
            if runtime._organizer_sweep_task is task:
                break
        assert runtime._organizer_sweep_pending is False

    asyncio.run(scenario())

    assert _index_status(runtime, "ws-first", first["id"]) == "indexed"
    assert _index_status(runtime, "ws-second", second["id"]) == "indexed"
