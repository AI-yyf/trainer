"""Coach-callable review/practice card creation and FSRS review scheduling tools.

Implements interactive card creation (``card_type="flash"`` for review/quiz cards,
``card_type="practice"`` for practice cards), FSRS review scheduling, and review
queue inspection under ``manage_learning_task`` and ``learning_inspect``.
"""

from __future__ import annotations

import inspect
import json
import logging
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from ...core.models import ActiveCardSelectionResult, TrainingCardCandidateSnapshot
from ...features.learning.training.coach_card_coercion import (
    initialize_card_fsrs_state,
    validate_flash_answer_key,
)
from .registry_core import ToolContext

logger = logging.getLogger("trainer.llm.tools.review_cards")

REVIEW_CARD_ACTION_ALIASES = frozenset({
    "create_review_card", "generate_review_card", "create_flashcard",
    "generate_flashcard", "create_quiz", "generate_quiz",
})
PRACTICE_CARD_ACTION_ALIASES = frozenset({"create_practice_card", "generate_practice_card"})
SCHEDULE_REVIEW_ACTION_ALIASES = frozenset({
    "schedule_review", "enqueue_review", "record_review", "update_review",
})

_ANSWER_MODE_ALIASES: dict[str, str] = {
    "choice": "single_choice", "mcq": "single_choice", "single_choice": "single_choice", "single": "single_choice",
    "multiple_choice": "multiple_choice", "multi_choice": "multiple_choice",
    "multi_select": "multiple_choice", "multiple_select": "multiple_choice", "checkbox": "multiple_choice",
    "true_false": "true_false", "boolean": "true_false", "tf": "true_false", "judge": "true_false",
    "fill_blank": "fill_blank", "fill": "fill_blank", "cloze": "fill_blank", "blank": "fill_blank",
    "sort": "sorting", "sorting": "sorting", "order": "sorting", "ordering": "sorting", "sequence": "sorting",
    "text": "text", "open": "text", "open_recall": "text", "short_answer": "text", "free_text": "text", "flashcard": "text",
}
_REVIEW_ACTION_ALIASES: dict[str, str] = {
    "accept": "accept", "enqueue": "accept", "schedule": "accept", "queue": "accept",
    "done": "done", "complete": "done", "completed": "done", "graded": "done",
    "snooze": "snooze", "defer": "snooze", "later": "snooze",
    "skip": "skip", "dismiss": "skip", "reset": "reset", "retry": "reset", "again": "reset",
}
_VALID_RATINGS = frozenset({"again", "hard", "good", "easy"})
_VALID_DIFFICULTIES = frozenset({"easy", "medium", "hard"})


def _utc_now_iso() -> str: return datetime.now(timezone.utc).isoformat()
def _error_payload(error: str, detail: str) -> dict[str, Any]: return {"ok": False, "domain": "learning_state", "error": error, "detail": detail}
def _memory_service(context: ToolContext) -> Any | None: return getattr(context.runtime, "memory_service", None) if context.runtime is not None else None


def _normalize_string_list(raw: Any, *, max_items: int = 12) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        if text.startswith("[") and text.endswith("]"):
            try:
                parsed = json.loads(text)
            except ValueError:
                return [text]
            raw = parsed if isinstance(parsed, list) else [text]
        else:
            return [ln.strip(" -*\t") for ln in text.splitlines() if ln.strip()][:max_items]
    return [val for item in raw if (val := str(item or "").strip())][:max_items] if isinstance(raw, (list, tuple)) else []


def _parse_option_index(raw: Any, options_len: int) -> int | None:
    if raw is None or isinstance(raw, bool):
        return None
    idx: int | None = raw if isinstance(raw, int) else (int(raw) if isinstance(raw, float) and raw.is_integer() else None)
    if idx is None and isinstance(raw, str):
        text = raw.strip()
        idx = int(text) if text.lstrip("-").isdigit() else (ord(text.upper()) - ord("A") if len(text) == 1 and text.isalpha() else None)
    return None if idx is None or idx < 0 or (options_len > 0 and idx >= options_len) else idx


def _parse_option_indices(raw: Any, options_len: int) -> list[int]:
    if isinstance(raw, str) and raw.strip().startswith("["):
        try:
            raw = json.loads(raw)
        except ValueError:
            return []
    out: list[int] = []
    for item in raw if isinstance(raw, (list, tuple)) else ():
        if (idx := _parse_option_index(item, options_len)) is not None and idx not in out:
            out.append(idx)
    return out


