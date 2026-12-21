"""Normalization, FSRS initialization, and activation helpers for Coach/Review cards."""

from __future__ import annotations

import logging
from datetime import datetime
from typing import Any

from ....core.models import (
    ActiveCardSelectionResult,
    TrainingCardCandidateSnapshot,
    TrainingCardType,
    utc_now_iso,
)
from .fsrs_scheduler import (
    _parse_fsrs_datetime,
    card_state_from_payload,
    card_state_to_payload,
    create_training_scheduler,
)

logger = logging.getLogger(__name__)

_ANSWER_MODE_NORMALIZATION: dict[str, str] = {
    "mcq": "single_choice",
    "choice": "single_choice",
    "single": "single_choice",
    "single_choice": "single_choice",
    "single-choice": "single_choice",
    "multi": "multiple_choice",
    "multi_choice": "multiple_choice",
    "multi-choice": "multiple_choice",
    "multiple": "multiple_choice",
    "multiple_choice": "multiple_choice",
    "multiple-choice": "multiple_choice",
    "fill": "fill_blank",
    "fill_blank": "fill_blank",
    "fill-blank": "fill_blank",
    "cloze": "fill_blank",
    "sort": "sorting",
    "order": "sorting",
    "ordering": "sorting",
    "sorting": "sorting",
    "truefalse": "true_false",
    "true_false": "true_false",
    "true-false": "true_false",
    "boolean": "true_false",
    "open": "text",
    "open_recall": "text",
    "open-recall": "text",
    "short": "text",
    "short_answer": "text",
    "short-answer": "text",
    "recall": "text",
    "text": "text",
}


def normalize_card_type(
    value: object,
    *,
    default: TrainingCardType = "flash",
) -> TrainingCardType:
    """Map aliases (`flashcard`, `review`, `quiz`) to canonical `TrainingCardType`."""
    raw = str(value or "").strip().lower()
    if raw in {"flash", "flashcard", "review", "quiz", "recall"}:
        return "flash"
    if raw in {"practice", "exercise", "drill", "lab"}:
        return "practice"
    return default


def normalize_answer_mode(
    value: object,
    *,
    options: list[str] | None = None,
    fill_blank_answers: dict[str, str] | None = None,
    correct_sort_order: list[int] | None = None,
    correct_option_indices: list[int] | None = None,
) -> str:
    """Normalize LLM/tool/UI answer-mode names to the backend grading contract."""
    raw = str(value or "").strip().lower()
    normalized = _ANSWER_MODE_NORMALIZATION.get(raw, "")
    if normalized:
        return normalized
    if fill_blank_answers:
        return "fill_blank"
    if correct_sort_order:
        return "sorting"
    if correct_option_indices and len(correct_option_indices) > 1:
        return "multiple_choice"
    if options:
        return "single_choice"
    return "text"


