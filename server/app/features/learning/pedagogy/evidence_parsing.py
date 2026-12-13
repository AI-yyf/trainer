"""Outcome parsing helpers.

Normalizes raw evidence rows into comparable strings, flags and proof
classifications. No scoring lives here.
"""

from __future__ import annotations

from typing import Any

from .evidence_models import SUCCESS_OUTCOMES


def _text(value: Any) -> str:
    return str(value or "").strip()


def _casefold(value: Any) -> str:
    return _text(value).casefold()


def _outcome_name(item: Any) -> str:
    if isinstance(item, dict):
        return _casefold(item.get("outcome"))
    return _casefold(getattr(item, "outcome", ""))


def _outcome_summary(item: Any) -> str:
    if isinstance(item, dict):
        return _text(item.get("summary") or item.get("outcome"))
    return _text(getattr(item, "summary", "") or getattr(item, "outcome", ""))


def _missing_or_checks(item: Any) -> bool:
    if isinstance(item, dict):
        missing = item.get("missing_requirements") or item.get("missingRequirements") or []
        checks = item.get("checks") or []
        return bool(missing or checks)
    return bool(getattr(item, "missing_requirements", None) or getattr(item, "checks", None))


def _repetition_count(item: Any) -> int:
    if isinstance(item, dict):
        raw = item.get("repetition_count", item.get("repetitionCount", 1))
    else:
        raw = getattr(item, "repetition_count", 1)
    try:
        return int(raw or 0)
    except (TypeError, ValueError):
        return 0


def _truthy_flag(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return _casefold(value) in {"1", "true", "yes"}


def _outcome_is_evaluator_verified(item: Any) -> bool:
    """Fail-closed: label alone is not proof. Need evaluator ack + non-empty verified_result."""

    if isinstance(item, dict):
        flag = item.get("verified_by_evaluator", item.get("verifiedByEvaluator", False))
        verified_result = _text(item.get("verified_result") or item.get("verifiedResult") or "")
    else:
        flag = getattr(item, "verified_by_evaluator", False)
        verified_result = _text(getattr(item, "verified_result", "") or "")
    return _truthy_flag(flag) and bool(verified_result)


def _counts_as_success_proof(item: Any) -> bool:
    name = _outcome_name(item)
    if name not in SUCCESS_OUTCOMES:
        return False
    if name in {"code_landed", "tests_passed"}:
        return _outcome_is_evaluator_verified(item)
    return True


