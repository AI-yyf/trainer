"""Pi-inspired coach harness primitives.

Mechanics: token-threshold compaction with valid cut points, within-turn pruning,
per-tool output limits, overflow compact-and-retry, steering injection between LLM
calls, length-truncated tool-call rejection, parallel read-only execution, and
process-local idempotent sandbox writes.
"""

from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from ..platform.llm_client import estimate_messages_tokens
from .harness_memory_extraction import (
    run_memory_extraction_hook as run_memory_extraction_hook,
)
from .harness_memory_extraction import (
    schedule_memory_extraction_hook as schedule_memory_extraction_hook,
)
from .harness_sandbox_operations import (
    invalidate_sandbox_operations as invalidate_sandbox_operations,
)
from .harness_sandbox_operations import (
    lookup_sandbox_operation as lookup_sandbox_operation,
)
from .harness_sandbox_operations import (
    sandbox_operation_key as sandbox_operation_key,
)
from .harness_sandbox_operations import (
    store_sandbox_operation as store_sandbox_operation,
)

logger = logging.getLogger("trainer.llm.harness")

# Modern 1M-context defaults: compact when contextTokens > window - reserve,
# scaling reserve and keep_recent thresholds proportionally with window size.
DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000
RESERVE_TOKENS = 16_384
KEEP_RECENT_TOKENS = 20_000
OVERFLOW_KEEP_RECENT_TOKENS = 8_000


@dataclass(frozen=True, slots=True)
class ProviderUsage:
    """§二十一: provider-reported token usage for a single LLM call.

    Prefers real reported usage over estimation. All fields optional —
    providers may report only input+output without reasoning/cache detail.
    """

    input_tokens: int | None = None
    output_tokens: int | None = None
    reasoning_tokens: int | None = None
    cache_read_tokens: int | None = None
    cache_write_tokens: int | None = None
    total_tokens: int | None = None
    input_cost: float | None = None
    output_cost: float | None = None
    total_cost: float | None = None

    @property
    def estimated_input_tokens(self) -> int | None:
        """Best input token count: prefer explicit, derive from total if needed."""
        if self.input_tokens is not None:
            return self.input_tokens
        if self.total_tokens is not None and self.output_tokens is not None:
            return self.total_tokens - self.output_tokens
        return None


def extract_provider_usage(response: object | None) -> ProviderUsage | None:
    """Read provider-reported usage from an OpenAI-compatible response body.

    Looks for ``response.usage`` (or a dict ``usage`` key) and reads the
    standard OpenAI token-count fields. Returns None if no usage data found.
    """
    if response is None:
        return None
    usage_obj = getattr(response, "usage", None)
    if usage_obj is None and isinstance(response, dict):
        usage_obj = response.get("usage") or response.get("usageMetadata")
    if usage_obj is None:
        return None

    def _float(key: str) -> float | None:
        raw = getattr(usage_obj, key, None)
        if raw is None and isinstance(usage_obj, dict):
            raw = usage_obj.get(key)
        if raw is None or isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
            return None
        try:
            value = float(raw)
            return value if value >= 0 else None
        except (TypeError, ValueError):
            return None

    def _int_from(container: object | None, key: str) -> int | None:
        if container is None:
            return None
        raw = getattr(container, key, None)
        if raw is None and isinstance(container, dict):
            raw = container.get(key)
        if raw is None or isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
            return None
        try:
            value = int(raw)
            return value if value >= 0 else None
        except (TypeError, ValueError):
            return None

    def _int(key: str) -> int | None:
        return _int_from(usage_obj, key)

    def _nested_int(containers: tuple[str, ...], keys: tuple[str, ...]) -> int | None:
        for container_name in containers:
            sub = getattr(usage_obj, container_name, None)
            if sub is None and isinstance(usage_obj, dict):
                sub = usage_obj.get(container_name)
            if sub is None:
                continue
            for key in keys:
                found = _int_from(sub, key)
                if found is not None:
                    return found
        return None

    def _first_not_none(*values: int | None) -> int | None:
        return next((v for v in values if v is not None), None)

    anthropic_cache_read = _int("cache_read_input_tokens")
    anthropic_cache_write = _int("cache_creation_input_tokens")
    cache_read_tokens = _first_not_none(
        anthropic_cache_read,
        _int("cache_read_tokens"),
        _int("cachedContentTokenCount"),
        _nested_int(("prompt_tokens_details", "input_tokens_details"), ("cached_tokens", "cache_read_tokens")),
    )
    cache_write_tokens = _first_not_none(
        anthropic_cache_write,
        _int("cache_write_tokens"),
        _nested_int(("prompt_tokens_details", "input_tokens_details"), ("cache_creation_tokens", "cache_write_tokens")),
    )
    reasoning_tokens = _first_not_none(
        _int("reasoning_tokens"),
        _int("thoughtsTokenCount"),
        _nested_int(("completion_tokens_details", "output_tokens_details"), ("reasoning_tokens",)),
    )

    prompt_tokens = _int("prompt_tokens")
    raw_input_tokens = _int("input_tokens")
    gemini_prompt_tokens = _int("promptTokenCount")
    if (
        prompt_tokens is None
        and gemini_prompt_tokens is None
        and raw_input_tokens is not None
        and (anthropic_cache_read is not None or anthropic_cache_write is not None)
    ):
        input_tokens: int | None = (
            raw_input_tokens + (anthropic_cache_read or 0) + (anthropic_cache_write or 0)
        )
    else:
        input_tokens = (
            prompt_tokens
            if prompt_tokens is not None
            else (raw_input_tokens if raw_input_tokens is not None else gemini_prompt_tokens)
        )

    output_tokens = (
        _int("completion_tokens")
        or _int("output_tokens")
        or _int("candidatesTokenCount")
    )
    total = _int("total_tokens") or _int("totalTokenCount")
    if total is None and input_tokens is not None and output_tokens is not None:
        total = input_tokens + output_tokens
    if input_tokens is None and output_tokens is None and total is None:
        return None
    return ProviderUsage(
        input_tokens=input_tokens,
        output_tokens=output_tokens,
        reasoning_tokens=reasoning_tokens,
        cache_read_tokens=cache_read_tokens,
        cache_write_tokens=cache_write_tokens,
        total_tokens=total,
        input_cost=_float("input_cost") or _float("prompt_cost"),
        output_cost=_float("output_cost") or _float("completion_cost"),
        total_cost=_float("total_cost"),
    )


