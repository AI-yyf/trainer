"""Token-budget planning for ProviderService (Mixin-free).

Estimate the request, reserve a minimum visible answer, compact history when needed,
and report an honest context-budget failure instead of a provider error.
"""

from __future__ import annotations

from typing import Any, cast

from ...core.models import ProviderConfig, ProviderModelTokenLimit
from ...platform.llm_client import (
    IMAGE_TOKEN_ESTIMATE,
    count_image_attachments,
    estimate_messages_tokens,
)
from ..coaching_recovery import _localized_text
from ..harness import DEFAULT_CONTEXT_WINDOW_TOKENS
from ..prompts import _truncate_coaching_history_content, resolve_smart_history_budget
from .capability import _normalized_provider_request_defaults
from .errors import ContextBudgetExhaustedError
from .model_catalog import model_candidates_for, resolve_model_name
from .service_support import extract_model_token_limit as _extract_model_token_limit
from .service_support import positive_int as _positive_int

DEFAULT_COACHING_MAX_OUTPUT_TOKENS = 16384
MIN_CONTEXT_OUTPUT_TOKENS = 128
CONTEXT_BUDGET_SAFETY_TOKENS = 256

_OUTPUT_MAXIMA_BELOW_DEFAULT: tuple[tuple[str, int], ...] = (
    ("claude-3-5-sonnet", 8192),
    ("claude-3-5-haiku", 8192),
    ("claude-3-7-sonnet", 8192),
    ("claude-3-opus", 4096),
    ("claude-3-sonnet", 4096),
    ("claude-3-haiku", 4096),
    ("claude-2", 4096),
    ("claude-instant", 4096),
)

_OUTPUT_TOKEN_KEYS = {
    "max_tokens", "maxTokens", "max_output_tokens", "maxOutputTokens",
    "max_completion_tokens", "maxCompletionTokens",
}


def known_output_token_limit(model: str | None) -> int | None:
    """A model family's documented output maximum, when it is below the default."""
    name = str(model or "").strip().lower()
    if not name:
        return None
    return next((limit for marker, limit in _OUTPUT_MAXIMA_BELOW_DEFAULT if marker in name), None)


def request_default_max_output_tokens(defaults: dict[str, Any]) -> int | None:
    resolved: int | None = None
    for key, value in defaults.items():
        if key in _OUTPUT_TOKEN_KEYS:
            if (parsed := _positive_int(value)) is not None:
                resolved = parsed
        elif key == "generationConfig" and isinstance(value, dict):
            for nested_key in ("maxOutputTokens", "maxTokens", "max_output_tokens", "max_tokens"):
                if (parsed := _positive_int(value.get(nested_key))) is not None:
                    resolved = parsed
    return resolved


def _service_configured_limits(
    service: Any,
    provider: ProviderConfig | None,
    model: str | None,
) -> tuple[int | None, int | None]:
    limits_fn = getattr(service, "_configured_token_limits", None)
    if callable(limits_fn):
        return cast(tuple[int | None, int | None], limits_fn(provider, model))
    return configured_token_limits(service, provider, model)


def selected_model_token_limit(
    service: Any,
    provider: ProviderConfig,
    model: str | None = None,
) -> ProviderModelTokenLimit | None:
    token_limits = getattr(provider, "model_token_limits", None)
    if not isinstance(token_limits, dict) or not token_limits:
        return None
    resolve_fn = getattr(service, "_resolve_model", None)
    requested_model: str = (
        model.strip()
        if isinstance(model, str) and model.strip()
        else str(getattr(provider, "model", "") or "").strip()
        or (cast(str, resolve_fn()) if callable(resolve_fn) else resolve_model_name(provider))
    )
    cand_fn = getattr(service, "_model_candidates", None)
    candidates: list[str] = (
        cast(list[str], cand_fn(requested_model))
        if callable(cand_fn)
        else model_candidates_for(provider, requested_model)
    )
    by_lower = {name.strip().lower(): limit for name, limit in token_limits.items() if isinstance(name, str) and name.strip()}
    by_flat = {name.replace(".", "").replace("-", "").replace("_", ""): limit for name, limit in by_lower.items()}
    for candidate in candidates:
        normalized = candidate.lower()
        value = by_lower.get(normalized)
        if value is None:
            value = by_flat.get(normalized.replace(".", "").replace("-", "").replace("_", ""))
        if (limit := _extract_model_token_limit(value)) is not None:
            return limit
    return None


