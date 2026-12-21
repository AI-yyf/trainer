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
from .providers.endpoints import build_providers_v1_router
from .verify.router import build_verify_v1_router
from .workspace.router import build_workspace_v1_router

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

MAX_V1_ROUTES = 60


def iter_router_http_routes(router: APIRouter) -> list[tuple[str, frozenset[str]]]:
    """Recursively collect ``(path, methods)`` pairs, descending into lazy ``_IncludedRouter`` wrappers."""
    collected: list[tuple[str, frozenset[str]]] = []
    prefix = str(getattr(router, "prefix", "") or "")
    for route in router.routes:
        nested = getattr(route, "original_router", None)
        if nested is not None:
            for sub_path, sub_methods in iter_router_http_routes(nested):
                collected.append((f"{prefix}{sub_path}" if not sub_path.startswith(prefix) else sub_path, sub_methods))
            continue
        path = str(getattr(route, "path", "") or "")
        methods = getattr(route, "methods", None)
        if path and methods:
            collected.append((path, frozenset(str(m).upper() for m in methods)))
    return collected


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
        sub_http_routes = iter_router_http_routes(sub_router)
        if not sub_http_routes:
            raise RuntimeError(
                f"Empty /v1/ feature router rejected: prefix={getattr(sub_router, 'prefix', '')!r}"
            )
        router.include_router(sub_router)

    seen: set[tuple[str, str]] = set()
    all_routes = iter_router_http_routes(router)
    route_count = len(all_routes)
    for path, methods in all_routes:
        for method in sorted(methods):
            key = (method, path)
            if key in seen:
                raise RuntimeError(f"Duplicate /v1/ route detected: {method} {path}")
            seen.add(key)

    if route_count > MAX_V1_ROUTES:
        raise RuntimeError(f"/v1/ route budget exceeded: {route_count} > {MAX_V1_ROUTES}")
    return router
