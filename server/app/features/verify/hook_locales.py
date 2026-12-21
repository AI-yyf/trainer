"""Locale vocabulary, CJK ranges and the shared Hook protocol."""
from __future__ import annotations

import re
from typing import TYPE_CHECKING, Protocol

if TYPE_CHECKING:
    from .models import CheckResult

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
