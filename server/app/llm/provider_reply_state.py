"""Per-reply state bookkeeping for :class:`~app.llm.provider_service.ProviderService`.

Kept apart from the provider transport: these accessors only record what the last reply
produced (usage, reasoning, failure, override, stream finalization) so callers can read it
after the turn. ``ProviderService`` still creates the ContextVar holders in ``__init__``;
this mixin declares and uses them.
"""

from __future__ import annotations

from contextvars import ContextVar
from typing import TYPE_CHECKING, Any

from ..core.models import ProviderConfig
from .harness import build_latest_token_usage
from .provider.errors import ContextBudgetExhaustedError
from .provider.failure_copy import (
    provider_failure_next_step_text,
    provider_failure_reply_text,
    provider_failure_summary_text,
)
from .provider.redaction import _compact_text, redact_provider_error
from .provider.runtime_shared import logger


class ProviderReplyStateMixin:
    """Reply-state accessors shared by ``ProviderService``."""

    if TYPE_CHECKING:
        _config: ProviderConfig | None
        _api_key: str | None
        _last_reply_failure: ContextVar[dict[str, Any] | None]
        _last_reply_override: ContextVar[dict[str, Any] | None]
        _last_stream_finalization: ContextVar[tuple[str, str] | None]
        _last_reply_usage: ContextVar[dict[str, Any] | None]
        _last_reply_reasoning: ContextVar[dict[str, Any] | None]
        _agent_context_budget_states: dict[int, dict[str, ContextBudgetExhaustedError | None]]

        def reset_transport_client(self) -> None: ...

    def clear_last_reply_state(self) -> None:
        self.clear_last_reply_failure()
        self.clear_last_reply_override()
        self._last_stream_finalization.set(None)
        self._last_reply_usage.set(None)
        self._last_reply_reasoning.set(None)

    def clear_last_reply_failure(self) -> None:
        self._last_reply_failure.set(None)

    def clear_last_reply_override(self) -> None:
        self._last_reply_override.set(None)

    def _record_last_reply_usage(
        self,
        raw_usage: Any,
        *,
        model: str | None = None,
    ) -> dict[str, Any] | None:
        resolved_model = str(model or "").strip() or (
            str(getattr(self._config, "model", "") or "").strip() if self._config is not None else ""
        )
        normalized = build_latest_token_usage(raw_usage, model=resolved_model)
        if normalized is not None:
            self._last_reply_usage.set(normalized)
        return normalized

    def peek_last_reply_usage(self) -> dict[str, Any] | None:
        usage = self._last_reply_usage.get()
        return dict(usage) if isinstance(usage, dict) else None

    def consume_last_reply_usage(self) -> dict[str, Any] | None:
        usage = self.peek_last_reply_usage()
        self._last_reply_usage.set(None)
        return usage

    def _record_last_reply_reasoning(
        self,
        reasoning_text: object,
        duration_ms: int | None = None,
    ) -> None:
        cleaned = str(reasoning_text or "").strip()
        if not cleaned:
            return
        payload: dict[str, Any] = {"text": cleaned[:16_000]}
        if isinstance(duration_ms, int) and not isinstance(duration_ms, bool) and duration_ms >= 0:
            payload["duration_ms"] = duration_ms
        self._last_reply_reasoning.set(payload)

    def peek_last_reply_reasoning(self) -> dict[str, Any] | None:
        reasoning = self._last_reply_reasoning.get()
        return dict(reasoning) if isinstance(reasoning, dict) else None

    def consume_last_reply_reasoning(self) -> dict[str, Any] | None:
        reasoning = self.peek_last_reply_reasoning()
        self._last_reply_reasoning.set(None)
        return reasoning

    def _record_stream_finalization(self, raw_content: str, final_content: str) -> None:
        self._last_stream_finalization.set((raw_content, final_content))

    def consume_stream_finalization(self) -> tuple[str, str] | None:
        finalization = self._last_stream_finalization.get()
        self._last_stream_finalization.set(None)
        return finalization

    def _agent_provider_context_budget_exhausted(self, provider: object) -> bool:
        state = self._agent_context_budget_states.get(id(provider))
        return isinstance(state, dict) and isinstance(state.get("error"), ContextBudgetExhaustedError)

    def peek_last_reply_failure(self) -> dict[str, Any] | None:
        failure = self._last_reply_failure.get()
        if not isinstance(failure, dict):
            return None
        return dict(failure)

    def consume_last_reply_failure(self) -> dict[str, Any] | None:
        failure = self.peek_last_reply_failure()
        self.clear_last_reply_failure()
        return failure

    def peek_last_reply_override(self) -> dict[str, Any] | None:
        override = self._last_reply_override.get()
        if not isinstance(override, dict):
            return None
        return dict(override)

    def consume_last_reply_override(self) -> dict[str, Any] | None:
        override = self.peek_last_reply_override()
        self.clear_last_reply_override()
        return override

    def _record_last_reply_failure(
        self,
        *,
        category: str,
        detail: str,
        retryable: bool,
        status_code: int | None,
        provider_reachable: bool,
        model_supported: bool | None,
        error: Exception,
    ) -> None:
        # Provider turn failures must be observable in the sidecar log: the
        # user-facing copy is intentionally generic, which previously left a
        # failing gateway with no diagnostic trail at all. ``detail`` is
        # already redacted by the classifier.
        logger.warning(
            "[provider] reply failure category=%s status=%s retryable=%s detail=%s",
            category,
            status_code,
            retryable,
            _compact_text(detail, limit=400),
        )
        if category in {"network", "timeout", "upstream_unavailable", "unknown"}:
            self.reset_transport_client()
        self._last_reply_failure.set(
            {
                "error_category": category,
                "detail": detail,
                "retryable": retryable,
                "status_code": status_code,
                "provider_reachable": provider_reachable,
                "model_supported": model_supported,
                "error": redact_provider_error(error, api_key=self._api_key),
            }
        )

    def _record_last_reply_override(self, **payload: Any) -> None:
        self._last_reply_override.set(dict(payload))

    def provider_failure_summary(self, category: str, response_language: str | None) -> str:
        return provider_failure_summary_text(category, response_language)

    def provider_failure_next_step(self, category: str, response_language: str | None) -> str:
        return provider_failure_next_step_text(category, response_language)

    def provider_failure_reply(
        self,
        category: str,
        detail: str | None,
        response_language: str | None,
    ) -> str:
        return provider_failure_reply_text(
            category,
            detail,
            response_language,
            api_key=self._api_key,
        )
