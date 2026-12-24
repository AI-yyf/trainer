"""Proactive-review concept extraction: unverified concepts and demonstrated chat concepts."""

from __future__ import annotations

import re
from datetime import datetime, timedelta
from typing import Any

from ....core.models import utc_now_iso
from .models import utc_now
from .proactive_review_match import (
    _prefers_chinese,
    normalize_review_concept_key,
)
from .proactive_review_patterns import (
    _BACKTICK_RE,
    _BOLD_TERM_RE,
    _BRIDGE_CJK_SPAN_RE,
    _CJK_CONCEPT_RE,
    _CJK_RE,
    _HEADING_RE,
    _LATIN_PHRASE_RE,
    _MATH_MARKERS,
    _RESEARCH_MARKERS,
    _STOPWORDS_EN,
    _STOPWORDS_ZH,
)


def _is_substantive_demonstrated_reply(reply_content: str) -> bool:
    text = str(reply_content or "").strip()
    if not text:
        return False
    if "```" in text or any(marker in text for marker in _MATH_MARKERS):
        return True
    cjk_count = sum(len(part) for part in _CJK_RE.findall(text))
    return cjk_count >= 35 or len(text) >= 140


def infer_domain_kind(user_message: str, reply_content: str, *, scenario: str = "") -> str:
    combined = f"{user_message}\n{reply_content}".lower()
    if "```" in reply_content or scenario in {"debug_loop", "function_guidance", "idea_implementation"}:
        return "code"
    if any(marker.lower() in combined for marker in _MATH_MARKERS):
        return "math_theory"
    if any(marker in combined for marker in _RESEARCH_MARKERS):
        return "literature_research"
    return "general_study"

_DOMAIN_RECALL_PROMPTS: dict[str, tuple[str, str]] = {
    "code": (
        "Without looking back at the example, reproduce the key implementation and edge cases for {concept} on a fresh case.",
        "不看刚才的示例，独立写出或说出「{concept}」的关键实现步骤与边界条件，并在新场景验证。",
    ),
    "math_theory": (
        "Derive {concept} from its starting assumptions without notes and explain what breaks if a premise changes.",
        "不看笔记，自己从前提假设重新推导一遍「{concept}」并解释物理/直觉意义。",
    ),
    "literature_research": (
        "Summarize from memory the core mechanism, baseline contrast, and assumptions behind {concept}.",
        "用自己的话总结「{concept}」的核心方法、关键对比基线与适用前提。",
    ),
    "general_study": (
        "Explain {concept} from memory without peeking, then apply it to one new example of your own.",
        "合上资料，从记忆中讲清「{concept}」的核心原理，并举一个你自己的新例子。",
    ),
}

_INTERNAL_TOOL_CONCEPT_DENYLIST: frozenset[str] = frozenset(
    {
        "project_read",
        "project_verify",
        "library_read",
        "library_write",
        "library_organize",
        "library_exec",
        "web_fetch",
        "learning_inspect",
        "save_formal_plan",
        "save_lecture_note",
        "record_learning_note",
        "remember_personal_memory",
        "manage_learning_task",
        "invoke_skill",
        "generate_image",
        "run_rubric_review",
        "coach_finalize",
        "learning_action",
        "organize_resources",
        "curate_library_resources",
        "import_resource_url",
        "import_workspace_file",
        "read_resource_excerpt",
        "search_resources",
        "list_sandbox",
        "read_sandbox_file",
        "write_sandbox_file",
        "index_sandbox_file",
        "delete_resource",
        "restore_resource",
        "refresh_resource_index",
        "list_library_folders",
        "list_workspace_files",
        "read_workspace_file",
        "inspect_current_file",
        "inspect_plan",
        "inspect_learning_truth",
        "recall_memory",
        "run_diagnostics",
        "verify_practice_current_file",
        "generate_training_card",
        "specify_task",
        "next_task",
    }
)


def is_internal_tool_concept(raw: object) -> bool:
    """True when ``raw`` names a Trainer internal tool primitive rather than a study concept."""
    normalized = str(raw or "").strip().strip("`").casefold()
    if not normalized:
        return False
    return normalized in _INTERNAL_TOOL_CONCEPT_DENYLIST


def _clean_candidate(raw: str) -> str:
    cleaned = str(raw or "").strip().strip("`'\".,:;!?()[]{}<>，。：；！？（）【】")
    if not cleaned:
        return ""
    if is_internal_tool_concept(cleaned):
        return ""
    if cleaned.casefold() in _STOPWORDS_EN or cleaned in _STOPWORDS_ZH:
        return ""
    if len(cleaned) < 2 or len(cleaned) > 64 or cleaned.isdigit():
        return ""
    return cleaned


