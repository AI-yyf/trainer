"""CardGenerationService part 1/5: __init__, _has_usable_llm_provider, _finalize_card, _score_card, _validate_llm_data, _llm_failure_key, _remember_llm_failure, _take_llm_failure."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from .card_generator_card_fields import (
    _FLASH_REQUIRED_FIELDS,
    _PRACTICE_REQUIRED_FIELDS,
    _utc_now_iso,
    derive_acceptance_criteria,
)
from .card_generator_parse_llm_json import (
    _has_flash_answer_key,
    _indexed_file_practice_target,
    _model_card_from_fields,
    _validate_fields,
)
from .card_templates import _GUIDED_SCENARIO_PACK_RESOURCE as _GUIDED_SCENARIO_PACK_RESOURCE
from .card_templates import _SOURCE_MAP as _SOURCE_MAP
from .card_templates import _WHY_NOW_MESSAGES as _WHY_NOW_MESSAGES
from .card_templates import (
    _apply_context_pedagogy_controls,
    _ensure_flash_contract,
    _fallback_provenance_copy,
    _has_expected_card_language,
    _localized_why_now,
    _match_guided_scenario_pack,
    _replace_mismatched_card_prose,
    _subject_lane,
)
from .guided_packs import (
    _apply_guided_workspace_facts,
    _enforce_learning_loop_contract,
    _ensure_practice_contract,
    _guided_fact_path,
)

if TYPE_CHECKING:
    from ....core.event_ledger import EventLedgerService

logger = logging.getLogger(__name__)


class CardGenerationServiceCore:

    """Generates training card candidates from various sources.

    When a ProviderService is supplied, each source handler attempts to use
    the LLM to generate richer content. On failure (LLM unavailable, parse
    error, missing fields), the handler falls back to a deterministic template.
    """

    def __init__(self, provider_service: Any | None = None, event_ledger: EventLedgerService | None = None) -> None:
        self._provider = provider_service
        self._event_ledger = event_ledger
        self._pending_llm_failure_reasons: dict[tuple[int, str, str], str] = {}

    def _has_usable_llm_provider(self) -> bool:
        if self._provider is None:
            return False
        checker = getattr(self._provider, "has_usable_credential", None)
        if callable(checker):
            return bool(checker())
        return True

    def _finalize_card(
        self,
        card: TrainingCardCandidateSnapshot,
        source: str,
        context: CardGenerationContext,
        *,
        fallback_reason: str | None = None,
        generation_source: str | None = None,
    ) -> TrainingCardCandidateSnapshot:
        """Apply shared card contracts and record the creation event."""
        if not card.card_id or len(card.card_id) < 36:
            card.card_id = str(uuid4())
        card.status = card.status or "candidate"
        card.created_from = _SOURCE_MAP.get(source, "conversation")
        if not card.source_chain:
            card.source_chain = ["card_generation_router"]
        if source == "resource_knowledge" and (
            card.scenario_pack == _GUIDED_SCENARIO_PACK_RESOURCE
            or _match_guided_scenario_pack(
                context, source=source, allow_resource_content=self._has_usable_llm_provider(),
            ) is None
        ):
            grounded = _apply_guided_workspace_facts(card, pack=_GUIDED_SCENARIO_PACK_RESOURCE, context=context)
            card = card.model_copy(update={
                "source_chain": grounded.source_chain,
                "trust_state": grounded.trust_state,
                "scenario_pack": _GUIDED_SCENARIO_PACK_RESOURCE,
            })
        card = _ensure_flash_contract(card, context, source)
        card = _ensure_practice_contract(card, context)
        card = _replace_mismatched_card_prose(card, context)
        card = _enforce_learning_loop_contract(card, context)
        current_path = _guided_fact_path(context.current_file_path)
        indexed_target = _indexed_file_practice_target(context, source, card.card_type)
        if indexed_target:
            card = card.model_copy(update={"files_to_touch": [indexed_target]})
        elif card.card_type == "practice" and current_path and (
            context.current_file_content or context.current_file_excerpt
        ) and source in {"conversation_gap", "practice_feedback"}:
            basename = current_path.replace("\\", "/").rsplit("/", 1)[-1]
            targets = [
                current_path if target.replace("\\", "/") == basename else target
                for target in card.files_to_touch
            ]
            card = card.model_copy(update={"files_to_touch": targets or [current_path]})
        card.why_now = card.why_now or _WHY_NOW_MESSAGES.get(
            source, f"Fallback card generated from {source or 'conversation_gap'}."
        )
        card.why_now = _localized_why_now(source, card.why_now, context.response_language)
        creation_payload: dict[str, Any] = {
            "card_id": card.card_id,
            "card_type": card.card_type,
            "created_from": card.created_from,
            "title": card.title,
            "focus_area": card.focus_area,
            "target_skill": card.target_skill,
        }
        if context.resource_id and context.resource_version_id and context.resource_content_hash:
            pinned_source = {
                "resource_id": context.resource_id,
                "resource_version_id": context.resource_version_id,
                "resource_content_hash": context.resource_content_hash,
                "resource_location": context.resource_location,
            }
            card = card.model_copy(update=pinned_source)
            creation_payload.update(pinned_source)
        if fallback_reason:
            source_marker, detail = _fallback_provenance_copy(fallback_reason, context.response_language)
            source_chain = list(card.source_chain)
            if source_marker not in source_chain:
                source_chain.append(source_marker)
            card = card.model_copy(update={
                "generation_source": "deterministic_fallback",
                "generation_status": "degraded",
                "generation_fallback_reason": fallback_reason,
                "generation_recoverable": True,
                "provider_attempted": True,
                "model_output_valid": False,
                "source_chain": source_chain,
                "why_now": f"{card.why_now} {detail}".strip(),
            })
            creation_payload.update({
                "generation_source": "deterministic_fallback",
                "generation_status": "degraded",
                "generation_fallback_reason": fallback_reason,
                "generation_recoverable": True,
            })
        elif generation_source:
            card = card.model_copy(update={
                "generation_source": generation_source,
                "generation_status": "complete",
                "generation_recoverable": False,
            })
            creation_payload.update({
                "generation_source": generation_source,
                "generation_status": "complete",
                "generation_recoverable": False,
            })
        now = _utc_now_iso()
        if not card.created_at:
            card.created_at = now
        if not card.updated_at:
            card.updated_at = now
        card = _apply_context_pedagogy_controls(card, context)
        if not card.acceptance_criteria and card.card_type == "practice" and _subject_lane(context) == "code":
            card = card.model_copy(update={
                "acceptance_criteria": derive_acceptance_criteria(
                    card.deliverable,
                    card.grading_rubric,
                    context.target_skill or context.focus_area or card.target_skill or "",
                    language=context.response_language,
                )
            })
        if not card.project_id and context.workspace_id:
            card = card.model_copy(update={"project_id": context.workspace_id})
        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "card_candidate_created",
                actor="system",
                scope="card",
                project_id=context.workspace_id,
                source_chain=["card_generation_router", source],
                payload_ref=creation_payload,
                before_state_ref={},
                after_state_ref={"card_id": card.card_id, "status": card.status},
                reversibility="reversible",
                audit_note=f"Card candidate '{card.card_id}' created from '{source}'",
            )
        return card

    def _score_card(self, card: TrainingCardCandidateSnapshot, learner_state: dict) -> float:
        """Priority scoring in [0.0, 1.0]."""
        score = 0.5
        if card.target_skill:
            score += 0.15
        if card.created_from == "review_due":
            score += 0.2
        if not card.focus_area:
            score -= 0.15
        score += 0.04 * max(-5, min(5, int(getattr(card, "card_priority", 0) or 0)))
        if bool(getattr(card, "important", False)):
            score += 0.05
        weaknesses = learner_state.get("weaknesses", [])
        if isinstance(weaknesses, list) and card.focus_area in weaknesses:
            score += 0.15
        return max(0.0, min(1.0, score))

    def _validate_llm_data(
        self,
        data: dict[str, Any] | None,
        context: CardGenerationContext,
        source: str,
        card_type: str,
    ) -> tuple[TrainingCardCandidateSnapshot | None, str | None]:
        """Validate one parsed LLM payload and return (card, failure_reason)."""
        if data is None:
            return None, "invalid_json"
        required = _PRACTICE_REQUIRED_FIELDS if card_type == "practice" else _FLASH_REQUIRED_FIELDS
        if not _validate_fields(data, required):
            return None, "missing_required_fields"
        if card_type == "flash" and not _has_flash_answer_key(data):
            return None, "missing_required_fields"
        if not _has_expected_card_language(
            data, context.response_language, project_checks=bool(context.project_verification_steps),
        ):
            return None, "language_mismatch"
        try:
            return _model_card_from_fields(data, context, source, card_type), None
        except Exception:
            return None, "invalid_card"

    def _llm_failure_key(self, context: CardGenerationContext, source: str, card_type: str) -> tuple[int, str, str]:
        return (id(context), source, card_type)

    def _remember_llm_failure(self, context: CardGenerationContext, source: str, card_type: str, reason: str) -> None:
        if len(self._pending_llm_failure_reasons) > 256:
            self._pending_llm_failure_reasons.clear()
        self._pending_llm_failure_reasons[self._llm_failure_key(context, source, card_type)] = reason

    def _take_llm_failure(self, context: CardGenerationContext, source: str, card_type: str) -> str | None:
        return self._pending_llm_failure_reasons.pop(self._llm_failure_key(context, source, card_type), None)

    def _record_llm_generation_failure(
        self, context: CardGenerationContext, source: str, card_type: str, reason: str,
    ) -> None:
        self._remember_llm_failure(context, source, card_type, reason)
        if self._event_ledger is not None:
            self._event_ledger.record_event(
                "card_generation_failed",
                actor="system",
                scope="card",
                project_id=context.workspace_id,
                payload_ref={"source": source, "card_type": card_type, "reason": reason},
                reversibility="irreversible",
                audit_note=f"Card generation failed ({reason}) for source='{source}'",
            )

    def _build_card_from_llm_data(
        self,
        data: dict[str, Any] | None,
        context: CardGenerationContext,
        source: str,
        card_type: str,
    ) -> TrainingCardCandidateSnapshot | None:
        """Validate one provider payload and convert it into a card candidate."""
        card, failure_reason = self._validate_llm_data(data, context, source, card_type)
        if card is not None:
            return card
        assert failure_reason is not None
        logger.warning("LLM response failed validation (%s) for source=%s", failure_reason, source)
        self._record_llm_generation_failure(context, source, card_type, failure_reason)
        return None
