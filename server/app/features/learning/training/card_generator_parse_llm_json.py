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


def _model_card_from_fields(
    data: dict[str, Any], context: CardGenerationContext, source: str, card_type: str,
) -> TrainingCardCandidateSnapshot:
    fields = {"card_type": card_type, **{key: data[key] for key in _LLM_CARD_FIELD_MAP if key in data}}
    skill = fields.get("target_skill")
    if isinstance(skill, str) and skill.strip().casefold() in {"unspecified", "unknown", "未指定", "未知"}:
        fields["target_skill"] = context.target_skill or fields.get("focus_area") or context.focus_area
    for name in (
        "api_hints", "constraints", "self_check", "grading_rubric", "rubric", "hint_ladder",
        "common_mistakes", "learner_deliverables", "verification_steps", "files_to_touch", "expected_symbols",
    ):
        items = fields.get(name)
        if isinstance(items, str):
            items = [items]
        if isinstance(items, list) and all(isinstance(item, str) for item in items):
            fields[name] = list(dict.fromkeys(item.strip() for item in items if item.strip()))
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


def _parse_llm_json(raw: str) -> dict[str, Any] | None:
    """Parse JSON from LLM response, tolerating think blocks, prose, and fences."""

    def _try_json(candidate: str) -> dict[str, Any] | None:
        try:
            result = json.loads(candidate)
        except (json.JSONDecodeError, ValueError):
            return None
        return result if isinstance(result, dict) else None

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
    normalized = re.sub(r"<think\b[^>]*>.*?</think\s*>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    normalized = re.sub(r"</?think\b[^>]*>", " ", normalized, flags=re.IGNORECASE | re.DOTALL).strip()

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
