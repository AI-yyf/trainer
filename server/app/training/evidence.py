"""Unified evidence normalization, queue projection, and recall evidence recording.

Folds ``evidence/contract.py``, ``memory/evidence_view.py``, and
``training/recall_evidence.py`` into one cohesive training evidence module.
"""

from __future__ import annotations

import hashlib
import logging
import re
from datetime import datetime
from typing import TYPE_CHECKING, Any, Iterable, Literal

from pydantic import BaseModel, ConfigDict, Field

from ..core.models import (
    EvidenceItem,
    EvidenceQueueSnapshot,
    TrainingCardCandidateSnapshot,
    utc_now_iso,
)
from ..core.workspace_scope_runtime import (
    scope_evidence_items_to_workspace,
    scope_evidence_queue_to_runtime_step,
)
from .assistance import (
    fsrs_rating_for_outcome,
    merge_assistance_level,
    normalize_assistance_level,
)
from .attempt_store import content_hash
from .handoff import EvidenceRecord
from .skill_projection import DELAYED_RECALL_MIN_DAYS

if TYPE_CHECKING:
    from ..api.runtime import TrainerRuntime

logger = logging.getLogger(__name__)

EvidenceSourceStore = Literal["attempt", "handoff", "memory"]
EvidenceTrustLevel = Literal["self_reported", "model_review", "static_analysis", "controlled_check"]
EvidenceResult = Literal["passed", "failed", "partial", "unknown"]


def pinned_card_resource(card: TrainingCardCandidateSnapshot | None) -> dict[str, Any]:
    resource_id = getattr(card, "resource_id", "")
    version_id = getattr(card, "resource_version_id", "")
    content_hash_val = getattr(card, "resource_content_hash", "")
    if not (resource_id and version_id and content_hash_val):
        return {}
    return {
        "resource_id": resource_id,
        "resource_version_id": version_id,
        "resource_content_hash": content_hash_val,
        "resource_location": getattr(card, "resource_location", {}) or {},
    }


_TRUST_LEVELS: dict[str, EvidenceTrustLevel] = {
    "self_reported": "self_reported",
    "self-reported": "self_reported",
    "learner_submission": "self_reported",
    "model_review": "model_review",
    "model-reviewed": "model_review",
    "static": "static_analysis",
    "static_analysis": "static_analysis",
    "static-analysis": "static_analysis",
    "controlled": "controlled_check",
    "controlled_check": "controlled_check",
    "host": "controlled_check",
    "host_trusted": "controlled_check",
    "remote": "controlled_check",
    "remote_controlled": "controlled_check",
}

_RESULTS: dict[str, EvidenceResult] = {
    "passed": "passed",
    "pass": "passed",
    "success": "passed",
    "ok": "passed",
    "completed": "passed",
    "failed": "failed",
    "fail": "failed",
    "failure": "failed",
    "error": "failed",
    "partial": "partial",
    "incomplete": "partial",
    "unknown": "unknown",
    "pending": "unknown",
}

_SOURCE_PRIORITY: dict[EvidenceSourceStore, int] = {
    "attempt": 0,
    "handoff": 1,
    "memory": 2,
}


class UnifiedEvidence(BaseModel):
    """The only evidence shape readers should depend on."""

    model_config = ConfigDict(populate_by_name=True)

    evidence_id: str
    source_store: EvidenceSourceStore
    source_id: str = ""
    workspace_id: str = ""
    card_id: str = ""
    concept: str = ""
    summary: str = ""
    content: str = ""
    result: EvidenceResult = "unknown"
    trust_level: EvidenceTrustLevel = "self_reported"
    verified: bool = False
    verification_source: str = ""
    artifact_hash: str = ""
    resource_id: str = ""
    resource_version_id: str = ""
    resource_content_hash: str = ""
    resource_location: dict[str, Any] = Field(default_factory=dict)
    resource_git_sha: str | None = None
    assistance_level: str = "unknown"
    dimension: str = ""
    evidence_kind: str = ""
    recall_delay_days: float | None = None
    recall_rating: str = ""
    source_stale: bool = False
    source_stale_reason: str = ""
    limitations: list[str] = Field(default_factory=list)
    created_at: str = ""
    verified_at: str | None = None
    schema_version: int = 1
    fingerprint: str = ""
    duplicate_of: str = ""


