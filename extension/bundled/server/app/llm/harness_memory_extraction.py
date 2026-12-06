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
from typing import Any

logger = logging.getLogger("trainer.llm.harness")

_BACKGROUND_EXTRACTION_TASKS: set[asyncio.Task[Any]] = set()


_DEFAULT_MEMORY_EXTRACTION_PROMPT = (
    "Extract at most 2 durable personal coaching observations from this excerpt that help "
    "future sessions with this learner: either a `cognitive_habit` (how they reason, "
    "debug, learn, or get stuck) or a `shared_episode` (a concrete breakthrough, milestone, "
    "or recurring blocker). Return a strict JSON array only (or [] if nothing is durable). "
    "Each element must be an object with keys: kind ('cognitive_habit' or 'shared_episode'), "
    "title (<= 60 chars), content (<= 220 chars), evidence_summary (<= 140 chars), "
    "scope ('global' or 'project'), confidence (number between 0.5 and 0.85). "
    "Do NOT store secrets, passwords, API keys, or transient file paths."
)


_RECENT_EXTRACTED_TURN_DIGESTS: set[str] = set()


def _parse_extracted_memory_candidates(raw_text: str) -> list[dict[str, Any]]:
    text = raw_text.strip()
    if not text:
        return []
    match = re.search(r"\[.*\]", text, re.DOTALL)
    candidate_json = match.group(0) if match else text
    try:
        parsed = json.loads(candidate_json)
    except Exception as exc:
        logger.debug("Failed parsing extracted memory candidates JSON: %s", exc)
        return []
    if not isinstance(parsed, list):
        return []
    cleaned: list[dict[str, Any]] = []
    for item in parsed[:2]:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").strip().lower()
        if kind not in {"cognitive_habit", "shared_episode"}:
            continue
        content = re.sub(r"\s+", " ", str(item.get("content") or "").strip())
        if len(content) < 12:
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
    excerpt_lines = [
        f"{turn['role']}: {turn['content'][:500]}"
        for turn in transcript_turns[-6:]
    ]
    excerpt = "\n".join(excerpt_lines)
    if len(excerpt) < 120:
        return None

    digest = hashlib.sha256(f"{workspace_id}:{excerpt}".encode("utf-8", errors="ignore")).hexdigest()
    seen_hashes = extra_map.get("_extracted_memory_turn_digests")
    if isinstance(seen_hashes, set) and digest in seen_hashes:
        return None
    if digest in _RECENT_EXTRACTED_TURN_DIGESTS:
        return None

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

    if len(_RECENT_EXTRACTED_TURN_DIGESTS) > 256:
        _RECENT_EXTRACTED_TURN_DIGESTS.clear()
    _RECENT_EXTRACTED_TURN_DIGESTS.add(digest)
    if isinstance(seen_hashes, set):
        seen_hashes.add(digest)

    try:
        raw_reply = chat_fn(
            [
                {"role": "system", "content": _DEFAULT_MEMORY_EXTRACTION_PROMPT},
                {"role": "user", "content": excerpt},
            ],
            temperature=0.1,
            max_tokens=280,
        )
        if inspect.isawaitable(raw_reply):
            raw_reply = await raw_reply
    except Exception as exc:
        logger.debug("Default async memory extraction skipped (%s): %s", reason, exc)
        return None
    if not isinstance(raw_reply, str):
        return None
    candidates = _parse_extracted_memory_candidates(raw_reply)
    if not candidates:
        return []

    saved_items: list[Any] = []
    for item in candidates:
        resolved_scope = (
            f"project:{workspace_id}"
            if item["scope"] == "project" and workspace_id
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
            logger.debug("Persisting inferred memory item skipped (%s): %s", reason, exc)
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
    candidates: list[Any] = []
    if callable(callback):
        candidates.append(callback)
    if resolved_runtime is not None:
        for attr in (
            "extract_personal_memories_from_turns",
            "extract_inferred_memories",
        ):
            fn = getattr(resolved_runtime, attr, None)
            if callable(fn):
                candidates.append(fn)
        for svc_name in ("personal_memory_service", "memory_service"):
            svc = getattr(resolved_runtime, svc_name, None)
            if svc is None:
                continue
            for method_name in (
                "extract_from_turns",
                "extract_inferred_memories",
                "extract_from_compaction",
                "record_inferred_memories_from_turns",
            ):
                fn = getattr(svc, method_name, None)
                if callable(fn):
                    candidates.append(fn)

    if not candidates:
        return await _default_llm_memory_extraction(
            transcript_turns=transcript_turns,
            extra_map=extra_map,
            resolved_runtime=resolved_runtime,
            workspace_id=resolved_workspace_id,
            session_id=resolved_session_id,
            reason=reason,
        )

    fn = candidates[0]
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
