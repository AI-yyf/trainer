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
from ....core.subject_taxonomy import classify_learning_subject
from .card_generator_card_fields import (
    _LLM_CARD_FIELD_MAP,
    _acceptance_criteria_for_payload,
    _indexed_file_practice_material,
)
from .card_rubric_builder import enrich_non_code_practice_card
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
    """True when a flashcard payload carries a valid text or structured answer key."""
    expected = data.get("expected_answer")
    if isinstance(expected, bool) or (isinstance(expected, str) and expected.strip()):
        return True
    options = data.get("options") if isinstance(data.get("options"), list) else data.get("choices")
    opts = [str(o).strip() for o in options if str(o or "").strip()] if isinstance(options, list) else []
    if opts:
        if _coerce_option_idx(data.get("correct_option_index"), opts) is not None:
            return True
        indices = data.get("correct_option_indices")
        if isinstance(indices, list) and any(_coerce_option_idx(x, opts) is not None for x in indices):
            return True
        order = data.get("correct_sort_order")
        if isinstance(order, list) and len(order) == len(opts):
            parsed = [_coerce_option_idx(x, opts) for x in order]
            if all(p is not None for p in parsed) and sorted(p for p in parsed if p is not None) == list(range(len(opts))):
                return True
    blanks = data.get("fill_blank_answers")
    if isinstance(blanks, dict) and any(str(v or "").strip() for v in blanks.values()):
        return True
    if isinstance(blanks, list) and any(str(v or "").strip() for v in blanks):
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
        if isinstance(fields.get("expected_answer"), bool):
            fields["expected_answer"] = "True" if fields["expected_answer"] else "False"
        opts = fields.get("options") if isinstance(fields.get("options"), list) else []
        blanks_raw = fields.get("fill_blank_answers")
        if isinstance(blanks_raw, list):
            fields["fill_blank_answers"] = {
                str(idx): str(val).strip() for idx, val in enumerate(blanks_raw) if str(val or "").strip()
            }
        elif isinstance(blanks_raw, dict):
            cleaned_b = {
                str(k).strip(): str(v).strip() for k, v in blanks_raw.items() if str(k).strip() and str(v or "").strip()
            }
            if cleaned_b and "0" not in cleaned_b and set(cleaned_b) == {str(i) for i in range(1, len(cleaned_b) + 1)}:
                cleaned_b = {str(int(k) - 1): v for k, v in cleaned_b.items()}
            fields["fill_blank_answers"] = cleaned_b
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
            else:
                fields.pop("correct_option_index", None)
            if coerced_indices:
                fields["correct_option_indices"] = coerced_indices
            raw_sort = fields.get("correct_sort_order")
            if isinstance(raw_sort, list):
                parsed_sort = [_coerce_option_idx(x, opts) for x in raw_sort]
                if len(parsed_sort) == len(opts) and all(x is not None for x in parsed_sort) and sorted(x for x in parsed_sort if x is not None) == list(range(len(opts))):
                    fields["correct_sort_order"] = [x for x in parsed_sort if x is not None]
                else:
                    fields.pop("correct_sort_order", None)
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
                    blanks_dict[k]
                    for k in sorted(
                        blanks_dict,
                        key=lambda v: (0, int(v), "") if (v.isascii() and v.isdigit()) else (1, 0, v),
                    )
                )
            elif resolved_mode == "sorting" and opts and isinstance(fields.get("correct_sort_order"), list):
                fields["expected_answer"] = " -> ".join(
                    opts[i] for i in fields["correct_sort_order"] if isinstance(i, int) and 0 <= i < len(opts)
                )
        if not str(fields.get("knowledge_type") or "").strip():
            subject_info = classify_learning_subject(
                fields.get("focus_area", ""), fields.get("target_skill", ""), fields.get("question", ""), fields.get("context", ""),
            )
            fields["knowledge_type"] = "engineering_concept" if subject_info.family == "code" else "domain_concept"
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
        fields["acceptance_criteria"] = _acceptance_criteria_for_payload(fields, context, card_type=card_type)
    try:
        card = TrainingCardCandidateSnapshot(**fields)
        return enrich_non_code_practice_card(card, context=context, raw_data=normalized_data)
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


