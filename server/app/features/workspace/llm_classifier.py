"""LLM-refined classification: prompt build, response parse, async entry point."""
from __future__ import annotations

import json
import logging
from typing import Any

from ...core.models import FirstLookSummary
from .heuristic_classifier import classify_heuristic
from .heuristic_localization import _llm_response_language_instruction, _localize_heuristic_summary

logger = logging.getLogger(__name__)


async def classify_with_llm(
    folder_path: str,
    provider_service: Any,
    *,
    heuristic_result: FirstLookSummary | None = None,
    response_language: str | None = None,
) -> FirstLookSummary:
    """Classify a folder using heuristic + LLM refinement.

    Falls back to heuristic if LLM call fails.
    """
    base = (
        _localize_heuristic_summary(heuristic_result, response_language)
        if heuristic_result is not None
        else classify_heuristic(folder_path, response_language=response_language)
    )

    if not provider_service or not provider_service.has_api_key:
        return base

    prompt = _build_llm_prompt(folder_path, base, response_language)
    try:
        response = await provider_service.chat_completion(
            messages=[{"role": "user", "content": prompt}],
            temperature=0.2,
            max_tokens=800,
        )
        return _parse_llm_response(base, response)
    except Exception as exc:
        logger.debug("Workspace LLM classification refinement failed, using heuristic base: %s", exc)
        return base


def _build_llm_prompt(
    folder_path: str,
    heuristic_result: FirstLookSummary,
    response_language: str | None,
) -> str:
    lang_note = _llm_response_language_instruction(response_language)
    return f"""You are a project context classifier. Given a heuristic classification of a folder, refine it.

Folder path: {folder_path}
Heuristic classification:
- folder_role: {heuristic_result.folder_role}
- project_type_guess: {heuristic_result.project_type_guess}
- confidence: {heuristic_result.confidence}
- why_this_guess: {heuristic_result.why_this_guess}
- entry_points: {heuristic_result.entry_points}
- directory_anchors: {heuristic_result.directory_anchors}
- core_modules_or_materials: {heuristic_result.core_modules_or_materials}

Return a JSON object with these exact fields:
{{
  "folder_role": one of ["empty_new_project", "existing_engineering", "algorithm_model", "idea_scratchpad", "learning_materials", "mixed_uncertain"],
  "project_type_guess": one of ["web_app", "api_service", "cli_tool", "library_package", "ml_model", "notebook_research", "mobile_app", "desktop_app", "embedded_iot", "data_pipeline", "monorepo", "documentation", "game", "config_dotfiles", "unknown"],
  "confidence": float 0.0 to 1.0,
  "why_this_guess": "string explanation",
  "risk_zones": ["string", ...],
  "training_opportunities": ["string", ...],
  "unknowns": ["string", ...],
  "recommended_next_step": "string"
}}

{lang_note}
Write every human-readable string value in that language. Keep JSON field names, enum values,
file paths, package names, and code identifiers unchanged.
Return ONLY the JSON object, no markdown fences."""


def _parse_llm_response(base: FirstLookSummary, response: Any) -> FirstLookSummary:
    """Parse LLM JSON response and merge with heuristic base."""
    content = ""
    if isinstance(response, dict):
        choices = response.get("choices", [])
        if choices and isinstance(choices[0], dict):
            message = choices[0].get("message", {})
            content = str(message.get("content", "")).strip()
    elif isinstance(response, str):
        content = response.strip()
    else:
        return base

    # Strip markdown fences
    if content.startswith("```"):
        lines = content.split("\n")
        content = "\n".join(lines[1:])
        if content.endswith("```"):
            content = content[:-3]
        content = content.strip()

    try:
        parsed = json.loads(content)
    except (json.JSONDecodeError, ValueError):
        base.classification_method = "heuristic"
        return base

    if not isinstance(parsed, dict):
        base.classification_method = "heuristic"
        return base

    valid_roles = {
        "empty_new_project",
        "existing_engineering",
        "algorithm_model",
        "idea_scratchpad",
        "learning_materials",
        "mixed_uncertain",
    }
    valid_types = {
        "web_app", "api_service", "cli_tool", "library_package",
        "ml_model", "notebook_research", "mobile_app", "desktop_app",
        "embedded_iot", "data_pipeline", "monorepo", "documentation",
        "game", "config_dotfiles", "unknown",
    }

    folder_role = parsed.get("folder_role", base.folder_role)
    if folder_role not in valid_roles:
        folder_role = base.folder_role

    project_type_guess = parsed.get("project_type_guess", base.project_type_guess)
    if project_type_guess not in valid_types:
        project_type_guess = base.project_type_guess

    confidence = parsed.get("confidence", base.confidence)
    try:
        confidence = float(confidence)
        confidence = max(0.0, min(1.0, confidence))
    except (TypeError, ValueError):
        confidence = base.confidence

    def _str_list(key: str) -> list[str]:
        raw = parsed.get(key, [])
        if not isinstance(raw, list):
            return []
        return [str(item) for item in raw if isinstance(item, (str, int, float))][:6]

    return FirstLookSummary(
        folder_role=folder_role,
        project_type_guess=project_type_guess,
        subject_family=base.subject_family,
        confidence=round(confidence, 2),
        why_this_guess=str(parsed.get("why_this_guess", base.why_this_guess)),
        entry_points=base.entry_points,
        directory_anchors=base.directory_anchors,
        core_modules_or_materials=base.core_modules_or_materials,
        risk_zones=_str_list("risk_zones") or base.risk_zones,
        training_opportunities=_str_list("training_opportunities") or base.training_opportunities,
        unknowns=_str_list("unknowns") or base.unknowns,
        recommended_next_step=str(parsed.get("recommended_next_step", base.recommended_next_step)),
        classification_method="llm_enhanced",
    )
