"""CardGenerationService part 5/5: generate_card_stream."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator

from ....core.models import (
    CardGenerationContext,
)
from .card_generator_card_fields import (
    _PRACTICE_REQUIRED_FIELDS,
    _generation_max_tokens,
)
from .card_generator_card_fields import _build_prompt as _build_prompt
from .card_generator_card_fields import (
    _make_guided_scenario_pack_card as _make_guided_scenario_pack_card,
)
from .card_generator_card_fields import derive_acceptance_criteria as derive_acceptance_criteria
from .card_generator_generate_from_practice import (
    CardGenerationServiceGenerateFromPractice,
    _default_card_type_for_source,
    _normalize_generation_source,
)
from .card_generator_parse_llm_json import _parse_llm_json as _parse_llm_json
from .card_generator_parse_llm_json import _validate_fields
from .card_templates import (
    _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS as _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS,
)
from .card_templates import (
    _CARD_STREAM_IDLE_TIMEOUT_SECONDS as _CARD_STREAM_IDLE_TIMEOUT_SECONDS,
)
from .card_templates import (
    _EXPLICIT_CARD_FALLBACK_COPY as _EXPLICIT_CARD_FALLBACK_COPY,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_CATALOG as _GUIDED_SCENARIO_PACK_CATALOG,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEBUG as _GUIDED_SCENARIO_PACK_DEBUG,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEPENDENCY as _GUIDED_SCENARIO_PACK_DEPENDENCY,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_FUNCTION as _GUIDED_SCENARIO_PACK_FUNCTION,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_REMOTE as _GUIDED_SCENARIO_PACK_REMOTE,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_RESOURCE as _GUIDED_SCENARIO_PACK_RESOURCE,
)
from .card_templates import (
    _PROJECT_CARD_CORE_PROSE as _PROJECT_CARD_CORE_PROSE,
)
from .card_templates import (
    _RESOURCE_BLOCKING_FLAGS as _RESOURCE_BLOCKING_FLAGS,
)
from .card_templates import (
    _SOURCE_MAP as _SOURCE_MAP,
)
from .card_templates import (
    _WHY_NOW_MESSAGES as _WHY_NOW_MESSAGES,
)
from .card_templates import (
    _WHY_NOW_MESSAGES_BY_LOCALE as _WHY_NOW_MESSAGES_BY_LOCALE,
)
from .card_templates import (
    _WHY_NOW_MESSAGES_ZH as _WHY_NOW_MESSAGES_ZH,
)
from .card_templates import (
    _ZH_CARD_PROSE_FIELDS as _ZH_CARD_PROSE_FIELDS,
)
from .card_templates import (
    CardGenerationProviderFailure as CardGenerationProviderFailure,
)
from .card_templates import (
    CardGenerationStreamError as CardGenerationStreamError,
)
from .card_templates import (
    CardGenerationStreamEvent as CardGenerationStreamEvent,
)
from .card_templates import (
    CardGenerationStreamInterrupted as CardGenerationStreamInterrupted,
)
from .card_templates import (
    _fallback_provenance_copy as _fallback_provenance_copy,
)
from .card_templates import (
    _has_expected_card_language as _has_expected_card_language,
)
from .card_templates import (
    _localized_why_now as _localized_why_now,
)
from .card_templates import (
    _match_guided_scenario_pack,
    _prefers_chinese,
)

logger = logging.getLogger(__name__)


class CardGenerationService(CardGenerationServiceGenerateFromPractice):

    async def generate_card_stream(
        self,
        source: str,
        context: CardGenerationContext,
        cancel_event: asyncio.Event | None = None,
    ) -> AsyncIterator[CardGenerationStreamEvent]:
        """Stream provider chunks and finish with one validated card candidate."""
        source = _normalize_generation_source(source)
        usable_provider = self._has_usable_llm_provider()
        guided_pack = (
            _match_guided_scenario_pack(
                context,
                source=source,
                allow_resource_content=usable_provider,
            )
            if (not usable_provider or source == "resource_knowledge")
            else None
        )
        if guided_pack:
            yield CardGenerationStreamEvent(card=self.generate_card(source, context, allow_llm=False))
            return
        if source not in _SOURCE_MAP:
            raise CardGenerationStreamError(source, reason="unknown_source")
        if self._provider is None:
            raise RuntimeError("Card generation provider is not configured.")

        card_type = _default_card_type_for_source(source, context)
        raw_parts: list[str] = []
        stream_kwargs: dict[str, object] = {
            "temperature": 0.7,
            "max_tokens": _generation_max_tokens(self._provider),
        }
        if cancel_event is not None:
            stream_kwargs["cancel_event"] = cancel_event
        last_stream_error: Exception | None = None
        for stream_attempt in range(2):
            try:
                stream_iterator = self._provider.chat_completion_stream(
                    self._llm_messages(context, source, card_type), **stream_kwargs,
                ).__aiter__()
                while True:
                    try:
                        chunk = await asyncio.wait_for(
                            stream_iterator.__anext__(), timeout=_CARD_STREAM_IDLE_TIMEOUT_SECONDS,
                        )
                    except StopAsyncIteration:
                        break
                    if not isinstance(chunk, str) or not chunk:
                        continue
                    raw_parts.append(chunk)
                    yield CardGenerationStreamEvent(chunk=chunk)
                last_stream_error = None
                break
            except asyncio.CancelledError:
                raise
            except asyncio.TimeoutError as exc:
                last_stream_error = exc
                break
            except Exception as exc:
                logger.warning("Training card generation stream attempt %d failed (%s)", stream_attempt, exc.__class__.__name__)
                last_stream_error = exc
                if stream_attempt == 0 and not raw_parts:
                    await asyncio.sleep(1.5)
                    continue
                break
        if last_stream_error is not None:
            if isinstance(last_stream_error, asyncio.TimeoutError) and not raw_parts:
                fallback_source = "plan_requirement" if str(context.plan_stage_id or "").strip() else source
                yield CardGenerationStreamEvent(
                    card=self.generate_card(
                        fallback_source, context, allow_llm=False, fallback_reason="provider_stalled",
                    )
                )
                return
            if self._event_ledger is not None:
                self._event_ledger.record_event(
                    "card_generation_failed",
                    actor="system",
                    scope="card",
                    project_id=context.workspace_id,
                    payload_ref={"source": source, "card_type": card_type, "reason": "stream_interrupted", "retryable": True, "recoverable": True},
                    reversibility="irreversible",
                    audit_note=f"Card generation stream interrupted before validation; source='{source}' can be retried.",
                )
            raise CardGenerationStreamError(source) from last_stream_error

        parsed_payload = _parse_llm_json("".join(raw_parts))
        if (
            parsed_payload and card_type == "practice" and context.project_verification_steps
            and _prefers_chinese(context.response_language)
            and _validate_fields(parsed_payload, _PRACTICE_REQUIRED_FIELDS)
            and (cancel_event is None or not cancel_event.is_set())
        ):
            parsed_payload = await self._localize_project_card_core(parsed_payload)
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError
        card = self._build_card_from_llm_data(parsed_payload, context, source, card_type)
        if card is None:
            fallback_reason = self._take_llm_failure(context, source, card_type) or "invalid_card"
            if guided_pack:
                card = self.generate_card(source, context, allow_llm=False, fallback_reason=fallback_reason)
            else:
                raise CardGenerationStreamError(source, reason=fallback_reason)
        else:
            card = self._finalize_card(card, source, context, generation_source="model")
            if guided_pack:
                guardrail = self.generate_card(source, context, allow_llm=False)
                card = self._merge_guided_guardrail(card, guardrail)
        yield CardGenerationStreamEvent(card=card)
