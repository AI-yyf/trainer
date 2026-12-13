"""skill_projection helpers: project_skills, evidence_is_current_for_hash."""

from __future__ import annotations

from typing import Any

from .assistance import (
    assistance_penalty,
    is_assisted_level,
    is_independent_mastery_eligible,
    normalize_assistance_level,
)
from .skill_projection_dimensions import (
    _DIMENSIONS,
    _KNOWN_DIMENSIONS,
    _RESULT_WEIGHT,
    _TRUST_BONUS,
    _cognitive_stage_for_dimension,
    _delayed_recall_qualified,
    _has_transfer_fact,
    _recall_delay_days,
    _state_from_evidence,
    _success_key,
    _transfer_context_key,
)
from .skill_projection_dimensions import DELAYED_RECALL_MIN_DAYS as DELAYED_RECALL_MIN_DAYS
from .skill_projection_dimensions import DIMENSION_REGISTRY as DIMENSION_REGISTRY
from .skill_projection_dimensions import LITERATURE_DIMENSIONS as LITERATURE_DIMENSIONS
from .skill_projection_dimensions import normalize_evidence_result as normalize_evidence_result


def project_skills(
    evidence_records: list[dict[str, Any]],
    *,
    card_id: str | None = None,
    dimensions: tuple[str, ...] | list[str] | None = None,
    default_dimension: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Pure projection: evidence records → skill states per dimension.

    Only evidence records where `is_current` is truthy and `superseded_by_
    evidence_id` is falsy contribute. Stale evidence is excluded because it
    belongs to an older artifact version.

    ``dimensions`` (P2 #21) scopes the projection to a SubjectProfile's
    dimension vocabulary: every key must be a registered dimension, with no
    duplicates — anything else raises (fail-closed). ``default_dimension``
    re-points the fallback for evidence records that carry no explicit
    ``dimension`` field; it must itself be part of the projected set.
    Unset values reproduce the historical code-subject behaviour exactly.

    Returns: {dimension: {state, score, evidence_ids, verified_count}}
    """
    if dimensions is None:
        active_dimensions = _DIMENSIONS
    else:
        active_dimensions = tuple(str(dim or "").strip() for dim in dimensions)
        unknown = [dim for dim in active_dimensions if dim not in _KNOWN_DIMENSIONS]
        if not active_dimensions or "" in active_dimensions or len(set(active_dimensions)) != len(active_dimensions):
            raise ValueError(
                "project_skills requires non-empty, duplicate-free dimensions "
                f"from the registry; got {dimensions!r}"
            )
        if unknown:
            raise ValueError(f"project_skills got dimensions outside the registry: {unknown}")
    fallback_dimension = default_dimension or "implementation"
    if fallback_dimension not in active_dimensions:
        raise ValueError(
            f"default_dimension {fallback_dimension!r} is outside the projected "
            f"dimension set {active_dimensions}"
        )
    result: dict[str, dict[str, Any]] = {}
    for dim in active_dimensions:
        result[dim] = {
            "state": "not_verified",
            "score": 0,
            "evidence_ids": [],
            "evidence": [],
            "verified_count": 0,
            "independent_evidence_count": 0,
            "independent_attempt_count": 0,
            "cognitive_stage": "exposed",
        }

    independent_success_keys: dict[str, set[tuple[str, str]]] = {
        dim: set() for dim in active_dimensions
    }
    independent_evidence_keys: dict[str, set[str]] = {
        dim: set() for dim in active_dimensions
    }
    assisted_success_keys: dict[str, set[str]] = {dim: set() for dim in active_dimensions}
    transfer_context_keys: set[tuple[str, ...]] = set()
    failed_dimensions: dict[str, bool] = {dim: False for dim in active_dimensions}
    partial_dimensions: dict[str, bool] = {dim: False for dim in active_dimensions}
    latest_independent_seq: dict[str, tuple[str, int]] = {dim: ("", -1) for dim in active_dimensions}
    latest_failed_seq: dict[str, tuple[str, int]] = {dim: ("", -1) for dim in active_dimensions}

    for index, rec in enumerate(evidence_records):
        if rec.get("superseded_by_evidence_id"):
            continue
        if not rec.get("is_current") or rec.get("source_deleted") or rec.get("source_stale"):
            continue
        result_str = normalize_evidence_result(
            rec.get("result"),
            execution_status=rec.get("execution_status"),
            error_category=rec.get("error_category"),
            failure_reason=rec.get("failure_reason"),
            error_code=rec.get("error_code"),
            limitations=rec.get("limitations"),
        )
        weight = _RESULT_WEIGHT.get(result_str, 0)
        # Trust bonus only amplifies positive results — a failed controlled
        # check should not score higher because the runner was trusted.
        trust = _TRUST_BONUS.get(str(rec.get("trust_level") or ""), 0) if weight > 0 else 0
        assistance_level = normalize_assistance_level(rec.get("assistance_level"))
        assistance = assistance_penalty(assistance_level) if result_str == "passed" else 0
        score = weight + trust + assistance

        # Explicit dimension metadata separates the five capabilities. Legacy
        # records without it keep the historical implementation/debugging
        # fallback so old evidence stays readable.
        has_explicit_dimension = bool(str(rec.get("dimension") or "").strip())
        transfer_fact = _has_transfer_fact(rec)
        raw_dimension = str(rec.get("dimension") or fallback_dimension)
        delayed_recall_dimension = raw_dimension == "delayed_recall"
        recall_qualified = (
            _delayed_recall_qualified(rec) if delayed_recall_dimension else True
        )
        if delayed_recall_dimension and not recall_qualified:
            # An immediate answer or a missing delay is visible evidence, but
            # it is not delayed retention and must not move the ladder.
            weight = 0
            trust = 0
            assistance = 0
            score = 0
        dims = set()
        if raw_dimension != "transfer" or transfer_fact:
            dims.add(raw_dimension)
        if transfer_fact and (not has_explicit_dimension or raw_dimension == "transfer"):
            dims.add("transfer")
        if result_str == "failed" and not has_explicit_dimension:
            dims.add("debugging")

        for dim in dims:
            if dim in result:
                result[dim]["score"] += score
                evidence_id = str(rec.get("evidence_id") or f"legacy-{index}")
                if evidence_id not in result[dim]["evidence_ids"]:
                    result[dim]["evidence_ids"].append(evidence_id)
                # §十八: the drilldown answers "why does Trainer judge this
                # way" — time, assistance, trust, and the transfer context
                # behind each contributing record, newest first.
                result[dim]["evidence"].append(
                    {
                        "evidence_id": evidence_id,
                        "attempt_id": str(rec.get("attempt_id") or "") or None,
                        "timestamp": str(rec.get("created_at") or rec.get("timestamp") or "") or None,
                        "result": result_str,
                        "assistance_level": assistance_level,
                        "trust_level": str(rec.get("trust_level") or ""),
                        "evidence_kind": str(rec.get("evidence_kind") or "") or None,
                        "scenario": str(rec.get("scenario") or "") or None,
                        "recall_delay_days": _recall_delay_days(rec),
                        "recall_rating": str(rec.get("recall_rating") or "") or None,
                        "delayed_recall_qualified": recall_qualified
                        if dim == "delayed_recall"
                        else None,
                    }
                )
                seq_key = (str(rec.get("created_at") or rec.get("timestamp") or ""), index)
                # Self reports, model reviews and static checks remain visible
                # in the drilldown, but cannot attest executable capability.
                if (
                    result_str == "passed"
                    and rec.get("trust_level") == "controlled_check"
                    and recall_qualified
                ):
                    result[dim]["verified_count"] += 1
                    if is_independent_mastery_eligible(assistance_level):
                        independent_success_keys[dim].add(_success_key(rec, index))
                        independent_evidence_keys[dim].add(evidence_id)
                        if seq_key > latest_independent_seq[dim]:
                            latest_independent_seq[dim] = seq_key
                        if dim == "transfer" and transfer_fact:
                            transfer_context_keys.add(_transfer_context_key(rec))
                    elif is_assisted_level(assistance_level):
                        assisted_success_keys[dim].add(evidence_id)
                    # Unknown/missing assistance is not independent and not
                    # assisted; it stays visible in the drilldown but cannot
                    # advance the skill ladder.
                elif result_str == "failed" and recall_qualified:
                    failed_dimensions[dim] = True
                    if seq_key > latest_failed_seq[dim]:
                        latest_failed_seq[dim] = seq_key
                elif result_str == "partial" and recall_qualified:
                    partial_dimensions[dim] = True

    for dim in active_dimensions:
        result[dim]["evidence"].reverse()
        result[dim]["independent_evidence_count"] = len(independent_evidence_keys[dim])
        result[dim]["independent_attempt_count"] = len(independent_success_keys[dim])
        failure_masks_independent = (
            latest_failed_seq[dim][1] >= 0
            and latest_failed_seq[dim] > latest_independent_seq[dim]
        )
        state = _state_from_evidence(
            independent_successes=len(independent_success_keys[dim]),
            assisted_successes=len(assisted_success_keys[dim]),
            has_failed_evidence=failed_dimensions[dim],
            has_partial_evidence=partial_dimensions[dim],
            latest_failure_masks_independent=failure_masks_independent,
            distinct_context_count=len(transfer_context_keys)
            if dim == "transfer"
            else 0,
            requires_distinct_contexts=dim == "transfer",
        )
        result[dim]["state"] = state
        result[dim]["cognitive_stage"] = _cognitive_stage_for_dimension(
            state=state,
            dimension=dim,
            evidence_count=len(result[dim]["evidence"]),
            assisted_successes=len(assisted_success_keys[dim]),
            independent_successes=len(independent_success_keys[dim]),
        )

    if card_id:
        for dim in result:
            result[dim]["card_id"] = card_id

    return result


def evidence_is_current_for_hash(
    evidence: dict[str, Any],
    current_artifact_hash: str | None,
) -> bool:
    """TR-059: an evidence record is only current if its artifact hash matches
    the current artifact and it has not been superseded, deleted, or staled."""
    if (
        evidence.get("superseded_by_evidence_id")
        or evidence.get("source_deleted")
        or evidence.get("source_stale")
    ):
        return False
    return bool(
        current_artifact_hash
        and evidence.get("artifact_hash") == current_artifact_hash
    )