def build_latest_token_usage(
    raw_usage: ProviderUsage | dict[str, Any] | None,
    *,
    model: str = "",
    updated_at: str | None = None,
) -> dict[str, Any] | None:
    """Normalize real 4-protocol ``ProviderUsage`` into the wire ``latest_token_usage`` shape."""
    if raw_usage is None:
        return None

    def _non_neg_int(val: Any) -> int | None:
        if isinstance(val, int) and not isinstance(val, bool) and val >= 0:
            return val
        return None

    def _first_non_neg_int(*values: Any) -> int:
        for val in values:
            parsed = _non_neg_int(val)
            if parsed is not None:
                return parsed
        return 0

    if isinstance(raw_usage, ProviderUsage):
        prompt_tokens = _first_non_neg_int(raw_usage.input_tokens)
        completion_tokens = _first_non_neg_int(raw_usage.output_tokens)
        cached_tokens = _first_non_neg_int(raw_usage.cache_read_tokens)
        raw_total = _non_neg_int(raw_usage.total_tokens)
        total_tokens = raw_total if raw_total is not None else (prompt_tokens + completion_tokens)
    elif isinstance(raw_usage, dict):
        prompt_tokens = _first_non_neg_int(
            raw_usage.get("prompt_tokens"),
            raw_usage.get("promptTokens"),
            raw_usage.get("input_tokens"),
        )
        completion_tokens = _first_non_neg_int(
            raw_usage.get("completion_tokens"),
            raw_usage.get("completionTokens"),
            raw_usage.get("output_tokens"),
        )
        cached_tokens = _first_non_neg_int(
            raw_usage.get("cached_tokens"),
            raw_usage.get("cachedTokens"),
            raw_usage.get("cache_read_tokens"),
        )
        raw_total = _non_neg_int(raw_usage.get("total_tokens"))
        if raw_total is None:
            raw_total = _non_neg_int(raw_usage.get("totalTokens"))
        total_tokens = raw_total if raw_total is not None else (prompt_tokens + completion_tokens)
    else:
        return None

    if prompt_tokens <= 0 and completion_tokens <= 0 and total_tokens <= 0:
        return None

    resolved_model = str(model or "").strip()
    if not resolved_model and isinstance(raw_usage, dict):
        resolved_model = str(raw_usage.get("model") or "").strip()
    resolved_updated = str(updated_at or "").strip()
    if not resolved_updated and isinstance(raw_usage, dict):
        resolved_updated = str(raw_usage.get("updated_at") or raw_usage.get("updatedAt") or "").strip()
    if not resolved_updated:
        resolved_updated = datetime.now(UTC).isoformat()

    return {
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "cached_tokens": cached_tokens,
        "total_tokens": total_tokens,
        "model": resolved_model,
        "updated_at": resolved_updated,
    }
COMPACTION_TOOL_SERIALIZE_CHARS = 2_000
COMPACTION_CARRIED_CONTEXT_CHARS = 6_000
COMPACTION_SUMMARY_PREAMBLE = (
    "Earlier turns were compacted to free the context window. "
    "Use this summary as prior context; do not ask the learner to repeat it."
)
COMPACTION_RESEARCH_SOURCE_LIMIT = 48
COMPACTION_RESEARCH_ASSESSMENT_LIMIT = 8
COMPACTION_RECORD_LIMIT = 12

# Character caps aligned with Pi toolOutputLimits (bash 30k / read 100k / default 30k).
TOOL_OUTPUT_LIMITS: dict[str, int] = {
    "project_read": 100_000,
    "project_verify": 30_000,
    "library_read": 100_000,
    "library_write": 20_000,
    "library_organize": 20_000,
    "library_exec": 30_000,
    "web_fetch": 30_000,
    "learning_inspect": 24_000,
    "learning_action": 24_000,
    "record_learning_note": 16_000,
    "remember_personal_memory": 16_000,
    "manage_learning_task": 16_000,
    "read_sandbox_file": 100_000,
    "read_workspace_file": 100_000,
    "inspect_current_file": 50_000,
    "search_resources": 30_000,
    "list_sandbox": 30_000,
    "list_workspace_files": 30_000,
    "web_search": 24_000,
    "search_academic_papers": 28_000,
    "fetch_web_page": 30_000,
    "run_diagnostics": 30_000,
    "recall_memory": 20_000,
    "inspect_plan": 20_000,
    "verify_practice_current_file": 20_000,
    "write_sandbox_file": 12_000,
    "index_sandbox_file": 12_000,
    "organize_resources": 20_000,
    "list_library_folders": 20_000,
    "curate_library_resources": 20_000,
    "list_skills": 16_000,
    "invoke_skill": 24_000,
    "generate_image": 8_000,
    "import_resource_url": 16_000,
    "save_formal_plan": 16_000,
    "inspect_learning_truth": 24_000,
    "save_lecture_note": 8_000,
    "coach_finalize": 8_000,
}
DEFAULT_TOOL_OUTPUT_LIMIT = 30_000
RECENT_TOOL_KEEP = 3
MAX_KEPT_TOOL_RESULT_CHARS = 2_400
PRUNED_TOOL_RESULT_MARK = "…[earlier tool result pruned]"

READ_ONLY_TOOL_NAMES: frozenset[str] = frozenset(
    {
        "project_read",
        "library_read",
        "learning_inspect",
        "search_resources",
        "list_sandbox",
        "read_sandbox_file",
        "list_workspace_files",
        "read_workspace_file",
        "web_search",
        "search_academic_papers",
        "fetch_web_page",
        "list_library_folders",
        "list_skills",
        "invoke_skill",
        "inspect_current_file",
        "inspect_plan",
        "inspect_learning_truth",
        "recall_memory",
        "run_diagnostics",
    }
)

