"""Turn-memory update collection and the text helpers personal memory records rely on."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from typing import Literal
from uuid import uuid4

from ....core.models import (
    PersonalMemoryItem,
    PersonalMemoryProvenance,
)

_TURN_MEMORY_UPDATES_COLLECTOR: ContextVar[list[dict[str, str]] | None] = ContextVar(
    "trainer_turn_memory_updates_collector",
    default=None,
)

_MAX_TURN_MEMORY_UPDATES = 12

_MAX_TURN_MEMORY_UPDATE_CONTENT_CHARS = 240


@contextmanager
def collect_turn_memory_updates() -> Iterator[list[dict[str, str]]]:
    """Collect compact PersonalMemoryItem add/update records within a coaching turn."""
    bucket: list[dict[str, str]] = []
    token = _TURN_MEMORY_UPDATES_COLLECTOR.set(bucket)
    try:
        yield bucket
    finally:
        _TURN_MEMORY_UPDATES_COLLECTOR.reset(token)


def current_turn_memory_updates() -> list[dict[str, str]]:
    bucket = _TURN_MEMORY_UPDATES_COLLECTOR.get()
    return [dict(item) for item in bucket] if isinstance(bucket, list) else []


def _record_turn_memory_update(
    item: PersonalMemoryItem,
    action: Literal["added", "updated"],
) -> None:
    bucket = _TURN_MEMORY_UPDATES_COLLECTOR.get()
    if not isinstance(bucket, list):
        return
    item_id = str(item.id or "").strip()
    content = " ".join(str(item.content or "").split()).strip()[:_MAX_TURN_MEMORY_UPDATE_CONTENT_CHARS]
    if not item_id or not content:
        return
    kind = str(item.kind or "preference").strip() or "preference"
    for existing in bucket:
        if existing.get("id") == item_id:
            existing["kind"] = kind
            existing["content"] = content
            # Keep "added" if the item was created in this same turn.
            if existing.get("action") != "added":
                existing["action"] = action
            return
    if len(bucket) < _MAX_TURN_MEMORY_UPDATES:
        bucket.append(
            {
                "id": item_id,
                "kind": kind,
                "content": content,
                "action": action,
            }
        )


def _make_memory_id() -> str:
    return f"pmem-{uuid4().hex[:16]}"

_PROVENANCE_RANK: dict[PersonalMemoryProvenance, int] = {
    "model_inferred": 1,
    "verified_outcome": 2,
    "explicit_user": 3,
}

_MEMORY_WORD_RE = re.compile(r"[a-z0-9_]+|[\u4e00-\u9fff]+")


def _normalize_memory_text(text: str) -> str:
    normalized = unicodedata.normalize("NFKC", text or "").casefold()
    return re.sub(r"\s+", " ", normalized).strip()


def _memory_tokens(text: str) -> set[str]:
    """Bilingual lexical tokens (ASCII words + CJK character bigrams) for consolidation."""
    normalized = _normalize_memory_text(text)
    tokens: set[str] = set()
    for seg in _MEMORY_WORD_RE.findall(normalized):
        if seg.isascii():
            if len(seg) >= 2:
                tokens.add(seg)
        else:
            if len(seg) <= 2:
                tokens.add(seg)
            else:
                for idx in range(len(seg) - 1):
                    tokens.add(seg[idx : idx + 2])
    return tokens


_BILINGUAL_ANCHOR_RE = re.compile(r"[a-z0-9][a-z0-9_./-]{2,}")
_GENERIC_EN_ANCHORS = frozenset(
    {
        "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have",
        "has", "had", "not", "but", "can", "will", "use", "using", "user", "learner", "prefer",
        "prefers", "preferred", "always", "never", "want", "wants", "like", "likes", "mode",
        "style", "note", "notes", "file", "files", "code", "step", "steps", "plan", "study",
    }
)


def _memory_jaccard(left: str, right: str) -> float:
    a = _memory_tokens(left)
    b = _memory_tokens(right)
    if not a or not b:
        return 0.0
    union = a | b
    return len(a & b) / len(union)


_VERSION_TOKEN_RE = re.compile(r"v?\d+(?:\.\d+)+")
_NEGATION_CUE_RE = re.compile(r"(?:\b(?:never|avoid|don't|do not|stop)\b|不要|别|避免|禁止)", re.IGNORECASE)
_POSITIVE_CUE_RE = re.compile(r"(?:\b(?:always|prefer|must|like)\b|总是|优先|喜欢|必须)", re.IGNORECASE)


def _is_bilingual_near_duplicate(left: str, right: str) -> bool:
    """Detect EN/ZH duplicate memories sharing multiple distinctive anchors or a deep path."""
    left_norm = _normalize_memory_text(left)
    right_norm = _normalize_memory_text(right)
    left_has_cjk = bool(re.search(r"[\u4e00-\u9fff]", left_norm))
    right_has_cjk = bool(re.search(r"[\u4e00-\u9fff]", right_norm))
    if left_has_cjk == right_has_cjk:
        return False
    left_neg, right_neg = bool(_NEGATION_CUE_RE.search(left_norm)), bool(_NEGATION_CUE_RE.search(right_norm))
    left_pos, right_pos = bool(_POSITIVE_CUE_RE.search(left_norm)), bool(_POSITIVE_CUE_RE.search(right_norm))
    if (left_neg and right_pos and not right_neg) or (right_neg and left_pos and not left_neg):
        return False
    def _anchors(text: str) -> set[str]:
        return {
            tok
            for tok in _BILINGUAL_ANCHOR_RE.findall(text)
            if tok not in _GENERIC_EN_ANCHORS and not tok.isdigit() and not _VERSION_TOKEN_RE.fullmatch(tok)
        }
    shared = _anchors(left_norm) & _anchors(right_norm)
    if len(shared) >= 2:
        return True
    return any(tok.count("/") >= 2 and len(tok) >= 12 for tok in shared)


def _merge_evidence_summary(existing: str, incoming: str) -> str:
    old = existing.strip()
    new = incoming.strip()
    if not new:
        return old
    if not old or new in old:
        return old or new
    if old in new:
        return new[:160]
    return f"{old}; {new}"[:160]