def extract_unverified_concepts_from_turn(
    user_message: str,
    reply_content: str,
    *,
    scenario: str = "",
    active_focus: str = "",
    response_language: str | None = None,
    max_concepts: int = 3,
) -> list[dict[str, Any]]:
    """Deterministically extract 1-3 domain-agnostic concepts after a substantive explanation."""
    if not _is_substantive_demonstrated_reply(reply_content):
        return []

    chinese = _prefers_chinese(user_message, reply_content, response_language)
    domain_kind = infer_domain_kind(user_message, reply_content, scenario=scenario)
    candidates: list[str] = []
    if active_focus:
        candidates.append(active_focus)
    combined = f"{user_message}\n{reply_content}"
    candidates.extend(_BACKTICK_RE.findall(combined))
    candidates.extend(_BOLD_TERM_RE.findall(reply_content))
    candidates.extend(_HEADING_RE.findall(reply_content))
    for match in _CJK_CONCEPT_RE.findall(user_message):
        candidates.extend(re.split(r"[与和及、，,]+", match))
    candidates.extend(_LATIN_PHRASE_RE.findall(combined))
    if not candidates or len(candidates) < max_concepts:
        candidates.extend(_BRIDGE_CJK_SPAN_RE.findall(user_message))

    en_tpl, zh_tpl = _DOMAIN_RECALL_PROMPTS.get(domain_kind, _DOMAIN_RECALL_PROMPTS["general_study"])
    selected: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    limit = max(1, min(3, int(max_concepts)))

    for raw in candidates:
        concept = _clean_candidate(raw)
        if not concept:
            continue
        key = normalize_review_concept_key(concept)
        if not key or key in seen_keys or len(key) < 2:
            continue
        seen_keys.add(key)
        selected.append(
            {
                "concept": concept,
                "concept_key": key,
                "domain_kind": domain_kind,
                "task_hint": (zh_tpl if chinese else en_tpl).format(concept=concept),
            }
        )
        if len(selected) >= limit:
            break

    return selected


def build_pending_verification_concept_entry(
    workspace_id: str,
    *,
    concept: str,
    concept_key: str,
    task_hint: str,
    domain_kind: str,
    turn_key: str,
    existing: dict[str, Any] | None = None,
    due_at: datetime | None = None,
) -> dict[str, Any]:
    """Merge/upsert a chat-demonstrated concept for FSRS verification without inflating mastery."""
    now = utc_now()
    next_due = due_at or (now + timedelta(days=1))
    prev = dict(existing) if isinstance(existing, dict) else {}
    seen_turns = [
        str(item).strip()
        for item in (prev.get("seen_turn_keys") or [])
        if str(item).strip()
    ]
    cleaned_turn = str(turn_key or "").strip()
    view_count = int(prev.get("demonstrated_view_count") or 0)
    if cleaned_turn and cleaned_turn not in seen_turns:
        seen_turns.append(cleaned_turn)
        seen_turns = seen_turns[-16:]
        view_count += 1
    elif not prev:
        view_count = 1
    return {
        "workspace_id": workspace_id,
        "concept": str(prev.get("concept") or concept).strip() or concept,
        "concept_key": concept_key,
        "domain_kind": str(prev.get("domain_kind") or domain_kind or "general_study").strip(),
        "assistance_level": "demonstrated",
        "independent_verified": False,
        "demonstrated_view_count": view_count,
        "seen_turn_keys": seen_turns,
        "task_hint": str(task_hint or prev.get("task_hint") or "").strip(),
        "fsrs_state": str(prev.get("fsrs_state") or "new").strip(),
        "next_review_at": str(prev.get("next_review_at") or next_due.isoformat()),
        "updated_at": utc_now_iso(),
    }


def _has_fsrs_history(structured: Any, concept: str) -> bool:
    """True when a mastery record already carries FSRS review evidence."""
    record = structured._mastery.get(str(concept or "").strip())
    if record is None:
        return False
    return bool(
        record.fsrs_reps > 0
        or record.fsrs_stability > 0.0
        or record.fsrs_last_review_at is not None
        or str(record.fsrs_state or "new").strip().lower() != "new"
    )


