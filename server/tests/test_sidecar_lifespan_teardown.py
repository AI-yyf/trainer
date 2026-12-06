"""Sidecar teardown has to run on the error path too.

`lifespan` is an `@asynccontextmanager`: an exception thrown into the generator
at the `yield` point used to skip every line after it, and one failing teardown
step used to cancel all the later ones. Either way the SQLite connection, the MCP
child processes and the managed browser were stranded until the process died.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core.config import Settings
from app.main import create_app


@pytest.mark.asyncio
async def test_teardown_runs_when_the_application_body_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    runtime = app.state.runtime
    closed: list[str] = []

    monkeypatch.setattr(runtime.resource_service, "close", lambda: closed.append("resources"))
    monkeypatch.setattr(runtime.repository, "close", lambda: closed.append("repository"))

    with pytest.raises(RuntimeError):
        async with app.router.lifespan_context(app):
            raise RuntimeError("the application body failed")

    assert closed == ["resources", "repository"]


@pytest.mark.asyncio
async def test_one_failing_teardown_step_does_not_strand_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    runtime = app.state.runtime
    closed: list[str] = []

    def _explode() -> None:
        raise RuntimeError("resource service close failed")

    monkeypatch.setattr(runtime.resource_service, "close", _explode)
    monkeypatch.setattr(runtime.repository, "close", lambda: closed.append("repository"))

    async with app.router.lifespan_context(app):
        pass

    assert closed == ["repository"]
