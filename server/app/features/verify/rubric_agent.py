"""Schema-validated LLM judging with repair retries, backed by ``pydantic-ai``.

``pydantic-ai`` owns the output-validation loop: when the model returns text that
does not satisfy ``output_type``, the agent feeds the validation errors back as a
follow-up turn and re-asks, up to ``retries`` times. That replaces the previous
"parse once, then silently degrade to the deterministic reviewer" behaviour, which
threw away a usable verdict whenever a model emitted slightly-off JSON.

The provider call itself still goes through the caller's ``chat_fn`` so every
transport-level guarantee of ``ProviderService`` (proxy bypass, timeouts, parameter
repair, protocol fallback) keeps applying — this module only owns the
validate-and-repair loop above the wire.
"""

from __future__ import annotations

import inspect
import re
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from pydantic import BaseModel
from pydantic_ai import Agent
from pydantic_ai.messages import ModelMessage, ModelResponse, RetryPromptPart, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

TOutput = TypeVar("TOutput", bound=BaseModel)

ChatFn = Callable[..., "Any | Awaitable[Any]"]

_FENCED_JSON_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)
_THINK_BLOCK_RE = re.compile(r"<think\b[^>]*>[\s\S]*?</think>", re.IGNORECASE)


def tolerant_json_text(raw_text: str) -> str:
    """Narrow ``raw_text`` to its JSON object without losing prose-wrapped replies.

    ``pydantic-ai``'s own output parser accepts bare and fenced JSON but rejects a
    reply that wraps the object in prose (``"Sure!\\n{...}\\nHope that helps."``),
    which real models do emit. Returning the raw text unchanged when no object is
    found lets ``pydantic-ai`` raise a validation error, which becomes a repair
    retry rather than a silent downgrade.
    """
    text = _THINK_BLOCK_RE.sub("", str(raw_text or "")).strip()
    if not text:
        return text
    fenced = _FENCED_JSON_RE.search(text)
    if fenced:
        text = fenced.group(1).strip()
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return text
    return text[start : end + 1]


def _reply_text(raw_response: Any) -> str:
    if isinstance(raw_response, dict):
        return str(raw_response.get("content") or "")
    return str(getattr(raw_response, "content", None) or raw_response or "")


def _wire_messages(system_prompt: str, messages: list[ModelMessage]) -> list[dict[str, str]]:
    """Flatten the agent's message history into the provider's chat wire format.

    A repair attempt arrives as the failed assistant turn plus a follow-up turn
    carrying ``<pyai:validation_errors>``, so forwarding every textual part keeps
    the model aware of exactly what it got wrong. The follow-up is a
    ``RetryPromptPart`` whose ``content`` is a list of error objects rather than
    text, so it is rendered through ``model_response()`` instead of being dropped.
    """
    wire: list[dict[str, str]] = [{"role": "system", "content": system_prompt}]
    for message in messages:
        role = "assistant" if isinstance(message, ModelResponse) else "user"
        for part in message.parts:
            if isinstance(part, RetryPromptPart):
                wire.append({"role": role, "content": part.model_response()})
                continue
            content = getattr(part, "content", None)
            if isinstance(content, str) and content:
                wire.append({"role": role, "content": content})
    return wire


async def run_structured_judge(
    chat_fn: ChatFn,
    *,
    system_prompt: str,
    user_prompt: str,
    output_type: type[TOutput],
    request_kwargs: dict[str, Any] | None = None,
    retries: int = 2,
) -> TOutput:
    """Return a validated ``output_type`` instance, repairing schema failures.

    Raises whatever ``chat_fn`` raises — so callers keep their existing fallback —
    and ``pydantic_ai.exceptions.UnexpectedModelBehavior`` once every repair
    attempt still fails validation.
    """
    kwargs = dict(request_kwargs or {})

    async def model_fn(messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
        raw_response = chat_fn(_wire_messages(system_prompt, messages), **kwargs)
        if inspect.isawaitable(raw_response):
            raw_response = await raw_response
        return ModelResponse(parts=[TextPart(content=tolerant_json_text(_reply_text(raw_response)))])

    agent = Agent(FunctionModel(model_fn), output_type=output_type, retries=retries)
    return (await agent.run(user_prompt)).output