_PROMPT_TOO_LONG_MARKERS = (
    "contextlength",
    "context_length",
    "maximumcontext",
    "promptistoolong",
    "prompt too long",
    "too many tokens",
    "token limit",
    "context window",
    "context_window",
    "please reduce the length",
    "exceeds max_tokens",
    "max_tokens limit",
    "maxcontext",
)
_TRUNCATED_STOP_MARKERS = frozenset(
    {
        "length",
        "max_tokens",
        "maxtokens",
        "truncated",
        "token_limit",
        "max_output_tokens",
        "max_completion_tokens",
        "incomplete",
    }
)


@dataclass
class CompactionRecord:
    """One in-loop compaction, analogous to Pi's CompactionEntry."""

    summary: str
    first_kept_index: int
    tokens_before: int
    tokens_after: int
    reason: str


def estimate_tokens(messages: list[dict[str, Any]] | None) -> int:
    """Cheap request-size estimate delegating to the canonical platform estimator."""
    return estimate_messages_tokens(messages)


_UI_ONLY_TOOL_RESULT_KEYS: frozenset[str] = frozenset(
    {
        "_llm_content",
        "_llm_images",
        "undo_operations",
        "idempotent_key",
        "audit_recorded",
        "sessions_refreshed",
        "proposal_restored",
        "cancel_failed_already_committed",
        "checkpoint_id",
        "before_state_ref",
        "after_state_ref",
    }
)


def tool_output_limit(name: str | None) -> int:
    key = str(name or "").strip()
    return int(TOOL_OUTPUT_LIMITS.get(key, DEFAULT_TOOL_OUTPUT_LIMIT))


def truncate_tool_payload(content_text: str, *, limit: int) -> str:
    """Head+tail truncation so trailing tracebacks and exit summaries survive."""
    text = str(content_text or "")
    if len(text) <= limit:
        return text
    capped = max(0, int(limit))
    if capped < 400:
        return text[:capped] + "\n…[truncated]"
    marker = "\n…[truncated]…\n"
    budget = max(0, capped - len(marker))
    head_len = (budget * 65) // 100
    tail_len = max(0, budget - head_len)
    return text[:head_len] + marker + (text[-tail_len:] if tail_len else "")


