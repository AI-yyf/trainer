"""``library_exec`` must report the file that exists after auto-indexing.

Auto-indexing canonicalises a non-Markdown file in place (``demo/run.py`` becomes
``demo/run.md``) and removes the requested one. ``library_write`` has always handed
back the surviving path; ``library_exec`` used to answer with the path indexing had
just deleted, so the coach's next read, edit or run of a file it had only just
created answered "not found" and nothing in the tool result said where it went.
The learner's code project must stay byte-identical either way.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.llm.tool_primitives import _linux_bwrap_bin, _macos_sandbox_exec_usable
from app.llm.tools import ToolContext, build_default_tool_registry
from app.main import create_app

CREATE_RUN_PY = "mkdir -p demo && printf 'print(1)\\n' > demo/run.py && echo done"


def _setup_ctx(tmp_path: Path) -> tuple[Any, ToolContext, Path, Path]:
    project_root = tmp_path / "learner_project"
    project_root.mkdir(parents=True, exist_ok=True)
    (project_root / "app.py").write_text(
        "def greet():\n    return 'hi'\n", encoding="utf-8", newline="\n"
    )
    data_dir = tmp_path / "Trainer Library Root" / ".trainer" / "runtime"
    app = create_app(Settings(data_dir=data_dir))
    runtime = app.state.runtime
    workspace_id = "ws-exec-path"
    runtime.register_workspace_path(workspace_id, str(project_root))
    library_root = Path(runtime.sandbox_service.ensure_operation_root(workspace_id)).resolve()
    ctx = ToolContext(
        runtime=runtime,
        workspace_id=workspace_id,
        session_id="sess-exec-path",
        response_language="zh-CN",
        extra={"library_sandbox_work": True, "allow_coach_only_tools": True},
    )
    return runtime, ctx, project_root, library_root


def _snapshot(root: Path) -> dict[str, bytes]:
    return {
        p.relative_to(root).as_posix(): p.read_bytes()
        for p in sorted(root.rglob("*"))
        if p.is_file()
    }


async def test_exec_reports_the_file_that_exists_after_indexing(tmp_path: Path) -> None:
    _runtime, ctx, project_root, library_root = _setup_ctx(tmp_path)
    registry = build_default_tool_registry()
    before = _snapshot(project_root)

    executed = await registry.invoke(ctx, "library_exec", {"command": CREATE_RUN_PY})

    if not (_macos_sandbox_exec_usable() or _linux_bwrap_bin()):
        assert executed["ok"] is False, executed
        assert executed["error"] == "sandbox_unavailable"
        assert not (library_root / "demo" / "run.py").exists()
        assert _snapshot(project_root) == before
        return

    assert executed["ok"] is True, executed
    # Indexing canonicalised the file the command wrote and removed the original.
    assert not (library_root / "demo" / "run.py").exists()
    assert (library_root / "demo" / "run.md").is_file()

    # The result must name the surviving path, never the one indexing deleted, and
    # every path it does name has to be on disk.
    assert "demo/run.md" in executed["auto_indexed_paths"], executed
    assert "demo/run.py" not in executed["auto_indexed_paths"], executed
    for reported in executed["auto_indexed_paths"]:
        assert (library_root / reported).is_file(), (reported, executed)
    assert {"requested_path": "demo/run.py", "path": "demo/run.md"} in executed[
        "auto_indexed_renames"
    ], executed

    # And the coach can actually use the path it was handed.
    read_back = await registry.invoke(
        ctx, "library_read", {"action": "read_file", "path": "demo/run.md"}
    )
    assert read_back["ok"] is True, read_back
    assert "print(1)" in read_back["content"]

    assert _snapshot(project_root) == before
