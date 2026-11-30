"""Two things a coach turn does with a folder the learner simply opened.

``project_read: modules`` draws the module map from the folder itself when no
project was imported — it used to answer ``no_project_imported``, which the
trail showed as a failed step for a question the folder could plainly answer.

A step the turn was not allowed to run is a refusal, not a failure: it says
``skipped``, and the trail never asks the learner to try it again.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from app.llm.tool_handlers.registry_core import ToolRegistry
from app.llm.tool_handlers.search_and_research import _handle_list_project_modules
from app.llm.tools import ToolContext, ToolDefinition


class _FolderRuntime:
    """Only what the read-only tools need: where the workspace is on disk."""

    def __init__(self, root: Path, *, resource_service: Any = None) -> None:
        self._root = root
        self.resource_service = resource_service

    def resolve_workspace_path(self, workspace_id: str) -> str:
        return str(self._root)


def _folder(tmp_path: Path) -> Path:
    root = tmp_path / "InfraBase"
    (root / "00_pytorch_base" / "data").mkdir(parents=True)
    (root / "00_pytorch_base" / "train.py").write_text("print('train')\n", encoding="utf-8")
    (root / "00_pytorch_base" / "data" / "loader.py").write_text("print('load')\n", encoding="utf-8")
    (root / "01_transformer").mkdir()
    (root / "01_transformer" / "attention.py").write_text("print('attn')\n", encoding="utf-8")
    (root / ".git").mkdir()
    (root / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (root / "README.md").write_text("# InfraBase\n", encoding="utf-8")
    return root


@pytest.mark.asyncio
async def test_modules_come_from_the_open_folder_when_no_project_was_imported(tmp_path: Path) -> None:
    root = _folder(tmp_path)
    context = ToolContext(
        runtime=_FolderRuntime(root, resource_service=object()),
        workspace_id="ws",
        extra={},
    )

    result = await _handle_list_project_modules(context, {"action": "modules"})

    assert result["ok"] is True, result
    assert result["source"] == "workspace_folder"
    # Top-level folders are the modules, largest first; hidden folders are not.
    assert [module["module"] for module in result["modules"]] == ["00_pytorch_base", "01_transformer"]
    assert result["modules"][0]["file_count"] == 2
    assert ".py" in result["modules"][0]["languages"]
    assert result["root_files"] == ["README.md"]


@pytest.mark.asyncio
async def test_modules_named_for_a_project_that_was_never_imported_still_say_so(tmp_path: Path) -> None:
    root = _folder(tmp_path)
    context = ToolContext(
        runtime=_FolderRuntime(root, resource_service=None),
        workspace_id="ws",
        extra={},
    )

    # Asked about one project in particular: the folder's own layout is not
    # an answer to that, and nothing is silently substituted for it.
    named = await _handle_list_project_modules(context, {"action": "modules", "resource_id": "resource-missing"})
    assert named["ok"] is False

    # No resource library attached at all: still the folder, not an error.
    unnamed = await _handle_list_project_modules(context, {"action": "modules"})
    assert unnamed["ok"] is True
    assert unnamed["source"] == "workspace_folder"


@pytest.mark.asyncio
async def test_a_refused_step_says_it_was_skipped_and_a_failed_one_does_not() -> None:
    async def _boom(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        return {"ok": False, "error": "not_found", "detail": "No such file."}

    async def _gate(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        return {"ok": False, "error": "explicit_learning_note_request_required", "detail": "Not this turn."}

    registry = ToolRegistry()
    for name, handler in (("boom", _boom), ("gate", _gate)):
        registry.register(
            ToolDefinition(
                name=name,
                description=name,
                parameters={"type": "object", "properties": {}},
                handler=handler,
            )
        )
    allowed_here = ToolContext(runtime=None, workspace_id="ws", extra={"allowed_tool_names": ["gate", "boom"]})
    elsewhere = ToolContext(runtime=None, workspace_id="ws", extra={"allowed_tool_names": ["gate"]})

    refused = await registry.invoke(elsewhere, "boom", {})
    assert refused["ok"] is False
    assert refused["error"] == "tool_not_available"
    assert refused["skipped"] is True

    gated = await registry.invoke(allowed_here, "gate", {})
    assert gated["skipped"] is True, "a handler's own gate is a refusal too"

    failed = await registry.invoke(allowed_here, "boom", {})
    assert failed["ok"] is False
    assert "skipped" not in failed, "a step that ran and failed is not a refusal"
