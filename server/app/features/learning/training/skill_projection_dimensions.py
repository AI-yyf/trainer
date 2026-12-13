"""skill_projection helpers: _DIMENSIONS, LITERATURE_DIMENSIONS, DIMENSION_REGISTRY, _KNOWN_DIMENSIONS, DELAYED_RECALL_MIN_DAYS, _RESULT_WEIGHT, _TRUST_BONUS, _NON_FAILURE_EXECUTION_MARKERS."""

from __future__ import annotations

from typing import Any

_DIMENSIONS = ("comprehension", "implementation", "debugging", "transfer", "delayed_recall")

# P2 #21: the dimension vocabulary is subject-scoped. The projection ladder,
# trust semantics and transfer rule stay globally uniform (P4); only the
# dimension vocabulary follows the SubjectProfile registry. Unknown families
# fall back fail-closed to the code vocabulary.
LITERATURE_DIMENSIONS = (
    "comprehension",
    "expression",
    "appreciation",
    "transfer",
    "delayed_recall",
)

DIMENSION_REGISTRY: dict[str, tuple[str, ...]] = {
    "code": _DIMENSIONS,
    "literature": LITERATURE_DIMENSIONS,
}

_KNOWN_DIMENSIONS = frozenset(_DIMENSIONS) | frozenset(LITERATURE_DIMENSIONS)

# A recall answer is only "delayed recall" after a real retention interval.
# Immediate answers stay practice/comprehension evidence and cannot advance
# this dimension.
DELAYED_RECALL_MIN_DAYS = 1.0

# Evidence result → contribution to the skill state ladder.
_RESULT_WEIGHT: dict[str, int] = {
    "passed": 2,
    "partial": 1,
    "failed": -1,
    "execution_error": 0,
    "cancelled": 0,
    "stale": 0,
}

_TRUST_BONUS: dict[str, int] = {
    "controlled_check": 1,
    "static_analysis": 0,
    "model_review": -1,
    "self_reported": -2,
}

# These are inconclusive execution outcomes.  They must never become a
# learner failure merely because a transport/provider reported them using the
# legacy ``result=failed`` shape.
_NON_FAILURE_EXECUTION_MARKERS = {
    "cancelled",
    "canceled",
    "connection_error",
    "connection_loss",
    "connection_lost",
    "disconnected",
    "execution_interrupted",
    "interrupted",
    "network_error",
    "provider_stream_interrupted",
    "stream_interrupted",
    "timeout",
    "transport_error",
}


def _normalise_marker(value: Any) -> str:
    return str(value or "").strip().lower().replace("-", "_").replace(" ", "_")


def normalize_evidence_result(
    result: Any,
    *,
    execution_status: Any = None,
    error_category: Any = None,
    failure_reason: Any = None,
    error_code: Any = None,
    limitations: Any = None,
) -> str:
    """Canonicalise execution interruptions without changing old payloads.

    Some older callers represented a provider disconnect as ``result=failed``
    and put the actual reason in another field.  Treat those records as
    ``execution_error`` so they carry no negative learning signal.
    """
    result_marker = _normalise_marker(result)
    markers = set()
    for value in (execution_status, error_category, failure_reason, error_code):
        if value:
            markers.add(_normalise_marker(value))
    if isinstance(limitations, (list, tuple, set)):
        markers.update(_normalise_marker(item) for item in limitations if item)
    elif limitations:
        markers.add(_normalise_marker(limitations))

    if result_marker in _NON_FAILURE_EXECUTION_MARKERS:
        return "execution_error"
    if result_marker == "failed" and any(
        marker in _NON_FAILURE_EXECUTION_MARKERS for marker in markers
    ):
        return "execution_error"
    return result_marker


def _has_transfer_fact(rec: dict[str, Any]) -> bool:
    """Require explicit cross-context metadata before projecting transfer."""
    for key in ("scenario", "environment", "constraints", "transfer_metadata"):
        value = rec.get(key)
        if isinstance(value, str) and value.strip():
            return True
        if isinstance(value, (list, tuple, set, dict)) and value:
            return True
    return False


