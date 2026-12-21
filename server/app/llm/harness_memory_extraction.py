"""Background memory-extraction hook for :mod:`app.llm.harness`.

``harness`` owns context compaction and tool-result shaping; this module owns the
turn-end memory extraction: the prompt, the de-duplication digest state, the parser for
extracted candidates, and the background task scheduling. ``harness`` re-exports the two
public entry points so existing callers keep importing them from ``app.llm.harness``.
"""

from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import logging
import re
import threading
from collections import OrderedDict
from typing import Any

logger = logging.getLogger("trainer.llm.harness")

_BACKGROUND_EXTRACTION_TASKS: set[asyncio.Task[Any]] = set()


_ALLOWED_EXTRACTED_KINDS = frozenset(
    {
        "cognitive_habit",
        "shared_episode",
        "preference",
        "coach_correction",
        "teaching_insight",
    }
)

_MAX_EXTRACTED_ITEMS_PER_CALL = 4
_MAX_TRANSCRIPT_TURNS = 10
_MAX_CHARS_PER_TURN = 1200
_MAX_TOTAL_EXCERPT_CHARS = 6000
_EXTRACTION_MAX_TOKENS = 1600

_DEFAULT_MEMORY_EXTRACTION_PROMPT = (
    "Extract at most 4 durable personal coaching observations from this conversation excerpt "
    "that should carry into future sessions with this learner. Allowed kinds:\n"
    "- `cognitive_habit`: how the learner reasons, debugs, builds mental models, or gets stuck.\n"
    "- `shared_episode`: a concrete breakthrough, milestone, or recurring blocker.\n"
    "- `preference`: durable explanation/pacing/example preferences expressed by the learner.\n"
    "- `coach_correction`: an explicit correction the learner gave about how Trainer should teach or respond.\n"
    "- `teaching_insight`: a domain-grounded explanation angle or analogy that visibly clicked for this learner.\n"
    "Return a strict JSON array only (or [] if nothing is durable). "
    "Each element must be an object with keys: kind, title (<= 60 chars), content (<= 220 chars), "
    "evidence_summary (<= 140 chars), scope ('global' or 'project'), confidence (number between 0.5 and 0.85). "
    "Do NOT store secrets, passwords, API keys, or transient file paths."
)


_MAX_EXTRACTED_DIGEST_LRU = 256
_STATE_LOCK = threading.Lock()
_RECENT_EXTRACTED_TURN_DIGESTS: OrderedDict[str, None] = OrderedDict()
_EXTRACTION_STATS: dict[str, Any] = {
    "attempts": 0,
    "succeeded": 0,
    "saved_items": 0,
    "parse_failures": 0,
    "provider_failures": 0,
    "persist_failures": 0,
    "last_error": "",
}


def _record_extraction_stat(stat_key: str, *, delta: int = 1, last_error: str | None = None) -> None:
    with _STATE_LOCK:
        _EXTRACTION_STATS[stat_key] = int(_EXTRACTION_STATS.get(stat_key, 0)) + delta
        if last_error is not None:
            _EXTRACTION_STATS["last_error"] = last_error


def get_memory_extraction_stats() -> dict[str, Any]:
    """Return a snapshot of in-process background memory-extraction telemetry."""
    with _STATE_LOCK:
        return dict(_EXTRACTION_STATS)


def reset_memory_extraction_stats() -> None:
    """Reset in-process extraction counters and digest cache (for tests/diagnostics)."""
    with _STATE_LOCK:
        _RECENT_EXTRACTED_TURN_DIGESTS.clear()
        _EXTRACTION_STATS.update({"attempts": 0, "succeeded": 0, "saved_items": 0, "parse_failures": 0, "provider_failures": 0, "persist_failures": 0, "last_error": ""})


def _head_tail_trim(text: str, max_chars: int) -> str:
    """Keep 65% head + 35% tail so conclusions/breakthroughs at turn end are preserved."""
    cleaned = text.strip()
    if len(cleaned) <= max_chars:
        return cleaned
    marker = " ... "
    budget = max(20, max_chars - len(marker))
    head = max(1, int(budget * 0.65))
    tail = max(1, budget - head)
    return f"{cleaned[:head].rstrip()}{marker}{cleaned[-tail:].lstrip()}"


def _build_extraction_excerpt(transcript_turns: list[dict[str, str]]) -> str:
    recent = transcript_turns[-_MAX_TRANSCRIPT_TURNS:]
    lines: list[str] = []
    total_chars = 0
    # Build from newest to oldest so recent breakthroughs always survive the budget, then restore order.
    for turn in reversed(recent):
        role = str(turn.get("role") or "").strip()
        body = _head_tail_trim(str(turn.get("content") or ""), _MAX_CHARS_PER_TURN)
        if not body:
            continue
        line = f"{role}: {body}"
        if lines and total_chars + len(line) + 1 > _MAX_TOTAL_EXCERPT_CHARS:
            break
        lines.append(line)
        total_chars += len(line) + 1
    lines.reverse()
    return "\n".join(lines)


