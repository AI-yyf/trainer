"""Converged `/v1/verify/*` FastAPI routes."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter

from .capability import build_verify_capability
from .schemas import VerifyCapabilityResponse

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def build_verify_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/verify", tags=["verify"])

    @router.get("/capabilities", response_model=VerifyCapabilityResponse)
    def verify_capabilities() -> VerifyCapabilityResponse:
        return build_verify_capability()

    from .v1_actions import register_verify_action_routes

    register_verify_action_routes(router, runtime)
    return router