def _normalize_fill_blank_answers(raw: Any) -> dict[str, str]:
    if isinstance(raw, str) and raw.strip()[:1] in {"{", "["}:
        try:
            raw = json.loads(raw)
        except ValueError:
            return {}
    if isinstance(raw, dict):
        cleaned = {str(k).strip(): ("" if v is None else str(v).strip()) for k, v in raw.items() if str(k).strip()}
        non_empty = {k: v for k, v in cleaned.items() if v}
        if non_empty and "0" not in cleaned and set(cleaned) == {str(i) for i in range(1, len(cleaned) + 1)}:
            return {str(int(k) - 1): v for k, v in non_empty.items()}
        return non_empty
    if isinstance(raw, (list, tuple)):
        return {str(i): str(v).strip() for i, v in enumerate(raw) if v is not None and str(v).strip()}
    return {}


def _normalize_answer_mode(
    raw: Any, *, has_options: bool, has_multi_correct: bool, has_fill_blanks: bool = False, has_sort_order: bool = False,
) -> str:
    mapped = _ANSWER_MODE_ALIASES.get(str(raw or "").strip().lower().replace("-", "_").replace(" ", "_"))
    if mapped is not None:
        return "multiple_choice" if mapped == "single_choice" and has_multi_correct else mapped
    if has_fill_blanks:
        return "fill_blank"
    return "sorting" if has_sort_order else ("multiple_choice" if has_multi_correct else ("single_choice" if has_options else "text"))


def _normalize_difficulty(raw: Any) -> str:
    key = str(raw or "").strip().lower()
    return key if key in _VALID_DIFFICULTIES else "medium"


def _refresh_sessions_safe(runtime: Any, workspace_id: str) -> bool:
    refresh = getattr(runtime, "refresh_workspace_sessions", None)
    if not callable(refresh):
        return False
    try:
        refresh(workspace_id)
        return True
    except Exception as exc:
        logger.debug("refresh_workspace_sessions failed: %s", exc)
        return False


def _dump_model(obj: Any) -> dict[str, Any]:
    if isinstance(obj, dict):
        return dict(obj)
    dump = getattr(obj, "model_dump", None)
    res = dump(mode="json", by_alias=True) if callable(dump) else None
    return res if isinstance(res, dict) else {}


async def _call_delegate_if_available(
    memory_service: Any, method_name: str, workspace_id: str, kwargs: dict[str, Any],
) -> tuple[dict[str, Any], str]:
    fn = getattr(memory_service, method_name, None)
    if not callable(fn):
        return {}, ""
    try:
        params = inspect.signature(fn).parameters
        has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
        filtered = kwargs if has_var_kw else {k: v for k, v in kwargs.items() if k in params}
        res = fn(workspace_id=workspace_id, **filtered) if "workspace_id" in params else fn(workspace_id, **filtered)
        if inspect.isawaitable(res):
            res = await res
    except Exception as exc:
        logger.debug("Delegate %s failed, falling back to native card builder: %s", method_name, exc)
        return {}, ""
    due_at = ""
    raw_card = res
    if isinstance(res, dict):
        due_at = str(res.get("due_at") or res.get("next_review_at") or "").strip()
        raw_card = res.get("card", res)
    elif getattr(res, "card", None) is not None:
        raw_card = getattr(res, "card", None)
        due_at = str(getattr(res, "due_at", "") or "").strip()
    if isinstance(raw_card, TrainingCardCandidateSnapshot):
        card_dict = _dump_model(raw_card)
        if not due_at and isinstance(raw_card.review_schedule, dict):
            due_at = str(raw_card.review_schedule.get("due_at") or "").strip()
        return card_dict, due_at
    if isinstance(raw_card, dict) and raw_card.get("card_id"):
        try:
            return _dump_model(TrainingCardCandidateSnapshot.model_validate(raw_card)), due_at
        except Exception:
            return dict(raw_card), due_at
    return {}, due_at