def normalize_evidence_trust(value: object, *, verified: bool = False) -> EvidenceTrustLevel:
    if isinstance(value, str):
        normalized = _TRUST_LEVELS.get(value.strip().lower())
        if normalized is not None:
            return normalized
    return "controlled_check" if verified else "self_reported"


def normalize_evidence_result(value: object) -> EvidenceResult:
    if isinstance(value, str):
        return _RESULTS.get(value.strip().lower().replace("-", "_"), "unknown")
    return "unknown"


def _text(value: object) -> str:
    return str(value or "").strip()


def _iso(value: object) -> str:
    if isinstance(value, datetime):
        return value.isoformat()
    return _text(value)


def _optional_float(value: object) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    if not isinstance(value, (str, int, float)):
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _fingerprint(
    *,
    workspace_id: str,
    card_id: str,
    artifact_hash: str,
    content: str,
    result: EvidenceResult,
) -> str:
    if artifact_hash:
        material = f"artifact|{workspace_id}|{card_id}|{artifact_hash}"
    else:
        digest = hashlib.sha256(re.sub(r"\s+", " ", content).strip().encode("utf-8")).hexdigest()[:24]
        material = f"content|{workspace_id}|{card_id}|{digest}|{result}"
    return hashlib.sha256(material.encode("utf-8")).hexdigest()[:32]


def evidence_from_attempt(record: dict[str, Any], *, workspace_id: str | None = None) -> UnifiedEvidence:
    scope = _text(workspace_id or record.get("workspace_id"))
    card_id = _text(record.get("card_id"))
    trust = normalize_evidence_trust(record.get("trust_level"))
    source_deleted = bool(record.get("source_deleted"))
    source_stale = bool(record.get("source_stale"))
    result = normalize_evidence_result(record.get("result"))
    summary = _text(record.get("failure_reason") or record.get("execution_status") or result)
    content = summary or f"{card_id}: {result}".strip()
    artifact_hash = _text(record.get("artifact_hash"))
    created_at = _iso(record.get("created_at")) or utc_now_iso()
    location = record.get("resource_location")
    resource_location = location if isinstance(location, dict) else {}
    verified = trust != "self_reported" and not source_deleted and not source_stale
    return UnifiedEvidence(
        evidence_id=_text(record.get("evidence_id")),
        source_store="attempt",
        source_id=_text(record.get("attempt_id")),
        workspace_id=scope,
        card_id=card_id,
        concept=card_id,
        summary=summary,
        content=content,
        result=result,
        trust_level=trust,
        verified=verified,
        verification_source=_text(record.get("verification_source") or record.get("runner_version") or trust),
        artifact_hash=artifact_hash,
        resource_id=_text(record.get("resource_id")),
        resource_version_id=_text(record.get("resource_version_id")),
        resource_content_hash=_text(record.get("resource_content_hash")),
        resource_location=resource_location,
        resource_git_sha=_text(record.get("resource_git_sha")) or None,
        assistance_level=normalize_assistance_level(record.get("assistance_level")),
        dimension=_text(record.get("dimension")),
        evidence_kind=_text(record.get("evidence_kind")),
        recall_delay_days=_optional_float(record.get("recall_delay_days")),
        recall_rating=_text(record.get("recall_rating")),
        source_stale=source_stale,
        source_stale_reason=_text(record.get("source_stale_reason")),
        limitations=[_text(item) for item in (record.get("limitations") or []) if _text(item)],
        created_at=created_at,
        verified_at=created_at if verified else None,
        schema_version=int(record.get("schema_version") or 1),
        fingerprint=_fingerprint(
            workspace_id=scope,
            card_id=card_id,
            artifact_hash=artifact_hash,
            content=content,
            result=result,
        ),
    )


