"""card_templates helpers: _ZH_CARD_PROSE_FIELDS, _PROJECT_CARD_CORE_PROSE, _ZH_CARD_TECHNICAL_WORDS, _CARD_LANGUAGE_MARKERS, _FALLBACK_SCALAR_FIELDS, _FALLBACK_LIST_FIELDS, _contains_chinese_text, _is_short_technical_card_text."""

from __future__ import annotations

import re
from typing import Any

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from .card_templates_apply_context_pedagogy import (
    _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS as _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS,
)
from .card_templates_apply_context_pedagogy import (
    _CARD_STREAM_IDLE_TIMEOUT_SECONDS as _CARD_STREAM_IDLE_TIMEOUT_SECONDS,
)
from .card_templates_apply_context_pedagogy import _SOURCE_MAP as _SOURCE_MAP
from .card_templates_apply_context_pedagogy import (
    CardGenerationProviderFailure as CardGenerationProviderFailure,
)
from .card_templates_apply_context_pedagogy import (
    CardGenerationStreamError as CardGenerationStreamError,
)
from .card_templates_apply_context_pedagogy import (
    CardGenerationStreamEvent as CardGenerationStreamEvent,
)
from .card_templates_apply_context_pedagogy import (
    CardGenerationStreamInterrupted as CardGenerationStreamInterrupted,
)
from .card_templates_apply_context_pedagogy import (
    _apply_context_pedagogy_controls as _apply_context_pedagogy_controls,
)
from .card_templates_apply_context_pedagogy import _localized_8 as _localized_8
from .card_templates_apply_context_pedagogy import (
    _provider_failure_reason as _provider_failure_reason,
)
from .card_templates_explicit_card_fallback import (
    _EXPLICIT_CARD_FALLBACK_COPY as _EXPLICIT_CARD_FALLBACK_COPY,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_CATALOG as _GUIDED_SCENARIO_PACK_CATALOG,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_DEBUG as _GUIDED_SCENARIO_PACK_DEBUG,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_DEPENDENCY as _GUIDED_SCENARIO_PACK_DEPENDENCY,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_FUNCTION as _GUIDED_SCENARIO_PACK_FUNCTION,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_REMOTE as _GUIDED_SCENARIO_PACK_REMOTE,
)
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_RESOURCE as _GUIDED_SCENARIO_PACK_RESOURCE,
)
from .card_templates_explicit_card_fallback import (
    _RESOURCE_BLOCKING_FLAGS as _RESOURCE_BLOCKING_FLAGS,
)
from .card_templates_explicit_card_fallback import _WHY_NOW_MESSAGES as _WHY_NOW_MESSAGES
from .card_templates_explicit_card_fallback import (
    _WHY_NOW_MESSAGES_BY_LOCALE as _WHY_NOW_MESSAGES_BY_LOCALE,
)
from .card_templates_explicit_card_fallback import _WHY_NOW_MESSAGES_ZH as _WHY_NOW_MESSAGES_ZH
from .card_templates_explicit_card_fallback import _guided_pack_focus as _guided_pack_focus
from .card_templates_explicit_card_fallback import _guided_pack_skill as _guided_pack_skill
from .card_templates_flash_default_specs import (
    _derive_resource_trust_state as _derive_resource_trust_state,
)
from .card_templates_flash_default_specs import _ensure_flash_contract as _ensure_flash_contract
from .card_templates_flash_default_specs import _guided_fact_text as _guided_fact_text
from .card_templates_flash_default_specs import _practice_defaults as _practice_defaults
from .card_templates_flash_default_specs import (
    _resource_knowledge_evidence as _resource_knowledge_evidence,
)
from .card_templates_match_guided_scenario import (
    _match_guided_scenario_pack as _match_guided_scenario_pack,
)
from .card_templates_normalize_function_guidance import (
    _fallback_provenance_copy as _fallback_provenance_copy,
)
from .card_templates_normalize_function_guidance import _feedback_dict as _feedback_dict
from .card_templates_normalize_function_guidance import (
    _load_guided_scenario_pack_catalog as _load_guided_scenario_pack_catalog,
)
from .card_templates_normalize_function_guidance import _localized_string as _localized_string
from .card_templates_normalize_function_guidance import (
    _localized_string_list as _localized_string_list,
)
from .card_templates_normalize_function_guidance import _localized_text as _localized_text
from .card_templates_normalize_function_guidance import _localized_why_now as _localized_why_now
from .card_templates_normalize_function_guidance import (
    _normalize_function_guidance_card as _normalize_function_guidance_card,
)
from .card_templates_normalize_function_guidance import _prefers_chinese as _prefers_chinese
from .card_templates_normalize_function_guidance import _string_list as _string_list
from .card_templates_normalize_function_guidance import _subject_lane as _subject_lane