def _transfer_context_key(rec: dict[str, Any]) -> tuple[str, ...]:
    """Normalized cross-context identity for a transfer fact.

    Two successes only prove transfer when they come from different
    scenario/environment/constraint combinations — the same task re-verified
    never grows transfer capability.
    """
    parts: list[str] = []
    for key in ("scenario", "environment", "constraints"):
        value = rec.get(key)
        if isinstance(value, str):
            parts.append(_normalise_marker(value))
        elif isinstance(value, (list, tuple, set)):
            parts.append(_normalise_marker("|".join(sorted(str(item) for item in value))))
        elif isinstance(value, dict):
            parts.append(_normalise_marker("|".join(f"{k}={value[k]}" for k in sorted(value))))
        else:
            parts.append("")
    return tuple(parts)


def _success_key(rec: dict[str, Any], index: int) -> tuple[str, str]:
    """Group independent success by attempt, with an evidence fallback."""
    attempt_id = str(rec.get("attempt_id") or "").strip()
    if attempt_id:
        return ("attempt", attempt_id)
    # Legacy records may not have an attempt id.  Their evidence id is the
    # finest available unit and remains compatible with the old payload shape.
    evidence_id = str(rec.get("evidence_id") or "").strip()
    if evidence_id:
        return ("evidence", evidence_id)
    return ("legacy", str(index))


def _recall_delay_days(rec: dict[str, Any]) -> float | None:
    raw = rec.get("recall_delay_days", rec.get("recallDelayDays"))
    if raw is None or isinstance(raw, bool):
        return None
    try:
        return max(0.0, float(raw))
    except (TypeError, ValueError):
        return None


def _delayed_recall_qualified(rec: dict[str, Any]) -> bool:
    """A delayed recall fact needs an actual recall answer after a real delay.

    No answer, no prompt, an immediate answer, or a missing delay is
    ``insufficient evidence``: it cannot move the delayed-recall ladder.
    """
    kind = _normalise_marker(rec.get("evidence_kind") or rec.get("evidenceKind"))
    if kind and kind not in {"recall", "delayed_recall"}:
        return False
    delay = _recall_delay_days(rec)
    return delay is not None and delay >= DELAYED_RECALL_MIN_DAYS


def _cognitive_stage_for_dimension(
    *,
    state: str,
    dimension: str,
    evidence_count: int,
    assisted_successes: int,
    independent_successes: int,
) -> str:
    """Domain-agnostic cognitive stage projected strictly from evidence."""
    _ = independent_successes
    if dimension == "transfer" and state in {"independent", "repeat_verified"}:
        return "transferred"
    if state == "repeat_verified":
        return "verified_or_debugged"
    if state == "independent":
        return "independent"
    if state == "assisted" or assisted_successes >= 1:
        return "assisted_practice"
    if evidence_count >= 1:
        return "explained"
    return "exposed"


def _state_from_evidence(
    *,
    independent_successes: int,
    assisted_successes: int,
    has_failed_evidence: bool,
    has_partial_evidence: bool,
    latest_failure_masks_independent: bool = False,
    distinct_context_count: int = 0,
    requires_distinct_contexts: bool = False,
) -> str:
    """Map qualified evidence to a state; do not infer state from score.

    ``latest_failure_masks_independent`` prevents an older independent pass
    from permanently hiding a newer failed attempt.
    ``requires_distinct_contexts`` (transfer only): repeat_verified additionally
    needs the independent successes to span at least two distinct
    scenario/environment/constraint combinations.
    """
    if latest_failure_masks_independent:
        return "needs_review"
    if independent_successes >= 2 and (
        not requires_distinct_contexts or distinct_context_count >= 2
    ):
        return "repeat_verified"
    if independent_successes >= 1:
        return "independent"
    if has_failed_evidence:
        return "needs_review"
    # The assisted state is only reachable from an assisted passed result.
    if assisted_successes:
        return "assisted"
    if has_partial_evidence:
        return "not_verified"
    return "not_verified"