def record_chat_demonstrated_concepts(
    memory: Any,
    workspace_id: str,
    *,
    user_message: str,
    reply_content: str,
    turn_key: str,
    scenario: str = "",
    active_focus: str = "",
    closed_book: bool = False,
    response_language: str | None = None,
) -> list[dict[str, Any]]:
    """Extract 1-3 unverified concepts from a substantive explanation and queue for FSRS review."""
    if closed_book:
        return []
    from ....core.event_ledger import EVENT_REVIEW_SCHEDULED

    extracted = extract_unverified_concepts_from_turn(
        user_message,
        reply_content,
        scenario=scenario,
        active_focus=active_focus,
        response_language=response_language,
        max_concepts=3,
    )
    if not extracted:
        return []

    structured = memory._structured_for(workspace_id)
    canonical_ws = memory._canonical_workspace_id(workspace_id)
    mastered_keys = {
        normalize_review_concept_key(m.concept)
        for m in structured._mastery.values()
        if m.score >= 0.72 and m.confidence >= 0.72
    }
    raw_pending = structured._workspace.get("pending_verification_concepts")
    pending_map: dict[str, Any] = dict(raw_pending) if isinstance(raw_pending, dict) else {}

    due_dt = utc_now() + timedelta(days=1)
    cleaned_turn = str(turn_key or "").strip()
    recorded: list[dict[str, Any]] = []
    for item in extracted:
        concept_key = str(item["concept_key"])
        if concept_key in mastered_keys:
            continue
        existing_entry = pending_map.get(concept_key)
        if isinstance(existing_entry, dict) and existing_entry.get("independent_verified") is True:
            continue
        entry = build_pending_verification_concept_entry(
            canonical_ws,
            concept=str(item["concept"]),
            concept_key=concept_key,
            task_hint=str(item["task_hint"]),
            domain_kind=str(item["domain_kind"]),
            turn_key=cleaned_turn,
            existing=existing_entry if isinstance(existing_entry, dict) else None,
            due_at=due_dt,
        )
        pending_map[concept_key] = entry
        # Re-demonstrating a concept the learner already reviewed must not reset
        # its FSRS card. Forcing state="new"/reps=0 onto an existing record keeps
        # stability, difficulty, step and last_review_at while collapsing the
        # schedule back to a minute-scale learning step, so the next recall is
        # scheduled in ~10 minutes instead of days. Only the re-queue date moves.
        if _has_fsrs_history(structured, entry["concept"]):
            structured.schedule_mastery_review(entry["concept"], next_review_at=due_dt)
        else:
            structured.schedule_mastery_review(
                entry["concept"],
                next_review_at=due_dt,
                fsrs_state="new",
                reps=0,
            )
        recorded.append(entry)

    if not recorded:
        return []

    structured.update_workspace(pending_verification_concepts=pending_map)

    def _record_chat_review_events(tx: Any) -> None:
        if memory._event_ledger is None:
            return
        for entry in recorded:
            ck = str(entry["concept_key"])
            memory._event_ledger.record_event(
                EVENT_REVIEW_SCHEDULED,
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                scope="learning",
                idempotency_key=f"chat-review:{canonical_ws}:{ck}:{cleaned_turn or 'turn'}",
                payload_ref={
                    "concept": entry["concept"],
                    "concept_key": ck,
                    "assistance_level": "demonstrated",
                    "source": "chat_demonstrated",
                    "actor_kind": "system_auto",
                    "next_due": entry["next_review_at"],
                },
                transaction=tx,
            )

    memory._persist_structured(
        workspace_id,
        in_tx=_record_chat_review_events if memory._event_ledger is not None else None,
    )
    return recorded


def mark_pending_verification_concepts_verified(
    memory: Any,
    workspace_id: str,
    concepts: list[str],
    *,
    persist: bool = True,
) -> list[str]:
    """Mark matching chat-demonstrated concepts as independently verified."""
    target_keys = {
        key
        for raw in concepts
        if (key := normalize_review_concept_key(str(raw or "")))
    }
    if not target_keys:
        return []
    structured = memory._structured_for(workspace_id)
    raw_pending = structured._workspace.get("pending_verification_concepts")
    if not isinstance(raw_pending, dict) or not raw_pending:
        return []
    updated_map = dict(raw_pending)
    verified_keys: list[str] = []
    now_iso = utc_now_iso()
    for key, entry in list(updated_map.items()):
        if not isinstance(entry, dict) or entry.get("independent_verified") is True:
            continue
        entry_key = normalize_review_concept_key(str(entry.get("concept") or ""))
        if key in target_keys or entry_key in target_keys or any(
            (tk in key or key in tk) and min(len(tk), len(key)) >= 4 for tk in target_keys
        ):
            updated_map[key] = {**entry, "independent_verified": True, "verified_at": now_iso, "updated_at": now_iso}
            verified_keys.append(key)
    if not verified_keys:
        return []
    structured.update_workspace(pending_verification_concepts=updated_map)
    if persist:
        memory._persist_structured(workspace_id)
    return verified_keys
