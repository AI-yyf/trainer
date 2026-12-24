"""Unified persistence helper for review-queue actions and chat recall attempts.

Enforces ``assistance_level`` monotonicity against ``AttemptStore``, same-turn
``pending_verification_concepts``, and closed-book reveal state so LLM tool
calls can never fabricate independent mastery or double-advance FSRS.
"""

from __future__ import annotations

import logging
from typing import Any

from ...core.event_ledger import EVENT_PRACTICE_SUBMISSION_RECORDED
from ...core.models import utc_now_iso
from ...features.learning.memory.proactive_review_concepts import (
    normalize_review_concept_key,
)
from ...features.learning.training.assistance import (
    is_independent_mastery_eligible,
    merge_assistance_level,
    normalize_assistance_level,
)
from ...features.learning.training.attempt_store import content_hash
from ...features.learning.training.evidence import (
    pinned_card_resource,
    resolve_recall_assistance_level,
)
from ...features.learning.training.skill_evidence import persist_skill_projection

logger = logging.getLogger("trainer.llm.tools")


def _same_turn_demonstrated(memory_service: Any, workspace_id: str, concept: str, turn_key: str) -> bool:
    if not concept or not callable(getattr(memory_service, "_structured_for", None)):
        return False
    target_key = normalize_review_concept_key(concept)
    if not target_key:
        return False
    structured = memory_service._structured_for(workspace_id)
    raw_pending = (getattr(structured, "_workspace", {}) or {}).get("pending_verification_concepts")
    if not isinstance(raw_pending, dict):
        return False
    entry = raw_pending.get(target_key)
    if not isinstance(entry, dict):
        return False
    level = normalize_assistance_level(entry.get("assistance_level"))
    if level != "demonstrated":
        return False
    if turn_key and str(entry.get("last_turn_key") or "").strip() == turn_key:
        return True
    return entry.get("independent_verified") is not True and bool(entry.get("last_turn_key"))


def resolve_chat_review_assistance(
    runtime: Any,
    memory_service: Any,
    workspace_id: str,
    *,
    card_id: str,
    concept: str,
    requested_assistance: str | None = None,
    revealed_answer: bool = False,
    turn_key: str = "",
) -> str:
    """Resolve effective assistance level for a chat recall/review update."""
    level = normalize_assistance_level(requested_assistance or "independent")
    if card_id and runtime is not None:
        level = merge_assistance_level(
            level,
            resolve_recall_assistance_level(runtime, workspace_id, card_id, requested_assistance),
        )
    if revealed_answer:
        level = merge_assistance_level(level, "demonstrated")
    if _same_turn_demonstrated(memory_service, workspace_id, concept, turn_key):
        level = merge_assistance_level(level, "demonstrated")
    return level


def persist_chat_review_outcome(
    *,
    runtime: Any,
    memory_service: Any,
    workspace_id: str,
    card_id: str,
    concept: str,
    focus_area: str,
    review_action: str,
    rating: str | None,
    verified_recall: bool,
    effective_assistance: str,
    task_hint: str,
    note: str,
) -> tuple[list[Any], dict[str, Any] | None]:
    """Persist a chat review/recall update atomically without double-advancing FSRS."""
    effective_verified = bool(
        verified_recall
        and rating is not None
        and (rating == "again" or is_independent_mastery_eligible(effective_assistance))
    )
    if review_action == "done" and rating is not None:
        # Both passed and failed genuine recall attempts must be recorded honestly.
        passed = rating != "again"
    else:
        passed = bool(rating and rating != "again")

    attempt_store = getattr(runtime, "attempt_store", None) if runtime is not None else None
    has_card = bool(card_id and callable(getattr(memory_service, "get_card", None)) and memory_service.get_card(workspace_id, card_id) is not None)
    card_fsrs: dict[str, Any] | None = None

    batch_ctx = (
        memory_service.structured_write_batch(workspace_id)
        if callable(getattr(memory_service, "structured_write_batch", None))
        else None
    )

    def _execute() -> list[Any]:
        nonlocal card_fsrs
        # Let apply_review_queue_action update MasteryRecord/queue state once; skip duplicate card FSRS when we handle card_id below.
        created = memory_service.apply_review_queue_action(
            workspace_id,
            concept,
            review_action,
            focus_area=focus_area or concept,
            task_hint=task_hint,
            note=note,
            verified_recall=effective_verified,
            rating=rating,
            skip_card_fsrs=has_card,
        )
        if rating is not None and (verified_recall or review_action in {"done", "reset"}):
            structured = memory_service._structured_for(workspace_id) if callable(getattr(memory_service, "_structured_for", None)) else None
            if not passed and structured is not None:
                structured.record_weakness(
                    focus_area or concept,
                    note or f"Chat recall miss on {concept}.",
                    severity=1,
                    review_after_days=1,
                    context=card_id or "chat_review",
                )
            if has_card and callable(getattr(memory_service, "schedule_training_card_recall", None)):
                try:
                    card_fsrs = memory_service.schedule_training_card_recall(
                        workspace_id,
                        training_card_id=card_id,
                        passed=passed,
                        rating=rating,
                        assistance_level=effective_assistance,
                    )
                except (RuntimeError, TypeError, ValueError) as exc:
                    logger.debug("schedule_training_card_recall skipped: %s", exc)
            if attempt_store is not None and (has_card or concept):
                target_card_id = card_id or f"concept:{normalize_review_concept_key(concept)}"
                card_record = memory_service.get_card(workspace_id, card_id) if has_card else None
                attempt = attempt_store.start_recall_attempt(
                    workspace_id=workspace_id,
                    card_id=target_card_id,
                    assistance_level=effective_assistance,
                )
                attempt_store.record_evidence(
                    attempt_id=attempt["attempt_id"],
                    caller_workspace_id=workspace_id,
                    artifact_hash=content_hash(f"chat_review|{workspace_id}|{target_card_id}|{rating}|{utc_now_iso()}"),
                    result="passed" if passed else "failed",
                    trust_level="controlled_check" if effective_verified else "self_reported",
                    runner_version="trainer-chat-review",
                    execution_location="session",
                    dimension="delayed_recall",
                    evidence_kind="recall",
                    recall_rating=rating,
                    failure_reason=None if passed else (note or "Learner recall missed in chat."),
                    **pinned_card_resource(card_record),
                )
                if runtime is not None:
                    persist_skill_projection(runtime, workspace_id, attempt["attempt_id"])
            ledger = getattr(runtime, "event_ledger", None) if runtime is not None else None
            if ledger is not None:
                ledger.record_event(
                    EVENT_PRACTICE_SUBMISSION_RECORDED,
                    actor="learner",
                    scope="training",
                    project_id=workspace_id,
                    workspace_id=workspace_id,
                    payload_ref={
                        "concept": concept,
                        "card_id": card_id,
                        "source": "chat_recall",
                        "rating": rating,
                        "passed": passed,
                        "assistance_level": effective_assistance,
                        "verification_state": "verified" if effective_verified else "self_reported",
                    },
                    idempotency_key=f"chat-recall:{workspace_id}:{card_id or normalize_review_concept_key(concept)}:{utc_now_iso()}",
                )
        return list(created or [])

    if batch_ctx is not None:
        with batch_ctx:
            entries = _execute()
    else:
        entries = _execute()
    return entries, card_fsrs
