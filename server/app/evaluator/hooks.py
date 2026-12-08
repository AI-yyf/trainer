"""Deterministic verification hooks for non-code subjects (P1 #8).

Pure-local, zero-cost checks behind the literature verifier pack: word-count
windows, banned-phrase lists, paragraph structure and quote balance. Hooks
return the same ``CheckResult`` shape as shell commands so downstream evidence
plumbing is unchanged. Locale-aware refinements (per-language counters) are
P1 #17; the counting rule below already treats CJK characters as units and
non-CJK runs as words so zh/ja/ko/en submissions measure sanely today.

Hooks are *deterministic evidence producers*: they never call a model, never
touch the network, and their PASSED/FAILED verdicts count toward the
"at least one deterministic check" rule in ``verifiers.combine_verdict``.
"""

from __future__ import annotations

import inspect
import logging
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Protocol, cast

from .models import CheckResult, CheckStatus

logger = logging.getLogger(__name__)

_CJK_RANGES = (
    (0x4E00, 0x9FFF),   # CJK unified ideographs
    (0x3400, 0x4DBF),   # extension A
    (0x3040, 0x30FF),   # hiragana + katakana
    (0xAC00, 0xD7AF),   # hangul syllables
    (0xF900, 0xFAFF),   # CJK compatibility ideographs
)

_PAIR_QUOTE_DELIMITERS = (
    ("“", "”"),
    ("「", "」"),
    ("『", "』"),
    ("《", "》"),
    ("«", "»"),
    ("„", "“"),
    ("(", ")"),
    ("（", "）"),
)


SUPPORTED_HOOK_LOCALES: tuple[str, ...] = (
    "zh",
    "en",
    "ja",
    "de",
    "fr",
    "ko",
    "es",
    "pt",
)


def normalize_hook_locale(locale: str | None) -> str:
    """Normalize a content locale (e.g. 'zh-CN', 'ja_JP', 'de-DE') to one of the 8 supported language codes."""
    raw = str(locale or "").strip().lower().replace("_", "-")
    primary = raw.split("-")[0] if raw else ""
    return primary if primary in SUPPORTED_HOOK_LOCALES else "en"


class Hook(Protocol):
    """A deterministic, local, parameterized check over one submission."""

    @property
    def name(self) -> str: ...

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult: ...


def _is_cjk_char(char: str) -> bool:
    code = ord(char)
    return any(start <= code <= end for start, end in _CJK_RANGES)


def unit_count(text: str, *, locale: str | None = None) -> int:
    """Count units according to content locale (P3):
    - CJK chars (zh/ja/ko) count individually;
    - Latin/alphabetic tokens (en/de/fr/es/pt) count by whitespace/apostrophe word boundaries.
    """
    norm = normalize_hook_locale(locale)
    cjk = sum(1 for char in text if _is_cjk_char(char))
    latin = re.sub(r"[\u0400-\uFFFF]", " ", text)
    if norm in ("fr", "es", "pt"):
        # French/Romance elisions like l'homme / d'accord count as distinct words when split on apostrophes
        latin = re.sub(r"['’]", " ", latin)
    words = len(latin.split())
    return cjk + words


@dataclass(frozen=True)
class WordCountHook:
    """Submission length must fall inside the card-declared window."""

    min_units: int
    max_units: int
    locale: str | None = None
    name: str = "word-count"

    def __post_init__(self) -> None:
        if self.min_units < 0 or self.max_units < self.min_units:
            raise ValueError("word-count hook requires 0 <= min_units <= max_units")

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult:
        effective_locale = locale or self.locale
        units = unit_count(submission, locale=effective_locale)
        ok = self.min_units <= units <= self.max_units
        return CheckResult(
            name=self.name,
            status=CheckStatus.PASSED if ok else CheckStatus.FAILED,
            summary=f"submission length {units} units (window {self.min_units}-{self.max_units})",
        )


@dataclass(frozen=True)
class BannedPhrasesHook:
    """User-declared avoidance list (e.g. "我要避免形容词堆砌"); any hit fails."""

    phrases: tuple[str, ...]
    locale: str | None = None
    name: str = "banned-phrases"

    def __post_init__(self) -> None:
        cleaned = tuple(phrase.strip() for phrase in self.phrases if phrase.strip())
        if not cleaned:
            raise ValueError("banned-phrases hook requires at least one non-empty phrase")
        object.__setattr__(self, "phrases", cleaned)

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult:
        del locale
        lowered = submission.lower()
        hits = [phrase for phrase in self.phrases if phrase.lower() in lowered]
        if hits:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary=f"banned phrases present: {', '.join(hits[:5])}",
            )
        return CheckResult(
            name=self.name,
            status=CheckStatus.PASSED,
            summary=f"no banned phrases ({len(self.phrases)} watched)",
        )


