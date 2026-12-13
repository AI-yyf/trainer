"""Word-count, banned-phrase, paragraph and quote-balance hooks."""
from __future__ import annotations

import re
from dataclasses import dataclass

from .hook_locales import _PAIR_QUOTE_DELIMITERS, normalize_hook_locale, unit_count
from .models import CheckResult, CheckStatus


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
