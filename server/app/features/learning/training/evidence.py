"""evidence helpers: build_evidence_queue_snapshot, recall_rating_for, resolve_recall_assistance_level, schedule_recall_reinforcement, record_recall_evidence."""

from __future__ import annotations

import inspect
import logging
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException

from ....core.models import (
    EvidenceItem,
    EvidenceQueueSnapshot,
    utc_now_iso,
)
from ....core.workspace_scope_runtime import (
    scope_evidence_items_to_workspace,
    scope_evidence_queue_to_runtime_step,
)
from .assistance import (
    fsrs_rating_for_outcome,
    merge_assistance_level,
    normalize_assistance_level,
)
from .attempt_store import content_hash
from .skill_projection import DELAYED_RECALL_MIN_DAYS

if TYPE_CHECKING:
    from ....api.runtime import TrainerRuntime
from .evidence_sources import UnifiedEvidence as UnifiedEvidence
from .evidence_sources import evidence_from_attempt as evidence_from_attempt
from .evidence_sources import evidence_from_handoff as evidence_from_handoff
from .evidence_sources import evidence_from_memory as evidence_from_memory
from .evidence_sources import finalize_unified_evidence as finalize_unified_evidence
from .evidence_sources import pinned_card_resource as pinned_card_resource

logger = logging.getLogger(__name__)


def build_evidence_queue_snapshot(
    *,
    items: list[EvidenceItem],
    workspace_id: str,
    recovered: dict[str, Any] | None,
    recovered_runtime: bool,
    current_plan_id: str = "",
    current_stage_id: str = "",
    current_step: str = "",
) -> EvidenceQueueSnapshot:
    pending = [
        item
        for item in items
        if not item.adopted and not item.rejected_at and not item.deferred_at
    ]
    deferred = [
        item
        for item in items
        if not item.adopted and not item.rejected_at and bool(item.deferred_at)
    ]
    adopted = [item for item in items if item.adopted]
    rejected = [item for item in items if item.rejected_at]
    scoped = scope_evidence_queue_to_runtime_step(
        pending=scope_evidence_items_to_workspace(pending, workspace_id),
        deferred=scope_evidence_items_to_workspace(deferred, workspace_id),
        adopted=scope_evidence_items_to_workspace(adopted, workspace_id),
        rejected=scope_evidence_items_to_workspace(rejected, workspace_id),
        current_step=current_step,
        recovered=recovered_runtime,
        current_plan_id=current_plan_id,
        current_stage_id=current_stage_id,
    )
    return EvidenceQueueSnapshot(
        pending=list(scoped["pending"]),
        deferred=list(scoped["deferred"]),
        adopted=list(scoped["adopted"]),
        rejected=list(scoped["rejected"]),
        history=list(scoped["history"]),
        unscoped=list(scoped.get("unscoped", [])),
        total_count=len(items),
    )


def recall_rating_for(correct: bool, assistance_level: str) -> str:
    """Map the observed recall to an FSRS grade, never to independent by default."""
    return fsrs_rating_for_outcome(correct, assistance_level)


def resolve_recall_assistance_level(
    runtime: "TrainerRuntime",
    workspace_id: str,
    card_id: str,
    requested: object | None = None,
) -> str:
    """Resolve the assistance a recall answer may claim (Contract v3).

    ``requested`` is client-declared and optional: the webview answer lane does
    not send it. The card's active attempt is the server-side record of the help
    the learner already received on this card (hint ladder, chat demonstration),
    so the two merge monotonically — the attempt can only raise the claimed
    level, never lower it. Without an active attempt the declared level stands,
    so an unassisted review recall keeps its ``independent`` grade.
    """
    declared = str(requested).strip() if requested is not None else ""
    fallback = declared or "independent"
    store = getattr(runtime, "attempt_store", None)
    if store is None:
        return normalize_assistance_level(fallback)
    attempt = store.find_active_attempt(
        str(workspace_id or "").strip(), str(card_id or "").strip()
    )
    if attempt is None:
        return normalize_assistance_level(fallback)
    return merge_assistance_level(attempt.get("assistance_level"), fallback)


