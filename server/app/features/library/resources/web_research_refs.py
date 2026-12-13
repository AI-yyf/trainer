"""Reference vocabulary: keys, fingerprints, tags, evidence summaries and the background-reference record."""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from hashlib import sha1
from html import unescape

_REFERENCE_STOPWORDS = frozenset(
    {
        "a",
        "an",
        "and",
        "be",
        "before",
        "for",
        "from",
        "in",
        "into",
        "is",
        "it",
        "of",
        "on",
        "or",
        "one",
        "the",
        "to",
        "use",
        "with",
    }
)

def normalize_reference_key(value: str) -> str:
    return " ".join(str(value or "").strip().lower().split())

def reference_fingerprint(*parts: str) -> str:
    tokens: list[str] = []
    for part in parts:
        if not part:
            continue
        cleaned = re.findall(r"[a-z0-9]+", part.lower())
        tokens.extend(token for token in cleaned if token not in _REFERENCE_STOPWORDS)
    return " ".join(tokens[:24]) if tokens else ""

def _tag_value(tags: list[str], *, prefix: str) -> str:
    for tag in tags:
        if tag.startswith(prefix):
            return tag[len(prefix) :]
    return ""

def _background_reference_key(
    source: str,
    content: str,
    *,
    duplicate_key: str | None = None,
) -> str:
    key = normalize_reference_key(duplicate_key or "")
    if key:
        return key
    fingerprint = reference_fingerprint(source, content)
    seed = f"{source.strip().lower()}::{fingerprint}" if fingerprint else source.strip().lower()
    return sha1(seed.encode("utf-8")).hexdigest()[:20]

def _evidence_summary(content: str, *, source: str = "", title: str = "") -> str:
    raw = content.strip()
    text = " ".join(raw.split())
    if not text:
        return ""
    normalized = re.sub(r"^[\ufeff\s#>*-]+", "", raw).strip()
    title_hint = " ".join(title.lower().split())
    if "\n" in raw:
        lines = [line.strip() for line in normalized.splitlines() if line.strip()]
        if len(lines) > 1:
            lead = lines[0].lower()
            source_hint = reference_fingerprint(source)
            if (
                (title_hint and title_hint in lead)
                or (source_hint and source_hint in reference_fingerprint(lead))
                or ":" in lines[0]
                or len(lines[0]) < 80
            ):
                text = " ".join(lines[1:])
            else:
                text = " ".join(lines[:2])
    elif title_hint and " ".join(normalized.lower().split()).startswith(title_hint):
        normalized = normalized[len(title.strip()) :].lstrip(" :-—–,.;")
        text = normalized or text
    if ":" in text:
        head, tail = text.split(":", 1)
        if len(head.strip()) < 80 and tail.strip():
            text = tail.strip()
    parts = re.split(r"(?<=[.!?。！？])\s+", text, maxsplit=2)
    text = next((part.strip() for part in parts if part.strip()), text)
    return text[:160]

def _extract_html_title(html: str) -> str:
    match = re.search(r"<title\b[^>]*>(.*?)</title>", html, flags=re.DOTALL | re.IGNORECASE)
    if not match:
        return ""
    return unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", match.group(1)))).strip()[:500]

def _normalize_doi(raw: str) -> str:
    text = str(raw or "").strip().lower()
    for prefix in ("https://doi.org/", "http://doi.org/", "http://dx.doi.org/", "https://dx.doi.org/", "doi:"):
        if text.startswith(prefix):
            text = text[len(prefix) :]
    return text.strip()

def _normalize_paper_title_key(title: str) -> str:
    return "".join(re.findall(r"[a-z0-9]+", str(title or "").lower()))

def _reconstruct_openalex_abstract(inverted_index: object) -> str:
    if not isinstance(inverted_index, dict) or not inverted_index:
        return ""
    positioned: list[tuple[int, str]] = []
    for word, positions in inverted_index.items():
        if not isinstance(word, str) or not isinstance(positions, list):
            continue
        for pos in positions:
            if isinstance(pos, int) and pos >= 0:
                positioned.append((pos, word))
    if not positioned:
        return ""
    positioned.sort(key=lambda item: item[0])
    return " ".join(word for _pos, word in positioned).strip()

@dataclass(slots=True)
class BackgroundReference:
    id: str
    workspace_id: str
    focus_area: str
    content: str
    source: str
    confidence: float
    tags: list[str] = field(default_factory=list)
    evidence_summary: str = ""
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