_ZH_CARD_PROSE_FIELDS = frozenset({
    "title", "why_now", "scenario", "problem_statement", "suggested_workspace_action",
    "deliverable", "self_check", "grading_rubric", "learner_deliverables",
    "verification_steps", "success_signal", "stuck_recovery", "reflection_prompt",
    "question", "expected_answer", "expected_answer_shape", "validation_method",
    "trainer_review_input", "rubric", "feedback", "common_mistakes",
    "return_with", "next_after_completion", "constraints",
})

_PROJECT_CARD_CORE_PROSE = frozenset({"title", "why_now", "scenario", "problem_statement", "deliverable"})

_ZH_CARD_TECHNICAL_ANSWER_FIELDS = frozenset({
    "expected_answer",
    "expected_answer_shape",
    "verification_steps",
    "constraints",
    "grading_rubric",
    "rubric",
    "validation_method",
    "trainer_review_input",
})

_ZH_CARD_TECHNICAL_WORDS = frozenset({
    "api", "protocol", "remote", "debug", "function", "hover", "signature",
    "definition", "references", "call", "site", "workspace", "file", "path",
    "vscode", "ssh", "wsl", "http", "https", "json", "python", "typescript",
    "javascript", "node", "terminal", "breakpoint", "exception", "stack", "trace",
    "pytest", "npm", "git", "sql", "html", "css", "cli", "async", "await",
    "true", "false", "null", "none", "ok", "get", "post", "put", "delete",
})

_CARD_LANGUAGE_MARKERS: dict[str, tuple[str, ...]] = {
    "es-ES": (" el ", " la ", " los ", " las ", " una ", " para ", " con ", " que ", " del ", " por "),
    "fr-FR": (" le ", " la ", " les ", " une ", " des ", " pour ", " avec ", " dans ", " est ", " que "),
    "de-DE": (" der ", " die ", " das ", " eine ", " einen ", " und ", " mit ", " fuer ", " ist ", " nicht "),
    "pt-BR": (" uma ", " para ", " com ", " que ", " dos ", " das ", " nao ", " sobre ", " este ", " por "),
}

_FALLBACK_SCALAR_FIELDS: tuple[tuple[str, str], ...] = (
    ("why_now", "why_now"),
    ("scenario", "scenario"),
    ("problem_statement", "problem"),
    ("suggested_workspace_action", "action"),
    ("deliverable", "deliverable"),
    ("validation_method", "validation"),
    ("success_signal", "success"),
    ("stuck_recovery", "stuck"),
    ("reflection_prompt", "reflect"),
    ("return_with", "return"),
    ("next_after_completion", "next"),
)

_FALLBACK_LIST_FIELDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("api_hints", ("hint_1", "hint_2")),
    ("constraints", ("self_1", "self_2")),
    ("self_check", ("self_1", "self_2")),
    ("grading_rubric", ("rubric_1", "rubric_2")),
    ("learner_deliverables", ("deliverable_1", "deliverable_2")),
    ("verification_steps", ("verify_1", "verify_2")),
    ("common_mistakes", ("mistake",)),
)


def _contains_chinese_text(value: str) -> bool:
    return bool(re.search(r"[\u3400-\u9fff]", value))


def _is_short_technical_card_text(value: str) -> bool:
    normalized = value.strip()
    if not normalized or len(normalized) > 64:
        return False
    if re.fullmatch(r"[A-Za-z0-9_./:\\#@()[\]{}<>=+*,'\"`| -]+", normalized):
        if re.search(r"[!?]|\.\s+|\.$", normalized):
            return False
        words = re.findall(r"[A-Za-z]+(?:[-/][A-Za-z0-9]+)*", normalized.lower())
        return bool(words) and len(words) <= 6 and all(
            word in _ZH_CARD_TECHNICAL_WORDS or any(char.isdigit() for char in word)
            for word in words
        )
    return False


def _is_technical_snippet_text(value: str) -> bool:
    """Allow short code, formula, CLI command, or option-key answers in Chinese cards."""
    normalized = value.strip()
    if not normalized or len(normalized) > 120:
        return False
    if "`" in normalized:
        return True
    if re.fullmatch(r"[A-Ha-h][.)]?|\d+(?:\.\d+)?", normalized):
        return True
    if re.search(r"[_()[\]{}=<>*/\\+^$:]", normalized) and len(re.findall(r"[A-Za-z]{4,}", normalized)) <= 5:
        return True
    if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.-]{0,48}", normalized):
        return True
    return _is_short_technical_card_text(normalized)


