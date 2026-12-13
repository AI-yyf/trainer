"""Deterministic signal heuristics behind practice verification.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: the stopword table, the diagnostic severity mapper, the keyword signal
extractor and the host-trusted routing helpers are one self-contained
responsibility that never touches persistence or the model.
"""

from __future__ import annotations

import re
from typing import Any

from ...features.learning.training.card_request import DeliverableKind, normalize_deliverable_kind
from ...features.verify.models import CheckResult, CheckStatus
from ...features.verify.verifiers import DEFAULT_SUBJECT_FAMILY
from .registry_core import ToolContext

_PRACTICE_SIGNAL_STOPWORDS = {
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "into",
    "when",
    "then",
    "should",
    "must",
    "have",
    "has",
    "use",
    "uses",
    "using",
    "add",
    "make",
    "create",
    "return",
    "returns",
    "value",
    "values",
    "file",
    "code",
    "current",
    "实现",
    "使用",
    "需要",
    "应该",
    "当前",
    "文件",
    "代码",
}


def _diagnostic_severity(diagnostic: Any) -> str:
    text = str(diagnostic or "").strip().lower()
    match = re.match(r"^\[(error|warning|info|hint|unknown)\]", text)
    if match:
        return match.group(1)
    if "error" in text or "错误" in text:
        return "error"
    if "warning" in text or "警告" in text:
        return "warning"
    if "hint" in text:
        return "hint"
    return "info" if text else "unknown"


def _practice_signals(text: str) -> list[str]:
    raw_tokens = re.findall(r"[A-Za-z_][A-Za-z0-9_.$-]*|[\u4e00-\u9fff]{2,}", text)
    signals: list[str] = []
    for token in raw_tokens:
        normalized = token.strip("._-$").lower()
        if len(normalized) < 3 or normalized in _PRACTICE_SIGNAL_STOPWORDS:
            continue
        if normalized not in signals:
            signals.append(normalized)
    return signals[:8]


def _criterion_result(criterion: str, content_lower: str) -> dict[str, Any]:
    signals = _practice_signals(criterion)
    if not signals:
        criterion_lower = criterion.strip().lower()
        matched = bool(criterion_lower and criterion_lower in content_lower)
        return {
            "text": criterion,
            "status": "matched" if matched else "not_verifiable",
            "matched_signals": [criterion.strip()] if matched else [],
            "missing_signals": [] if matched else [criterion.strip()],
        }
    matched_signals = [signal for signal in signals if signal in content_lower]
    required_matches = 1 if len(signals) <= 2 else 2
    matched = len(matched_signals) >= required_matches
    return {
        "text": criterion,
        "status": "matched" if matched else "missing",
        "matched_signals": matched_signals,
        "missing_signals": [signal for signal in signals if signal not in matched_signals],
    }


def _practice_subject_family(context: ToolContext, current_file: dict[str, Any]) -> str:
    """Host-trusted subject family for practice routing (P1 #9).

    Only host-supplied data may name a family: the file snapshot the IDE sent
    and the coach context the host assembled. Tool *arguments* are
    model-authored, so accepting a family from there would let a model pick
    its own (weaker) verifier — the exact fail-open this routing must not have.
    """
    extra = context.extra if isinstance(context.extra, dict) else {}
    for candidate in (current_file.get("subject_family"), extra.get("subject_family")):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip().lower()
    return DEFAULT_SUBJECT_FAMILY


def _practice_deliverable_kind(
    context: ToolContext,
    current_file: dict[str, Any] | None,
) -> DeliverableKind:
    """Host-trusted deliverable carrier (P1 #15, §7.2).

    Only host-supplied context or file snapshot may declare ``text_payload`` vs
    ``file_based``; model tool arguments are never consulted.
    """
    extra = context.extra if isinstance(context.extra, dict) else {}
    raw_kind: str | None = None
    for candidate in (
        current_file.get("deliverable_kind") if isinstance(current_file, dict) else None,
        extra.get("deliverable_kind"),
    ):
        if isinstance(candidate, str) and candidate.strip():
            raw_kind = candidate.strip().lower()
            break
    if raw_kind in {"file_based", "text_payload"}:
        return normalize_deliverable_kind(raw_kind)
    if "text_submission" in extra and not isinstance(current_file, dict):
        return "text_payload"
    return "file_based"


def _acceptance_signal_check(
    criterion_results: list[dict[str, Any]],
    missing_results: list[dict[str, Any]],
) -> CheckResult:
    """The acceptance-signal match, as a deterministic in-process check.

    The code lane reports these matches as evidence text only; a non-command
    pack needs them as a *check* so ``combine_verdict`` can count them toward
    "at least one deterministic pass". Matching stays the historical substring
    rule — no new leniency is introduced by routing. Zero criteria yields
    SKIPPED, never PASSED: an empty requirement list must not read as evidence.
    """
    total = len(criterion_results)
    if total == 0:
        return CheckResult(
            name="acceptance-signals",
            status=CheckStatus.SKIPPED,
            summary="No acceptance criteria were supplied for this practice card.",
        )
    matched = max(0, total - len(missing_results))
    return CheckResult(
        name="acceptance-signals",
        status=CheckStatus.PASSED if matched == total else CheckStatus.FAILED,
        summary=f"{matched}/{total} acceptance signals matched in the submission",
    )
