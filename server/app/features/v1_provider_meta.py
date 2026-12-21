"""Secret-free provider readiness and runtime metadata helpers for `/v1/` routes."""

from __future__ import annotations

import json
from typing import Any

from fastapi.responses import JSONResponse


def sidecar_runtime_meta(app: Any) -> dict[str, str]:
    """Return sidecar version, runtime mode, and staged unpacked extension metadata."""
    from app.features.browser_bridge.extension_sync import read_staged_extension_metadata

    version = str(getattr(app, "version", "") or "").strip()
    standalone_state = getattr(getattr(app, "state", None), "standalone", None)
    runtime_mode = "standalone" if isinstance(standalone_state, dict) else "vscode"
    return {
        "sidecar_version": version,
        "runtime_mode": runtime_mode,
        **read_staged_extension_metadata(),
    }


def redacted_workspace_provider_summary(runtime: Any, workspace_id: str) -> dict[str, Any]:
    service = runtime.workspace_provider_service(workspace_id) or getattr(runtime, "provider_service", None)
    config = getattr(service, "_config", None) if service is not None else None
    has_key = bool(getattr(service, "has_api_key", False))
    has_usable = (
        bool(service.has_usable_credential())
        if service is not None and hasattr(service, "has_usable_credential")
        else has_key
    )
    model = str(getattr(config, "model", "") or "").strip() if config is not None else ""
    if not (config is not None and model and has_usable):
        return {"configured": False, "api_key_configured": False}
    caps_obj = getattr(config, "capabilities", None)
    model_dump_fn = getattr(caps_obj, "model_dump", None)
    if callable(model_dump_fn):
        dumped = model_dump_fn()
        caps = dict(dumped) if isinstance(dumped, dict) else {}
    elif isinstance(caps_obj, dict):
        caps = dict(caps_obj)
    else:
        caps = {}
    return {
        "configured": True,
        "name": str(getattr(config, "name", "") or "Trainer Host"),
        "model": model,
        "protocol": str(getattr(config, "protocol", "") or "openai_chat_completions_compatible"),
        "api_key_configured": True,
        "capabilities": caps,
    }


def attach_response_workspace_provider(
    response: JSONResponse,
    runtime: Any,
    workspace_id: str,
    sidecar_meta: dict[str, str] | None = None,
) -> JSONResponse:
    if response.status_code != 200 or not workspace_id:
        return response
    try:
        raw_bytes = bytes(response.body)
        data = json.loads(raw_bytes.decode("utf-8"))
    except ValueError:
        return response
    if not isinstance(data, dict):
        return response
    data["workspace_provider"] = redacted_workspace_provider_summary(runtime, workspace_id)
    if sidecar_meta:
        data.update(sidecar_meta)
    return JSONResponse(data, status_code=200)