def _compact_tool_dict_for_llm(name: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Strip UI-only plumbing and echoed write bodies before serializing for LLM tool history."""
    action = str(payload.get("action") or "").strip().lower()
    is_write_echo = name in {"write_sandbox_file", "save_lecture_note"} or (
        name == "library_write" and action in {"write", "save_lecture_note"}
    )
    cleaned: dict[str, Any] = {}
    for key, value in payload.items():
        if key in _UI_ONLY_TOOL_RESULT_KEYS or value is None:
            continue
        if key == "library" and "auto_indexed" in payload and isinstance(value, dict):
            continue
        if is_write_echo and key in {"content", "markdown_content"} and isinstance(value, str):
            cleaned[f"{key}_chars"] = len(value)
            continue
        cleaned[key] = value
    return cleaned


def format_tool_result_for_llm(name: str, result: Any) -> str:
    """Pi-style LLM channel formatter: concise high-signal text/JSON without UI bloat."""
    limit = tool_output_limit(name)
    if isinstance(result, str):
        return truncate_tool_payload(result, limit=limit)
    if isinstance(result, dict):
        explicit_llm = result.get("_llm_content")
        if isinstance(explicit_llm, str) and explicit_llm.strip():
            return truncate_tool_payload(explicit_llm.strip(), limit=limit)
        compact_dict = _compact_tool_dict_for_llm(name, result)
        try:
            serialized = json.dumps(
                compact_dict, ensure_ascii=False, separators=(",", ":"), default=str
            )
        except (TypeError, ValueError):
            serialized = str(compact_dict)
        return truncate_tool_payload(serialized, limit=limit)
    try:
        serialized = json.dumps(result, ensure_ascii=False, separators=(",", ":"), default=str)
    except (TypeError, ValueError):
        serialized = str(result)
    return truncate_tool_payload(serialized, limit=limit)


def split_tool_result_channels(name: str, raw_result: Any) -> tuple[str, Any]:
    """Split a raw tool result into (llm_content, ui_details) per Pi's AgentTool contract."""
    llm_content = format_tool_result_for_llm(name, raw_result)
    if isinstance(raw_result, dict) and ("_llm_content" in raw_result or "_llm_images" in raw_result):
        ui_details = {k: v for k, v in raw_result.items() if k not in {"_llm_content", "_llm_images"}}
        return llm_content, ui_details
    return llm_content, raw_result


def message_role(message: dict[str, Any] | None) -> str:
    if not isinstance(message, dict):
        return ""
    return str(message.get("role") or "").strip().lower()


def is_truncated_stop(stop_reason: object | None) -> bool:
    if not isinstance(stop_reason, str):
        return False
    normalized = re.sub(r"[^a-z0-9]", "", stop_reason.lower())
    if not normalized:
        return False
    if normalized in {re.sub(r"[^a-z0-9]", "", item) for item in _TRUNCATED_STOP_MARKERS}:
        return True
    return "maxtoken" in normalized or "tokenlimit" in normalized or normalized == "length"


def is_prompt_too_long_error(exc: BaseException | None) -> bool:
    if exc is None:
        return False
    name = exc.__class__.__name__.lower()
    if "contextbudget" in name:
        return True
    blob = re.sub(r"[^a-z0-9]", "", f"{name} {exc}".lower())
    return any(re.sub(r"[^a-z0-9]", "", marker) in blob for marker in _PROMPT_TOO_LONG_MARKERS)


def truncated_tool_failure(name: str) -> dict[str, Any]:
    tool_name = str(name or "tool").strip() or "tool"
    return {
        "ok": False,
        "error": "truncated_tool_call",
        "detail": (
            f'Tool call "{tool_name}" was not executed: the response hit the output '
            "token limit, so its arguments may be truncated. Re-issue the tool call "
            "with complete arguments."
        ),
    }


def _call_action(call: dict[str, Any]) -> str:
    from .tool_handlers.argument_parsing import coerce_tool_arguments_dict

    parsed = coerce_tool_arguments_dict(call.get("arguments"))
    return str(parsed.get("action") or "").strip().lower()


def _is_read_only_tool_call(call: dict[str, Any]) -> bool:
    name = str(call.get("name") or "").strip()
    if not name:
        return False
    if name in READ_ONLY_TOOL_NAMES:
        return True
    action = _call_action(call)
    if name == "web_fetch":
        return action in {"", "search", "fetch", "papers"}
    if name == "learning_action":
        return action == "invoke_skill"
    return False


def tools_are_read_only(tool_calls: list[dict[str, Any]]) -> bool:
    if not tool_calls:
        return False
    return all(_is_read_only_tool_call(call) for call in tool_calls)


def resolved_context_window(extra: dict[str, Any] | None) -> int:
    raw = extra.get("context_window_tokens") if isinstance(extra, dict) else None
    try:
        value = int(raw) if raw is not None else DEFAULT_CONTEXT_WINDOW_TOKENS
    except (TypeError, ValueError):
        value = DEFAULT_CONTEXT_WINDOW_TOKENS
    return max(2_048, value)


def resolved_reserve_tokens(extra: dict[str, Any] | None) -> int:
    raw = extra.get("reserve_tokens") if isinstance(extra, dict) else None
    if raw is not None:
        try:
            return max(512, int(raw))
        except (TypeError, ValueError):
            pass
    window = resolved_context_window(extra)
    if window <= 131_072:
        return max(512, RESERVE_TOKENS)
    return max(512, min(128_000, max(RESERVE_TOKENS, window // 10)))


def should_compact(
    messages: list[dict[str, Any]],
    *,
    extra: dict[str, Any] | None = None,
    keep_recent_tokens: int = KEEP_RECENT_TOKENS,
    last_provider_input_tokens: int | None = None,
) -> bool:
    """§二十一: prefer provider-reported input tokens when available.

    ``last_provider_input_tokens`` comes from the most recent LLM response's
    real usage report. It reflects the actual token count including
    reasoning/cache tokens that chars/4 estimation systematically misses.
    Falls back to estimate_tokens when no provider usage is available.
    """
    window = resolved_context_window(extra)
    reserve = resolved_reserve_tokens(extra)
    if last_provider_input_tokens is not None and last_provider_input_tokens > 0:
        tokens = last_provider_input_tokens
    else:
        tokens = estimate_tokens(messages)
    threshold = max(keep_recent_tokens, window - reserve)
    return tokens > threshold


def _leading_system_prefix_length(messages: list[dict[str, Any]]) -> int:
    """Count immutable leading system/developer messages, excluding prior compaction summaries."""
    leading = 0
    while (
        leading < len(messages)
        and message_role(messages[leading]) in {"system", "developer"}
        and messages[leading].get("name") != "compaction"
    ):
        leading += 1
    return leading


def find_cut_point(
    messages: list[dict[str, Any]],
    *,
    keep_recent_tokens: int = KEEP_RECENT_TOKENS,
) -> int:
    """First index to keep. Never a tool message (Pi: do not cut at tool results)."""

    if not messages:
        return 0
    leading = _leading_system_prefix_length(messages)
    accumulated = 0
    raw_cut: int | None = None
    for index in range(len(messages) - 1, leading - 1, -1):
        tokens = estimate_tokens([messages[index]])
        if accumulated + tokens > keep_recent_tokens and message_role(messages[index]) != "tool":
            raw_cut = index
            break
        accumulated += tokens
    if raw_cut is None:
        return leading

    # Prefer a user boundary strictly after leading so multi-turn conversations
    # stay aligned on natural user turns without collapsing single-turn tool loops.
    user_cut = raw_cut
    while user_cut > leading and message_role(messages[user_cut]) != "user":
        user_cut -= 1
    if user_cut > leading and message_role(messages[user_cut]) == "user":
        return user_cut

    # Single-turn tool loop (no later user message): cut at raw_cut (a non-tool
    # assistant boundary) so earlier tool exchanges are compacted cleanly.
    if raw_cut > leading and message_role(messages[raw_cut]) != "tool":
        return raw_cut

    fallback = leading + 1
    while fallback < len(messages) and message_role(messages[fallback]) == "tool":
        fallback += 1
    return fallback if fallback < len(messages) else leading


def _serialize_span(messages: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for message in messages:
        role = message_role(message)
        content = str(message.get("content") or "").strip()
        if role == "user":
            lines.append(f"[User]: {truncate_tool_payload(content, limit=1200)}")
            continue
        if role == "assistant":
            if content:
                lines.append(f"[Assistant]: {truncate_tool_payload(content, limit=1200)}")
            tool_calls = message.get("tool_calls") or []
            if isinstance(tool_calls, list) and tool_calls:
                rendered: list[str] = []
                for call in tool_calls:
                    if not isinstance(call, dict):
                        continue
                    raw_function = call.get("function")
                    function: dict[str, object] = (
                        raw_function if isinstance(raw_function, dict) else {}
                    )
                    name = str(call.get("name") or function.get("name") or "").strip()
                    arguments = call.get("arguments")
                    if arguments is None:
                        arguments = function.get("arguments")
                    if not isinstance(arguments, str):
                        try:
                            arguments = json.dumps(arguments, ensure_ascii=False, default=str)
                        except (TypeError, ValueError):
                            arguments = str(arguments or "")
                    rendered.append(f"{name}({str(arguments)[:240]})")
                if rendered:
                    lines.append("[Assistant tool calls]: " + "; ".join(rendered))
            continue
        if role == "tool":
            name = str(message.get("name") or "tool").strip()
            snippet = content[:COMPACTION_TOOL_SERIALIZE_CHARS]
            if len(content) > COMPACTION_TOOL_SERIALIZE_CHARS:
                snippet += "\n…[truncated]"
            lines.append(f"[Tool result {name}]: {snippet}")
    return "\n".join(lines)


def _research_evidence_ledger(extra: dict[str, Any]) -> list[str]:
    """Render the durable research state, not repeated raw page bodies.

    Tool results are deliberately pruned well before a very large context window is full.
    This ledger is the loss-resistant checkpoint that lets the model continue deciding
    whether evidence is sufficient after a full history compaction.
    """

    state_raw = extra.get("_learning_material_research_state")
    if not isinstance(state_raw, dict):
        return []
    state = state_raw
    required_facets = [
        " ".join(str(item or "").split())
        for item in state.get("required_facets", [])
        if str(item or "").strip()
    ][:8]
    covered_facets = [
        " ".join(str(item or "").split())
        for item in state.get("covered_facets", [])
        if str(item or "").strip()
    ][:8]
    covered_keys = {item.casefold() for item in covered_facets}
    missing_facets = [item for item in required_facets if item.casefold() not in covered_keys]
    sources = [
        item for item in state.get("sources", []) if isinstance(item, dict)
    ][:COMPACTION_RESEARCH_SOURCE_LIMIT]
    assessments = [
        item for item in state.get("assessment", []) if isinstance(item, dict)
    ][:COMPACTION_RESEARCH_ASSESSMENT_LIMIT]
    evidence_standard_raw = state.get("evidence_standard")
    evidence_standard = (
        evidence_standard_raw if isinstance(evidence_standard_raw, dict) else {}
    )

    lines = ["## Research Evidence Ledger"]
    lines.append(f"- Status: {str(state.get('status') or 'in_progress').strip()}")
    lines.append(f"- Search rounds completed: {int(state.get('search_count') or 0)}")
    if required_facets:
        lines.append("- Required facets: " + "; ".join(required_facets))
    if covered_facets:
        lines.append("- Covered facets: " + "; ".join(covered_facets))
    if missing_facets:
        lines.append("- Open evidence gaps: " + "; ".join(missing_facets))
    if evidence_standard:
        lines.extend(["", "### Adaptive Evidence Standard"])
        lines.append(
            "- Risk / claims: "
            + str(evidence_standard.get("risk_level") or "unknown")
            + " / "
            + ", ".join(
                str(item) for item in evidence_standard.get("claim_types", []) if str(item)
            )
        )
        lines.append(
            "- Source threshold: "
            + str(evidence_standard.get("minimum_independent_sources") or "unknown")
            + "; authoritative required="
            + str(evidence_standard.get("requires_authoritative_source")).lower()
            + "; freshness="
            + str(evidence_standard.get("freshness_requirement") or "unknown")
        )
        scope = " ".join(str(evidence_standard.get("applicability_scope") or "").split())
        stopping_rule = " ".join(str(evidence_standard.get("stopping_rule") or "").split())
        if scope:
            lines.append(f"- Applicability: {scope[:360]}")
        if stopping_rule:
            lines.append(f"- Stop rule: {stopping_rule[:360]}")
        for check in evidence_standard.get("quality_checks", []):
            if not isinstance(check, dict):
                continue
            dimension = str(check.get("dimension") or "quality").strip()
            status = str(check.get("status") or "unknown").strip()
            rationale = " ".join(str(check.get("rationale") or "").split())[:300]
            lines.append(f"- Quality {dimension}: {status} | {rationale}")
        uncertainties = [
            " ".join(str(item or "").split())
            for item in evidence_standard.get("unresolved_uncertainties", [])
            if str(item or "").strip()
        ]
        if uncertainties:
            lines.append("- Unresolved uncertainties: " + "; ".join(uncertainties[:8]))
    if sources:
        lines.extend(["", "### Verified Source Catalog"])
        for source in sources:
            source_id = str(source.get("id") or source.get("url") or "source").strip()
            title = " ".join(str(source.get("title") or "Untitled source").split())[:180]
            url = str(source.get("url") or "").strip()
            fetched_at = str(source.get("fetched_at") or "").strip()
            suffix = f" (fetched {fetched_at})" if fetched_at else ""
            lines.append(f"- [{source_id}] {title} — {url}{suffix}")
    if assessments:
        lines.extend(["", "### Model Evidence Judgments"])
        for assessment in assessments:
            facet = " ".join(str(assessment.get("facet") or "facet").split())[:120]
            status = str(assessment.get("status") or "unknown").strip()
            source_ids = [
                str(item).strip()
                for item in assessment.get("source_ids", [])
                if str(item).strip()
            ][:8]
            rationale = " ".join(str(assessment.get("rationale") or "").split())[:320]
            line = f"- {facet}: {status}"
            if source_ids:
                line += " | sources=" + ", ".join(source_ids)
            if rationale:
                line += f" | rationale={rationale}"
            lines.append(line)
            quotes = [
                item
                for item in assessment.get("evidence_quotes", [])
                if isinstance(item, dict)
            ][:4]
            for quote_item in quotes:
                quote_source = str(quote_item.get("source_id") or "").strip()
                quote = " ".join(str(quote_item.get("quote") or "").split())[:280]
                if quote:
                    lines.append(f'  - exact evidence [{quote_source}]: "{quote}"')
    return lines


_TOOL_FAILURE_STATUSES = frozenset({"failed", "error", "skipped", "interrupted", "cancelled", "timeout"})
_DIAGNOSTIC_ERROR_LINE_RE = re.compile(
    r"(?:AssertionError|TypeError|ValueError|KeyError|AttributeError|IndexError|SyntaxError|NameError|RuntimeError|ZeroDivisionError|ImportError)\s*:[^\n]{1,160}"
)


def _classify_compacted_tool_message(content: str) -> tuple[bool, str, list[str]]:
    """Return ``(succeeded, failure_reason, diagnostic_cues)`` for one compacted tool message."""
    diagnostics: list[str] = []
    parsed: Any = None
    stripped = content.strip()
    if stripped.startswith("{") or stripped.startswith("["):
        try:
            parsed = json.loads(stripped)
        except ValueError:
            parsed = None

    if isinstance(parsed, dict):
        raw_diags = parsed.get("diagnostics")
        if isinstance(raw_diags, list):
            for entry in raw_diags[:4]:
                text = " ".join(str(entry).split()).strip()[:160]
                if text:
                    diagnostics.append(text)
        status = str(parsed.get("status") or "").strip().lower()
        is_skipped = parsed.get("skipped") is True or status in {"skipped", "interrupted", "cancelled"}
        is_failed = (
            parsed.get("ok") is False
            or bool(parsed.get("error"))
            or status in _TOOL_FAILURE_STATUSES
        )
        if is_skipped or is_failed:
            reason = str(
                parsed.get("detail")
                or parsed.get("error")
                or parsed.get("reason")
                or parsed.get("summary")
                or ("skipped (steering/interrupted)" if is_skipped else "failed")
            )
            compact_reason = " ".join(reason.split()).strip()[:120] or ("skipped" if is_skipped else "failed")
            return False, compact_reason, diagnostics
        return True, "", diagnostics

    lowered = stripped.lower()
    for match in _DIAGNOSTIC_ERROR_LINE_RE.findall(content):
        cleaned = " ".join(match.split()).strip()[:160]
        if cleaned and cleaned not in diagnostics:
            diagnostics.append(cleaned)
    if (
        '"ok": false' in lowered
        or '"ok":false' in lowered
        or '"skipped": true' in lowered
        or '"skipped":true' in lowered
        or '"cancelled": true' in lowered
        or '"cancelled":true' in lowered
        or '"status": "interrupted"' in lowered
        or '"status":"interrupted"' in lowered
        or '"status": "cancelled"' in lowered
        or '"status":"cancelled"' in lowered
        or "skipped because" in lowered
        or "steering message" in lowered
        or '"error":' in lowered
    ):
        reason_match = re.search(
            r'"(?:detail|error|reason)"\s*:\s*"([^"]+)"',
            content,
            re.IGNORECASE,
        )
        compact_reason = (
            " ".join(reason_match.group(1).split()).strip()[:120]
            if reason_match
            else ("skipped (steering/interrupted)" if ("skipped" in lowered or "steering" in lowered) else "failed")
        )
        return False, compact_reason, diagnostics
    return True, "", diagnostics


def _collect_cognitive_state_notes(
    extra: dict[str, Any],
    diagnostic_cues: list[str],
    messages: list[dict[str, Any]],
) -> list[str]:
    notes: list[str] = []

    def _add_note(raw: Any) -> None:
        if isinstance(raw, str):
            text = " ".join(raw.split()).strip()[:200]
            if text and text not in notes:
                notes.append(text)
        elif isinstance(raw, dict):
            parts = [
                str(raw.get(k) or "").strip()
                for k in ("concept", "topic", "title", "summary", "misconception", "gap", "description", "reason", "text")
                if str(raw.get(k) or "").strip()
            ]
            if parts:
                joined = " — ".join(dict.fromkeys(parts))[:200]
                if joined and joined not in notes:
                    notes.append(joined)
        elif isinstance(raw, (list, tuple)):
            for item in raw:
                _add_note(item)

    for key in (
        "misconceptions",
        "cognitive_gaps",
        "open_gaps",
        "misconception",
        "weak_concepts",
        "weaknesses",
    ):
        if key in extra:
            _add_note(extra.get(key))

    for cue in diagnostic_cues:
        _add_note(cue)

    for message in messages[-8:]:
        if message_role(message) not in {"user", "tool"}:
            continue
        text = str(message.get("content") or "")
        for match in _DIAGNOSTIC_ERROR_LINE_RE.findall(text):
            _add_note(match)

    return notes[:8]


def _carried_compaction_context(messages: list[dict[str, Any]]) -> str:
    """Carry the previous compaction summary forward instead of erasing it.

    A chained compaction summarizes ``history[leading:cut]``, which still holds
    the previous ``name="compaction"`` message, but no extractor reads a system
    message: ``_serialize_span`` has no system branch, the tool scan skips
    everything but ``role == "tool"``, and only the last six messages are
    serialized. The earlier summary was therefore dropped and the new one
    degraded to an empty shell by the third compaction.

    Blocks are joined newest-first and the tail is cut, so the oldest generation
    is what falls off the bounded block.
    """

    blocks: list[str] = []
    for message in messages:
        if message_role(message) != "system" or str(message.get("name") or "") != "compaction":
            continue
        content = str(message.get("content") or "").strip()
        if content.startswith(COMPACTION_SUMMARY_PREAMBLE):
            content = content[len(COMPACTION_SUMMARY_PREAMBLE) :].strip()
        if content:
            blocks.append(content)
    if not blocks:
        return ""
    carried = "\n\n".join(reversed(blocks))
    if len(carried) > COMPACTION_CARRIED_CONTEXT_CHARS:
        carried = (
            carried[:COMPACTION_CARRIED_CONTEXT_CHARS].rstrip()
            + "\n…[older compacted context dropped]"
        )
    return carried


def structured_compaction_summary(
    messages: list[dict[str, Any]],
    *,
    extra: dict[str, Any] | None = None,
) -> str:
    """Extractive Goal/Progress/Next summary. No extra LLM call."""

    extra = extra if isinstance(extra, dict) else {}
    goal = str(
        extra.get("thread_summary")
        or extra.get("current_focus")
        or extra.get("summary")
        or extra.get("learner_message")
        or ""
    ).strip()
    next_step = str(
        extra.get("thread_next_step") or extra.get("next_step_hint") or extra.get("resume_hint") or ""
    ).strip()
    blocker = str(extra.get("blocker") or "").strip()

    done: list[str] = []
    failed_or_skipped: list[tuple[str, str]] = []
    diagnostic_cues: list[str] = []
    sandbox_paths: list[str] = []
    seen_tool_messages = 0
    for message in messages:
        if message_role(message) != "tool":
            continue
        seen_tool_messages += 1
        name = str(message.get("name") or "tool").strip()
        content = str(message.get("content") or "")
        succeeded, failure_reason, cues = _classify_compacted_tool_message(content)
        for cue in cues:
            if cue not in diagnostic_cues:
                diagnostic_cues.append(cue)
        if succeeded:
            done.append(name)
            for match in re.findall(r'(?:path|sandbox_path)"?\s*:\s*"([^"]+)"', content):
                if match and match not in sandbox_paths:
                    sandbox_paths.append(match)
        else:
            entry = (name, failure_reason)
            if entry not in failed_or_skipped:
                failed_or_skipped.append(entry)

    unique_done = list(dict.fromkeys(done))
    last_user = ""
    for message in reversed(messages):
        if message_role(message) == "user":
            last_user = truncate_tool_payload(str(message.get("content") or "").strip(), limit=400)
            break

    cognitive_notes = _collect_cognitive_state_notes(extra, diagnostic_cues, messages)

    lines = ["## Goal", goal or last_user or "Continue the live coaching thread.", ""]
    lines.extend(["## Progress", "### Done"])
    if unique_done:
        for name in unique_done[:8]:
            lines.append(f"- [x] {name}")
        if len(unique_done) > 8:
            lines.append(f"- ... (+{len(unique_done) - 8} more completed tool types)")
    elif seen_tool_messages == 0:
        lines.append("- [x] Earlier turns compacted")
    else:
        lines.append("- None yet")
    if failed_or_skipped:
        lines.extend(["", "### Failed / Skipped"])
        for name, reason in failed_or_skipped[-8:]:
            lines.append(f"- [!] {name}: {reason}")
    lines.append("")
    lines.append("### In Progress")
    lines.append(f"- [ ] {last_user or 'Current learner request'}")
    if blocker:
        lines.extend(["", "### Blocked", f"- {blocker}"])
    if cognitive_notes:
        lines.extend(["", "### Cognitive State / Misconceptions"])
        for note in cognitive_notes:
            lines.append(f"- {note}")
    lines.extend(["", "## Next Steps"])
    lines.append(f"1. {next_step or 'Continue from the latest tool evidence.'}")
    research_ledger = _research_evidence_ledger(extra)
    if research_ledger:
        lines.extend(["", *research_ledger])
    lines.extend(["", "## Critical Context"])
    if sandbox_paths:
        for path in sandbox_paths[:8]:
            lines.append(f"- sandbox: {path}")
    serialized = _serialize_span(messages[-6:])
    if serialized:
        lines.append(serialized[:1800])
    carried = _carried_compaction_context(messages)
    if carried:
        lines.extend(["", "## Earlier Compacted Context", carried])
    return "\n".join(lines).strip()


def prune_older_tool_results(
    history: list[dict[str, Any]],
    *,
    recent_keep: int = RECENT_TOOL_KEEP,
    kept_chars: int = MAX_KEPT_TOOL_RESULT_CHARS,
    history_char_budget: int | None = None,
) -> None:
    """OpenCode/Pi within-turn prune: preserve KV prefix until over budget, then shrink/stub."""

    tool_indexes = [
        index for index, message in enumerate(history) if message_role(message) == "tool"
    ]
    if not tool_indexes:
        return

    def _chars() -> int:
        return sum(len(str(item.get("content") or "")) for item in history)

    if history_char_budget is not None and _chars() <= history_char_budget:
        return

    keep_count = max(1, int(recent_keep))
    keep = set(tool_indexes[-keep_count:])
    for index in tool_indexes:
        if index in keep:
            continue
        if history_char_budget is not None and _chars() <= history_char_budget:
            return
        message = history[index]
        content = str(message.get("content") or "")
        if len(content) > kept_chars:
            message["content"] = truncate_tool_payload(content, limit=kept_chars)

    if history_char_budget is None or _chars() <= history_char_budget:
        return
    for index in tool_indexes:
        if index in keep:
            continue
        if _chars() <= history_char_budget:
            return
        message = history[index]
        stub = f"{str(message.get('name') or 'tool')}: {PRUNED_TOOL_RESULT_MARK}"
        if len(str(message.get("content") or "")) > len(stub):
            message["content"] = stub


def compact_history(
    history: list[dict[str, Any]],
    *,
    extra: dict[str, Any] | None = None,
    keep_recent_tokens: int = KEEP_RECENT_TOKENS,
    reason: str = "threshold",
    force: bool = False,
    last_provider_input_tokens: int | None = None,
) -> CompactionRecord | None:
    """Replace older turns with a structured summary. Mutates ``history`` in place."""

    if len(history) < 6 and not force:
        return None
    tokens_before = (
        last_provider_input_tokens
        if last_provider_input_tokens is not None and last_provider_input_tokens > 0
        else estimate_tokens(history)
    )
    if not force and not should_compact(
        history,
        extra=extra,
        keep_recent_tokens=keep_recent_tokens,
        last_provider_input_tokens=last_provider_input_tokens,
    ):
        return None
    cut = find_cut_point(history, keep_recent_tokens=keep_recent_tokens)
    leading = _leading_system_prefix_length(history)
    if cut <= leading + 1:
        if force and len(history) > leading + 1:
            if len(history) > leading + 3:
                cut = max(leading + 1, len(history) - 2)
                user_cut = cut
                while user_cut > leading and message_role(history[user_cut]) != "user":
                    user_cut -= 1
                if user_cut > leading and message_role(history[user_cut]) == "user":
                    cut = user_cut
                else:
                    while cut > leading and message_role(history[cut]) == "tool":
                        cut -= 1
                    if cut <= leading:
                        cut = len(history)
            else:
                cut = len(history)
        else:
            prune_older_tool_results(history, history_char_budget=80_000)
            return None
    to_summarize = [dict(item) for item in history[leading:cut] if isinstance(item, dict)]
    if not to_summarize:
        return None
    summary = structured_compaction_summary(to_summarize, extra=extra)
    prefix = [dict(item) for item in history[:leading] if isinstance(item, dict)]
    kept = [dict(item) for item in history[cut:] if isinstance(item, dict)]
    # Anthropic Messages and Gemini GenerateContent reject conversations whose
    # first non-system message is an assistant/model turn (or empty). When
    # compaction cuts inside a single-turn tool loop, prepend a concise user
    # anchor carrying the original request before the kept assistant/tool tail.
    if not kept or message_role(kept[0]) != "user":
        anchor_user_text = ""
        for item in reversed(to_summarize):
            if message_role(item) == "user":
                anchor_user_text = str(item.get("content") or "").strip()
                if anchor_user_text:
                    break
        if not anchor_user_text and isinstance(extra, dict):
            anchor_user_text = str(extra.get("learner_message") or "").strip()
        if len(anchor_user_text) > 600:
            anchor_user_text = anchor_user_text[:600].rstrip() + "…"
        bridge_content = (
            f"[Continuing learner request after context compaction]\n{anchor_user_text}"
            if anchor_user_text
            else "Continue working on the learner's request using the compacted context above."
        )
        kept = [{"role": "user", "content": bridge_content}, *kept]
    compaction_message = {
        "role": "system",
        "name": "compaction",
        "content": f"{COMPACTION_SUMMARY_PREAMBLE}\n\n{summary}",
    }
    history[:] = prefix + [compaction_message] + kept
    record = CompactionRecord(
        summary=summary,
        first_kept_index=len(prefix) + 1,
        tokens_before=tokens_before,
        tokens_after=estimate_tokens(history),
        reason=reason,
    )
    logger.info(
        "agent_history_compacted",
        extra={
            "reason": reason,
            "tokens_before": record.tokens_before,
            "tokens_after": record.tokens_after,
        },
    )
    if isinstance(extra, dict):
        metrics_raw = extra.get("_context_compaction_records")
        metrics = list(metrics_raw) if isinstance(metrics_raw, list) else []
        metric = {
            "reason": record.reason,
            "tokens_before": record.tokens_before,
            "tokens_after": record.tokens_after,
            "research_state_preserved": isinstance(
                extra.get("_learning_material_research_state"), dict
            ),
        }
        metrics.append(metric)
        extra["_context_compaction_records"] = metrics[-COMPACTION_RECORD_LIMIT:]
        extra["_last_context_compaction"] = metric
    if isinstance(extra, dict):
        rt = extra.get("_runtime")
        append_c = getattr(getattr(rt, "repository", None), "append_compaction_entry", None)
        sid, ws = str(extra.get("session_id") or "").strip(), str(extra.get("workspace_id") or "").strip()
        if callable(append_c) and sid and ws:
            try:
                append_c(session_id=sid, workspace_id=ws, summary_text=record.summary, covered_count=len(to_summarize))
            except Exception as exc:  # noqa: BLE001
                logger.debug("compaction_node_persist_skipped: %s", exc)
    schedule_memory_extraction_hook(
        messages=to_summarize,
        extra=extra,
        runtime=extra.get("_runtime") if isinstance(extra, dict) else None,
        workspace_id=str(extra.get("workspace_id") or "") if isinstance(extra, dict) else "",
        session_id=str(extra.get("session_id") or "") if isinstance(extra, dict) else "",
        reason=f"compaction:{reason}",
    )
    return record


def prepare_next_turn(
    history: list[dict[str, Any]],
    *,
    extra: dict[str, Any] | None = None,
    keep_recent_tokens: int = KEEP_RECENT_TOKENS,
    history_char_budget: int | None = None,
    last_provider_input_tokens: int | None = None,
) -> CompactionRecord | None:
    """Pi prepareNextTurn: keep prefix append-only unless budgeted, then compact on threshold."""

    if history_char_budget is not None:
        prune_older_tool_results(history, history_char_budget=history_char_budget)
    return compact_history(
        history,
        extra=extra,
        keep_recent_tokens=keep_recent_tokens,
        reason="threshold",
        last_provider_input_tokens=last_provider_input_tokens,
    )


def drain_steering_messages(context: Any) -> list[str]:
    """Pull queued human follow-ups for this session (Pi getSteeringMessages)."""

    texts: list[str] = []
    extra = getattr(context, "extra", None)
    if isinstance(extra, dict):
        raw = extra.get("steering_messages")
        if isinstance(raw, list):
            texts.extend(str(item).strip() for item in raw if str(item).strip())
            extra["steering_messages"] = []
    runtime = getattr(context, "runtime", None)
    session_id = str(getattr(context, "session_id", "") or "").strip()
    drain = getattr(runtime, "drain_steer_messages", None) if runtime is not None else None
    if callable(drain) and session_id:
        try:
            queued = drain(session_id)
        except Exception:
            logger.exception("steer_drain_failed")
            queued = []
        if isinstance(queued, list):
            read = [str(item).strip() for item in queued if str(item).strip()]
            texts.extend(read)
            # Read here, so the transcript gets it here: by the turn that
            # actually uses it, from its own thread, never from the request.
            record = getattr(runtime, "record_steered_messages", None)
            if read and callable(record):
                try:
                    record(session_id, read, consumed=True)
                except Exception:
                    logger.exception("steer_record_failed")
    return [item for item in texts if item]


def mark_steerable(context: Any, steerable: bool) -> None:
    """Open or close the window in which this turn reads queued interjections."""

    runtime = getattr(context, "runtime", None)
    session_id = str(getattr(context, "session_id", "") or "").strip()
    setter = getattr(runtime, "set_steerable", None) if runtime is not None else None
    if callable(setter) and session_id:
        setter(session_id, steerable)


def mark_steering_unread(context: Any, texts: list[str]) -> None:
    """Say that interjections this turn read were left without a reply."""

    runtime = getattr(context, "runtime", None)
    session_id = str(getattr(context, "session_id", "") or "").strip()
    marker = getattr(runtime, "mark_steered_unread", None) if runtime is not None else None
    if not callable(marker) or not session_id or not texts:
        return
    try:
        marker(session_id, texts)
    except Exception:
        logger.exception("steer_unread_failed")


def append_steering_messages(history: list[dict[str, Any]], texts: list[str]) -> int:
    count = 0
    for text in texts:
        cleaned = str(text or "").strip()
        if not cleaned:
            continue
        history.append({"role": "user", "_steering": True, "content": cleaned})
        count += 1
    return count