@dataclass(frozen=True)
class ParagraphStructureHook:
    """At least ``min_paragraphs`` non-empty paragraphs (blank-line separated)."""

    min_paragraphs: int
    locale: str | None = None
    name: str = "paragraph-structure"

    def __post_init__(self) -> None:
        if self.min_paragraphs < 1:
            raise ValueError("paragraph-structure hook requires min_paragraphs >= 1")

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult:
        del locale
        paragraphs = [block.strip() for block in re.split(r"\n\s*\n", submission) if block.strip()]
        ok = len(paragraphs) >= self.min_paragraphs
        return CheckResult(
            name=self.name,
            status=CheckStatus.PASSED if ok else CheckStatus.FAILED,
            summary=f"{len(paragraphs)} paragraph(s), required {self.min_paragraphs}",
        )


@dataclass(frozen=True)
class QuoteBalanceHook:
    """Paired delimiters must close; stray quotes break the structural check."""

    locale: str | None = None
    name: str = "quote-balance"

    def run(self, submission: str, *, locale: str | None = None) -> CheckResult:
        effective_locale = normalize_hook_locale(locale or self.locale)
        # Paired delimiters: opening and closing glyphs are distinct.
        for opening, closing in _PAIR_QUOTE_DELIMITERS:
            if (opening, closing) == ("„", "“"):
                if effective_locale == "de" and submission.count("„") > 0:
                    if submission.count("„") != submission.count("“"):
                        return CheckResult(
                            name=self.name,
                            status=CheckStatus.FAILED,
                            summary=f"unbalanced pair {opening}{closing}",
                        )
                continue
            if (opening, closing) == ("“", "”") and effective_locale == "de" and submission.count("„") > 0:
                continue
            if submission.count(opening) != submission.count(closing):
                return CheckResult(
                    name=self.name,
                    status=CheckStatus.FAILED,
                    summary=f"unbalanced pair {opening}{closing}",
                )
        # Ambidirectional quotes ('", fullwidth) must appear an even number of times.
        # In French/English/Romance prose, ASCII/curly apostrophes inside words (l'homme, don't) are elisions, not unpaired quotes.
        cleaned_for_single = re.sub(r"(?<=\w)['’](?=\w)", "", submission)
        for glyph in ('"', "＂"):
            if submission.count(glyph) % 2 != 0:
                return CheckResult(
                    name=self.name,
                    status=CheckStatus.FAILED,
                    summary=f"odd number of {glyph!r} quotes",
                )
        if cleaned_for_single.count("'") % 2 != 0:
            return CheckResult(
                name=self.name,
                status=CheckStatus.FAILED,
                summary="odd number of \"'\" quotes",
            )
        return CheckResult(
            name=self.name,
            status=CheckStatus.PASSED,
            summary="quote pairs balanced",
        )


_DISPLAY_MATH_BLOCK_RE = re.compile(
    r"\$\$.+?\$\$|\\\[.+?\\\]|\\begin\{(?:equation|align|gather|multline)\*?\}.+?\\end\{(?:equation|align|gather|multline)\*?\}",
    re.DOTALL,
)
_INLINE_MATH_RE = re.compile(
    r"(?<!\\)(?<!\$)\$(?!\$)(?:\\\$|[^$\n])+?(?<!\\)\$(?!\$)|\\\(.+?\\\)",
    re.DOTALL,
)
_UNESCAPED_DOUBLE_DOLLAR_RE = re.compile(r"(?<!\\)\$\$")
_UNESCAPED_SINGLE_DOLLAR_RE = re.compile(r"(?<!\\)(?<!\$)\$(?!\$)")


def _balanced_escaped_pairs(text: str, open_token: str, close_token: str) -> bool:
    """Return True iff unescaped ``open_token`` / ``close_token`` pairs match left-to-right."""
    pattern = re.compile(rf"({re.escape(open_token)}|{re.escape(close_token)})")
    depth = 0
    for match in pattern.finditer(text):
        pos = match.start()
        backslashes = 0
        probe = pos - 1
        while probe >= 0 and text[probe] == "\\":
            backslashes += 1
            probe -= 1
        if backslashes % 2 == 1:
            continue
        if match.group(1) == open_token:
            depth += 1
        else:
            depth -= 1
            if depth < 0:
                return False
    return depth == 0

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