def schedule_recall_reinforcement(
    runtime: "TrainerRuntime", *, workspace_id: str, card_id: str
) -> None:
    """Bring the card back soon without recording any recall evidence.

    A dependency card whose free-text answer only named the dependency passed the
    keyword fallback: it is not evidence the learner recalled the concept, so no
    recall attempt, evidence row, capability projection, or FSRS advance is
    written. The card is scheduled ``again`` instead, so the next review asks for
    a concrete answer.
    """
    memory = getattr(runtime, "memory_service", None)
    workspace = str(workspace_id or "").strip()
    card = str(card_id or "").strip()
    if memory is None or not workspace or not card:
        return
    try:
        memory.schedule_training_card_recall(
            workspace, training_card_id=card, passed=False, rating="again"
        )
    except (RuntimeError, TypeError, ValueError):
        logger.warning("recall reinforcement scheduling failed", exc_info=True)


def _invoke_schedule_training_card_recall(
    memory: Any, workspace_id: str, *, training_card_id: str, passed: bool,
    rating: str, assistance_level: str, replace_last_review: bool = False,
) -> dict[str, Any] | None:
    kwargs: dict[str, Any] = {
        "training_card_id": training_card_id, "passed": passed,
        "rating": rating, "replace_last_review": replace_last_review,
    }
    fn = memory.schedule_training_card_recall
    try:
        params = inspect.signature(fn).parameters
        accepts = "assistance_level" in params or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    except (TypeError, ValueError):
        accepts = False
    if accepts:
        return fn(workspace_id, assistance_level=assistance_level, **kwargs)
    plan_runtime = getattr(memory, "_plan_runtime", None)
    if plan_runtime is not None and hasattr(plan_runtime, "schedule_training_card_recall"):
        return plan_runtime.schedule_training_card_recall(workspace_id, assistance_level=assistance_level, **kwargs)
    return fn(workspace_id, **kwargs)


def try_handle_self_rated_again_flashcard(
    runtime: "TrainerRuntime", *, workspace_id: str, card_id: str, explicit_rating: str | None,
    learner_answer: str = "", selected_option_index: int | None = None,
    selected_option_indices: list[int] | None = None, fill_blank_answers: dict[Any, Any] | None = None,
    sort_order: list[int] | None = None, assistance_level: object | None = None,
) -> dict[str, object] | None:
    """Record explicit self-rated ``again`` on a text flashcard without a retry loop."""
    if str(explicit_rating or "").strip().lower() != "again" or str(learner_answer or "").strip():
        return None
    if selected_option_index is not None or selected_option_indices or fill_blank_answers or sort_order:
        return None
    memory = runtime.memory_service
    card = memory.get_card(workspace_id, card_id)
    if card is None or card.card_type != "flash" or str(card.answer_mode or "text").strip().lower() != "text":
        return None
    if card.status == "archived" or card.review_state in {"dismissed", "rejected", "deferred"}:
        raise HTTPException(status_code=409, detail="Select an available card from your library.")
    structured = memory._structured_for(workspace_id)
    if card.review_state == "pending":
        card = card.model_copy(update={"review_state": "saved", "updated_at": memory._now().isoformat()})
        structured._training_cards[card.card_id] = card
    if card.status in {"candidate", "needs_primer", "blocked", "skipped"}:
        card = memory.transition_card_status(workspace_id, card.card_id, "active", reason="Self-rated again review recorded.").card
    if card.status == "active":
        card = memory.transition_card_status(workspace_id, card.card_id, "answered", reason="Self-rated again review recorded.").card
    detail = "Marked for review (self-rated Again)."
    feedback: dict[str, object] = {
        "kind": "flashcard_answer", "answer_mode": "text", "correct": False, "score": 0.0,
        "detail": detail, "retry_required": False, "self_rated_again": True, "recall_credited": False, "mismatches": [],
    }
    card = card.model_copy(update={"last_feedback": feedback, "updated_at": memory._now().isoformat()})
    structured._training_cards[card.card_id] = card
    memory._persist_structured(workspace_id)
    recall_evidence = record_recall_evidence(
        runtime, workspace_id=workspace_id, card_id=card_id, correct=False, source="flashcard",
        answer_mode="text", detail=detail, immediate_dimension="delayed_recall", explicit_rating="again",
        assistance_level=resolve_recall_assistance_level(runtime, workspace_id, card_id, assistance_level),
    )
    return {
        "correct": False, "score": 0.0, "detail": detail, "feedback": feedback,
        "card_status": card.status, "retry_required": False, "self_rated_again": True,
        "attempt": None, "recall_evidence": recall_evidence,
    }