def coerce_option_index(value: object, options: list[str]) -> int | None:
    """Coerce an int, numeric string, letter (`A`-`Z`), or option text to a 0-based index."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if 0 <= value < len(options) else None
    text = str(value).strip()
    if not text:
        return None
    if text.isdigit():
        idx = int(text)
        return idx if 0 <= idx < len(options) else None
    letter = text.rstrip(".)：:").strip().upper()
    if len(letter) == 1 and "A" <= letter <= "Z":
        idx = ord(letter) - ord("A")
        if 0 <= idx < len(options):
            return idx
    lowered = " ".join(text.lower().split())
    for idx, option in enumerate(options):
        if " ".join(option.lower().split()) == lowered:
            return idx
    return None


def coerce_option_indices(value: object, options: list[str]) -> list[int]:
    """Coerce a list or single option specifier into sorted unique valid indices."""
    items = value if isinstance(value, list) else ([] if value is None else [value])
    indices: list[int] = []
    for item in items:
        idx = coerce_option_index(item, options)
        if idx is not None and idx not in indices:
            indices.append(idx)
    return sorted(indices)


def clean_string_list(values: object) -> list[str]:
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, list):
        return []
    return list(dict.fromkeys(str(item).strip() for item in values if str(item or "").strip()))


def clean_fill_blanks(raw: object) -> dict[str, str]:
    if isinstance(raw, list):
        return {str(idx): str(val).strip() for idx, val in enumerate(raw) if str(val or "").strip()}
    if isinstance(raw, dict):
        return {
            str(k).strip(): str(v).strip()
            for k, v in raw.items()
            if str(k).strip() and str(v or "").strip()
        }
    return {}


def clean_int_list(raw: object) -> list[int]:
    if not isinstance(raw, list):
        return []
    out: list[int] = []
    for item in raw:
        if isinstance(item, bool):
            continue
        try:
            out.append(int(item))
        except (TypeError, ValueError):
            continue
    return out


def synthesize_expected_answer(
    *,
    answer_mode: str,
    expected_answer: str = "",
    options: list[str] | None = None,
    correct_option_index: int | None = None,
    correct_option_indices: list[int] | None = None,
    fill_blank_answers: dict[str, str] | None = None,
    correct_sort_order: list[int] | None = None,
) -> str:
    """Return an honest expected answer string even when only structured keys exist."""
    cleaned = str(expected_answer or "").strip()
    if cleaned:
        return cleaned
    opts = options or []
    indices = list(correct_option_indices or [])
    if not indices and correct_option_index is not None:
        indices = [correct_option_index]
    if answer_mode in {"single_choice", "true_false", "multiple_choice"} and indices:
        labels = [opts[idx] for idx in indices if 0 <= idx < len(opts)]
        if labels:
            return "; ".join(labels)
    if answer_mode == "fill_blank" and fill_blank_answers:
        ordered = [
            fill_blank_answers[key]
            for key in sorted(
                fill_blank_answers,
                key=lambda v: (0, int(v), "") if (v.isascii() and v.isdigit()) else (1, 0, v),
            )
        ]
        if ordered:
            return " | ".join(ordered)
    if answer_mode == "sorting" and correct_sort_order:
        labels = [opts[idx] for idx in correct_sort_order if 0 <= idx < len(opts)]
        if labels:
            return " -> ".join(labels)
    return ""


def resolve_workspace_card_language(
    memory_service: Any, workspace_id: str, requested: str | None
) -> str:
    if requested and str(requested).strip():
        return str(requested).strip()
    try:
        structured = memory_service._structured_for(workspace_id)
        saved = str(structured._workspace.get("response_language") or "").strip()
        if saved:
            return saved
    except Exception as exc:
        logger.debug("Falling back to default card language for %s: %s", workspace_id, exc)
    return "en-US"


def validate_flash_answer_key(
    *,
    answer_mode: str,
    options: list[str],
    correct_option_index: int | None,
    correct_option_indices: list[int],
    fill_blank_answers: dict[str, str],
    correct_sort_order: list[int],
) -> str | None:
    """Return an error message if a structured flashcard lacks a valid gradable key."""
    n = len(options)
    if answer_mode in {"single_choice", "true_false"}:
        if n < 2 or correct_option_index is None or not (0 <= correct_option_index < n):
            return f"{answer_mode} requires >= 2 options and a valid 0-based correct_option_index."
    elif answer_mode == "multiple_choice":
        if n < 2 or not correct_option_indices or any(i < 0 or i >= n for i in correct_option_indices):
            return "multiple_choice requires >= 2 options and valid 0-based correct_option_indices."
    elif answer_mode == "sorting":
        if n < 2 or sorted(correct_sort_order) != list(range(n)):
            return "sorting requires >= 2 options and a full 0-based permutation in correct_sort_order."
    elif answer_mode == "fill_blank":
        if not fill_blank_answers:
            return "fill_blank requires non-empty fill_blank_answers."
    return None


def initialize_card_fsrs_state(
    memory_service: Any,
    workspace_id: str,
    card: TrainingCardCandidateSnapshot,
    *,
    due_at: datetime | str | None = None,
    persist: bool = True,
) -> str:
    """Ensure a training/review card has an FSRS schedule entry in workspace memory."""
    structured = memory_service._structured_for(workspace_id)
    workspace = structured._workspace if isinstance(structured._workspace, dict) else {}
    raw_states = workspace.get("latest_training_fsrs_states") or workspace.get("latestTrainingFsrsStates")
    state_map: dict[str, Any] = dict(raw_states) if isinstance(raw_states, dict) else {}
    existing_raw = state_map.get(card.card_id)
    existing = card_state_from_payload(existing_raw) if isinstance(existing_raw, dict) else None
    parsed_due = _parse_fsrs_datetime(due_at) if due_at is not None else None
    if existing is None:
        scheduler = create_training_scheduler(deck_id=f"ws:{workspace_id}")
        concept = str(card.focus_area or card.target_skill or card.title or card.card_id).strip()
        created = scheduler.create_card(
            card.card_id,
            concept,
            card_type=card.card_type,
            focus_area=str(card.focus_area or concept).strip() or None,
        )
        created.project_scope = "current_project"
        if parsed_due is not None:
            created.due = parsed_due
            created.next_due_at = parsed_due
        payload = card_state_to_payload(created)
        payload["concept"] = concept
        state_map[card.card_id] = payload
    else:
        payload = dict(existing_raw) if isinstance(existing_raw, dict) else card_state_to_payload(existing)
        if parsed_due is not None:
            payload["due"] = parsed_due.isoformat()
            payload["next_due_at"] = parsed_due.isoformat()
        state_map[card.card_id] = payload
    structured.update_workspace(latest_training_fsrs_states=state_map)
    if persist:
        memory_service._persist_structured(workspace_id)
    return str(state_map[card.card_id].get("next_due_at") or state_map[card.card_id].get("due") or utc_now_iso())


def activate_saved_card(
    memory_service: Any,
    workspace_id: str,
    card: TrainingCardCandidateSnapshot,
    *,
    activate: bool,
) -> TrainingCardCandidateSnapshot:
    saved_card = card.model_copy(
        update={
            "review_state": "saved",
            "reviewed_at": card.reviewed_at or utc_now_iso(),
            "status": card.status if card.status in {"candidate", "active", "needs_primer"} else "candidate",
        }
    )
    stored = memory_service.upsert_card(workspace_id, saved_card)
    if not activate:
        return stored
    selection = memory_service.persist_active_card_selection(
        workspace_id,
        ActiveCardSelectionResult(
            selected_card=stored,
            selected_card_id=stored.card_id,
            why_this_card=stored.why_now or stored.title,
            candidate_count=max(1, len(memory_service.get_cards(workspace_id))),
            eligible_count=1,
        ),
    )
    return selection.selected_card or stored


def card_response_payload(
    card: TrainingCardCandidateSnapshot,
    *,
    due_at: str | None = None,
) -> dict[str, Any]:
    return {
        "ok": True,
        "card_created": True,
        "card_id": card.card_id,
        "card_type": card.card_type,
        "title": card.title,
        "focus_area": card.focus_area,
        "answer_mode": card.answer_mode if card.card_type == "flash" else None,
        "card": card.model_dump(mode="json", by_alias=True),
        "due_at": due_at,
    }
