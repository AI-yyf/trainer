"""Converged `/v1/verify/*` FastAPI routes."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.runtime import TrainerRuntime

from .capability import build_verify_capability
from .schemas import VerifyCapabilityResponse


def build_verify_v1_router(_runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/verify", tags=["verify"])

    @router.get("/capabilities", response_model=VerifyCapabilityResponse)
    def verify_capabilities() -> VerifyCapabilityResponse:
        return build_verify_capability()

    return router