def hooks_from_card_config(config: Mapping[str, Any], *, locale: str | None = None) -> tuple[Hook, ...]:
    """Build a card's hook set from its declaration.

    Accepted keys (all optional): ``word_count: {min, max}``,
    ``banned_phrases: [..]``, ``min_paragraphs: int``, ``quote_balance: bool``,
    ``formula`` / ``math_formula``, ``citations`` / ``page_citations``,
    ``locale: str``. Rejects ``unbounded`` hooks fail-closed (§9 risk table).
    """
    if config.get("unbounded") is True or "unbounded" in (config.get("hooks") or ()):
        raise ValueError("unbounded hooks are forbidden by profile governance")
    resolved_locale = str(config.get("locale") or locale or "").strip() or None
    hooks: list[Hook] = []
    word_count = config.get("word_count")
    if isinstance(word_count, Mapping):
        if word_count.get("unbounded") is True:
            raise ValueError("unbounded word_count hook is forbidden")
        hooks.append(
            WordCountHook(
                min_units=int(word_count.get("min", 0)),
                max_units=int(word_count.get("max", word_count.get("min", 0))),
                locale=resolved_locale,
            )
        )
    banned = config.get("banned_phrases")
    if isinstance(banned, (list, tuple)) and banned:
        hooks.append(
            BannedPhrasesHook(
                phrases=tuple(str(phrase) for phrase in banned),
                locale=resolved_locale,
            )
        )
    min_paragraphs = config.get("min_paragraphs")
    if min_paragraphs is not None:
        hooks.append(
            ParagraphStructureHook(
                min_paragraphs=int(min_paragraphs),
                locale=resolved_locale,
            )
        )
    if bool(config.get("quote_balance")):
        hooks.append(QuoteBalanceHook(locale=resolved_locale))

    formula_cfg = config.get("formula") if "formula" in config else config.get("math_formula")
    if formula_cfg is True:
        hooks.append(FormulaStructureHook(locale=resolved_locale))
    elif isinstance(formula_cfg, Mapping):
        if formula_cfg.get("unbounded") is True:
            raise ValueError("unbounded formula hook is forbidden")
        req_symbols = _string_tuple(
            formula_cfg.get("required_symbols")
            if "required_symbols" in formula_cfg
            else formula_cfg.get("required")
            if "required" in formula_cfg
            else formula_cfg.get("symbols")
            if "symbols" in formula_cfg
            else formula_cfg.get("anchors")
        )
        require_delimiters = bool(formula_cfg.get("require_delimiters", True))
        raw_min_formulas = formula_cfg.get("min_formulas")
        min_formulas = (
            int(raw_min_formulas)
            if raw_min_formulas is not None
            else (1 if require_delimiters else 0)
        )
        hooks.append(
            FormulaStructureHook(
                required_symbols=req_symbols,
                require_delimiters=require_delimiters,
                min_formulas=min_formulas,
                locale=resolved_locale,
            )
        )

    citations_cfg = config.get("citations") if "citations" in config else config.get("page_citations")
    if citations_cfg is True:
        hooks.append(CitationReferenceHook(min_citations=1, locale=resolved_locale))
    elif isinstance(citations_cfg, int) and not isinstance(citations_cfg, bool):
        hooks.append(CitationReferenceHook(min_citations=citations_cfg, locale=resolved_locale))
    elif isinstance(citations_cfg, Mapping):
        if citations_cfg.get("unbounded") is True:
            raise ValueError("unbounded citations hook is forbidden")
        req_citations = _string_tuple(
            citations_cfg.get("required_citations")
            if "required_citations" in citations_cfg
            else citations_cfg.get("required")
            if "required" in citations_cfg
            else citations_cfg.get("anchors")
        )
        raw_min_cit = (
            citations_cfg.get("min_citations")
            if "min_citations" in citations_cfg
            else citations_cfg.get("min")
            if "min" in citations_cfg
            else citations_cfg.get("min_count")
        )
        min_citations = int(raw_min_cit) if raw_min_cit is not None else 1
        hooks.append(
            CitationReferenceHook(
                min_citations=min_citations,
                required_citations=req_citations,
                locale=resolved_locale,
            )
        )

    return tuple(hooks)


def run_hooks(
    hooks: tuple[Hook, ...],
    submission: str,
    *,
    locale: str | None = None,
) -> tuple[CheckResult, ...]:
    """Run every hook; hook crashes fail closed as ERROR, never crash the lane."""
    results: list[CheckResult] = []
    for hook in hooks:
        try:
            params = inspect.signature(hook.run).parameters
            if "locale" in params or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()
            ):
                results.append(hook.run(submission, locale=locale))
            else:
                legacy_run = cast(Any, hook.run)
                results.append(cast(CheckResult, legacy_run(submission)))
        except Exception as exc:  # noqa: BLE001 - a broken hook must not crash evaluation
            logger.warning("Verification hook %r raised an error: %s", hook.name, exc)
            results.append(
                CheckResult(
                    name=hook.name,
                    status=CheckStatus.ERROR,
                    summary=f"hook crashed: {exc}",
                )
            )
    return tuple(results)
