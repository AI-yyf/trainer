"""`/v1/providers` router.

No route is mounted yet: the host names a provider per request, so the sidecar
has no "active provider" of its own to report, and the 47 provider templates
still live in the extension host. This slice gains its routes when that catalog
is migrated server-side — until then the router is intentionally empty rather
than returning a fabricated catalog.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def build_providers_v1_router(_runtime: TrainerRuntime) -> APIRouter:
    return APIRouter(prefix="/v1/providers", tags=["providers"])