def _resolve_honest_recall_rating(
    correct: bool,
    assistance_level: str,
    explicit_rating: str | None = None,
) -> str:
    """Resolve an FSRS grade without allowing self-ratings to inflate failed/assisted recall."""
    base = recall_rating_for(correct, assistance_level)
    requested = str(explicit_rating or "").strip().lower()
    if requested not in {"again", "hard", "good", "easy"}:
        return base
    if not correct:
        return "again"
    if assistance_level != "independent":
        return "again" if requested == "again" else "hard"
    return requested


def record_recall_evidence(
    runtime: "TrainerRuntime",
    *,
    workspace_id: str,
    card_id: str,
    correct: bool,
    source: str,
    answer_mode: str = "",
    detail: str = "",
    assistance_level: str = "independent",
    immediate_dimension: str = "comprehension",
    allow_missing_card: bool = False,
    explicit_rating: str | None = None,
) -> dict[str, Any] | None:
    """Persist one answered recall as capability evidence without a parallel store."""
    workspace = str(workspace_id or "").strip()
    card = str(card_id or "").strip()
    if not workspace or not card:
        return None
    store = getattr(runtime, "attempt_store", None)
    memory = getattr(runtime, "memory_service", None)
    if store is None or memory is None:
        return None
    canonical_assistance = normalize_assistance_level(assistance_level)
    card_record = memory.get_card(workspace, card)
    scheduled: dict[str, Any] | None = None
    rating = _resolve_honest_recall_rating(correct, canonical_assistance, explicit_rating)
    if card_record is None:
        if not allow_missing_card:
            return None
        scheduled = None
    else:
        try:
            scheduled = _invoke_schedule_training_card_recall(
                memory,
                workspace,
                training_card_id=card,
                passed=correct,
                rating=rating,
                assistance_level=canonical_assistance,
            )
        except (RuntimeError, TypeError, ValueError):
            logger.warning("recall FSRS scheduling failed", exc_info=True)
    try:
        delay_days = max(0.0, float((scheduled or {}).get("elapsed_days") or 0.0))
    except (TypeError, ValueError):
        delay_days = 0.0
    delayed = delay_days >= DELAYED_RECALL_MIN_DAYS
    dimension = "delayed_recall" if delayed else immediate_dimension
    evidence_kind = "recall" if dimension == "delayed_recall" else f"{source}_check"
    answer_hash = content_hash(
        f"recall|{workspace}|{card}|{source}|{answer_mode}|{delay_days:.4f}|{utc_now_iso()}"
    )
    attempt = store.start_recall_attempt(
        workspace_id=workspace,
        card_id=card,
        assistance_level=canonical_assistance,
    )
    evidence = store.record_evidence(
        attempt_id=attempt["attempt_id"],
        caller_workspace_id=workspace,
        artifact_hash=answer_hash,
        result="passed" if correct else "failed",
        trust_level="controlled_check",
        runner_version=f"trainer-{source}",
        execution_location="session",
        dimension=dimension,
        evidence_kind=evidence_kind,
        recall_delay_days=delay_days if dimension == "delayed_recall" else None,
        recall_rating=rating,
        failure_reason=None if correct else (detail or "The recall answer did not match the answer key."),
        **pinned_card_resource(card_record),
    )
    if evidence is None:
        return None
    from .skill_evidence import persist_skill_projection

    persist_skill_projection(runtime, workspace, attempt["attempt_id"])
    if correct and canonical_assistance == "independent":
        from ..memory.proactive_review_concepts import (
            mark_pending_verification_concepts_verified,
        )

        concepts_to_clear = [
            str(getattr(card_record, field, "") or "")
            for field in ("focus_area", "title", "target_skill")
        ] if card_record is not None else []
        mark_pending_verification_concepts_verified(memory, workspace, concepts_to_clear)
    return {
        "evidence_id": evidence.get("evidence_id"),
        "dimension": dimension,
        "delay_days": round(delay_days, 4),
        "delayed_recall": delayed,
        "rating": rating,
        "scheduled": scheduled,
    }


