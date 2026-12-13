"""LearningOutcomesCoordinator part 5/7: _outcome_profile, _learning_outcome_strategy_signal."""

from __future__ import annotations

from typing import Any
from uuid import uuid4

from ....core.workspace_plan_chrome import (
    localized_memory_text,
)
from .card_lifecycle import (
    _normalize_dependency_key,
)
from .outcomes_outcome_record import LearningOutcomesCoordinatorOutcomeRecord


class LearningOutcomesCoordinatorOutcomeProfile(LearningOutcomesCoordinatorOutcomeRecord):

    def _outcome_profile(
        self,
        state: Any,
        workspace_id: str | None,
        concepts: list[str],
        outcome: str,
        summary: str,
        checks: list[str] | None,
        missing_requirements: list[str] | None,
        action_type: str,
        repetition_count: int | None,
        focus_area: str | None,
        scenario: str | None,
        verified_result: str | None,
        blocked_reason: str | None,
        abandoned_reason: str | None,
        selected_teaching_asset_ids: list[str] | None,
        teaching_strategy_context: dict[str, str] | None,
        transfer_source_workspace_id: str | None,
        transfer_target_workspace_id: str | None,
        transfer_source_context: str | None,
        transfer_target_context: str | None,
        transfer_evidence_summary: str | None,
        verified_by_evaluator: bool,
        bind_evidence_to_current_plan: bool,
        assistance_level: str,
    ) -> None:
        abandoned_reason = state.abandoned_reason
        blocked_reason = state.blocked_reason
        focus_anchor = state.focus_anchor
        is_success = state.is_success
        normalized_checks = state.normalized_checks
        normalized_concepts = state.normalized_concepts
        normalized_outcome = state.normalized_outcome
        normalized_summary = state.normalized_summary
        repeated_failure = state.repeated_failure
        resolved_workspace_id = state.resolved_workspace_id
        should_promote_to_global = state.should_promote_to_global
        structured = state.structured
        profile = self._memory.repository.get_profile(resolved_workspace_id)
        preferred_libraries = {
            _normalize_dependency_key(item)
            for item in ((profile.preferred_libraries if profile else []) or [])
            if item
        }
        dependency_candidates = set(structured._dependency_mastery.keys())
        for concept in normalized_concepts:
            normalized_key = _normalize_dependency_key(concept)
            if normalized_key not in preferred_libraries and normalized_key not in dependency_candidates:
                continue
            current = structured._dependency_mastery.get(normalized_key) or {}
            next_stage = str(current.get("mastery_stage") or "understood")
            progress = list(current.get("mastery_stage_progress") or [])
            blocked_transfer_reason = str(current.get("latest_transfer_blocked_reason") or "")
            transfer_id = str(current.get("latest_transfer_evidence_id") or "")
            transfer_summary = str(current.get("latest_transfer_evidence_summary") or "")
            if is_success and normalized_outcome in {"code_landed", "tests_passed"}:
                if (scenario or "").strip() == "cross_project_transfer":
                    if transfer_source_workspace_id and transfer_target_workspace_id and transfer_evidence_summary:
                        next_stage = self._memory._drills._preserve_highest_mastery_stage(next_stage, "transferable")
                        progress = self._memory._drills._ensure_stage_progress(progress, next_stage)
                        transfer_id = transfer_id or f"transfer-{uuid4().hex[:10]}"
                        transfer_summary = transfer_evidence_summary
                        blocked_transfer_reason = ""
                    else:
                        next_stage = self._memory._drills._preserve_highest_mastery_stage(next_stage, "applied")
                        progress = self._memory._drills._ensure_stage_progress(progress, next_stage)
                        blocked_transfer_reason = (
                            "Transferable mastery needs explicit cross-project migration evidence."
                        )
                else:
                    next_stage = self._memory._drills._preserve_highest_mastery_stage(next_stage, "applied")
                    progress = self._memory._drills._ensure_stage_progress(progress, next_stage)
                    blocked_transfer_reason = ""
            structured.upsert_dependency_mastery(
                normalized_key,
                dependency_name=str(current.get("dependency_name") or concept),
                apis=list(current.get("apis") or []),
                use_cases=list(current.get("use_cases") or []),
                scenarios=list(current.get("scenarios") or []),
                weakest_points=list(current.get("weakest_points") or []),
                evidence=list(current.get("evidence") or [normalized_summary or normalized_outcome]),
                mastery_stage=next_stage,
                mastery_stage_progress=progress,
                latest_transfer_blocked_reason=blocked_transfer_reason,
                latest_transfer_evidence_id=transfer_id,
                latest_transfer_evidence_summary=transfer_summary,
                latest_transfer_source_workspace_id=transfer_source_workspace_id or "",
                latest_transfer_target_workspace_id=transfer_target_workspace_id or "",
                latest_transfer_source_context=transfer_source_context or "",
                latest_transfer_target_context=transfer_target_context or "",
            )
        if normalized_summary or normalized_outcome:
            next_practice_step = (
                "Tighten the next practice loop." if repeated_failure else "Continue with the verified slice."
            )
            saved_learning_assets = self._memory.record_teaching_assets_from_learning_outcome(
                resolved_workspace_id,
                scenario=scenario or normalized_outcome,
                focus_area=focus_area or focus_anchor,
                outcome=normalized_outcome,
                summary=normalized_summary or normalized_outcome,
                next_step=next_practice_step,
                checks=normalized_checks,
                verified_result=verified_result,
                blocked_reason=blocked_reason or abandoned_reason,
            )
            saved_reflection_assets = self._memory.record_teaching_assets_from_reflection(
                resolved_workspace_id,
                scenario=scenario or normalized_outcome,
                focus_area=focus_area or focus_anchor,
                summary=normalized_summary or normalized_outcome,
                next_step=next_practice_step,
                review_note=blocked_reason or abandoned_reason or None,
            )
            if (
                should_promote_to_global
                and normalized_summary
                and normalized_outcome in {"code_landed", "tests_passed"}
            ):
                self._memory.record_general_teaching_asset(
                    workspace_id=resolved_workspace_id,
                    title=f"{focus_anchor} · reusable pattern",
                    summary=normalized_summary,
                    explanation_recipe=next_practice_step,
                    why_it_matters=verified_result or normalized_summary,
                    source_ids=[asset.id for asset in saved_learning_assets[:2] + saved_reflection_assets[:1]],
                    source_fragments=[normalized_summary, next_practice_step],
                    tags=["general", normalized_outcome],
                    focus_area=focus_area or focus_anchor,
                    scenario=scenario or normalized_outcome,
                )
        if selected_teaching_asset_ids:
            self._memory.record_teaching_asset_effectiveness(
                resolved_workspace_id,
                asset_ids=[str(item) for item in selected_teaching_asset_ids if str(item).strip()],
                outcome=normalized_outcome,
                scenario=scenario or normalized_outcome,
            )

    def _learning_outcome_strategy_signal(
        self,
        *,
        outcome: str,
        repeated_failure: bool,
        is_success: bool,
        scenario: str,
        focus_area: str,
        blocked_reason: str | None,
        verified_result: str | None,
    ) -> str:
        anchor = focus_area.strip() or scenario.strip() or "current focus"
        language_context = blocked_reason or verified_result or anchor
        if repeated_failure:
            return localized_memory_text(
                f"Teaching strategy update for {anchor}: switch to a tighter recovery loop, more explicit hints, and one verification-first step.",
                f"教学策略更新：围绕「{anchor}」切到更紧的恢复回路，给更明确的提示，并先收口一个验证优先的步骤。",
                language_context,
            )
        if outcome == "task_abandoned":
            return localized_memory_text(
                f"Teaching strategy update for {anchor}: reduce challenge, rebuild confidence, and restart from a smaller code boundary.",
                f"教学策略更新：围绕「{anchor}」先降低挑战、重建信心，并从更小的代码边界重新开始。",
                language_context,
            )
        if is_success and outcome == "concept_answered_correctly":
            return localized_memory_text(
                f"Teaching strategy update for {anchor}: the concept is landing, so shift the next loop toward transfer.",
                f"教学策略更新：「{anchor}」的概念已经在落地，下一轮应更强调迁移应用。",
                language_context,
            )
        if is_success:
            return localized_memory_text(
                f"Teaching strategy update for {anchor}: recent progress is verified, so the next loop can widen slightly with lighter hints.",
                f"教学策略更新：「{anchor}」最近的进展已经验证通过，下一轮可以稍微放宽一点，并减少提示。",
                language_context,
            )
        return localized_memory_text(
            f"Teaching strategy update for {anchor}: keep the next loop narrow, stay attached to the latest blocker, and verify before widening.",
            f"教学策略更新：围绕「{anchor}」继续保持窄回路，贴着最近卡点推进，先验证再扩范围。",
            language_context,
        )
