"""Lightweight per-turn structured telemetry for efficiency and KV-cache tracking."""

from __future__ import annotations

import json
import logging
import threading
from collections import deque
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from ...platform.db import active_runtime_data_dir

logger = logging.getLogger("trainer.telemetry")

_MAX_RECENT_RECORDS = 100
_MAX_TELEMETRY_LOG_BYTES = 2 * 1024 * 1024
_TELEMETRY_LOCK = threading.Lock()
_RECENT_TELEMETRY: deque[dict[str, Any]] = deque(maxlen=_MAX_RECENT_RECORDS)


def _telemetry_log_path() -> Path | None:
    data_dir = active_runtime_data_dir()
    if data_dir is None:
        return None
    return data_dir / "telemetry" / "turns.jsonl"


def _persist_telemetry_line(serialized: str) -> None:
    path = _telemetry_log_path()
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.stat().st_size >= _MAX_TELEMETRY_LOG_BYTES:
            rotated = path.with_name(f"{path.name}.1")
            path.replace(rotated)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(f"{serialized}\n")
    except OSError as exc:
        logger.debug("turn_telemetry_persist_skipped: %s", exc)


def recent_turn_telemetry(limit: int = 50) -> list[dict[str, Any]]:
    """Return the most recent in-memory turn telemetry records, newest last."""
    bounded = max(1, min(int(limit), _MAX_RECENT_RECORDS))
    with _TELEMETRY_LOCK:
        return list(_RECENT_TELEMETRY)[-bounded:]


def emit_turn_telemetry(
    *,
    stream_id: str,
    outcome: str,
    sse_bytes: int,
    attached: dict[str, Any],
) -> None:
    """Emit one compact structured telemetry record per completed SSE turn."""
    usage = attached.get("latest_token_usage")
    prompt_tokens = 0
    cached_tokens = 0
    if isinstance(usage, dict):
        prompt_tokens = int(usage.get("input_tokens") or usage.get("prompt_tokens") or 0)
        cached_tokens = int(
            usage.get("cached_tokens")
            or usage.get("cache_read_input_tokens")
            or usage.get("cache_read_tokens")
            or 0
        )
    kv_hit_ratio = round(cached_tokens / prompt_tokens, 4) if prompt_tokens > 0 else None
    raw_agent = attached.get("agent")
    agent_meta: dict[str, Any] = raw_agent if isinstance(raw_agent, dict) else {}
    raw_events = agent_meta.get("tool_events")
    tool_events: list[Any] = raw_events if isinstance(raw_events, list) else []
    tool_failures = sum(
        1
        for evt in tool_events
        if isinstance(evt, dict) and (evt.get("ok") is False or evt.get("status") == "error")
    )
    raw_timings = attached.get("timings")
    timings = raw_timings if isinstance(raw_timings, dict) else {}
    raw_ttft = timings.get("first_visible_token_ms")
    if raw_ttft is None:
        raw_ttft = timings.get("ttft_ms")
    ttft_ms = int(raw_ttft) if isinstance(raw_ttft, (int, float)) and not isinstance(raw_ttft, bool) else None
    record: dict[str, Any] = {
        "timestamp": datetime.now(UTC).isoformat(),
        "stream_id": stream_id,
        "outcome": outcome,
        "sse_bytes": int(sse_bytes),
        "prompt_tokens": prompt_tokens,
        "cached_tokens": cached_tokens,
        "kv_hit_ratio": kv_hit_ratio,
        "tool_calls": len(tool_events),
        "tool_failures": tool_failures,
        "compaction_count": int(agent_meta.get("compaction_count") or 0),
        "reasoning_duration_ms": int(attached.get("reasoning_duration_ms") or 0),
        "ttft_ms": ttft_ms,
    }
    serialized = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
    with _TELEMETRY_LOCK:
        _RECENT_TELEMETRY.append(record)
        _persist_telemetry_line(serialized)
    logger.info("turn_telemetry %s", serialized, extra=record)


def derive_fresh_resume_thread(
    *,
    existing_resume_thread: str,
    request_message: str,
    messages: list[Any],
    summary: str = "",
    next_step: str = "",
) -> str:
    """Refresh ``resume_thread`` when it still echoes an earlier turn after a topic shift."""
    existing = str(existing_resume_thread or "").strip()
    current_msg = " ".join(str(request_message or "").split()).strip()
    if not existing:
        return " ".join(part for part in (summary.strip(), next_step.strip()) if part) or current_msg[:120]
    if len(current_msg) < 10:
        return existing
    user_texts = [
        " ".join(str(getattr(m, "content", None) or (m.get("content") if isinstance(m, dict) else "") or "").split()).strip()
        for m in messages
        if (getattr(m, "role", None) or (m.get("role") if isinstance(m, dict) else None)) == "user"
    ]
    if len(user_texts) < 2:
        return existing
    from ..learning.memory.personal_memory_updates import _memory_tokens

    stop_tokens = frozenset({
        "看看", "帮我", "怎么", "一下", "一个", "这个", "那个", "什么", "如何", "可以",
        "咋样", "处理", "现在", "就是", "还是", "没有", "已经", "我们", "你们",
        "the", "and", "for", "with", "this", "that", "how", "what", "can", "help",
    })
    cur_tokens = _memory_tokens(current_msg) - stop_tokens
    resume_tokens = _memory_tokens(existing) - stop_tokens
    if not cur_tokens or not resume_tokens:
        return existing
    if cur_tokens & resume_tokens:
        return existing
    earlier_tokens: set[str] = set()
    for prev in user_texts[:-1]:
        earlier_tokens.update(_memory_tokens(prev) - stop_tokens)
    if resume_tokens & earlier_tokens:
        return " ".join(part for part in (summary.strip(), next_step.strip()) if part) or current_msg[:120]
    return existing
