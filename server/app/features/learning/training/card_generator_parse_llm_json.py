"""card_generator helpers: _indexed_file_practice_target, _model_card_from_fields, _parse_llm_json, _validate_fields."""

from __future__ import annotations

import json
import logging
import re
from typing import Any

from pydantic import ValidationError

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from .card_generator_card_fields import (
    _LLM_CARD_FIELD_MAP,
    _acceptance_criteria_for_payload,
    _indexed_file_practice_material,
)
from .card_templates import _PROJECT_CARD_CORE_PROSE as _PROJECT_CARD_CORE_PROSE
from .card_templates import _ZH_CARD_PROSE_FIELDS as _ZH_CARD_PROSE_FIELDS
from .card_templates import (
    _is_zh_card_prose,
    _prefers_chinese,
)

logger = logging.getLogger(__name__)


def _indexed_file_practice_target(context: CardGenerationContext, source: str, card_type: str) -> str:
    path = context.current_file_path.strip().replace("\\", "/").removeprefix("./")
    if not path or (path.startswith("<") and path.endswith(">")):
        return ""
    return path if _indexed_file_practice_material(context, source, card_type) else ""


_FLASH_ANSWER_MODE_ALIASES: dict[str, str] = {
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
    "sorting": "sorting",
    "truefalse": "true_false",
    "true_false": "true_false",
    "true-false": "true_false",
    "boolean": "true_false",
    "open": "text",
    "open_recall": "text",
    "short": "text",
    "short_answer": "text",
    "recall": "text",
    "text": "text",
}


def _coerce_option_idx(value: object, options: list[str]) -> int | None:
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


def _has_flash_answer_key(data: dict[str, Any]) -> bool:
    """True when a flashcard payload carries either text expected_answer or a structured key."""
    expected = data.get("expected_answer")
    if isinstance(expected, str) and expected.strip():
        return True
    options = data.get("options") if isinstance(data.get("options"), list) else data.get("choices")
    if isinstance(options, list) and options:
        if data.get("correct_option_index") is not None:
            return True
        indices = data.get("correct_option_indices")
        if isinstance(indices, list) and len(indices) > 0:
            return True
        order = data.get("correct_sort_order")
        if isinstance(order, list) and len(order) > 0:
            return True
    blanks = data.get("fill_blank_answers")
    if isinstance(blanks, (dict, list)) and bool(blanks):
        return True
    return False


