"""Localization helpers for heuristic copy and LLM language instructions."""
from __future__ import annotations

from ...core.models import FirstLookSummary
from .heuristic_copy import _HEURISTIC_SUMMARY_COPY

_HEURISTIC_RISK_KEYS = {
    "Database migrations present — schema changes need caution.": "risk.migrations",
    "No test files detected — unverified codebase.": "risk.no_tests",
    "node_modules present — dependency tree may be stale.": "risk.node_modules",
    "Model artifacts present — verify before retraining.": "risk.model_artifacts",
    "Folder classification uncertain — manual review recommended.": "risk.uncertain",
}

_HEURISTIC_OPPORTUNITY_KEYS = {
    "Fresh start — ideal for guided project scaffolding.": "opportunity.fresh_start",
    "Turn scattered ideas into a structured implementation plan.": "opportunity.ideas",
    "Extract practice exercises from learning materials.": "opportunity.materials",
    "Add first tests to existing code — high training value.": "opportunity.first_tests",
    "Practice API design or endpoint implementation.": "opportunity.api",
    "Practice library interface design and documentation.": "opportunity.library",
    "Practice model evaluation and hyperparameter tuning.": "opportunity.model",
    "Clarify the folder purpose first, then pick a training lane.": "opportunity.clarify",
}

_HEURISTIC_UNKNOWN_KEYS = {
    "Provided path is a file, not a directory.": "unknown.not_directory",
    "Exact purpose of this folder is unclear.": "unknown.purpose",
    "No dependency manifest — tech stack may be implicit.": "unknown.no_manifest",
    "No recognized source-code extensions found.": "unknown.no_source",
}


def _heuristic_summary_language(response_language: str | None) -> str | None:
    normalized = str(response_language or "").strip().lower().replace("_", "-")
    language = normalized.split("-", maxsplit=1)[0]
    return language if language in _HEURISTIC_SUMMARY_COPY else None


_LLM_RESPONSE_LANGUAGE_INSTRUCTIONS = {
    "zh": "Respond in Simplified Chinese (zh-CN).",
    "en": "Respond in English (en-US).",
    "es": "Respond in Spanish (es-ES).",
    "fr": "Respond in French (fr-FR).",
    "de": "Respond in German (de-DE).",
    "ja": "Respond in Japanese (ja-JP).",
    "ko": "Respond in Korean (ko-KR).",
    "pt": "Respond in Brazilian Portuguese (pt-BR).",
}


def _llm_response_language_instruction(response_language: str | None) -> str:
    language = _heuristic_summary_language(response_language)
    return _LLM_RESPONSE_LANGUAGE_INSTRUCTIONS.get(
        language or "",
        _LLM_RESPONSE_LANGUAGE_INSTRUCTIONS["en"],
    )


def _localize_heuristic_summary(
    summary: FirstLookSummary,
    response_language: str | None,
) -> FirstLookSummary:
    language = _heuristic_summary_language(response_language)
    if language is None:
        return summary

    copy = _HEURISTIC_SUMMARY_COPY[language]
    is_missing_path = summary.why_this_guess.startswith("Path does not exist: ")
    is_not_directory = summary.why_this_guess.startswith("Path is not a directory: ")
    if is_missing_path:
        why_this_guess = copy["why.path_missing"].format(
            path=summary.why_this_guess.removeprefix("Path does not exist: ")
        )
    elif is_not_directory:
        why_this_guess = copy["why.not_directory"].format(
            path=summary.why_this_guess.removeprefix("Path is not a directory: ")
        )
    else:
        why_this_guess = copy.get(f"why.{summary.folder_role}", copy["why.default"])

    def localize_unknown(item: str) -> str:
        if item.startswith("Path ") and item.endswith(" does not exist."):
            path = item.removeprefix("Path ").removesuffix(" does not exist.")
            return copy["unknown.path_missing"].format(path=path)
        return copy.get(_HEURISTIC_UNKNOWN_KEYS.get(item, ""), copy["unknown.default"])

    if is_missing_path:
        next_step_key = "next.path_missing"
    elif is_not_directory:
        next_step_key = "next.not_directory"
    elif summary.folder_role == "existing_engineering":
        next_step_key = (
            "next.existing_engineering_high"
            if summary.confidence >= 0.7
            else "next.existing_engineering_low"
        )
    else:
        next_step_key = f"next.{summary.folder_role}"

    return summary.model_copy(
        update={
            "why_this_guess": why_this_guess,
            "risk_zones": [
                copy.get(_HEURISTIC_RISK_KEYS.get(item, ""), copy["risk.default"])
                for item in summary.risk_zones
            ],
            "training_opportunities": [
                copy.get(_HEURISTIC_OPPORTUNITY_KEYS.get(item, ""), copy["opportunity.default"])
                for item in summary.training_opportunities
            ],
            "unknowns": [localize_unknown(item) for item in summary.unknowns],
            "recommended_next_step": copy.get(next_step_key, copy["next.default"]),
        }
    )
