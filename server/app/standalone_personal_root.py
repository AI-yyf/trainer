"""Personal-mode ``LibraryRoot`` resolution, fail-closed 503 app, and hot-reload watcher."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.responses import JSONResponse

from .core.library_root_registry import (
    LibraryRootBinding,
    resolve_browser_home_dir,
    resolve_browser_study_root,
    resolve_library_root_binding,
    write_library_root_binding,
)
from .features.workspace.dual_library_migration import (
    DB_NAME,
    RUNTIME_REL,
    merge_browser_study_into_library_root,
)

logger = logging.getLogger(__name__)


@dataclass
class PersonalRootResolution:
    binding: LibraryRootBinding
    effective_root: Path | None
    migration_result: dict[str, Any] | None = None


def resolve_personal_root_for_launch(
    *,
    create_if_unbound: bool = False,
) -> PersonalRootResolution:
    """Resolve authoritative personal-mode ``LibraryRoot`` without creating blank fallback DBs."""
    binding = resolve_library_root_binding()
    browser_study = resolve_browser_study_root()
    if binding.status == "bound_unavailable":
        return PersonalRootResolution(binding=binding, effective_root=None)
    if binding.status == "unbound":
        if create_if_unbound:
            browser_study.mkdir(parents=True, exist_ok=True)
            write_library_root_binding(browser_study, updated_by="standalone")
        return PersonalRootResolution(
            binding=binding,
            effective_root=browser_study,
        )
    bound_root = binding.library_root
    assert bound_root is not None
    migration_result: dict[str, Any] | None = None
    legacy_db = browser_study / RUNTIME_REL / DB_NAME
    if browser_study.resolve(strict=False) != bound_root.resolve(strict=False) and legacy_db.is_file():
        try:
            migration_result = merge_browser_study_into_library_root(browser_study, bound_root)
            if migration_result.get("status") == "identity_conflict":
                logger.warning(
                    "Dual-library merge paused due to identity conflict between %s and %s",
                    browser_study,
                    bound_root,
                )
        except Exception:
            logger.exception("Dual-library merge failed; keeping destination library intact")
    return PersonalRootResolution(
        binding=binding,
        effective_root=bound_root,
        migration_result=migration_result,
    )


def build_library_root_unavailable_app(
    binding: LibraryRootBinding,
    options: Any,
    token: str,
) -> FastAPI:
    """Lightweight fail-closed FastAPI app returning 503 when bound ``LibraryRoot`` is unavailable."""
    app = FastAPI(title="Trainer (LibraryRoot Unavailable)")
    app.state.standalone = {
        "token": token,
        "workspace_id": "trainer-browser-personal",
        "workspace_name": options.name,
        "personal": True,
        "status": "library_root_unavailable",
        "configured_root": binding.configured_root_raw,
        "reason": binding.reason,
        "data_dir": "",
        "provider_state": "unavailable",
        "provider_detail": binding.reason,
    }

    @app.get("/health")
    @app.get("/v1/coach/health")
    async def health() -> JSONResponse:
        return JSONResponse(
            status_code=503,
            content={
                "status": "degraded",
                "code": "library_root_unavailable",
                "reason": binding.reason,
                "configuredRoot": binding.configured_root_raw,
            },
        )

    @app.api_route("/v1/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
    async def unavailable_v1(path: str) -> JSONResponse:
        return JSONResponse(
            status_code=503,
            content={
                "code": "library_root_unavailable",
                "detail": "Bound Trainer LibraryRoot is currently unavailable or unwritable. No blank database was created.",
                "reason": binding.reason,
                "configuredRoot": binding.configured_root_raw,
                "path": f"/v1/{path}",
            },
        )

    return app


def unavailable_lock_dir() -> Path:
    return resolve_browser_home_dir() / "locks"


async def watch_library_root_binding(
    options: Any,
    token: str,
    *,
    current_root: Path | None,
    on_root_ready: Any,
    interval_seconds: float = 3.0,
) -> None:
    """Poll ``library-root.json`` so unavailable roots recover and switches take effect."""
    last_root = str(current_root.resolve(strict=False)) if current_root is not None else ""
    while True:
        await asyncio.sleep(interval_seconds)
        resolution = resolve_personal_root_for_launch(create_if_unbound=False)
        if resolution.effective_root is None:
            continue
        candidate_str = str(resolution.effective_root.resolve(strict=False))
        if candidate_str != last_root:
            last_root = candidate_str
            try:
                await on_root_ready(replace(options, root=resolution.effective_root), token)
            except Exception:
                logger.exception("Failed to rebind standalone personal root to %s", candidate_str)


class SwitchableAsgiApp:
    """Thin ASGI delegate so a 503 unavailable server can hot-swap in the real app once mounted."""

    def __init__(self, initial_app: Any) -> None:
        self._inner = initial_app

    @property
    def state(self) -> Any:
        return self._inner.state

    @property
    def router(self) -> Any:
        return self._inner.router

    def swap(self, new_app: Any) -> None:
        self._inner = new_app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        await self._inner(scope, receive, send)


def build_unavailable_shell_app(binding: LibraryRootBinding, options: Any, token: str, recover_fn: Any) -> SwitchableAsgiApp:
    """Wrap the fail-closed 503 app with a watcher that hot-swaps once ``LibraryRoot`` returns."""
    from contextlib import asynccontextmanager

    shell = SwitchableAsgiApp(build_library_root_unavailable_app(binding, options, token))
    orig_lifespan = shell.router.lifespan_context

    @asynccontextmanager
    async def unavailable_lifespan(application: Any):
        async with orig_lifespan(application) as state:
            async def _recover(new_opts: Any, tok: str) -> None:
                shell.swap(recover_fn(new_opts, tok))

            watcher = asyncio.create_task(
                watch_library_root_binding(options, token, current_root=None, on_root_ready=_recover)
            )
            try:
                yield state
            finally:
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)

    shell.router.lifespan_context = unavailable_lifespan
    return shell

