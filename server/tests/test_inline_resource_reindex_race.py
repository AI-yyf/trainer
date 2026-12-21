"""Regression tests for re-indexing inline uploads after canonical cleanup / organizer sweep race.

Once an inline upload is indexed and materialized into canonical Markdown,
``discard_managed_inline_source`` intentionally unlinks the temporary file under
``inline-resources/<workspace>/`` while keeping ``resource.source`` for metadata.
Both an explicit re-index and a background organizer sweep racing ahead of
``POST /resource/index`` must succeed cleanly (HTTP 200) using the preserved
canonical document without wiping extracted assets.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.core.config import Settings
from app.features.library.resources.canonical_store import assets_dir_for
from app.main import create_app

NOTE_BODY = "# VSIX Reopen Resource\n\nKeep the installed extension authoritative.\n"


def _create_test_app(tmp_path: Path, *, bound_library: bool = False) -> tuple[Any, Any]:
    data_dir = (
        tmp_path / "Library Root" / ".trainer" / "runtime"
        if bound_library
        else tmp_path / "globalStorage" / "sidecar"
    )
    app = create_app(Settings(data_dir=data_dir))
    return app, app.state.runtime


def _client(app: Any) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1:8765")


@pytest.mark.parametrize("bound_library", [False, True])
async def test_reindex_inline_upload_after_organizer_sweep_succeeds(
    tmp_path: Path, bound_library: bool
) -> None:
    """Reproduces the Windows VSIX E2E race: organizer sweep runs between /upload and /index."""
    app, runtime = _create_test_app(tmp_path, bound_library=bound_library)
    workspace_id = f"trainer-vsix-reopen-new-{int(bound_library)}"
    async with _client(app) as client:
        started = await client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id,
                "workspace_name": workspace_id,},
        )
        assert started.status_code == 200, started.text

        uploaded = await client.post(
            "/v1/library/resources/upload",
            json={
                "workspace_id": workspace_id,
                "kind": "markdown",
                "name": "VSIX Reopen Resource",
                "source": "vsix-reopen-resource.md",
                "content": NOTE_BODY,
                "source_type": "file",
                "tags": ["vsix-e2e", "reopen"],
            },
        )
        assert uploaded.status_code == 200, uploaded.text
        resource_id = str(uploaded.json()["id"])

        # Background organizer completes first and discards the temporary inline file.
        organized = await runtime.organize_pending_resources_once(workspace_id)
        assert organized == 1

        after_sweep = runtime.repository.get_resource(workspace_id, resource_id)
        assert after_sweep is not None
        assert after_sweep.canonical_markdown_path
        assert not Path(str(after_sweep.source)).exists()

        # Explicit POST /resource/index immediately afterwards must still succeed (200 OK).
        indexed = await client.post(
            "/v1/library/resources/action",
            json={"op": "index", "workspace_id": workspace_id, "resource_id": resource_id},
        )
        assert indexed.status_code == 200, indexed.text
        payload = indexed.json()
        assert payload["index_status"] == "indexed"
        assert payload["parse_status"] == "parsed"
        assert payload["canonical_markdown_path"] == after_sweep.canonical_markdown_path
        assert payload["source"] == after_sweep.source
    runtime.resource_service.close()


async def test_explicit_reindex_preserves_extracted_canonical_assets(tmp_path: Path) -> None:
    """Re-indexing an already-canonicalized inline resource keeps extracted asset files intact."""
    app, runtime = _create_test_app(tmp_path, bound_library=True)
    workspace_id = "ws-reindex-assets"
    async with _client(app) as client:
        started = await client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        assert started.status_code == 200, started.text

        uploaded = await client.post(
            "/v1/library/resources/upload",
            json={
                "workspace_id": workspace_id,
                "kind": "markdown",
                "name": "Diagram Note",
                "source": "diagram-note.md",
                "content": "# Diagram Note\n\n![diagram](assets/fig1.png)\n",
                "source_type": "file",
            },
        )
        assert uploaded.status_code == 200, uploaded.text
        resource_id = str(uploaded.json()["id"])

        first_index = await client.post(
            "/v1/library/resources/action",
            json={"op": "index", "workspace_id": workspace_id, "resource_id": resource_id},
        )
        assert first_index.status_code == 200, first_index.text

        writable_root = runtime.resource_service._canonical_writable_root(workspace_id)
        asset_dir = assets_dir_for(writable_root, resource_id)
        asset_dir.mkdir(parents=True, exist_ok=True)
        asset_file = asset_dir / "fig1.png"
        asset_file.write_bytes(b"fake-png-bytes")

        second_index = await client.post(
            "/v1/library/resources/action",
            json={"op": "index", "workspace_id": workspace_id, "resource_id": resource_id},
        )
        assert second_index.status_code == 200, second_index.text
        assert asset_file.is_file()
        assert asset_file.read_bytes() == b"fake-png-bytes"
    runtime.resource_service.close()


async def test_concurrent_organizer_and_explicit_index_never_return_400(tmp_path: Path) -> None:
    """Concurrent background sweep and explicit POST /resource/index serialize cleanly."""
    app, runtime = _create_test_app(tmp_path, bound_library=False)
    workspace_id = "ws-concurrent-index"
    async with _client(app) as client:
        started = await client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id},
        )
        assert started.status_code == 200, started.text

        uploaded = await client.post(
            "/v1/library/resources/upload",
            json={
                "workspace_id": workspace_id,
                "kind": "markdown",
                "name": "Concurrent Note",
                "source": "concurrent.md",
                "content": NOTE_BODY,
                "source_type": "file",
            },
        )
        assert uploaded.status_code == 200, uploaded.text
        resource_id = str(uploaded.json()["id"])

        sweep_result, index_response = await asyncio.gather(
            runtime.organize_pending_resources_once(workspace_id),
            client.post(
                "/v1/library/resources/action",
                json={"op": "index", "workspace_id": workspace_id, "resource_id": resource_id},
            ),
        )
        assert sweep_result in (0, 1)
        assert index_response.status_code == 200, index_response.text
        assert index_response.json()["index_status"] == "indexed"
    runtime.resource_service.close()
