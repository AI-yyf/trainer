"""Pure-stdlib locale, CJK, mojibake, and object-mapping helpers shared across all layers."""

from __future__ import annotations

import re
from typing import Literal, cast

ResponseLanguage = Literal[
    "zh-CN",
    "en-US",
    "es-ES",
    "fr-FR",
    "de-DE",
    "ja-JP",
    "ko-KR",
    "pt-BR",
]

SUPPORTED_RESPONSE_LANGUAGES: frozenset[str] = frozenset(
    {"zh-CN", "en-US", "es-ES", "fr-FR", "de-DE", "ja-JP", "ko-KR", "pt-BR"}
)

LATIN1_MOJIBAKE_PATTERN = re.compile(
    r"(?:[\u00C2\u00C3\u00C4\u00C5\u00C6\u00C7\u00C8\u00C9\u00CF\u00D0"
    r"\u00E2\u00E3\u00E4\u00E5\u00E6\u00E7\u00E8\u00E9\u00EF\u00F0]"
    r"[\u0080-\u00BF]{1,2}){2,}"
)

_HARD_MOJIBAKE_MARKERS: tuple[str, ...] = (
    "\ufffd",
    "\ue000",
    "\ue1ec",
    "\u951f\u65a4\u62f7",
    "鈧",
    "偓",
    "閸",
    "鐠",
    "娑",
    "缂",
    "濞",
    "瑜",
    "绱",
    "顒",
    "鍐",
)

GBK_MOJIBAKE_MARKERS: tuple[str, ...] = (
    "锟",
    "闂",
    "濠",
    "閻",
    "缂",
    "鈧",
    "鐢",
    "鍙",
    "鏂",
    "瀹",
    "涓",
    "浣",
    "璇",
    "骞",
    "搴",
    "绠",
    "鎴",
    "灏",
    "鏄",
    "杩",
    "鍏",
    "鐩",
    "閸",
    "鐠",
    "娑",
    "\u6d93",
    "\u7f01",
    "\u93c8",
    "\u59e3",
    "\u8930",
    "\u93b4",
    "\u9410",
    "\u7487",
    "\u95c4",
    "\u9359",
    "\u9365",
    "\u5a0c",
    "\u741b",
    "\u5bf0",
)

GBK_MOJIBAKE_FRAGMENTS: tuple[str, ...] = (
    "\u6d93\u5b29\u7af4",
    "\u7f01\u0445\u753b",
    "\u6fe1\u509b\u7049",
    "\u8930\u64b3\u58a0",
    "\u59e3\u5fd3\u59e9",
    "\u93c8\u20ac",
    "\u95c4\u52eb",
    "\u9365\u5267\u5896",
    "\u741b\u30e4\u7af5",
)

_CJK_CHAR_PATTERN = re.compile(r"[\u3400-\u9fff]")

__all__ = [
    "GBK_MOJIBAKE_FRAGMENTS",
    "GBK_MOJIBAKE_MARKERS",
    "LATIN1_MOJIBAKE_PATTERN",
    "ResponseLanguage",
    "SUPPORTED_RESPONSE_LANGUAGES",
    "contains_cjk_text",
    "localized_text",
    "looks_like_mojibake_text",
    "normalized_object_mapping",
    "prefers_chinese",
    "supported_response_language",
]


def prefers_chinese(response_language: str | None) -> bool:
    return bool((response_language or "").strip().lower().startswith("zh"))


def contains_cjk_text(value: str | None) -> bool:
    return bool(value and _CJK_CHAR_PATTERN.search(value))


def looks_like_mojibake_text(value: object) -> bool:
    text = str(value or "").strip()
    if not text:
        return False
    if any("\ue000" <= character <= "\uf8ff" for character in text):
        return True
    if any(marker in text for marker in _HARD_MOJIBAKE_MARKERS):
        return True
    if any(fragment in text for fragment in GBK_MOJIBAKE_FRAGMENTS):
        return True
    if LATIN1_MOJIBAKE_PATTERN.search(text):
        return True
    return sum(1 for marker in GBK_MOJIBAKE_MARKERS if marker in text) >= 2


def localized_text(english: str, chinese: str, response_language: str | None) -> str:
    if prefers_chinese(response_language):
        if looks_like_mojibake_text(chinese):
            return english
        return chinese
    return english


def supported_response_language(value: object | None) -> ResponseLanguage | None:
    candidate = str(value or "").strip()
    if candidate in SUPPORTED_RESPONSE_LANGUAGES:
        return cast(ResponseLanguage, candidate)
    return None


def normalized_object_mapping(value: object | None) -> dict[str, object] | None:
    """Copy JSON-like mappings into a string-keyed dictionary."""
    if not isinstance(value, dict):
        return None
    return {key: item for key, item in value.items() if isinstance(key, str)}