def _is_zh_card_prose(value: object, *, allow_technical_snippet: bool = False) -> bool:
    if not isinstance(value, str):
        return True
    normalized = value.strip()
    if not normalized:
        return True
    if _contains_chinese_text(normalized) or _is_short_technical_card_text(normalized):
        return True
    return allow_technical_snippet and _is_technical_snippet_text(normalized)


def _iter_card_prose(value: object) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, list):
        return [text for item in value for text in _iter_card_prose(item)]
    if isinstance(value, dict):
        return [text for item in value.values() for text in _iter_card_prose(item)]
    return []


def _has_requested_locale_prose(data: dict[str, Any], language: str) -> bool:
    prose = " ".join(
        value.strip()
        for field in _ZH_CARD_PROSE_FIELDS
        for value in _iter_card_prose(data.get(field))
        if value.strip()
    ).lower()
    if not prose:
        return False
    if language == "ja-JP":
        return bool(re.search(r"[\u3040-\u30ff]", prose))
    if language == "ko-KR":
        return bool(re.search(r"[\uac00-\ud7af]", prose))
    normalized = (
        f" {prose.replace('ä', 'a').replace('ö', 'o').replace('ü', 'u').replace('ß', 'ss').replace('á', 'a').replace('é', 'e').replace('í', 'i').replace('ó', 'o').replace('ú', 'u').replace('ã', 'a').replace('ç', 'c')} "
    )
    markers = _CARD_LANGUAGE_MARKERS.get(language, ())
    hits = sum(marker in normalized for marker in markers)
    if hits >= 2:
        return True
    return hits >= 1 and len(prose) <= 80


def _has_expected_card_language(
    data: dict[str, Any], response_language: str | None, *, project_checks: bool = False,
) -> bool:
    """Reject learner-facing prose that contradicts the selected UI language."""
    if not response_language or response_language == "en-US":
        return True
    if response_language in _EXPLICIT_CARD_FALLBACK_COPY:
        return _has_requested_locale_prose(data, response_language)
    if not _prefers_chinese(response_language):
        return True
    has_any_zh = False
    for field in _PROJECT_CARD_CORE_PROSE if project_checks else _ZH_CARD_PROSE_FIELDS:
        value = data.get(field)
        if value is None:
            continue
        allow_tech = field in _ZH_CARD_TECHNICAL_ANSWER_FIELDS
        if isinstance(value, str):
            if _contains_chinese_text(value):
                has_any_zh = True
            if not _is_zh_card_prose(value, allow_technical_snippet=allow_tech):
                return False
        elif isinstance(value, list):
            if any(isinstance(item, str) and _contains_chinese_text(item) for item in value):
                has_any_zh = True
            if any(not _is_zh_card_prose(item, allow_technical_snippet=allow_tech) for item in value):
                return False
        elif isinstance(value, dict):
            if any(isinstance(item, str) and _contains_chinese_text(item) for item in value.values()):
                has_any_zh = True
            if any(not _is_zh_card_prose(item, allow_technical_snippet=allow_tech) for item in value.values()):
                return False
    return has_any_zh


def _localized_fallback_value(copy: dict[str, str], key: str, topic: str) -> str:
    return copy[key].format(topic=topic)


def _replace_mismatched_card_prose(
    card: TrainingCardCandidateSnapshot,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    """Keep a deterministic card usable when an LLM ignores a selected locale."""
    language = context.response_language
    copy = _EXPLICIT_CARD_FALLBACK_COPY.get(language or "")
    if not copy or _has_expected_card_language(card.model_dump(), language):
        return card

    topic = card.focus_area or card.target_skill or context.focus_area or context.target_skill or "topic"
    shared: dict[str, Any] = {
        field: _localized_fallback_value(copy, key, topic)
        for field, key in _FALLBACK_SCALAR_FIELDS
    }
    for field, keys in _FALLBACK_LIST_FIELDS:
        shared[field] = [_localized_fallback_value(copy, k, topic) for k in keys]
    shared["feedback"] = {
        "correct": _localized_fallback_value(copy, "correct", topic),
        "incorrect": _localized_fallback_value(copy, "incorrect", topic),
    }
    if card.card_type == "flash":
        return card.model_copy(
            update={
                **shared,
                "title": _localized_fallback_value(copy, "flash_title", topic),
                "question": _localized_fallback_value(copy, "question", topic),
                "context": _localized_fallback_value(copy, "flash_context", topic),
                "expected_answer": _localized_fallback_value(copy, "expected", topic),
                "hint_ladder": [
                    _localized_fallback_value(copy, "hint_1", topic),
                    _localized_fallback_value(copy, "hint_2", topic),
                ],
            }
        )
    return card.model_copy(
        update={
            **shared,
            "title": _localized_fallback_value(copy, "practice_title", topic),
            "question": "",
            "context": "",
            "expected_answer": "",
            "hint_ladder": [],
        }
    )