def _decode_json_array_resilient(raw_text: str) -> tuple[list[Any] | None, bool]:
    """Parse a JSON array from LLM output, stripping fences and recovering clipped trailing items.

    Returns ``(parsed_list, ok)``. ``ok=False`` signals a real parse failure.
    """
    text = raw_text.strip()
    if not text:
        return [], True
    # Strip inline reasoning blocks (<think>...</think>) emitted by reasoning-first models
    # so brackets inside internal reasoning never poison JSON array extraction.
    text = re.sub(r"<think\b[^>]*>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE).strip()
    if re.match(r"^<think\b", text, flags=re.IGNORECASE):
        # An unclosed <think> block means reasoning never finished; never salvage
        # bracketed notes out of incomplete thoughts as JSON memories.
        return None, False
    if not text:
        return [], True
    # Strip optional markdown fenced code block wrapper.
    fence = re.search(r"```(?:json)?\s*(.*?)```", text, re.DOTALL | re.IGNORECASE)
    if fence:
        text = fence.group(1).strip()
    try:
        direct = json.loads(text)
        if isinstance(direct, list):
            return direct, True
        return None, False
    except (json.JSONDecodeError, ValueError):
        pass
    decoder = json.JSONDecoder()
    empty_list: list[Any] | None = None
    search_from = 0
    while (pos := text.find("[", search_from)) != -1:
        try:
            decoded, end_idx = decoder.raw_decode(text, pos)
        except (json.JSONDecodeError, ValueError):
            search_from = pos + 1
            continue
        if isinstance(decoded, list):
            if any(isinstance(el, dict) for el in decoded):
                return decoded, True
            if empty_list is None and not decoded:
                empty_list = decoded
        search_from = max(pos + 1, end_idx)
    if empty_list is not None:
        return empty_list, True
    # Clipped-array recovery starting from the last '[' that precedes an object.
    obj_idx = text.find("{")
    start = text.rfind("[", 0, obj_idx) if obj_idx != -1 else text.find("[")
    if start == -1:
        return None, False
    salvaged: list[Any] = []
    idx, n = start + 1, len(text)
    while idx < n:
        while idx < n and text[idx] in " \t\r\n,":
            idx += 1
        if idx >= n or text[idx] == "]":
            break
        try:
            obj, end_idx = decoder.raw_decode(text, idx)
        except Exception:
            break
        if isinstance(obj, dict):
            salvaged.append(obj)
        idx = end_idx
    return (salvaged, True) if salvaged else (None, False)


def _parse_extracted_memory_candidates(raw_text: str) -> list[dict[str, Any]]:
    parsed, ok = _decode_json_array_resilient(raw_text)
    if not ok or not isinstance(parsed, list):
        _record_extraction_stat("parse_failures", last_error="invalid_extraction_json")
        logger.warning("Failed parsing extracted memory candidates JSON (len=%d)", len(raw_text))
        return []
    cleaned: list[dict[str, Any]] = []
    for item in parsed[:_MAX_EXTRACTED_ITEMS_PER_CALL]:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").strip().lower()
        if kind not in _ALLOWED_EXTRACTED_KINDS:
            continue
        content = re.sub(r"\s+", " ", str(item.get("content") or "").strip())
        if _weighted_excerpt_units(content) < 12:
            continue
        title = re.sub(r"\s+", " ", str(item.get("title") or "").strip())[:64] or content[:64]
        evidence = re.sub(
            r"\s+", " ", str(item.get("evidence_summary") or item.get("evidence") or "").strip()
        )[:160]
        raw_scope = str(item.get("scope") or "global").strip()
        scope = "project" if raw_scope.startswith("project") else "global"
        try:
            confidence = float(item.get("confidence", 0.68))
        except (TypeError, ValueError):
            confidence = 0.68
        confidence = max(0.45, min(0.85, confidence))
        cleaned.append(
            {
                "kind": kind,
                "title": title,
                "content": content[:240],
                "evidence_summary": evidence,
                "scope": scope,
                "confidence": confidence,
            }
        )
    return cleaned


def _weighted_excerpt_units(text: str) -> int:
    """Count CJK ideographs as 2.5x Latin chars so concise Chinese exchanges aren't dropped."""
    cjk = sum(1 for ch in text if "\u4e00" <= ch <= "\u9fff")
    return len(text) + int(cjk * 1.5)


async def _default_llm_memory_extraction(
    *,
    transcript_turns: list[dict[str, str]],
    extra_map: dict[str, Any],
    resolved_runtime: Any,
    workspace_id: str,
    session_id: str,
    reason: str,
) -> list[Any] | None:
    if resolved_runtime is None:
        return None
    allow_llm = reason.startswith("compaction:") or extra_map.get("enable_async_memory_extraction") is True or getattr(
        resolved_runtime, "enable_async_memory_extraction", False
    ) is True
    if not allow_llm or len(transcript_turns) < 2:
        return None
    excerpt = _build_extraction_excerpt(transcript_turns)
    if _weighted_excerpt_units(excerpt) < 100:
        return None

    digest = hashlib.sha256(f"{workspace_id}:{excerpt}".encode("utf-8", errors="ignore")).hexdigest()
    seen_hashes = extra_map.get("_extracted_memory_turn_digests")
    if isinstance(seen_hashes, set) and digest in seen_hashes:
        return None
    with _STATE_LOCK:
        if digest in _RECENT_EXTRACTED_TURN_DIGESTS:
            _RECENT_EXTRACTED_TURN_DIGESTS.move_to_end(digest)
            return None

    provider_svc = None
    ws_provider_resolver = getattr(resolved_runtime, "workspace_provider_service", None)
    if callable(ws_provider_resolver) and workspace_id:
        candidate_svc = ws_provider_resolver(workspace_id)
        candidate_cred = getattr(candidate_svc, "has_usable_credential", None)
        if candidate_svc is not None and callable(candidate_cred):
            try:
                if candidate_cred() is True:
                    provider_svc = candidate_svc
            except Exception as exc:
                logger.debug("Workspace provider credential probe failed in memory extraction hook: %s", exc)
    if provider_svc is None:
        provider_svc = getattr(resolved_runtime, "provider_service", None)
    memory_svc = getattr(resolved_runtime, "memory_service", None) or getattr(
        resolved_runtime, "personal_memory_service", None
    )
    if provider_svc is None or memory_svc is None:
        return None
    remember_fn = getattr(memory_svc, "remember_personal_memory", None) or getattr(
        memory_svc, "remember", None
    )
    chat_fn = getattr(provider_svc, "chat_completion", None)
    cred_fn = getattr(provider_svc, "has_usable_credential", None)
    if not callable(remember_fn) or not callable(chat_fn) or not callable(cred_fn):
        return None
    try:
        if cred_fn() is not True:
            return None
    except Exception as exc:
        logger.debug("Provider credential probe failed in memory extraction hook: %s", exc)
        return None

    _record_extraction_stat("attempts")
    try:
        raw_reply = chat_fn(
            [
                {"role": "system", "content": _DEFAULT_MEMORY_EXTRACTION_PROMPT},
                {"role": "user", "content": excerpt},
            ],
            temperature=0.1,
            max_tokens=_EXTRACTION_MAX_TOKENS,
        )
        if inspect.isawaitable(raw_reply):
            raw_reply = await raw_reply
    except Exception as exc:
        _record_extraction_stat("provider_failures", last_error=f"provider_error:{type(exc).__name__}")
        logger.warning("Default async memory extraction failed (%s): %s", reason, exc)
        return None
    if not isinstance(raw_reply, str):
        _record_extraction_stat("provider_failures", last_error="non_string_reply")
        return None

    # Validate JSON before recording the dedup digest so transient provider or
    # malformed responses never poison future retries of the same excerpt.
    parsed_raw, parse_ok = _decode_json_array_resilient(raw_reply)
    if not parse_ok or parsed_raw is None:
        _record_extraction_stat("parse_failures", last_error="invalid_extraction_json")
        logger.warning(
            "Memory extraction returned unparseable JSON (%s, len=%d); leaving excerpt retryable.",
            reason,
            len(raw_reply),
        )
        return None

    with _STATE_LOCK:
        _RECENT_EXTRACTED_TURN_DIGESTS[digest] = None
        _RECENT_EXTRACTED_TURN_DIGESTS.move_to_end(digest)
        while len(_RECENT_EXTRACTED_TURN_DIGESTS) > _MAX_EXTRACTED_DIGEST_LRU:
            _RECENT_EXTRACTED_TURN_DIGESTS.popitem(last=False)
        if isinstance(seen_hashes, set):
            seen_hashes.add(digest)
        _EXTRACTION_STATS["succeeded"] += 1

    candidates = _parse_extracted_memory_candidates(json.dumps(parsed_raw, ensure_ascii=False))
    if not candidates:
        return []

    memory_scope = "personal"
    coach_defaults = extra_map.get("coach_defaults")
    if isinstance(coach_defaults, dict):
        if str(coach_defaults.get("memory_scope") or coach_defaults.get("memoryScope") or "").strip().lower() == "project":
            memory_scope = "project"
    if (
        memory_scope != "project"
        and memory_svc is not None
        and callable(getattr(memory_svc, "snapshot", None))
        and workspace_id
    ):
        try:
            ws_payload = getattr(memory_svc.snapshot(workspace_id), "workspace", None)
            if isinstance(ws_payload, dict):
                snap_defaults = ws_payload.get("coach_defaults")
                raw_scope = (
                    snap_defaults.get("memory_scope")
                    if isinstance(snap_defaults, dict)
                    else None
                ) or ws_payload.get("memory_scope")
                if str(raw_scope or "").strip().lower() == "project":
                    memory_scope = "project"
        except Exception as exc:
            logger.debug("Memory scope lookup skipped in extraction: %s", exc)

    saved_items: list[Any] = []
    for item in candidates:
        resolved_scope = (
            f"project:{workspace_id}"
            if workspace_id and (memory_scope == "project" or item["scope"] == "project")
            else "global"
        )
        try:
            saved = remember_fn(
                kind=item["kind"],
                content=item["content"],
                title=item["title"],
                scope=resolved_scope,
                evidence_summary=item["evidence_summary"],
                provenance="model_inferred",
                confidence=item["confidence"],
                source_workspace_id=workspace_id,
                source_session_id=session_id,
                actor="compaction_hook" if reason.startswith("compaction:") else "milestone_hook",
            )
            if inspect.isawaitable(saved):
                saved = await saved
            if saved is not None:
                saved_items.append(saved)
        except Exception as exc:
            _record_extraction_stat("persist_failures", last_error=f"persist_error:{type(exc).__name__}")
            logger.warning("Persisting inferred memory item failed (%s): %s", reason, exc)
    _record_extraction_stat("saved_items", delta=len(saved_items))
    return saved_items


async def run_memory_extraction_hook(
    *,
    messages: list[dict[str, Any]],
    extra: dict[str, Any] | None = None,
    runtime: Any = None,
    workspace_id: str = "",
    session_id: str = "",
    reason: str = "milestone",
) -> Any:
    """Invoke a configured memory-extraction hook on compacted or milestone turns.

    Safe to call from background tasks: logs and returns ``None`` on error.
    """
    extra_map = extra if isinstance(extra, dict) else {}
    resolved_runtime = runtime if runtime is not None else extra_map.get("_runtime")
    resolved_workspace_id = workspace_id or str(extra_map.get("workspace_id") or "")
    resolved_session_id = session_id or str(extra_map.get("session_id") or "")
    transcript_turns = [
        {
            "role": str(item.get("role") or ""),
            "content": str(item.get("content") or ""),
        }
        for item in messages
        if isinstance(item, dict)
        and str(item.get("role") or "").strip().lower() in {"user", "assistant"}
        and str(item.get("content") or "").strip()
    ]
    if not transcript_turns:
        return None

    callback = extra_map.get("memory_extraction_hook")
    if not callable(callback):
        return await _default_llm_memory_extraction(
            transcript_turns=transcript_turns,
            extra_map=extra_map,
            resolved_runtime=resolved_runtime,
            workspace_id=resolved_workspace_id,
            session_id=resolved_session_id,
            reason=reason,
        )

    fn = callback
    try:
        outcome = fn(
            messages=transcript_turns,
            workspace_id=resolved_workspace_id,
            reason=reason,
            provenance="model_inferred",
        )
        if inspect.isawaitable(outcome):
            return await outcome
        return outcome
    except TypeError:
        try:
            outcome = fn(transcript_turns, workspace_id=resolved_workspace_id)
            if inspect.isawaitable(outcome):
                return await outcome
            return outcome
        except Exception as exc:
            logger.debug("Memory extraction hook skipped (%s): %s", reason, exc)
            return None
    except Exception as exc:
        logger.debug("Memory extraction hook failed (%s): %s", reason, exc)
        return None


def schedule_memory_extraction_hook(
    *,
    messages: list[dict[str, Any]],
    extra: dict[str, Any] | None = None,
    runtime: Any = None,
    workspace_id: str = "",
    session_id: str = "",
    reason: str = "milestone",
) -> bool:
    """Schedule ``run_memory_extraction_hook`` asynchronously without blocking TTFT."""
    if not messages:
        return False
    extra_map = extra if isinstance(extra, dict) else {}
    resolved_runtime = runtime if runtime is not None else extra_map.get("_runtime")
    if extra_map.get("memory_extraction_hook") is None and resolved_runtime is None:
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return False

    async def _runner() -> None:
        await run_memory_extraction_hook(
            messages=list(messages),
            extra=extra_map,
            runtime=resolved_runtime,
            workspace_id=workspace_id,
            session_id=session_id,
            reason=reason,
        )

    task = loop.create_task(_runner())
    _BACKGROUND_EXTRACTION_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_EXTRACTION_TASKS.discard)
    return True
