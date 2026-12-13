"""StageMaterialComposer — one LLM call per stage.

Asks once for all four material kinds, retries once at a higher
temperature, then falls back deterministically. The composer never raises:
callers always receive a usable list of assets.
"""

from __future__ import annotations

import logging
from typing import Any

from ....core.models import (
    TeachingKnowledgeAsset,
)
from ....features.learning.training.card_generator import _parse_llm_json
from .material_asset import _asset_from_material, _fallback_asset
from .material_prompt import (
    _CONTENT_FIELD_BY_KIND,
    _DEFAULT_MATERIAL_LANGUAGE,
    _MATERIAL_MAX_TOKENS,
    _STAGE_MATERIAL_SYSTEM_PROMPT,
    _build_materials_user_prompt,
    _extract_valid_materials,
)

logger = logging.getLogger(__name__)

class StageMaterialComposer:
    """Bounded stage-material generation with a deterministic fallback."""

    def __init__(self, provider_service: Any | None = None, event_ledger: Any | None = None) -> None:
        self._provider = provider_service
        self._event_ledger = event_ledger

    async def compose_stage_materials(
        self,
        *,
        workspace_id: str,
        plan_title: str,
        stage_id: str,
        stage_title: str,
        stage_goal: str,
        stage_outcomes: list[str],
        stage_exercises: list[str],
        focus_area: str = "",
        profile_summary: str = "",
        indexed_resource_titles: list[str] | None = None,
        teaching_asset_hints: list[str] | None = None,
        research_hints: list[str] | None = None,
        response_language: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        language = (response_language or _DEFAULT_MATERIAL_LANGUAGE).strip()
        resource_titles = [title for title in (indexed_resource_titles or []) if title.strip()]
        asset_hints = [hint for hint in (teaching_asset_hints or []) if hint.strip()]
        prep_hints = [hint for hint in (research_hints or []) if hint.strip()]
        outcomes = [outcome for outcome in stage_outcomes if outcome.strip()]
        exercises = [exercise for exercise in stage_exercises if exercise.strip()]

        materials: list[dict[str, Any]] = []
        generation_source = "deterministic_fallback"
        if self._provider is not None:
            messages = [
                {"role": "system", "content": _STAGE_MATERIAL_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": _build_materials_user_prompt(
                        plan_title=plan_title,
                        stage_title=stage_title,
                        stage_goal=stage_goal,
                        stage_outcomes=outcomes,
                        stage_exercises=exercises,
                        focus_area=focus_area,
                        profile_summary=profile_summary,
                        indexed_resource_titles=resource_titles,
                        teaching_asset_hints=asset_hints,
                        research_hints=prep_hints,
                        language=language,
                    ),
                },
            ]
            for attempt, temperature in ((1, 0.7), (2, 0.9)):
                try:
                    raw = await self._provider.chat_completion(
                        messages,
                        temperature=temperature,
                        max_tokens=_MATERIAL_MAX_TOKENS,
                    )
                    materials = _extract_valid_materials(_parse_llm_json(raw))
                except Exception:
                    logger.warning(
                        "Stage material LLM attempt %s failed for stage=%s",
                        attempt,
                        stage_id,
                        exc_info=True,
                    )
                    materials = []
                if materials:
                    generation_source = "llm" if attempt == 1 else "llm_retry"
                    break

        if materials:
            assets = [
                _asset_from_material(
                    material,
                    workspace_id=workspace_id,
                    stage_id=stage_id,
                    focus_area=focus_area,
                )
                for material in materials
            ]
        else:
            fallback_outcomes = outcomes or (
                [stage_goal.strip() or stage_title.strip()] if (stage_goal or stage_title).strip() else []
            )
            assets = [
                _fallback_asset(
                    kind,
                    workspace_id=workspace_id,
                    stage_id=stage_id,
                    stage_title=stage_title,
                    stage_goal=stage_goal,
                    outcomes=fallback_outcomes,
                    exercises=exercises,
                    focus_area=focus_area,
                    language=language,
                )
                for kind in _CONTENT_FIELD_BY_KIND
            ]

        self._record_generation_event(
            assets=assets,
            workspace_id=workspace_id,
            stage_id=stage_id,
            stage_title=stage_title,
            plan_title=plan_title,
            generation_source=generation_source,
        )
        return assets

    def _record_generation_event(
        self,
        *,
        assets: list[TeachingKnowledgeAsset],
        workspace_id: str,
        stage_id: str,
        stage_title: str,
        plan_title: str,
        generation_source: str,
    ) -> None:
        if self._event_ledger is None:
            return
        try:
            self._event_ledger.record_event(
                "stage_material_generated",
                actor="system",
                scope="pedagogy",
                project_id=workspace_id,
                source_chain=["stage_material_composer", generation_source],
                payload_ref={
                    "plan_title": plan_title,
                    "stage_id": stage_id,
                    "stage_title": stage_title,
                    "generation_source": generation_source,
                    "material_count": len(assets),
                },
                before_state_ref={},
                after_state_ref={"asset_ids": [asset.id for asset in assets]},
                reversibility="reversible",
                audit_note=(
                    f"Composed {len(assets)} stage materials ({generation_source}) "
                    f"for stage '{stage_title}'"
                ),
            )
        except Exception:
            logger.warning("Failed to record stage_material_generated event", exc_info=True)


