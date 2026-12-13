"""Formula-structure and citation-reference hooks."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from .models import CheckResult, CheckStatus
from .text_hooks import (
    _DISPLAY_MATH_BLOCK_RE,
    _INLINE_MATH_RE,
    _UNESCAPED_DOUBLE_DOLLAR_RE,
    _UNESCAPED_SINGLE_DOLLAR_RE,
    _balanced_escaped_pairs,
)

_CITATION_PATTERNS: tuple[re.Pattern[str], ...] = (
    # Page references: p. 12, pp. 12-14, page 5, 第12页, 第 12-14 页
    re.compile(
        r"\b(?:pp?\.?\s*\d+(?:\s*[-–—]\s*\d+)?|pages?\s+\d+(?:\s*[-–—]\s*\d+)?)\b"
        r"|第\s*\d+(?:\s*[-–—]\s*\d+)?\s*页",
        re.IGNORECASE,
    ),
    # Section / chapter / figure / table / equation references
    re.compile(
        r"(?:\b(?:sec(?:tion)?|ch(?:apter)?|fig(?:ure)?|table|tbl|eq(?:uation)?)\.?\s*\(?\d+(?:\.\d+)*\)?"
        r"|§\s*\d+(?:\.\d+)*"
        r"|第\s*\d+(?:\.\d+)*\s*[节章部分]"
        r"|[图表式]\s*\(?\d+(?:\.\d+)*\)?)",
        re.IGNORECASE,
    ),
    # Numeric bracket citations: [1], [2, 5], [1-3]
    re.compile(r"\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]"),
    # Author-year parenthetical citations: (Vaswani et al., 2017), (Smith & Doe, 2021)
    re.compile(
        r"\([A-Z][A-Za-z'\-]+(?:\s+(?:et\s+al\.?|(?:&|and)\s+[A-Z][A-Za-z'\-]+))?,?\s*(?:19|20)\d{2}[a-z]?\)"
    ),
)

@dataclass(frozen=True)
class FormulaStructureHook:
    """Deterministic math/LaTeX derivation structure check (balanced delimiters + required symbols)."""

    required_symbols: tuple[str, ...] = ()
    require_delimiters: bool = True
    min_formulas: int = 1
    locale: str | None = None
    name: str = "formula-structure"

    def __post_init__(self) -> None:
        cleaned = tuple(symbol.strip() for symbol in self.required_symbols if symbol.strip())
        object.__setattr__(self, "required_symbols", cleaned)
        if self.min_formulas < 0:
            raise ValueError("formula-structure hook requires min_formulas >= 0")

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult:
        del locale
        if len(_UNESCAPED_DOUBLE_DOLLAR_RE.findall(submission)) % 2 != 0:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary="unbalanced math delimiter '$$'",
            )
        without_display_dollars = _UNESCAPED_DOUBLE_DOLLAR_RE.sub("", submission)
        if len(_UNESCAPED_SINGLE_DOLLAR_RE.findall(without_display_dollars)) % 2 != 0:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary="unbalanced math delimiter '$'",
            )
        if not _balanced_escaped_pairs(submission, r"\(", r"\)"):
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=r"unbalanced math delimiter '\(...\)'",
            )
        if not _balanced_escaped_pairs(submission, r"\[", r"\]"):
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=r"unbalanced math delimiter '\[...\]'",
            )

        display_matches = _DISPLAY_MATH_BLOCK_RE.findall(submission)
        stripped = _DISPLAY_MATH_BLOCK_RE.sub(" ", submission)
        inline_matches = _INLINE_MATH_RE.findall(stripped)
        formula_count = len(display_matches) + len(inline_matches)
        if self.require_delimiters and formula_count < self.min_formulas:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=f"found {formula_count} math formula(s), required {self.min_formulas}",
            )

        math_spans = [*display_matches, *inline_matches]
        symbol_haystack = "\n".join(math_spans) if math_spans else submission
        missing_symbols = [symbol for symbol in self.required_symbols if symbol not in symbol_haystack]
        if missing_symbols:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=f"missing required formula symbols: {', '.join(missing_symbols[:5])}",
            )

        return CheckResult(
            name=self.name,
            status=CheckStatus.PASSED,
            summary=(
                f"{formula_count} math formula(s) balanced"
                + (
                    f" and {len(self.required_symbols)} required symbol(s) present"
                    if self.required_symbols
                    else ""
                )
            ),
        )

@dataclass(frozen=True)
class CitationReferenceHook:
    """Deterministic page/section/figure/author-year citation reference check."""

    min_citations: int = 1
    required_citations: tuple[str, ...] = ()
    locale: str | None = None
    name: str = "citation-reference"

    def __post_init__(self) -> None:
        cleaned = tuple(anchor.strip() for anchor in self.required_citations if anchor.strip())
        object.__setattr__(self, "required_citations", cleaned)
        if self.min_citations < 0:
            raise ValueError("citation-reference hook requires min_citations >= 0")

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult:
        del locale
        spans: list[tuple[int, int]] = []
        for pattern in _CITATION_PATTERNS:
            for match in pattern.finditer(submission):
                span = match.span()
                if not any(start < span[1] and span[0] < end for start, end in spans):
                    spans.append(span)
        found_count = len(spans)
        lowered = submission.lower()
        missing_anchors = [
            anchor for anchor in self.required_citations if anchor.lower() not in lowered
        ]
        if missing_anchors:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=f"missing required citation(s): {', '.join(missing_anchors[:5])}",
            )
        if found_count < self.min_citations:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=f"found {found_count} citation reference(s), required {self.min_citations}",
            )
        return CheckResult(
            name=self.name,
            status=CheckStatus.PASSED,
            summary=f"found {found_count} citation reference(s) (required {self.min_citations})",
        )

def _string_tuple(raw: Any) -> tuple[str, ...]:
    if isinstance(raw, str) and raw.strip():
        return (raw.strip(),)
    if isinstance(raw, (list, tuple)):
        return tuple(str(item).strip() for item in raw if str(item).strip())
    return ()
