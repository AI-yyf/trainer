"""Tests for real-time staged browser-extension sync (host signal + SSE disk watch)."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import httpx
import pytest

from app.core.config import AppSettings
from app.features.browser_bridge.extension_sync import read_staged_extension_metadata
from app.main import create_app


def _make_settings(tmp_path: Path) -> AppSettings:
    return AppSettings(
        app_name="Trainer Browser Extension Sync Test",
        host="127.0.0.1",
        port=8765,
        data_dir=tmp_path,
        database_name="trainer-browser-sync.db",
        default_session_stage="intake",
        summary_message_limit=6,
        enable_network_fetch=False,
    )


def _write_staged_marker(capture_dir: Path, *, version: str, content_hash: str) -> None:
    capture_dir.mkdir(parents=True, exist_ok=True)
    marker = {
        "schemaVersion": 1,
        "name": "trainer-capture",
        "version": version,
        "fileCount": 12,
        "contentHash": content_hash,
    }
    tmp = capture_dir / ".trainer-browser-capture.json.tmp"
    tmp.write_text(json.dumps(marker, indent=2), encoding="utf-8")
    tmp.replace(capture_dir / "trainer-browser-capture.json")


def _parse_sse_frames(raw_sse: str) -> list[tuple[str, dict[str, object]]]:
    frames: list[tuple[str, dict[str, object]]] = []
    current_event = "message"
    for line in raw_sse.splitlines():
        if line.startswith("event: "):
            current_event = line[len("event: ") :].strip()
        elif line.startswith("data: "):
            parsed = json.loads(line[len("data: ") :])
            if isinstance(parsed, dict):
                frames.append((current_event, parsed))
    return frames


def test_read_staged_extension_metadata_detects_atomic_inode_swap(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    capture_dir = tmp_path / "browser-capture"
    monkeypatch.setenv("TRAINER_BROWSER_CAPTURE_INSTALL_DIR", str(capture_dir))

    assert read_staged_extension_metadata(force=True) == {}

    _write_staged_marker(capture_dir, version="1.6.7", content_hash="aaaa1111bbbb2222")
    assert read_staged_extension_metadata() == {
        "staged_extension_version": "1.6.7",
        "staged_extension_hash": "aaaa1111bbbb2222",
    }

    # Same byte length atomic swap must still invalidate stat cache via inode/mtime.
    _write_staged_marker(capture_dir, version="1.6.7", content_hash="cccc3333dddd4444")
    assert read_staged_extension_metadata() == {
        "staged_extension_version": "1.6.7",
        "staged_extension_hash": "cccc3333dddd4444",
    }


def test_extension_staged_host_signal_enforces_token_and_pushes_realtime_sse(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id = "ws-ext-sync-push"
    host_token = "host-sync-token-secret"
    host_headers = {"x-trainer-token": host_token}
    capture_dir = tmp_path / "staged-capture"
    _write_staged_marker(capture_dir, version="1.6.7", content_hash="hash-v167")

    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_token)
    monkeypatch.setenv("TRAINER_BROWSER_CAPTURE_INSTALL_DIR", str(capture_dir))

    app = create_app(_make_settings(tmp_path))

    async def _exercise() -> None:
        transport = httpx.ASGITransport(app=app, client=("127.0.0.1", 52100))
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://127.0.0.1:8765",
            timeout=None,
        ) as client:
            # Host boundary: unauthenticated signal must be refused with 401.
            unauth = await client.post("/v1/browser-bridge/action", json={"op": "extension_staged", "version": "1.6.8"})
            assert unauth.status_code == 401, unauth.text

            started = await client.post(
                "/v1/coach/sessions/action",
                headers=host_headers,
                json={"op": "start", "workspace_id": workspace_id, "workspace_name": "Sync Demo"},
            )
            assert started.status_code == 200, started.text
            session_id = started.json()["session_id"]

            reg = await client.post(
                "/v1/browser-bridge/action",
                headers=host_headers,
                json={"op": "pair_code", "code": "trbp-1234567890abcdef1234567890abcdef",
                    "expires_in": 600,
                    "session_id": session_id,
                    "workspace_id": workspace_id,},
            )
            assert reg.status_code == 200, reg.text
            paired = await client.post(
                "/v1/browser-bridge/pair",
                json={"op": "pair", "code": "trbp-1234567890abcdef1234567890abcdef"},
            )
            assert paired.status_code == 200, paired.text
            browser_headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

            # Initial snapshot carries staged metadata.
            snap_resp = await client.get(
                "/v1/browser-bridge/events/stream",
                headers=browser_headers,
                params={"channel": "chat", "once": "true"},
            )
            assert snap_resp.status_code == 200, snap_resp.text
            snap_frames = _parse_sse_frames(snap_resp.text)
            assert len(snap_frames) == 1
            assert snap_frames[0][0] == "snapshot"
            assert snap_frames[0][1]["staged_extension_version"] == "1.6.7"
            assert snap_frames[0][1]["staged_extension_hash"] == "hash-v167"

            async def _trigger_host_update() -> None:
                await asyncio.sleep(0.05)
                _write_staged_marker(capture_dir, version="1.6.8", content_hash="hash-v168")
                signaled = await client.post(
                    "/v1/browser-bridge/action",
                    headers=host_headers,
                    json={"op": "extension_staged", "version": "1.6.8", "content_hash": "hash-v168"},
                )
                assert signaled.status_code == 200, signaled.text
                assert signaled.json()["staged_extension_version"] == "1.6.8"
                assert signaled.json()["staged_extension_hash"] == "hash-v168"

            producer = asyncio.create_task(_trigger_host_update())
            async with client.stream(
                "GET",
                "/v1/browser-bridge/events/stream",
                headers=browser_headers,
                params={"channel": "chat", "max_events": 1, "staged_poll_seconds": 5.0},
            ) as stream_resp:
                assert stream_resp.status_code == 200
                raw_sse = (await asyncio.wait_for(stream_resp.aread(), timeout=10.0)).decode("utf-8")
            await producer

            frames = _parse_sse_frames(raw_sse)
            assert len(frames) == 2, frames
            assert frames[0][0] == "snapshot"
            assert frames[0][1]["staged_extension_version"] == "1.6.7"
            assert frames[1][0] == "workspace_event"
            assert frames[1][1]["kind"] == "staged_extension_updated"
            assert frames[1][1]["staged_extension_version"] == "1.6.8"
            assert frames[1][1]["staged_extension_hash"] == "hash-v168"

    try:
        asyncio.run(asyncio.wait_for(_exercise(), timeout=30.0))
    finally:
        app.state.runtime.resource_service.close()


def test_chat_events_stream_detects_disk_change_without_host_push(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id = "ws-ext-sync-disk"
    capture_dir = tmp_path / "staged-disk-watch"
    _write_staged_marker(capture_dir, version="1.6.7", content_hash="hash-aaa")
    monkeypatch.setenv("TRAINER_BROWSER_CAPTURE_INSTALL_DIR", str(capture_dir))

    app = create_app(_make_settings(tmp_path))

    async def _exercise() -> None:
        transport = httpx.ASGITransport(app=app, client=("127.0.0.1", 52101))
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://127.0.0.1:8765",
            timeout=None,
        ) as client:
            started = await client.post(
                "/v1/coach/sessions/action",
                json={"op": "start", "workspace_id": workspace_id, "workspace_name": "Disk Watch"},
            )
            assert started.status_code == 200, started.text
            reg = await client.post(
                "/v1/browser-bridge/action",
                json={"op": "pair_code", "code": "trbp-abcdef1234567890abcdef1234567890",
                    "expires_in": 600,
                    "workspace_id": workspace_id,},
            )
            assert reg.status_code == 200, reg.text
            paired = await client.post(
                "/v1/browser-bridge/pair",
                json={"op": "pair", "code": "trbp-abcdef1234567890abcdef1234567890"},
            )
            assert paired.status_code == 200, paired.text
            browser_headers = {"Authorization": f"Bearer {paired.json()['credential']}"}

            async def _swap_disk_only() -> None:
                await asyncio.sleep(0.06)
                # Same version, updated bundle hash — no host POST call.
                _write_staged_marker(capture_dir, version="1.6.7", content_hash="hash-bbb")

            producer = asyncio.create_task(_swap_disk_only())
            async with client.stream(
                "GET",
                "/v1/browser-bridge/events/stream",
                headers=browser_headers,
                params={"channel": "chat", "max_events": 1, "staged_poll_seconds": 0.05},
            ) as stream_resp:
                assert stream_resp.status_code == 200
                raw_sse = (await asyncio.wait_for(stream_resp.aread(), timeout=10.0)).decode("utf-8")
            await producer

            frames = _parse_sse_frames(raw_sse)
            assert len(frames) == 2, frames
            assert frames[0][0] == "snapshot"
            assert frames[0][1]["staged_extension_hash"] == "hash-aaa"
            assert frames[1][0] == "workspace_event"
            assert frames[1][1]["kind"] == "staged_extension_updated"
            assert frames[1][1]["staged_extension_version"] == "1.6.7"
            assert frames[1][1]["staged_extension_hash"] == "hash-bbb"

    try:
        asyncio.run(asyncio.wait_for(_exercise(), timeout=30.0))
    finally:
        app.state.runtime.resource_service.close()
