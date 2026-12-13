"""Per-criterion verdict assembly for a submission.

Split out of ``service`` so that module keeps one lane per file: combining the
deterministic signals (keyword match, code evidence, artifact requirements, file
references) into one criterion result, plus the expected-symbol verdict a
criterion reports when it names a symbol the answer must define.
"""

from __future__ import annotations

import re

from .acceptance_evidence import (
    _criterion_output_numbers,
    _matches_code_symbol,
    _matches_string_literal,
    _normalize_code_symbol,
    _practice_signals,
    _python_expression_key,
)
from .artifact_signals import _criterion_code_signals, _is_runner_term


def _criterion_result(
    criterion: str,
    evidence: str,
    *,
    requires_code_evidence: bool,
    expected_symbols: list[str],
    execution_passed: bool = False,
    implicit_protocols: set[str] | None = None,
    python_expressions: set[str] | None = None,
    script_stdout: str | None = None,
    raw_code: str | None = None,
    defer_without_signals: bool = False,
) -> dict[str, list[str] | str]:
    if requires_code_evidence:
        output_numbers = _criterion_output_numbers(criterion)
        signals = _criterion_code_signals(criterion, expected_symbols)
        expects_no_exception = re.search(
            r"\b(?:without|no|not\s+raise)\b|不抛|不触发|无|没有|不得", criterion, re.IGNORECASE,
        )
        execution_signals = [
            signal
            for signal in signals
            if _is_runner_term(signal)
            or (expects_no_exception and signal.endswith(("Error", "Exception")))
        ]
        code_signals = [signal for signal in signals if signal not in execution_signals]
        if output_numbers:
            signals.append("actual script output")
        if not signals:
            return {
                "text": criterion,
                "status": "deferred" if defer_without_signals else "missing",
                "matched_signals": [],
                "missing_signals": (
                    [] if defer_without_signals
                    else ["a verifiable code symbol or explicit acceptance test"]
                ),
            }
        describes_protocol = bool(re.search(r"\b(?:from|via)\b|来自|对应", criterion, re.IGNORECASE))
        matched_signals = [
            signal for signal in code_signals
            if _matches_code_symbol(signal, evidence)
            or _matches_string_literal(signal, raw_code)
            or _python_expression_key(signal) in (python_expressions or set()) or (
                describes_protocol and signal not in expected_symbols
                and signal in (implicit_protocols or set())
            )
        ]
        if execution_passed:
            matched_signals.extend(execution_signals)
            if output_numbers and script_stdout is not None:
                actual = [line.strip() for line in script_stdout.splitlines() if line.strip()]
                # Require exact numeric lines in order, not matching text inside
                # debug prose or merely present print calls in unexecuted code.
                if any(actual[index:index + len(output_numbers)] == output_numbers
                       for index in range(len(actual) - len(output_numbers) + 1)):
                    matched_signals.append("actual script output")
        return {
            "text": criterion,
            "status": "matched" if len(matched_signals) == len(signals) else "missing",
            "matched_signals": matched_signals,
            "missing_signals": [signal for signal in signals if signal not in matched_signals],
        }

    signals = _practice_signals(criterion)
    evidence_lower = evidence.lower()
    if not signals:
        criterion_lower = criterion.strip().lower()
        matched = bool(criterion_lower and criterion_lower in evidence_lower)
        return {
            "text": criterion,
            "status": "matched" if matched else "missing",
            "matched_signals": [criterion.strip()] if matched else [],
            "missing_signals": [] if matched else [criterion.strip()],
        }
    matched_signals = [signal for signal in signals if signal in evidence_lower]
    return {
        "text": criterion,
        "status": "matched" if len(matched_signals) == len(signals) else "missing",
        "matched_signals": matched_signals,
        "missing_signals": [signal for signal in signals if signal not in matched_signals],
    }


def _looks_like_file_reference(value: str) -> bool:
    text = value.strip().strip("`")
    if not text:
        return False
    if "/" in text or "\\" in text:
        return True
    return bool(
        re.search(
            r"\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|rs|go|java|cpp|c|cs|sh|html|css)$",
            text,
            flags=re.IGNORECASE,
        )
    )


_FILE_VERIFICATION_VERB = re.compile(
    # 完成/complete: model-authored cards phrase their completion criteria as
    # "使用 <target> 完成交付物中的关键一步" — completing the deliverable in
    # the named file IS file verification. Implementation verbs (实现/
    # implement) deliberately stay OUT: implementation criteria require real
    # code evidence, an untouched file target alone must not credit them.
    r"验证|检查|核对|打开|运行|确认|完成|verify|check|confirm|open|run|complete",
    re.IGNORECASE,
)
_FILE_REFERENCE_TOKEN = re.compile(
    r"[A-Za-z0-9_./\\-]+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|rs|go|java|cpp|c|cs|sh|html|css)\b",
    re.IGNORECASE,
)


def _criterion_file_references(criterion: str) -> list[str]:
    """File targets named by one acceptance criterion (not code symbols)."""
    references: list[str] = []
    for literal in re.findall(r"`([^`]+)`", criterion):
        text = literal.strip().strip("`")
        if _looks_like_file_reference(text) and text not in references:
            references.append(text)
    for token in _FILE_REFERENCE_TOKEN.findall(criterion):
        if _looks_like_file_reference(token) and token not in references:
            references.append(token)
    return references


_CODE_KEYWORD_START_RE = re.compile(
    r"^(?:with|if|for|while|try|return|import|from|def|class|async|await|let|const|"
    r"var|function|export|new|throw|elif|except|finally|switch|case)\b",
    re.IGNORECASE,
)


def _looks_like_code_statement(value: str) -> bool:
    return bool(_CODE_KEYWORD_START_RE.match(value) or re.search(r"[=(){}\[\].:<>]", value))


def _expected_symbol_result(
    symbol: str,
    evidence: str,
    *,
    requires_code_evidence: bool,
    python_expressions: set[str] | None = None,
    raw_code: str | None = None,
) -> dict[str, list[str] | str]:
    normalized = symbol.strip()
    # Some cards name a statement, not an identifier (`with self._lock`).
    # A statement is verified by the exact normalized code line, not by the
    # identifier-only matcher, otherwise a true option is reported missing.
    statement_match = bool(
        requires_code_evidence
        and re.search(r"\s", normalized)
        and normalized
        and normalized in (raw_code or "")
    )
    matched = (
        (
            _matches_code_symbol(normalized, evidence)
            or _matches_string_literal(normalized, raw_code)
            or statement_match
            or _python_expression_key(normalized) in (python_expressions or set())
        )
        if requires_code_evidence
        else bool(normalized and normalized.lower() in evidence.lower())
    )
    # A card may list a phrase where a symbol belongs ("main entry point").
    # Without code punctuation or a leading keyword it is not a code symbol
    # and no file can ever contain it, so it defers to reflection instead of
    # failing every answer forever.
    if (
        requires_code_evidence
        and not matched
        and _normalize_code_symbol(normalized) is None
        and not _looks_like_code_statement(normalized)
    ):
        return {
            "text": symbol,
            "status": "deferred",
            "matched_signals": [],
            "missing_signals": [],
        }
    return {
        "text": symbol,
        "status": "matched" if matched else "missing",
        "matched_signals": [symbol] if matched else [],
        "missing_signals": [] if matched else [symbol],
    }
