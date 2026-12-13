"""Stage-material prompt construction and payload validation.

Builds the single JSON request that covers all four material kinds, and
validates whatever the model returns.
"""

from __future__ import annotations

from typing import Any

_MAX_MATERIALS = 6
_MATERIAL_MAX_TOKENS = 4096
_DEFAULT_MATERIAL_LANGUAGE = "zh-CN"

# kind -> TeachingKnowledgeAsset text field that carries the full content.
_CONTENT_FIELD_BY_KIND: dict[str, str] = {
    "study_guide": "concept_card",
    "cheat_sheet": "exercise_seed",
    "exercise_set": "exercise_seed",
    "code_examples": "example",
}

_STAGE_MATERIAL_SYSTEM_PROMPT = (
    "You are a learning designer composing materials for one stage of a learning plan. "
    "Ground every material in the stage goal, outcomes, and exercises, the learner profile "
    "summary, and the provided indexed resource titles and teaching asset hints. Never cite "
    "a resource that was not provided.\n"
    "\n"
    "Respond with ONLY one JSON object, no prose and no code fences, shaped exactly like:\n"
    '{"materials": [{"kind": "<kind>", "title": "...", "summary": "...", "content": "...", '
    '"sources": ["..."]}]}\n'
    "Rules:\n"
    "- kind must be one of: study_guide, cheat_sheet, exercise_set, code_examples.\n"
    "- Include exactly one material for each of the four kinds.\n"
    "- content carries the full material text in markdown; summary is a one-sentence description.\n"
    "- sources lists the provided resource titles, teaching assets, or plan artifacts each "
    "material draws on."
)

_ZH_FALLBACK_LABELS: dict[str, str] = {
    "study_guide": "学习指南",
    "cheat_sheet": "速查表",
    "exercise_set": "练习集",
    "code_examples": "示例代码",
}

_EN_FALLBACK_LABELS: dict[str, str] = {
    "study_guide": "Study guide",
    "cheat_sheet": "Cheat sheet",
    "exercise_set": "Exercise set",
    "code_examples": "Code examples",
}


def _prefers_chinese(language: str | None) -> bool:
    return bool((language or "").strip().lower().startswith("zh"))


def _localized_text(english: str, chinese: str, language: str | None) -> str:
    return chinese if _prefers_chinese(language) else english


def _build_materials_user_prompt(
    *,
    plan_title: str,
    stage_title: str,
    stage_goal: str,
    stage_outcomes: list[str],
    stage_exercises: list[str],
    focus_area: str,
    profile_summary: str,
    indexed_resource_titles: list[str],
    teaching_asset_hints: list[str],
    language: str,
    research_hints: list[str] | None = None,
) -> str:
    lines = [
        f"Plan: {plan_title.strip() or '(untitled plan)'}",
        f"Stage: {stage_title.strip() or '(untitled stage)'}",
        f"Stage goal: {stage_goal.strip() or '(not provided)'}",
    ]
    if focus_area.strip():
        lines.append(f"Focus area: {focus_area.strip()}")
    lines.append("Stage outcomes:")
    lines.extend(f"- {outcome.strip()}" for outcome in stage_outcomes if outcome.strip())
    lines.append("Stage exercises:")
    lines.extend(f"- {exercise.strip()}" for exercise in stage_exercises if exercise.strip())
    lines.append(f"Learner profile summary: {profile_summary.strip() or '(not provided)'}")
    lines.append("Indexed resource titles available for grounding:")
    lines.extend(f"- {title.strip()}" for title in indexed_resource_titles if title.strip())
    lines.append("Existing teaching asset hints:")
    lines.extend(f"- {hint.strip()}" for hint in teaching_asset_hints if hint.strip())
    prep_hints = [hint for hint in (research_hints or []) if hint.strip()]
    if prep_hints:
        lines.append("Background preparation collected for this stage (use as grounding, prefer over inventing sources):")
        lines.extend(f"- {hint.strip()}" for hint in prep_hints)
    lines.append(f"Language: write every title, summary, content, and source note in {language}.")
    return "\n".join(lines)


def _extract_valid_materials(data: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Validate raw LLM materials: known kind, non-empty title and content, capped."""
    if not isinstance(data, dict):
        return []
    raw_materials = data.get("materials")
    if not isinstance(raw_materials, list):
        return []
    valid: list[dict[str, Any]] = []
    for item in raw_materials:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").strip()
        title = str(item.get("title") or "").strip()
        content = str(item.get("content") or "").strip()
        if kind not in _CONTENT_FIELD_BY_KIND or not title or not content:
            continue
        valid.append(item)
        if len(valid) >= _MAX_MATERIALS:
            break
    return valid