def try_adjust_answered_flashcard_rating(
    runtime: "TrainerRuntime",
    *,
    workspace_id: str,
    card_id: str,
    explicit_rating: str | None,
    learner_answer: str = "",
    selected_option_index: int | None = None,
    selected_option_indices: list[int] | None = None,
    fill_blank_answers: dict[Any, Any] | None = None,
    sort_order: list[int] | None = None,
    assistance_level: object | None = None,
) -> dict[str, object] | None:
    """Adjust FSRS rating on an already-answered flashcard without re-grading or duplicating attempts."""
    requested = str(explicit_rating or "").strip().lower()
    if requested not in {"again", "hard", "good", "easy"}:
        return None
    has_fresh_structured = (
        selected_option_index is not None
        or bool(selected_option_indices)
        or bool(fill_blank_answers)
        or bool(sort_order)
    )
    if has_fresh_structured:
        return None
    memory = getattr(runtime, "memory_service", None)
    if memory is None:
        return None
    card = memory.get_card(workspace_id, card_id)
    if (
        card is None
        or card.card_type != "flash"
        or card.review_state != "saved"
        or card.status not in {"answered", "reviewed"}
    ):
        return None
    submitted_text = str(learner_answer or "").strip()
    existing_text = str(card.learner_answer or "").strip()
    if submitted_text and submitted_text != existing_text:
        return None
    last_feedback = dict(card.last_feedback) if isinstance(card.last_feedback, dict) else {}
    passed = bool(last_feedback.get("correct", False)) and last_feedback.get("recall_credited", True) is not False
    canonical_assistance = resolve_recall_assistance_level(
        runtime, workspace_id, card_id, assistance_level
    )
    clamped_rating = _resolve_honest_recall_rating(passed, canonical_assistance, requested)
    effective_passed = passed and clamped_rating != "again"
    scheduled = _invoke_schedule_training_card_recall(
        memory,
        workspace_id,
        training_card_id=card_id,
        passed=effective_passed,
        rating=clamped_rating,
        assistance_level=canonical_assistance,
        replace_last_review=True,
    )
    if clamped_rating == "again" and passed:
        from .evaluation_outcome_persistence import sync_rerated_again_evidence

        sync_rerated_again_evidence(runtime, memory, workspace_id=workspace_id, card_id=card_id, card=card)
    score_raw = last_feedback.get("score")
    score = float(score_raw) if isinstance(score_raw, (int, float)) else (1.0 if passed else 0.0)
    detail = str(last_feedback.get("detail") or "Flashcard recall rating updated.")
    return {
        "correct": passed,
        "score": score,
        "detail": detail,
        "feedback": last_feedback,
        "card_status": card.status,
        "retry_required": not passed,
        "attempt": None,
        "recall_evidence": {
            "rating": clamped_rating,
            "scheduled": scheduled,
            "adjusted": True,
        },
    }