def configured_token_limits(
    service: Any,
    provider: ProviderConfig | None = None,
    model: str | None = None,
) -> tuple[int | None, int | None]:
    config = provider or getattr(service, "_config", None)
    if config is None:
        return None, None
    selected = selected_model_token_limit(service, config, model)
    cw = _positive_int(getattr(selected, "context_window_tokens", None)) if selected is not None else None
    mo = _positive_int(getattr(selected, "max_output_tokens", None)) if selected is not None else None
    return (
        cw if cw is not None else _positive_int(getattr(config, "context_window_tokens", None)),
        mo if mo is not None else _positive_int(getattr(config, "max_output_tokens", None)),
    )


def estimate_request_input_tokens(messages: list[dict[str, Any]] | None, *, attachments: list[dict[str, Any]] | None = None) -> int:
    return estimate_messages_tokens(messages) + count_image_attachments(attachments) * IMAGE_TOKEN_ESTIMATE


def desired_output_token_budget(
    service: Any,
    *,
    model: str | None = None,
    requested_max_tokens: int | None = None,
    prefer_configured_output: bool = False,
    provider: ProviderConfig | None = None,
) -> int:
    config = provider or getattr(service, "_config", None)
    _, configured_max_output_tokens = _service_configured_limits(service, config, model)
    raw_defaults = _normalized_provider_request_defaults(config)
    default_max_output_tokens = request_default_max_output_tokens(raw_defaults)
    requested = _positive_int(requested_max_tokens)
    rec_fn = getattr(service, "recommended_generation_max_tokens", None)
    default_coaching_budget: int = (
        cast(int, rec_fn(DEFAULT_COACHING_MAX_OUTPUT_TOKENS, provider=config))
        if callable(rec_fn)
        else DEFAULT_COACHING_MAX_OUTPUT_TOKENS
    )
    if prefer_configured_output:
        desired = configured_max_output_tokens or default_max_output_tokens or requested or default_coaching_budget
    else:
        desired = default_max_output_tokens or requested or configured_max_output_tokens or default_coaching_budget
    if configured_max_output_tokens is not None:
        desired = min(desired, configured_max_output_tokens)
    else:
        known_limit = known_output_token_limit(
            model if isinstance(model, str) and model.strip() else getattr(config, "model", None)
        )
        if known_limit is not None:
            desired = min(desired, known_limit)
    return max(1, desired)


def smart_coaching_history_budget(
    service: Any,
    *,
    model: str | None = None,
    provider: ProviderConfig | None = None,
) -> tuple[int, int]:
    """Scale coaching history turns & token budget with effective context window."""
    cw, _ = _service_configured_limits(service, provider, model)
    return resolve_smart_history_budget(cw or DEFAULT_CONTEXT_WINDOW_TOKENS)


