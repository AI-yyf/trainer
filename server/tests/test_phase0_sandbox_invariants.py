"""Phase 0 sandbox invariants: the library lane must not lose or destroy files.

1. ``include_trash`` must walk every nested bucket directory. An early ``break``
   on the first directory hid every later ``.trash/<timestamp>-<id>/`` bucket,
   so a deleted note simply disappeared from the learner's own trash listing.
2. ``remove_resource`` must tolerate a linked sibling whose files are already
   gone, and must never delete a shared ``assets/`` directory that a surviving
   resource still references.
"""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.core.models import ResourceRecord as ApiResourceRecord
from app.features.library.sandbox.service import SandboxService
from app.llm.tool_handlers.organization_and_sandbox import _handle_list_sandbox
from app.llm.tool_primitives import ToolContext


@pytest.mark.asyncio
async def test_library_list_files_include_trash_traverses_nested_bucket_dirs(tmp_path: Path) -> None:
    svc = SandboxService(tmp_path)
    sandbox_root = svc.ensure_workspace_root("ws-trash")
    trashed = sandbox_root / ".trash" / "20261210-1" / "notes" / "lesson.md"
    trashed.parent.mkdir(parents=True, exist_ok=True)
    trashed.write_text("# Deleted note\n", encoding="utf-8")

    class _DummyRuntime:
        sandbox_service = svc

        def resolve_workspace_path(self, workspace_id: str) -> None:
            del workspace_id
            return None

    ctx = ToolContext(
        runtime=_DummyRuntime(),
        workspace_id="ws-trash",
        extra={},
    )
    res = await _handle_list_sandbox(ctx, {"include_trash": True})
    assert res["ok"] is True
    trash_paths = [entry["path"] for entry in res.get("items", []) if entry.get("trashed")]
    assert ".trash/20261210-1/notes/lesson.md" in trash_paths


def test_sandbox_remove_resource_handles_missing_sibling_and_preserves_shared_assets(
    tmp_path: Path,
) -> None:
    svc = SandboxService(tmp_path)
    root = svc.ensure_operation_root("ws-del")
    shared_md = root / "articles" / "guide.md"
    shared_md.parent.mkdir(parents=True, exist_ok=True)
    shared_md.write_text("# Guide\n![img](assets/guide/fig.png)\n", encoding="utf-8")
    shared_asset = shared_md.parent / "assets" / "guide" / "fig.png"
    shared_asset.parent.mkdir(parents=True, exist_ok=True)
    shared_asset.write_bytes(b"png-bytes")
    now_iso = datetime.now(UTC).isoformat()

    orphan_target = ApiResourceRecord(
        id="res-target",
        kind="markdown",
        name="guide-a",
        source="articles/guide.md",
        canonical_markdown_path="articles/guide.md",
        fetched_at=now_iso,
    )
    linked_shared = ApiResourceRecord(
        id="res-shared",
        kind="markdown",
        name="guide-b",
        source="articles/guide.md",
        canonical_markdown_path="articles/guide.md",
        fetched_at=now_iso,
    )
    linked_missing = ApiResourceRecord(
        id="res-missing",
        kind="markdown",
        name="missing",
        source="missing/file.md",
        canonical_markdown_path="missing/does-not-exist.md",
        sandbox_path="missing/does-not-exist-sandbox.md",
        fetched_at=now_iso,
    )

    result = svc.remove_resource(
        "ws-del",
        orphan_target,
        linked_resources=[orphan_target, linked_shared, linked_missing],
    )
    assert result["primary_trashed_path"] is None
    assert shared_md.exists()
    assert shared_asset.exists()
