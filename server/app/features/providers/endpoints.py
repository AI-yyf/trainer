"""Converged `/v1/providers/*` FastAPI routes.

Intentionally lives in `endpoints.py` (never `router.py`, which is forbidden by
`scripts/verify-architecture-guardrails.mjs`).
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.features.v1_dispatch import get_v1_dispatch, strip_action_keys, unknown_op_error

from .schemas import ProviderActionRequest, ProviderActionResponse

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime

_OP_PATHS: dict[str, str] = {
    "test": "/provider/test",
    "models": "/provider/models",
    "skill_draft": "/provider/skill-draft",
}


def build_providers_v1_router(runtime: TrainerRuntime) -> APIRouter:
    router = APIRouter(prefix="/v1/providers", tags=["providers"])

    @router.post("/action", response_model=ProviderActionResponse)
    async def provider_action(request: Request, body: ProviderActionRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        target = _OP_PATHS.get(body.op)
        if not target:
            raise unknown_op_error("/v1/providers/action", body.op)
        payload = strip_action_keys(body.model_dump(exclude_none=True), "op")
        return await dispatch.call_json(request, method="POST", path=target, payload=payload)

    return router