def _persist_and_activate_card(
    memory_service: Any, workspace_id: str, card_obj: TrainingCardCandidateSnapshot,
) -> TrainingCardCandidateSnapshot:
    saved_card = memory_service.upsert_card(workspace_id, card_obj)
    selection = ActiveCardSelectionResult(
        selected_card=saved_card, selected_card_id=saved_card.card_id, selection_score=1.0,
        why_this_card=saved_card.why_now, candidate_count=1, eligible_count=1,
    )
    return memory_service.persist_active_card_selection(workspace_id, selection).selected_card or saved_card


def _card_tool_response(
    *, action: str, card_type: str, card_dict: dict[str, Any], due_at: str, sessions_refreshed: bool,
) -> dict[str, Any]:
    card_id, title = str(card_dict.get("card_id") or ""), str(card_dict.get("title") or "")
    focus_area, quiz_type = str(card_dict.get("focus_area") or ""), str(card_dict.get("answer_mode") or "text")
    label = "review" if card_type == "flash" else "practice"
    focus_part = f", focus={focus_area}" if focus_area else ""
    return {
        "ok": True, "domain": "learning_state", "action": action, "card_created": True,
        "card_id": card_id, "card_type": card_type, "title": title, "focus_area": focus_area,
        "quiz_type": quiz_type, "card": card_dict, "due_at": due_at,
        "sessions_refreshed": sessions_refreshed,
        "_llm_content": f"Created and activated {label} card '{title}' (card_id={card_id}, card_type={card_type}, mode={quiz_type}{focus_part}).",
    }


