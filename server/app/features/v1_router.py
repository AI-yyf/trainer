"""Unified `/v1/<feature>/...` FastAPI router assembly.

Enforces the architectural contract:
- All v1 routes live under `/v1/<feature>/...`
- Total `/v1/` routes stay <= 60
- Zero overlapping/shadowed `(method, path)` registrations
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter

from .browser_bridge import build_browser_bridge_v1_router
from .coach.router import build_coach_v1_router
from .learning.router import build_learning_v1_router
from .library.router import build_library_v1_router
from .providers.router import build_providers_v1_router
from .verify.router import build_verify_v1_router
from .workspace.router import build_workspace_v1_router

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

MAX_V1_ROUTES = 60


def build_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter()
    for sub_router in (
        build_coach_v1_router(runtime),
        build_learning_v1_router(runtime),
        build_library_v1_router(runtime),
        build_verify_v1_router(runtime),
        build_workspace_v1_router(runtime),
        build_providers_v1_router(runtime),
        build_browser_bridge_v1_router(runtime),
    ):
        router.include_router(sub_router)

    seen: set[tuple[str, str]] = set()
    route_count = 0
    for route in router.routes:
        path = str(getattr(route, "path", "") or "")
        methods = getattr(route, "methods", None)
        if not path or not methods:
            continue
        route_count += 1
        for method in sorted(methods):
            key = (str(method).upper(), path)
            if key in seen:
                raise RuntimeError(f"Duplicate /v1/ route detected: {method} {path}")
            seen.add(key)

    if route_count > MAX_V1_ROUTES:
        raise RuntimeError(f"/v1/ route budget exceeded: {route_count} > {MAX_V1_ROUTES}")
    return router