def _model_card_from_fields(
    data: dict[str, Any], context: CardGenerationContext, source: str, card_type: str,
) -> TrainingCardCandidateSnapshot:
    normalized_data = dict(data)
    if "options" not in normalized_data and isinstance(normalized_data.get("choices"), list):
        normalized_data["options"] = normalized_data["choices"]
    fields: dict[str, Any] = {
        "card_type": card_type,
        **{key: normalized_data[key] for key in _LLM_CARD_FIELD_MAP if key in normalized_data},
    }
    if not str(fields.get("focus_area") or "").strip():
        fields["focus_area"] = context.focus_area or context.target_skill or ""
    if not str(fields.get("target_skill") or "").strip():
        fields["target_skill"] = context.target_skill or fields.get("focus_area") or context.focus_area or ""
    skill = fields.get("target_skill")
    if isinstance(skill, str) and skill.strip().casefold() in {"unspecified", "unknown", "未指定", "未知"}:
        fields["target_skill"] = context.target_skill or fields.get("focus_area") or context.focus_area
    for name in (
        "api_hints", "constraints", "self_check", "grading_rubric", "rubric", "hint_ladder",
        "common_mistakes", "learner_deliverables", "verification_steps", "files_to_touch",
        "expected_symbols", "options",
    ):
        items = fields.get(name)
        if isinstance(items, str):
            items = [items]
        if isinstance(items, list) and all(isinstance(item, str) for item in items):
            fields[name] = list(dict.fromkeys(item.strip() for item in items if item.strip()))
    if card_type == "flash":
        opts = fields.get("options") if isinstance(fields.get("options"), list) else []
        blanks_raw = fields.get("fill_blank_answers")
        if isinstance(blanks_raw, list):
            fields["fill_blank_answers"] = {
                str(idx): str(val).strip() for idx, val in enumerate(blanks_raw) if str(val or "").strip()
            }
        elif isinstance(blanks_raw, dict):
            fields["fill_blank_answers"] = {
                str(k).strip(): str(v).strip() for k, v in blanks_raw.items() if str(k).strip() and str(v or "").strip()
            }
        if opts:
            coerced_idx = _coerce_option_idx(fields.get("correct_option_index"), opts)
            raw_indices = fields.get("correct_option_indices")
            coerced_indices: list[int] = []
            if isinstance(raw_indices, list):
                for item in raw_indices:
                    idx = _coerce_option_idx(item, opts)
                    if idx is not None and idx not in coerced_indices:
                        coerced_indices.append(idx)
            if coerced_idx is not None and coerced_idx not in coerced_indices:
                coerced_indices.append(coerced_idx)
            coerced_indices.sort()
            if coerced_idx is None and coerced_indices:
                coerced_idx = coerced_indices[0]
            if coerced_idx is not None:
                fields["correct_option_index"] = coerced_idx
            elif "correct_option_index" in fields:
                fields.pop("correct_option_index", None)
            if coerced_indices:
                fields["correct_option_indices"] = coerced_indices
        raw_mode = str(fields.get("answer_mode") or "").strip().lower()
        resolved_mode = _FLASH_ANSWER_MODE_ALIASES.get(raw_mode, "")
        if not resolved_mode:
            if fields.get("fill_blank_answers"):
                resolved_mode = "fill_blank"
            elif fields.get("correct_sort_order"):
                resolved_mode = "sorting"
            elif isinstance(fields.get("correct_option_indices"), list) and len(fields["correct_option_indices"]) > 1:
                resolved_mode = "multiple_choice"
            elif opts:
                resolved_mode = "single_choice"
            else:
                resolved_mode = "text"
        fields["answer_mode"] = resolved_mode
        if not str(fields.get("expected_answer") or "").strip():
            indices = fields.get("correct_option_indices") or (
                [fields["correct_option_index"]] if isinstance(fields.get("correct_option_index"), int) else []
            )
            if resolved_mode in {"single_choice", "multiple_choice", "true_false"} and opts and indices:
                fields["expected_answer"] = "; ".join(opts[i] for i in indices if 0 <= i < len(opts))
            elif resolved_mode == "fill_blank" and isinstance(fields.get("fill_blank_answers"), dict):
                blanks_dict = fields["fill_blank_answers"]
                fields["expected_answer"] = " | ".join(
                    blanks_dict[k] for k in sorted(blanks_dict, key=lambda v: int(v) if v.isdigit() else v)
                )
            elif resolved_mode == "sorting" and opts and isinstance(fields.get("correct_sort_order"), list):
                fields["expected_answer"] = " -> ".join(
                    opts[i] for i in fields["correct_sort_order"] if isinstance(i, int) and 0 <= i < len(opts)
                )
        if not str(fields.get("knowledge_type") or "").strip():
            fields["knowledge_type"] = "engineering_concept"
        if isinstance(fields.get("feedback"), dict):
            fields["feedback"] = {
                str(k): str(v) for k, v in fields["feedback"].items() if isinstance(k, str) and isinstance(v, str)
            }
        elif "feedback" in fields:
            fields.pop("feedback", None)
    target = _indexed_file_practice_target(context, source, card_type)
    if target:
        fields["files_to_touch"] = [target]
        if context.project_verification_steps:
            if _prefers_chinese(context.response_language):
                for name in _ZH_CARD_PROSE_FIELDS - _PROJECT_CARD_CORE_PROSE:
                    value = fields.get(name)
                    if isinstance(value, list):
                        fields[name] = [item for item in value if _is_zh_card_prose(item)]
                    elif isinstance(value, str) and not _is_zh_card_prose(value):
                        fields.pop(name)
            fields.setdefault("suggested_workspace_action", fields["problem_statement"])
            fields["verification_steps"] = context.project_verification_steps
            fields["grading_rubric"] = context.project_verification_steps
            fields.pop("success_signal", None)
    if target and context.project_verification_steps:
        tested_symbols = list(dict.fromkeys(
            match.group(1) for step in context.project_verification_steps
            if (match := re.match(r"^`assert (?:not )?([A-Za-z_]\w*)\(", step))
        ))
        fields["expected_symbols"] = tested_symbols
        fields["acceptance_criteria"] = [f"`{symbol}`" for symbol in tested_symbols]
    else:
        fields["acceptance_criteria"] = _acceptance_criteria_for_payload(fields, context)
    try:
        return TrainingCardCandidateSnapshot(**fields)
    except ValidationError as error:
        logger.warning("Provider card rejected by field validation for source=%s: %s", source, [
            (item["loc"], item["type"]) for item in error.errors(include_input=False)[:6]
        ])
        raise


