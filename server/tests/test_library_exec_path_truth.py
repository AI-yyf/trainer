"""``library_exec`` preserves original executed scripts on disk while indexing FTS5."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.core.config import Settings
from app.llm.tool_primitives import library_exec_capability
from app.llm.tools import ToolContext, build_default_tool_registry
from app.main import create_app

CREATE_RUN_PY = (
    'python3 -c "from pathlib import Path; '
    "Path('demo').mkdir(exist_ok=True); "
    "Path('demo/run.py').write_text('print(1)\\n', encoding='utf-8'); "
    'print(\'done\')"'
)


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


async def test_exec_preserves_original_script_path_and_indexes_fts5(tmp_path: Path) -> None:
    _runtime, ctx, project_root, library_root = _setup_ctx(tmp_path)
    registry = build_default_tool_registry()
    before = _snapshot(project_root)

    executed = await registry.invoke(ctx, "library_exec", {"command": CREATE_RUN_PY})

    if not library_exec_capability().kernel_sandbox:
        assert executed["ok"] is False, executed
        assert executed["error"] == "sandbox_unavailable"
        assert not (library_root / "demo" / "run.py").exists()
        assert _snapshot(project_root) == before
        return

    assert executed["ok"] is True, executed
    assert (library_root / "demo" / "run.py").is_file()
    assert not (library_root / "demo" / "run.md").exists()
    assert "demo/run.py" in executed["auto_indexed_paths"], executed

    read_back = await registry.invoke(
        ctx, "library_read", {"action": "read_file", "path": "demo/run.py"}
    )
    assert read_back["ok"] is True, read_back
    assert "print(1)" in read_back["content"]

    assert _snapshot(project_root) == before