def evidence_from_handoff(
    record: EvidenceRecord,
    *,
    workspace_id: str,
    handoff_id: str,
) -> UnifiedEvidence:
    trust = normalize_evidence_trust(record.trust_level, verified=record.verified)
    result = normalize_evidence_result(record.result or ("passed" if record.verified else "unknown"))
    content = _text(record.content)
    created_at = _iso(record.created_at) or utc_now_iso()
    verified = bool(record.verified)
    return UnifiedEvidence(
        evidence_id=_text(record.id),
        source_store="handoff",
        source_id=_text(handoff_id),
        workspace_id=workspace_id,
        card_id=_text(record.card_id),
        concept=_text(record.concept),
        summary=content[:240],
        content=content,
        result=result,
        trust_level=trust,
        verified=verified,
        verification_source=_text(record.verification_source),
        artifact_hash=_text(record.artifact_hash),
        assistance_level=normalize_assistance_level(getattr(record, "assistance_level", None)),
        resource_id=_text(record.resource_id),
        resource_version_id=_text(record.resource_version_id),
        resource_content_hash=_text(record.resource_content_hash),
        resource_location=dict(record.resource_location or {}),
        resource_git_sha=_text(record.resource_git_sha) or None,
        created_at=created_at,
        verified_at=_iso(record.verified_at) or (created_at if verified else None),
        schema_version=int(record.schema_version or 1),
        fingerprint=_fingerprint(
            workspace_id=workspace_id,
            card_id=_text(record.card_id),
            artifact_hash=_text(record.artifact_hash),
            content=content,
            result=result,
        ),
    )


def evidence_from_memory(item: EvidenceItem) -> UnifiedEvidence:
    trust = normalize_evidence_trust(item.trust_level, verified=item.verified)
    result = normalize_evidence_result(item.outcome)
    content = _text(item.summary)
    artifact = item.verification_artifact if isinstance(item.verification_artifact, dict) else {}
    artifact_hash = _text(item.artifact_hash or artifact.get("sha256"))
    created_at = _iso(item.timestamp) or utc_now_iso()
    return UnifiedEvidence(
        evidence_id=_text(item.id),
        source_store="memory",
        source_id=_text(item.id),
        workspace_id=_text(item.workspace_id),
        card_id=_text(item.source_card_id),
        concept=_text(item.concepts[0]) if item.concepts else "",
        summary=content[:240],
        content=content,
        result=result,
        trust_level=trust,
        verified=bool(item.verified),
        verification_source=_text(item.verification_source),
        artifact_hash=artifact_hash,
        assistance_level=normalize_assistance_level(getattr(item, "assistance_level", None)),
        resource_id=_text(item.resource_id),
        resource_version_id=_text(item.resource_version_id),
        resource_content_hash=_text(item.resource_content_hash),
        resource_location=dict(item.resource_location or {}),
        resource_git_sha=_text(item.resource_git_sha) or None,
        created_at=created_at,
        verified_at=_iso(item.adopted_at) or (created_at if item.verified else None),
        schema_version=int(item.schema_version or 1),
        fingerprint=_fingerprint(
            workspace_id=_text(item.workspace_id),
            card_id=_text(item.source_card_id),
            artifact_hash=artifact_hash,
            content=content,
            result=result,
        ),
    )


def finalize_unified_evidence(
    records: Iterable[UnifiedEvidence],
    *,
    limit: int = 50,
) -> list[UnifiedEvidence]:
    """Order newest-first and mark duplicate sources without dropping them."""
    materialized = list(records)
    canonical_by_fingerprint: dict[str, UnifiedEvidence] = {}
    for record in materialized:
        if not record.evidence_id or not record.workspace_id:
            continue
        current = canonical_by_fingerprint.get(record.fingerprint)
        if current is None or _SOURCE_PRIORITY[record.source_store] < _SOURCE_PRIORITY[current.source_store]:
            canonical_by_fingerprint[record.fingerprint] = record
    for record in materialized:
        canonical = canonical_by_fingerprint.get(record.fingerprint)
        if canonical is not None and canonical.evidence_id != record.evidence_id:
            record.duplicate_of = canonical.evidence_id
        elif canonical is record:
            record.duplicate_of = ""
    materialized.sort(
        key=lambda item: (
            item.created_at,
            -_SOURCE_PRIORITY[item.source_store],
        ),
        reverse=True,
    )
    return materialized[: max(1, min(int(limit), 200))]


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
    rating = recall_rating_for(correct, canonical_assistance)
    if card_record is None:
        if not allow_missing_card:
            return None
        scheduled = None
    else:
        try:
            scheduled = memory.schedule_training_card_recall(
                workspace,
                training_card_id=card,
                passed=correct,
                rating=rating,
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
    from ..api.training_skill_evidence import persist_skill_projection

    persist_skill_projection(runtime, workspace, attempt["attempt_id"])
    return {
        "evidence_id": evidence.get("evidence_id"),
        "dimension": dimension,
        "delay_days": round(delay_days, 4),
        "delayed_recall": delayed,
        "rating": rating,
        "scheduled": scheduled,
    }