def context_budget_safety_margin(*, desired_output_tokens: int, context_window_tokens: int) -> int:
    return max(
        CONTEXT_BUDGET_SAFETY_TOKENS,
        min(desired_output_tokens, max(MIN_CONTEXT_OUTPUT_TOKENS, context_window_tokens // 16)),
    )


def available_output_token_budget(
    messages: list[dict[str, Any]] | None,
    *,
    desired_output_tokens: int,
    context_window_tokens: int,
    attachments: list[dict[str, Any]] | None = None,
) -> int:
    return (
        context_window_tokens
        - estimate_request_input_tokens(messages, attachments=attachments)
        - context_budget_safety_margin(desired_output_tokens=desired_output_tokens, context_window_tokens=context_window_tokens)
    )


def minimum_visible_output_tokens(desired_output_tokens: int) -> int:
    return min(max(1, desired_output_tokens), MIN_CONTEXT_OUTPUT_TOKENS)


def essential_system_context(content: str) -> str:
    language_marker = "\n## Language\n"
    if language_marker in content:
        if lang_inst := content.rsplit(language_marker, 1)[1].strip():
            return "## Language\n" + _truncate_coaching_history_content(lang_inst, token_budget=48).strip()
    return "Answer the latest learner request directly and concisely."


def compact_message_content_for_context_budget(
    messages: list[dict[str, Any]],
    index: int,
    *,
    desired_output_tokens: int,
    minimum_output_tokens: int,
    context_window_tokens: int,
    preserved_content: str | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> bool:
    message = messages[index]
    original_content = message.get("content")
    if not isinstance(original_content, str):
        return False
    preserved = str(preserved_content or "").strip()

    def has_visible_budget() -> bool:
        return (
            available_output_token_budget(
                messages, desired_output_tokens=desired_output_tokens, context_window_tokens=context_window_tokens, attachments=attachments
            )
            >= minimum_output_tokens
        )

    message["content"] = preserved
    if not has_visible_budget():
        return False

    source_budget = max(
        1,
        estimate_request_input_tokens([{**message, "content": original_content}]) - estimate_request_input_tokens([dict(message)]),
    )
    best_content = preserved
    low, high = 1, source_budget
    while low <= high:
        candidate_budget = (low + high) // 2
        shortened = _truncate_coaching_history_content(original_content, token_budget=candidate_budget)
        candidate = f"{shortened}\n\n{preserved}" if preserved else shortened
        message["content"] = candidate
        if has_visible_budget():
            best_content = candidate
            low = candidate_budget + 1
        else:
            high = candidate_budget - 1
    message["content"] = best_content
    return True


def compact_messages_for_context_budget(
    messages: list[dict[str, Any]],
    *,
    desired_output_tokens: int,
    minimum_output_tokens: int,
    context_window_tokens: int,
    attachments: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    compacted = [dict(message) for message in messages if isinstance(message, dict)]

    def has_visible_budget() -> bool:
        return available_output_token_budget(
            compacted, desired_output_tokens=desired_output_tokens, context_window_tokens=context_window_tokens, attachments=attachments
        ) >= minimum_output_tokens

    if has_visible_budget() or not compacted:
        return compacted
    def role_at(idx: int) -> str:
        return str(compacted[idx].get("role") or "").strip().lower()
    leading_system_count = 0
    while leading_system_count < len(compacted) and role_at(leading_system_count) in {"system", "developer"}:
        leading_system_count += 1
    def drop_leading_tools() -> None:
        while leading_system_count < len(compacted) and role_at(leading_system_count) == "tool":
            del compacted[leading_system_count]

    drop_leading_tools()
    if has_visible_budget() or not compacted:
        return compacted

    for index in range(len(compacted) - 1):
        if has_visible_budget():
            return compacted
        if role_at(index) in {"system", "developer"}:
            continue
        compact_message_content_for_context_budget(
            compacted, index, desired_output_tokens=desired_output_tokens,
            minimum_output_tokens=minimum_output_tokens, context_window_tokens=context_window_tokens, attachments=attachments,
        )

    if has_visible_budget():
        return compacted

    while not has_visible_budget() and len(compacted) > leading_system_count + 1:
        oldest_idx = leading_system_count
        drop_end = oldest_idx + 1
        oldest_role = role_at(oldest_idx)
        if oldest_role == "assistant" and compacted[oldest_idx].get("tool_calls"):
            while drop_end < len(compacted) and role_at(drop_end) == "tool":
                drop_end += 1
        elif oldest_role == "user":
            while drop_end < len(compacted) - 1 and role_at(drop_end) != "user":
                drop_end += 1
            while drop_end < len(compacted) and role_at(drop_end) == "tool":
                drop_end += 1
        if drop_end >= len(compacted):
            break
        del compacted[oldest_idx:drop_end]
        drop_leading_tools()

    if has_visible_budget() or not compacted:
        return compacted

    for index, item in enumerate(compacted):
        if str(item.get("role") or "").strip().lower() not in {"system", "developer"}:
            continue
        compact_message_content_for_context_budget(
            compacted, index, desired_output_tokens=desired_output_tokens,
            minimum_output_tokens=minimum_output_tokens, context_window_tokens=context_window_tokens,
            preserved_content=essential_system_context(str(item.get("content") or "")), attachments=attachments,
        )
        if has_visible_budget():
            return compacted

    compact_message_content_for_context_budget(
        compacted, len(compacted) - 1, desired_output_tokens=desired_output_tokens,
        minimum_output_tokens=minimum_output_tokens, context_window_tokens=context_window_tokens, attachments=attachments,
    )
    return compacted


def prepare_context_budget(
    service: Any,
    messages: list[dict[str, Any]],
    *,
    model: str | None = None,
    requested_max_tokens: int | None = None,
    prefer_configured_output: bool = False,
    provider: ProviderConfig | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], int]:
    config = provider or getattr(service, "_config", None)
    context_window_tokens, _ = _service_configured_limits(service, config, model)
    desired_output_tokens = desired_output_token_budget(
        service, model=model, requested_max_tokens=requested_max_tokens,
        prefer_configured_output=prefer_configured_output, provider=config,
    )
    if context_window_tokens is None:
        return messages, desired_output_tokens

    minimum_output = minimum_visible_output_tokens(desired_output_tokens)
    available = available_output_token_budget(
        messages, desired_output_tokens=desired_output_tokens, context_window_tokens=context_window_tokens, attachments=attachments,
    )
    if available >= minimum_output:
        return messages, min(desired_output_tokens, available)

    compacted_messages = compact_messages_for_context_budget(
        messages, desired_output_tokens=desired_output_tokens,
        minimum_output_tokens=minimum_output, context_window_tokens=context_window_tokens, attachments=attachments,
    )
    available = available_output_token_budget(
        compacted_messages, desired_output_tokens=desired_output_tokens, context_window_tokens=context_window_tokens, attachments=attachments,
    )
    if available >= minimum_output:
        return compacted_messages, min(desired_output_tokens, available)

    raise ContextBudgetExhaustedError(
        context_window_tokens=context_window_tokens,
        input_tokens=estimate_request_input_tokens(compacted_messages, attachments=attachments),
        minimum_output_tokens=minimum_output,
    )


def effective_output_token_budget(
    service: Any,
    messages: list[dict[str, Any]] | None,
    *,
    model: str | None = None,
    requested_max_tokens: int | None = None,
    prefer_configured_output: bool = False,
    provider: ProviderConfig | None = None,
    attachments: list[dict[str, Any]] | None = None,
) -> int:
    config = provider or getattr(service, "_config", None)
    context_window_tokens, _ = _service_configured_limits(service, config, model)
    desired = desired_output_token_budget(
        service, model=model, requested_max_tokens=requested_max_tokens,
        prefer_configured_output=prefer_configured_output, provider=config,
    )
    if context_window_tokens is None:
        return desired
    minimum_output = minimum_visible_output_tokens(desired)
    available = available_output_token_budget(
        messages, desired_output_tokens=desired, context_window_tokens=context_window_tokens, attachments=attachments,
    )
    if available < minimum_output:
        raise ContextBudgetExhaustedError(
            context_window_tokens=context_window_tokens,
            input_tokens=estimate_request_input_tokens(messages, attachments=attachments),
            minimum_output_tokens=minimum_output,
        )
    return min(desired, available)


def context_budget_status_reply(response_language: str | None) -> str:
    return _localized_text(
        "This content is too long to leave enough room for a complete reply right now. Shorten this message or continue in a new, more focused conversation.",
        "这次内容太长，暂时无法留出足够空间生成完整回答。请缩短本次内容或从新的对话继续。",
        response_language,
    )


def context_budget_agentic_result(
    *,
    response_language: str | None,
    attachment_delivery: dict[str, Any],
) -> dict[str, Any]:
    return {
        "content": context_budget_status_reply(response_language),
        "steps": [],
        "summary": None,
        "next_step": None,
        "stop_reason": "context_budget_exhausted",
        "tool_events": [],
        "fell_back": False,
        **attachment_delivery,
    }