def _strip_reasoning_tags(text: str) -> str:
    cleaned = re.sub(
        r"<(?:mm:)?(?:think(?:ing)?|thought|reasoning)\b[^>]*>.*?</(?:mm:)?(?:think(?:ing)?|thought|reasoning)\s*>",
        " ", text, flags=re.IGNORECASE | re.DOTALL,
    )
    cleaned = re.sub(
        r"<(?:mm:)?(?:think(?:ing)?|thought|reasoning)\b[^>]*>.*$",
        " ", cleaned, flags=re.IGNORECASE | re.DOTALL,
    )
    return re.sub(r"</(?:mm:)?(?:think(?:ing)?|thought|reasoning)\s*>", " ", cleaned, flags=re.IGNORECASE).strip()


def _parse_json_candidates(raw: str) -> Any:
    normalized = _strip_reasoning_tags(raw.strip())
    if not normalized:
        return None
    blocks = [normalized]
    if normalized.startswith("```"):
        lines = normalized.splitlines()[1:]
        while lines and lines[-1].strip() == "```":
            lines.pop()
        blocks.append("\n".join(lines).strip())
    if "```" in normalized:
        blocks.extend(b.strip() for b in re.findall(r"```(?:json)?\s*([\s\S]*?)```", normalized, flags=re.IGNORECASE))
    for blk in blocks:
        for text_try in (blk, re.sub(r",\s*([}\]])(?=(?:[^\"\\]|\\.|\"(?:\\.|[^\"\\])*\")*$)", r"\1", blk)):
            try:
                return json.loads(text_try)
            except (json.JSONDecodeError, ValueError):
                continue
    return None


def parse_llm_cards(raw: str) -> list[dict[str, Any]]:
    """Parse one or more card objects from an LLM JSON response."""
    parsed = _parse_json_candidates(raw)
    if isinstance(parsed, list):
        return [_normalize_parsed_llm_payload(item) for item in parsed if isinstance(item, dict)]
    if isinstance(parsed, dict):
        if isinstance(parsed.get("cards"), list):
            return [_normalize_parsed_llm_payload(item) for item in parsed["cards"] if isinstance(item, dict)]
        nested = parsed.get("card")
        if isinstance(nested, dict) and not any(k in parsed for k in ("title", "question", "problem_statement")):
            return [_normalize_parsed_llm_payload(nested)]
        return [_normalize_parsed_llm_payload(parsed)]
    single = _parse_llm_json(raw)
    return [single] if single is not None else []


def _parse_llm_json(raw: str) -> dict[str, Any] | None:
    """Parse JSON from LLM response, tolerating think blocks, prose, and fences."""
    def _try_json(candidate: str) -> dict[str, Any] | None:
        try:
            result = json.loads(candidate)
        except (json.JSONDecodeError, ValueError):
            return None
        if isinstance(result, dict):
            nested = result.get("card")
            if isinstance(nested, dict) and not any(k in result for k in ("title", "question", "problem_statement")):
                return _normalize_parsed_llm_payload(nested)
            return _normalize_parsed_llm_payload(result)
        return None
    def _extract_first_object(candidate: str) -> str | None:
        start = candidate.find("{")
        if start < 0:
            return None
        depth, in_string, escaped = 0, False, False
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
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    return candidate[start : index + 1]
        return None
    normalized = _strip_reasoning_tags(raw.strip())
    if not normalized:
        return None
    parsed = _parse_json_candidates(normalized)
    if isinstance(parsed, dict):
        if isinstance(parsed.get("cards"), list) and parsed["cards"] and isinstance(parsed["cards"][0], dict):
            return _normalize_parsed_llm_payload(parsed["cards"][0])
        nested = parsed.get("card")
        if isinstance(nested, dict) and not any(k in parsed for k in ("title", "question", "problem_statement")):
            return _normalize_parsed_llm_payload(nested)
        return _normalize_parsed_llm_payload(parsed)
    if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
        return _normalize_parsed_llm_payload(parsed[0])
    if (first_object := _extract_first_object(normalized)) is not None:
        return _try_json(first_object)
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