async def _handle_create_review_card(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    if isinstance(context.extra, dict) and context.extra.get("closed_book_assessment") is True and context.extra.get("assessment_revealed_answer") is not True:
        return _error_payload("closed_book_review_card_blocked", "Review card creation is disabled during closed-book recall.")
    memory_service = _memory_service(context)
    if memory_service is None:
        return _error_payload("memory_service_unavailable", "Memory service is not available to persist a review card.")
    title = str(args.get("title") or "").strip()
    question = str(args.get("question") or args.get("prompt") or args.get("problem_statement") or "").strip()
    focus_area = str(args.get("focus_area") or args.get("concept") or args.get("topic") or "").strip()
    if not (title or question or focus_area):
        return _error_payload("missing_card_content", "Provide at least title, question, or focus_area to create a review card.")
    target_skill = str(args.get("target_skill") or focus_area or title).strip()
    is_zh = str(context.response_language or "").lower().startswith("zh")
    resolved_title = title or (question[:80] if question else (f"复习：{focus_area}" if is_zh else f"Review: {focus_area}"))
    options = _normalize_string_list(args.get("options") if args.get("options") is not None else args.get("choices"))
    correct_indices = _parse_option_indices(args.get("correct_option_indices"), len(options))
    fill_blank_answers = _normalize_fill_blank_answers(args.get("fill_blank_answers"))
    correct_sort_order = _parse_option_indices(args.get("correct_sort_order"), len(options))
    raw_idx = args.get("correct_option_index") if args.get("correct_option_index") is not None else args.get("correct_index")
    correct_index = _parse_option_index(raw_idx, len(options))
    if correct_index is None and len(correct_indices) == 1:
        correct_index = correct_indices[0]
    answer_mode = _normalize_answer_mode(
        args.get("answer_mode") or args.get("quiz_type"), has_options=bool(options),
        has_multi_correct=len(correct_indices) > 1, has_fill_blanks=bool(fill_blank_answers), has_sort_order=bool(correct_sort_order),
    )
    if (key_err := validate_flash_answer_key(answer_mode=answer_mode, options=options, correct_option_index=correct_index, correct_option_indices=correct_indices, fill_blank_answers=fill_blank_answers, correct_sort_order=correct_sort_order)):
        return _error_payload("invalid_answer_key", key_err)
    expected_answer = str(args.get("expected_answer") or args.get("answer") or args.get("solution") or "").strip()
    if not expected_answer and options and correct_indices:
        expected_answer = "; ".join(options[i] for i in correct_indices if 0 <= i < len(options))
    elif not expected_answer and options and correct_index is not None and 0 <= correct_index < len(options):
        expected_answer = options[correct_index]
    elif not expected_answer and answer_mode == "fill_blank" and fill_blank_answers:
        expected_answer = " | ".join(fill_blank_answers[k] for k in sorted(fill_blank_answers, key=lambda v: (0, int(v), "") if v.isdigit() else (1, 0, v)))
    elif not expected_answer and answer_mode == "sorting" and correct_sort_order:
        expected_answer = " -> ".join(options[i] for i in correct_sort_order if 0 <= i < len(options))
    hint_ladder = _normalize_string_list(args.get("hint_ladder") if args.get("hint_ladder") is not None else args.get("hints"))
    common_mistakes, feedback = _normalize_string_list(args.get("common_mistakes")), (args.get("feedback") if isinstance(args.get("feedback"), dict) else None)
    difficulty, why_now, card_context, due_iso = _normalize_difficulty(args.get("difficulty")), str(args.get("why_now") or "").strip(), str(args.get("context") or "").strip(), _utc_now_iso()
    card_gen = getattr(context.runtime, "card_generator", None) if context.runtime is not None else None
    delegate_kwargs: dict[str, Any] = {
        "title": resolved_title, "question": question, "focus_area": focus_area or resolved_title, "target_skill": target_skill or resolved_title,
        "answer_mode": answer_mode, "options": options, "correct_option_index": correct_index, "correct_option_indices": correct_indices,
        "fill_blank_answers": fill_blank_answers, "correct_sort_order": correct_sort_order, "expected_answer": expected_answer,
        "hint_ladder": hint_ladder, "common_mistakes": common_mistakes, "feedback": feedback, "difficulty": difficulty,
        "why_now": why_now, "context": card_context, "response_language": context.response_language, "card_generator": card_gen,
    }
    card_dict, delegated_due = await _call_delegate_if_available(memory_service, "create_and_activate_review_card", context.workspace_id, delegate_kwargs)
    if not card_dict:
        fallback_q = question or (f"不看笔记，解释「{focus_area or resolved_title}」的核心原理与适用边界。" if is_zh else f"Explain the core mechanism and boundary of {focus_area or resolved_title} from memory.")
        card_obj = TrainingCardCandidateSnapshot(
            card_id=f"review-card-{uuid4().hex[:10]}", card_type="flash", title=resolved_title, status="active", learning_phase="try",
            created_from="conversation", focus_area=focus_area or resolved_title, target_skill=target_skill or resolved_title,
            why_now=why_now or (f"巩固「{focus_area or resolved_title}」的复习卡。" if is_zh else f"Review card for {focus_area or resolved_title}."),
            problem_statement=fallback_q, question=fallback_q, context=card_context, answer_mode=answer_mode, options=options,
            correct_option_index=correct_index, correct_option_indices=correct_indices, fill_blank_answers=fill_blank_answers,
            correct_sort_order=correct_sort_order, expected_answer=expected_answer, hint_ladder=hint_ladder, common_mistakes=common_mistakes,
            feedback=feedback or {}, difficulty=difficulty, review_state="saved", review_schedule={"state": "new", "due_at": due_iso, "scheduled_by": "coach_tool"},
        )
        final_card = _persist_and_activate_card(memory_service, context.workspace_id, card_obj)
        try:
            due_iso = initialize_card_fsrs_state(memory_service, context.workspace_id, final_card, due_at=due_iso, persist=True)
        except Exception as exc:
            logger.debug("Optional FSRS init skipped: %s", exc)
        card_dict = _dump_model(final_card)
    else:
        due_iso = delegated_due or due_iso
    return _card_tool_response(action="create_review_card", card_type="flash", card_dict=card_dict, due_at=due_iso, sessions_refreshed=_refresh_sessions_safe(context.runtime, context.workspace_id))


async def _handle_create_practice_card(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    if isinstance(context.extra, dict) and context.extra.get("closed_book_assessment") is True and context.extra.get("assessment_revealed_answer") is not True:
        return _error_payload("closed_book_practice_card_blocked", "Practice card creation is disabled during closed-book recall.")
    memory_service = _memory_service(context)
    if memory_service is None:
        return _error_payload("memory_service_unavailable", "Memory service is not available to persist a practice card.")
    title = str(args.get("title") or "").strip()
    problem = str(args.get("problem_statement") or args.get("question") or args.get("natural_language_goal") or args.get("prompt") or "").strip()
    focus_area = str(args.get("focus_area") or args.get("concept") or args.get("topic") or "").strip()
    if not (title or problem or focus_area):
        return _error_payload("missing_card_content", "Provide title, question/problem_statement, or focus_area for a practice card.")
    is_zh = str(context.response_language or "").lower().startswith("zh")
    target_skill = str(args.get("target_skill") or focus_area or title).strip()
    resolved_title = title or (problem[:80] if problem else (f"练习：{focus_area}" if is_zh else f"Practice: {focus_area}"))
    deliverable, scenario = str(args.get("deliverable") or "").strip(), str(args.get("scenario") or args.get("context") or "").strip()
    suggested_action = str(args.get("suggested_workspace_action") or "").strip()
    acceptance = _normalize_string_list(args.get("acceptance_criteria") if args.get("acceptance_criteria") is not None else args.get("grading_rubric"))
    hints, self_check = _normalize_string_list(args.get("hint_ladder") if args.get("hint_ladder") is not None else args.get("hints")), _normalize_string_list(args.get("self_check"))
    files_to_touch, verification_steps = _normalize_string_list(args.get("files_to_touch")), _normalize_string_list(args.get("verification_steps"))
    common_mistakes, expected_symbols = _normalize_string_list(args.get("common_mistakes")), _normalize_string_list(args.get("expected_symbols"))
    expected_answer, difficulty, why_now = str(args.get("expected_answer") or "").strip(), _normalize_difficulty(args.get("difficulty")), str(args.get("why_now") or "").strip()
    card_gen = getattr(context.runtime, "card_generator", None) if context.runtime is not None else None
    delegate_kwargs: dict[str, Any] = {
        "title": resolved_title, "problem_statement": problem, "focus_area": focus_area or resolved_title, "target_skill": target_skill or resolved_title,
        "deliverable": deliverable, "scenario": scenario, "suggested_workspace_action": suggested_action, "acceptance_criteria": acceptance,
        "hint_ladder": hints, "self_check": self_check, "files_to_touch": files_to_touch, "verification_steps": verification_steps,
        "expected_symbols": expected_symbols, "difficulty": difficulty, "why_now": why_now, "response_language": context.response_language, "card_generator": card_gen,
    }
    card_dict, delegated_due = await _call_delegate_if_available(memory_service, "create_and_activate_practice_card", context.workspace_id, delegate_kwargs)
    if not card_dict:
        fallback_p = problem or (f"围绕「{focus_area or resolved_title}」完成一次可验证的小练习。" if is_zh else f"Complete one bounded exercise on {focus_area or resolved_title}.")
        card_obj = TrainingCardCandidateSnapshot(
            card_id=f"practice-card-{uuid4().hex[:10]}", card_type="practice", title=resolved_title, status="active", learning_phase="try",
            created_from="conversation", focus_area=focus_area or resolved_title, target_skill=target_skill or resolved_title,
            why_now=why_now or (f"围绕「{focus_area or resolved_title}」的练习卡。" if is_zh else f"Practice card for {focus_area or resolved_title}."),
            scenario=scenario, problem_statement=fallback_p, question=fallback_p, suggested_workspace_action=suggested_action or fallback_p,
            deliverable=deliverable, acceptance_criteria=acceptance, grading_rubric=acceptance, hint_ladder=hints, self_check=self_check,
            common_mistakes=common_mistakes, expected_symbols=expected_symbols, files_to_touch=files_to_touch, verification_steps=verification_steps,
            expected_answer=expected_answer, difficulty=difficulty, review_state="saved",
        )
        card_dict = _dump_model(_persist_and_activate_card(memory_service, context.workspace_id, card_obj))
    return _card_tool_response(action="create_practice_card", card_type="practice", card_dict=card_dict, due_at=delegated_due, sessions_refreshed=_refresh_sessions_safe(context.runtime, context.workspace_id))


async def _handle_schedule_review(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    memory_service = _memory_service(context)
    if memory_service is None:
        return _error_payload("memory_service_unavailable", "Memory service is not available to schedule a review.")
    card_id = str(args.get("card_id") or "").strip()
    concept = str(args.get("concept") or args.get("focus_area") or args.get("title") or args.get("topic") or "").strip()
    focus_area = str(args.get("focus_area") or "").strip()
    if card_id and not concept and callable(getattr(memory_service, "get_card", None)):
        if (card := memory_service.get_card(context.workspace_id, card_id)) is not None:
            concept = str(getattr(card, "focus_area", "") or getattr(card, "title", "") or "").strip()
            focus_area = focus_area or str(getattr(card, "focus_area", "") or "").strip()
    if not concept:
        return _error_payload("missing_concept", "Provide concept, focus_area, or card_id to schedule or update a review.")
    review_action = _REVIEW_ACTION_ALIASES.get(str(args.get("review_action") or "accept").strip().lower(), "accept")
    raw_rating = str(args.get("rating") or "").strip().lower()
    rating, verified_recall = (raw_rating if raw_rating in _VALID_RATINGS else None), bool(args.get("verified_recall"))
    fsrs_map = (getattr(memory_service._structured_for(context.workspace_id), "_workspace", {}) or {}).get("latest_training_fsrs_states") if (card_id and callable(getattr(memory_service, "_structured_for", None))) else None
    before_reps = dict(fsrs_map[card_id]).get("reps") if isinstance(fsrs_map, dict) and isinstance(fsrs_map.get(card_id), dict) else None
    created = memory_service.apply_review_queue_action(
        context.workspace_id, concept, review_action, focus_area=focus_area or concept,
        task_hint=str(args.get("task_hint") or "").strip(), note=str(args.get("note") or "").strip(),
        verified_recall=verified_recall, rating=rating,
    )
    after_reps = dict(fsrs_map[card_id]).get("reps") if isinstance(fsrs_map, dict) and isinstance(fsrs_map.get(card_id), dict) else None
    already_advanced = before_reps is not None and after_reps != before_reps
    card_fsrs: dict[str, Any] | None = None
    if not already_advanced and card_id and verified_recall and rating is not None and callable(getattr(memory_service, "schedule_training_card_recall", None)):
        try:
            card_fsrs = memory_service.schedule_training_card_recall(context.workspace_id, training_card_id=card_id, passed=rating != "again", rating=rating)
        except Exception as exc:
            logger.debug("schedule_training_card_recall skipped: %s", exc)
    entries = [_dump_model(item) for item in (created or [])]
    next_review_at = str((entries[0].get("next_review_at") if entries else "") or (card_fsrs.get("next_review_at") if isinstance(card_fsrs, dict) else "") or "")
    rating_part, due_part = (f", rating={rating}" if rating else ""), (f", next_review_at={next_review_at}" if next_review_at else "")
    return {"ok": True, "domain": "learning_state", "action": "schedule_review", "concept": concept, "review_action": review_action, "rating": rating, "next_review_at": next_review_at, "entries": entries, "card_id": card_id or None, "sessions_refreshed": _refresh_sessions_safe(context.runtime, context.workspace_id), "_llm_content": f"Updated review schedule for '{concept}' (review_action={review_action}{rating_part}{due_part})."}


async def _handle_inspect_review_state(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    memory_service = _memory_service(context)
    if memory_service is None:
        return _error_payload("memory_service_unavailable", "Memory service is not available to inspect review state.")
    query = str(args.get("query") or args.get("focus") or "").strip().lower()
    try:
        limit = max(1, min(int(args.get("limit", 10)), 30))
    except Exception:
        limit = 10
    snapshot = memory_service.snapshot(context.workspace_id)
    due_reviews = [_dump_model(item) for item in (getattr(snapshot, "due_reviews", None) or [])]
    if query:
        due_reviews = [it for it in due_reviews if query in f"{it.get('concept', '')} {it.get('reason', '')} {it.get('focus_area', '')}".lower()]
    review_cards: list[dict[str, Any]] = []
    practice_cards: list[dict[str, Any]] = []
    active_card: dict[str, Any] | None = None
    for card in (memory_service.get_cards(context.workspace_id) or []):
        d = _dump_model(card)
        if query and query not in f"{d.get('title', '')} {d.get('focus_area', '')} {d.get('question', '')}".lower():
            continue
        compact = {k: d.get(k) for k in ("card_id", "card_type", "title", "focus_area", "status", "answer_mode", "difficulty")}
        if d.get("status") == "active" and active_card is None:
            active_card = compact
        (review_cards if d.get("card_type") == "flash" else practice_cards).append(compact)
    return {"ok": True, "domain": "learning_state", "due_review_count": len(due_reviews), "due_reviews": due_reviews[:limit], "active_card": active_card, "review_cards": review_cards[:limit], "practice_cards": practice_cards[:limit], "review_rhythm": str(getattr(snapshot, "review_rhythm", "") or "")}
