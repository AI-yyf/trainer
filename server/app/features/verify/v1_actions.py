"""Additional converged `/v1/verify/*` routes for evaluation and attestation."""

from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.features.v1_dispatch import get_v1_dispatch, strip_action_keys

from .v1_action_schemas import (
    VerifyAttestRequest,
    VerifyAttestResponse,
    VerifyEvaluateRequest,
    VerifyEvaluateResponse,
)

if TYPE_CHECKING:
    from app.api.runtime import TrainerRuntime


def register_verify_action_routes(router: APIRouter, runtime: TrainerRuntime) -> None:
    @router.post("/evaluate", response_model=VerifyEvaluateResponse)
    async def verify_evaluate(request: Request, body: VerifyEvaluateRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        payload = strip_action_keys(body.model_dump(exclude_none=True), "target", "non_code_submission")
        upstream = "/evaluate/current-file" if body.target == "current_file" else "/evaluate/snippet"
        return await dispatch.call_json(request, method="POST", path=upstream, payload=payload)

    @router.post("/attest", response_model=VerifyAttestResponse)
    async def verify_attest(request: Request, body: VerifyAttestRequest) -> JSONResponse:
        dispatch = get_v1_dispatch(runtime)
        return await dispatch.call_json(
            request,
            method="POST",
            path="/training/verification/attest",
            payload=body.model_dump(exclude_none=True),
        )