def _normalize_parsed_llm_payload(payload: dict[str, Any]) -> dict[str, Any]:
    """Normalize common LLM field aliases (choices, answer_mode, letter option index)."""
    data = dict(payload)
    if "options" not in data and isinstance(data.get("choices"), list):
        data["options"] = [str(item).strip() for item in data["choices"] if str(item).strip()]
    if "answer_mode" in data and isinstance(data["answer_mode"], str):
        raw_mode = data["answer_mode"].strip().lower().replace("-", "_").replace(" ", "_")
        data["answer_mode"] = _FLASH_ANSWER_MODE_ALIASES.get(raw_mode, raw_mode or "text")
    options = [str(item).strip() for item in data.get("options", []) if str(item).strip()] if isinstance(data.get("options"), list) else []
    if options and "correct_option_index" in data:
        coerced = _coerce_option_idx(data["correct_option_index"], options)
        if coerced is not None:
            data["correct_option_index"] = coerced
            if not str(data.get("expected_answer") or "").strip():
                data["expected_answer"] = options[coerced]
    return data


def _parse_llm_json(raw: str) -> dict[str, Any] | None:
    """Parse JSON from LLM response, tolerating think blocks, prose, and fences."""

    def _try_json(candidate: str) -> dict[str, Any] | None:
        for attempt_text in (candidate, re.sub(r",\s*([}\]])", r"\1", candidate)):
            try:
                result = json.loads(attempt_text)
            except (json.JSONDecodeError, ValueError):
                continue
            if isinstance(result, dict):
                nested = result.get("card")
                if isinstance(nested, dict) and not any(k in result for k in ("title", "question", "problem_statement")):
                    return _normalize_parsed_llm_payload(nested)
                return _normalize_parsed_llm_payload(result)
        return None

    def _strip_fence(candidate: str) -> str:
        text = candidate.strip()
        if not text.startswith("```"):
            return text
        lines = text.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        while lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        return "\n".join(lines).strip()

    def _extract_first_object(candidate: str) -> str | None:
        start = candidate.find("{")
        if start < 0:
            return None
        depth = 0
        in_string = False
        escaped = False
        for index in range(start, len(candidate)):
            char = candidate[index]
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
                continue
            if char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    return candidate[start : index + 1]
        return None

    text = raw.strip()
    if not text:
        return None
    normalized = re.sub(
        r"<(?:mm:)?(?:think(?:ing)?|thought|reasoning)\b[^>]*>.*?</(?:mm:)?(?:think(?:ing)?|thought|reasoning)\s*>",
        " ",
        text,
        flags=re.IGNORECASE | re.DOTALL,
    )
    normalized = re.sub(
        r"</?(?:mm:)?(?:think(?:ing)?|thought|reasoning)\b[^>]*>",
        " ",
        normalized,
        flags=re.IGNORECASE | re.DOTALL,
    ).strip()

    if (direct := _try_json(normalized)) is not None:
        return direct
    unfenced = _strip_fence(normalized)
    if (fenced := _try_json(unfenced)) is not None:
        return fenced
    if "```" in normalized:
        for block in re.findall(r"```(?:json)?\s*([\s\S]*?)```", normalized, flags=re.IGNORECASE):
            if (parsed := _try_json(block.strip())) is not None:
                return parsed
    if first_object := _extract_first_object(unfenced):
        if (parsed := _try_json(first_object)) is not None:
            return parsed
    return None


def _validate_fields(data: dict[str, Any], required: tuple[str, ...]) -> bool:
    """Check that all required fields are present and non-empty."""
    for field in required:
        value = data.get(field)
        if value is None:
            return False
        if isinstance(value, str) and not value.strip():
            return False
        if isinstance(value, (list, dict)) and not value:
            return False
    return True
