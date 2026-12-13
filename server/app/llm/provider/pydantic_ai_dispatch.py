"""Opt-in switch and binding hook for the ``pydantic-ai`` chat lane.

:mod:`app.llm.provider.pydantic_ai_lane` owns the wire: how a request is built and
how a response is mapped back. This module owns the decision: whether a given turn
goes through that lane at all, and what happens when it cannot. Keeping the two
apart is what makes the fallback rules auditable — the adapter never decides, and
the hook never builds a payload.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping, Sequence
from typing import Any

from ...platform.llm_client import UnsupportedProviderProtocol, is_retryable_transport_error
from ..agent_binding_codecs import _openai_tool_payload
from ..provider_protocols import safe_provider_diagnostic
from .pydantic_ai_lane import UnsupportedLaneContent, call_openai_lane

logger = logging.getLogger("trainer.llm.pydantic_ai_lane")

#: Environment switch for operators who want the lane without editing a provider.
PYDANTIC_AI_LANE_ENV = "TRAINER_LLM_PYDANTIC_AI_LANE"
#: Request-default keys that turn the lane on for one provider.
PYDANTIC_AI_LANE_DEFAULT_KEYS: tuple[str, ...] = ("pydanticAiLane", "pydantic_ai_lane")
#: The only protocol wired today; see the lane module for what is missing elsewhere.
LANE_PROTOCOLS: frozenset[str] = frozenset({"openai_chat_completions"})
#: Payload keys this lane reproduces byte-for-byte. Anything else keeps the legacy
#: lane, because a silently dropped ``reasoning_effort`` or ``top_p`` is a behaviour
#: change rather than a migration.
NATIVE_PAYLOAD_KEYS: frozenset[str] = frozenset(
    {"messages", "temperature", "max_tokens", "tools", "tool_choice"}
)
_TRUTHY_VALUES: frozenset[str] = frozenset({"1", "true", "on", "yes"})


def _truthy(value: object) -> bool:
    if isinstance(value, bool):
        return value
    return isinstance(value, str) and value.strip().lower() in _TRUTHY_VALUES


def _declared_lane_flag(provider_service: Any) -> bool | None:
    config = getattr(provider_service, "_config", None)
    defaults = getattr(config, "request_defaults", None)
    if not isinstance(defaults, Mapping):
        return None
    for key in PYDANTIC_AI_LANE_DEFAULT_KEYS:
        if key in defaults:
            return _truthy(defaults[key])
    return None


def lane_enabled(provider_service: Any, *, requested_protocol: str | None) -> bool:
    """True when this provider must send non-streaming chat turns through ``pydantic-ai``.

    A provider's own ``request_defaults`` wins over the environment switch, so one
    provider can opt in while the rest of the installation stays on the legacy lane.
    """
    if str(requested_protocol or "").strip().lower() not in LANE_PROTOCOLS:
        return False
    declared = _declared_lane_flag(provider_service)
    if declared is not None:
        return declared
    return _truthy(os.environ.get(PYDANTIC_AI_LANE_ENV))


def _unreproducible(payload: Mapping[str, Any]) -> bool:
    return bool(set(payload) - NATIVE_PAYLOAD_KEYS)


def _needs_legacy_retry(parsed: Mapping[str, Any], *, tools: Sequence[Mapping[str, Any]] | None) -> bool:
    """True when the legacy lane owns a recovery path this lane does not implement."""
    empty = not str(parsed.get("content") or "").strip() and not parsed.get("tool_calls")
    return empty or bool(tools and parsed.get("stop_reason") == "length")


async def attempt_chat_lane(
    binding: Any,
    *,
    formatted: Sequence[Mapping[str, Any]],
    tools: list[dict[str, Any]] | None,
) -> dict[str, Any] | None:
    """Run one non-streaming chat turn on ``pydantic-ai``, or return ``None`` for the legacy lane.

    Returning ``None`` is never a failure: it means the turn has to stay on the
    hand-written lane, either because the lane is off, because the turn is outside
    what this lane reproduces, or because the legacy lane owns the recovery path
    (empty output, truncated tool arguments, rejected parameters). Only a
    transport failure that already exhausted the lane's own bounded retry
    propagates, so an upstream that is merely slow is never charged twice.

    A turn the lane does keep still ends in the shared response validation, so a
    truncated body, a protocol mismatch or an upstream error object fails here
    exactly as it fails on the legacy lane instead of being returned as a reply.
    """
    service = binding._provider_service
    if not lane_enabled(service, requested_protocol=binding._requested_protocol):
        return None
    if binding.attachments_will_be_sent():
        return None
    payload = service._apply_request_defaults({
        "messages": list(formatted),
        "temperature": binding._temperature,
        "max_tokens": binding._max_tokens,
        **_openai_tool_payload(tools),
    })
    if _unreproducible(payload):
        return None
    try:
        async with binding._async_http_client() as client:
            raw, parsed = await call_openai_lane(
                protocol="openai_chat_completions",
                model_name=service._resolve_model(),
                base_url=service._normalized_openai_compatible_base_url(),
                api_key=service._api_key,
                http_client=client,
                messages=payload["messages"],
                tools=payload.get("tools"),
                temperature=payload.get("temperature"),
                max_tokens=payload.get("max_tokens"),
            )
    except (UnsupportedLaneContent, UnsupportedProviderProtocol):
        return None
    except Exception as exc:  # noqa: BLE001
        if is_retryable_transport_error(exc):
            raise
        logger.warning(
            "pydantic_ai_lane_fell_back",
            extra={"detail": safe_provider_diagnostic(exc, api_key=binding._api_key_for_diagnostics())},
        )
        return None
    if raw is None:
        return None
    if not tools:
        parsed = {**parsed, "tool_calls": []}
    if _needs_legacy_retry(parsed, tools=tools):
        return None
    return binding._validated_result(raw, parsed, protocol="openai_chat_completions")
