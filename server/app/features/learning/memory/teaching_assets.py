"""Teaching-asset catalog facade: reflection/outcome recorders and the general asset entry."""

from __future__ import annotations

from ....core.models import (
    TeachingKnowledgeAsset,
)
from .teaching_assets_effectiveness import TeachingAssetCatalogEffectiveness


class TeachingAssetCatalog(TeachingAssetCatalogEffectiveness):

    def record_teaching_assets_from_reflection(
        self,
        workspace_id: str | None,
        *,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        review_note: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        cleaned_focus = (focus_area or "").strip()
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_review_note = (review_note or "").strip()
        if not (cleaned_focus or cleaned_summary or cleaned_next_step or cleaned_review_note):
            return []
        title_anchor = cleaned_focus or scenario or "coach-reflection"
        assets: list[TeachingKnowledgeAsset] = []
        scope = "general" if scenario in {"principle", "review"} and not cleaned_focus else "project"
        if cleaned_summary:
            assets.append(
                TeachingKnowledgeAsset(
                    kind="concept_card",
                    scope=scope,
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · reflection",
                    summary=cleaned_summary,
                    concept_card=cleaned_summary,
                    explanation_recipe=cleaned_next_step or cleaned_summary,
                    why_it_matters=cleaned_review_note or cleaned_next_step or cleaned_summary,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="reflection",
                    source_key=f"reflection::{resolved_workspace_id}::{scenario}::{cleaned_focus or title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_next_step, cleaned_review_note] if cleaned_review_note else [cleaned_next_step],
                    evidence_snippets=[cleaned_summary, cleaned_next_step, cleaned_review_note],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, "reflection"],
                    source_summary=cleaned_review_note or cleaned_next_step or cleaned_summary,
                    tags=["reflection", scenario],
                    trust_score=0.55,
                )
            )
        if cleaned_review_note:
            assets.append(
                TeachingKnowledgeAsset(
                    kind="common_pitfall",
                    scope="project",
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · pitfall",
                    summary=cleaned_review_note,
                    common_pitfall=cleaned_review_note,
                    explanation_recipe=cleaned_next_step or cleaned_summary,
                    why_it_matters=cleaned_summary or cleaned_next_step or cleaned_review_note,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="reflection",
                    source_key=f"reflection-pitfall::{resolved_workspace_id}::{scenario}::{cleaned_focus or title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_review_note],
                    evidence_snippets=[cleaned_review_note, cleaned_summary, cleaned_next_step],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, "pitfall"],
                    source_summary=cleaned_review_note,
                    tags=["reflection", "pitfall"],
                    trust_score=0.6,
                )
            )
        return [self._save_teaching_asset(resolved_workspace_id, asset) for asset in assets]

    def record_teaching_assets_from_learning_outcome(
        self,
        workspace_id: str | None,
        *,
        scenario: str,
        focus_area: str | None,
        outcome: str,
        summary: str,
        next_step: str,
        checks: list[str] | None = None,
        verified_result: str | None = None,
        blocked_reason: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        cleaned_focus = (focus_area or "").strip()
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_verified = (verified_result or "").strip()
        cleaned_blocker = (blocked_reason or "").strip()
        normalized_outcome = outcome.strip().lower()
        title_anchor = cleaned_focus or scenario or normalized_outcome or "learning-outcome"
        assets: list[TeachingKnowledgeAsset] = []
        success_outcomes = {"code_landed", "tests_passed", "concept_answered_correctly"}

        if normalized_outcome in success_outcomes and (cleaned_verified or cleaned_summary):
            assets.append(
                TeachingKnowledgeAsset(
                    kind="implementation_pattern",
                    scope="project",
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · verified pattern",
                    summary=cleaned_verified or cleaned_summary,
                    implementation_pattern=cleaned_verified or cleaned_summary,
                    explanation_recipe=cleaned_next_step or cleaned_verified or cleaned_summary,
                    why_it_matters=(
                        "This pattern already produced a verified result and should be reused before widening scope."
                    ),
                    example="; ".join(item.strip() for item in (checks or []) if item and item.strip()) or cleaned_verified,
                    anti_pattern=cleaned_blocker,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="learning_outcome",
                    source_key=f"learning-pattern::{resolved_workspace_id}::{scenario}::{title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_summary, cleaned_next_step] if cleaned_next_step else [cleaned_summary],
                    evidence_snippets=[
                        cleaned_verified or cleaned_summary,
                        "; ".join(item.strip() for item in (checks or []) if item and item.strip()),
                        cleaned_blocker,
                    ],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, normalized_outcome, "verified-pattern"],
                    source_summary=cleaned_verified or cleaned_summary,
                    tags=["learning-outcome", "verified-pattern", scenario or normalized_outcome],
                    trust_score=0.74 if cleaned_verified else 0.68,
                )
            )

        if normalized_outcome == "concept_answered_correctly" and (cleaned_summary or cleaned_next_step):
            assets.append(
                TeachingKnowledgeAsset(
                    kind="explanation_recipe",
                    scope="personal",
                    workspace_id=resolved_workspace_id,
                    title=f"{title_anchor} · explanation recipe",
                    summary=cleaned_summary or cleaned_next_step,
                    explanation_recipe=cleaned_summary or cleaned_next_step,
                    why_it_matters="This explanation worked well enough for the learner to explain the concept back.",
                    example=cleaned_next_step or cleaned_summary,
                    focus_area=cleaned_focus or title_anchor,
                    scenario=scenario,
                    origin="learning_outcome",
                    source_key=f"learning-explanation::{resolved_workspace_id}::{scenario}::{title_anchor}".lower(),
                    source_ids=[],
                    source_fragments=[cleaned_summary, cleaned_next_step] if cleaned_next_step else [cleaned_summary],
                    evidence_snippets=[cleaned_summary, cleaned_next_step],
                    retrieval_hints=[cleaned_focus or title_anchor, scenario, normalized_outcome, "explanation"],
                    source_summary=cleaned_summary or cleaned_next_step,
                    tags=["learning-outcome", "explanation", scenario or normalized_outcome],
                    trust_score=0.7,
                )
            )

        return [self._save_teaching_asset(resolved_workspace_id, asset) for asset in assets]

    def record_general_teaching_asset(
        self,
        workspace_id: str | None,
        *,
        title: str,
        summary: str,
        explanation_recipe: str = "",
        why_it_matters: str = "",
        source_ids: list[str] | None = None,
        source_fragments: list[str] | None = None,
        tags: list[str] | None = None,
        focus_area: str = "",
        scenario: str = "",
    ) -> TeachingKnowledgeAsset | None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        cleaned_summary = summary.strip()
        cleaned_explanation = explanation_recipe.strip()
        if not cleaned_summary and not cleaned_explanation:
            return None
        asset = TeachingKnowledgeAsset(
            kind="implementation_pattern" if cleaned_explanation else "concept_card",
            scope="general",
            workspace_id="__global__",
            title=title,
            summary=cleaned_summary or cleaned_explanation,
            concept_card=cleaned_summary if not cleaned_explanation else "",
            implementation_pattern=cleaned_explanation,
            explanation_recipe=cleaned_explanation,
            why_it_matters=why_it_matters.strip() or cleaned_summary,
            focus_area=focus_area.strip() or title,
            scenario=scenario.strip() or "general",
            origin="learning_outcome",
            source_key=f"general::{resolved_workspace_id}::{title}".lower(),
            source_ids=list(source_ids or []),
            source_fragments=list(source_fragments or []),
            evidence_snippets=[cleaned_summary, cleaned_explanation, why_it_matters.strip()],
            retrieval_hints=[focus_area.strip() or title, scenario.strip() or "general", *(tags or [])[:3]],
            source_summary=why_it_matters.strip() or cleaned_summary or cleaned_explanation,
            tags=list(tags or []) or ["general"],
            trust_score=0.72,
        )
        return self._save_teaching_asset(resolved_workspace_id, asset)
