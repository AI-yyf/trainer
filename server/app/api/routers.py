"""Sidecar FastAPI router assembly.

Composes ``domains`` state + sub-routers directly and mounts ``core``
ahead of domain sub-routers so overlapping paths keep match precedence.
"""

from __future__ import annotations

from typing import Any, cast

from fastapi import APIRouter

from .domains.session_snapshot import current_snapshot
from .domains.state import DomainState
from .routes.browser import build_browser_router
from .routes.browser_chat import build_browser_chat_router
from .routes.core import CoreRouteDeps, build_core_router
from .routes.learning import build_learning_router
from .routes.learning_lifecycle import build_learning_lifecycle_router
from .routes.memory import build_memory_router
from .routes.plan import build_plan_router
from .routes.project import build_project_router
from .routes.provider import build_provider_router
from .routes.resources import build_resources_router
from .routes.sandbox import build_sandbox_router
from .routes.user import build_user_router
from .routes.workspace import build_workspace_router
from .runtime import TrainerRuntime

__all__ = ["build_router"]


def build_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter()
    domain = DomainState(runtime)
    cast(Any, runtime)._snapshot_builder = lambda sid, ws: current_snapshot(
        domain, session_id=sid, workspace_id=ws
    )
    core_route_deps = CoreRouteDeps(domain=domain)

    resources_router, prepare_research_turn = build_resources_router(runtime)
    router.include_router(
        build_core_router(runtime, core_route_deps, prepare_research_turn)
    )
    router.include_router(build_workspace_router(runtime))
    router.include_router(build_project_router(runtime))
    router.include_router(build_memory_router(runtime, domain))
    router.include_router(build_learning_router(runtime, domain))
    router.include_router(build_learning_lifecycle_router(runtime, domain))
    router.include_router(resources_router)
    router.include_router(build_browser_router(runtime))
    router.include_router(build_browser_chat_router(runtime))
    router.include_router(build_provider_router(runtime))
    router.include_router(build_sandbox_router(runtime))
    router.include_router(build_plan_router(runtime, domain))
    router.include_router(build_user_router(runtime))
    return router
