"""Lightweight per-turn structured telemetry for efficiency and KV-cache tracking."""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("trainer.telemetry")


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
    logger.info(
        "turn_telemetry",
        extra={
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
        },
    )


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
