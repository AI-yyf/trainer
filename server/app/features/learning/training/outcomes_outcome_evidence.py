"""LearningOutcomesCoordinator part 6/7: _outcome_evidence, _normalize_teaching_strategy_context, _outcome_finalize, record_learning_outcome, _preferred_strategy_record."""

from __future__ import annotations

from types import SimpleNamespace
from typing import TYPE_CHECKING, Any

from ....core.models import (
    EvidenceItem,
)
from ....core.workspace_plan_chrome import (
    localized_memory_text,
)
from .outcomes_outcome_profile import LearningOutcomesCoordinatorOutcomeProfile
from .outcomes_pending_verification_markers import (
    _STRATEGY_CONTEXT_RULES,
    _STRATEGY_RECORDABLE_OUTCOMES,
)

if TYPE_CHECKING:
    from ....features.learning.memory.models import (
        LearningOutcomeRecord,
        TeachingStrategyEffectivenessRecord,
    )
    from ....features.learning.memory.models import (
        MemorySnapshot as LaneMemorySnapshot,
    )


class LearningOutcomesCoordinatorOutcomeEvidence(LearningOutcomesCoordinatorOutcomeProfile):

    def _outcome_evidence(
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
        is_failure = state.is_failure
        is_independent_success = state.is_independent_success
        is_success = state.is_success
        language = state.language
        normalized_concepts = state.normalized_concepts
        normalized_missing = state.normalized_missing
        normalized_outcome = state.normalized_outcome
        normalized_summary = state.normalized_summary
        repeated_failure = state.repeated_failure
        resolved_workspace_id = state.resolved_workspace_id
        review_days = state.review_days
        structured = state.structured
        for concept in normalized_concepts:
            if is_independent_success:
                structured.update_mastery(concept, delta=0.12, confidence=0.72, review_after_days=review_days)
                structured.resolve_weakness(concept)
            elif is_failure:
                structured.update_mastery(concept, delta=-0.12, confidence=0.58, review_after_days=review_days)
                structured.record_weakness(
                    concept,
                    normalized_summary or "Learning outcome signaled a failure.",
                    severity=3 if repeated_failure else 2,
                    review_after_days=review_days,
                    context="; ".join(part for part in [blocked_reason, abandoned_reason, verified_result] if part),
                )

        for missing in normalized_missing:
            structured.record_weakness(
                focus_anchor,
                missing,
                severity=3 if repeated_failure else 2,
                review_after_days=review_days,
                context=normalized_summary,
            )

        if is_success and verified_result:
            structured.update_active_thread(
                scenario=scenario or normalized_outcome,
                focus_area=focus_area or focus_anchor,
                summary=normalized_summary or verified_result,
                next_step=localized_memory_text(
                    "Widen the scope only after the verified result is preserved.",
                    "先保留已验证结果，再扩大范围。",
                    language,
                ),
                verified_result=verified_result,
            )
        if blocked_reason or abandoned_reason or normalized_outcome in {"blocked", "verification_pending"}:
            structured.update_workspace(
                latest_learning_blocker=blocked_reason or abandoned_reason or normalized_summary,
                latest_learning_abandon_reason=abandoned_reason or "",
                latest_learning_outcome=normalized_outcome,
            )
        elif normalized_outcome in self._memory._transfer._GLOBAL_PROMOTABLE_OUTCOMES:
            structured.update_workspace(
                latest_learning_blocker="",
                latest_learning_abandon_reason="",
                latest_learning_outcome=normalized_outcome,
            )
        if normalized_summary or normalized_outcome:
            improvement_signal = self._learning_outcome_strategy_signal(
                outcome=normalized_outcome,
                repeated_failure=repeated_failure,
                is_success=is_success,
                scenario=scenario or normalized_outcome,
                focus_area=focus_area or focus_anchor,
                blocked_reason=blocked_reason or abandoned_reason,
                verified_result=verified_result,
            )
            structured.remember_teaching_signal(
                key=(focus_anchor or normalized_outcome),
                signal=improvement_signal or normalized_summary or normalized_outcome,
                source_focus=focus_area or focus_anchor,
                scenario=scenario or normalized_outcome,
                source="learning-outcome",
            )
            structured.remember_decision(
                topic=focus_area or focus_anchor,
                decision=normalized_outcome,
                rationale=normalized_summary,
                next_step=(
                    localized_memory_text(
                        "Reduce the next step and tighten verification.",
                        "缩小下一步并收紧验证。",
                        language,
                    )
                    if repeated_failure
                    else localized_memory_text(
                        "Keep the next move attached to the verified result.",
                        "让下一步紧贴已验证结果。",
                        language,
                    )
                ),
                source="learning-outcome",
            )
            structured.remember_progress(
                scenario or normalized_outcome,
                focus_area or focus_anchor,
                normalized_summary or normalized_outcome,
                (
                    localized_memory_text("Tighten the next practice loop.", "收紧下一轮练习。", language)
                    if repeated_failure
                    else localized_memory_text("Continue with the verified slice.", "继续已验证的切片。", language)
                ),
            )
        evidence_outcome = (
            "pass"
            if verified_by_evaluator and normalized_outcome in {"code_landed", "tests_passed"}
            else "fail"
            if normalized_outcome in {"repeated_error", "task_abandoned", "evaluation", "blocked"}
            else "partial"
        )
        self._memory.enqueue_evidence(
            resolved_workspace_id,
            EvidenceItem(
                summary=normalized_summary or normalized_outcome,
                source="learning_signal",
                concepts=normalized_concepts or ([focus_anchor] if focus_anchor else []),
                outcome=evidence_outcome,
                confidence=0.7 if is_success else 0.45,
            ),
            auto_bind_current_plan=bind_evidence_to_current_plan,
        )

    def _normalize_teaching_strategy_context(self, context: dict[str, str] | None) -> dict[str, str] | None:
        if not isinstance(context, dict):
            return None
        return {
            key: (
                candidate
                if (candidate := str(context.get(key, "") or "").strip().lower()) in allowed
                else default
            )
            for key, allowed, default in _STRATEGY_CONTEXT_RULES
        }

    def _outcome_finalize(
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
    ) -> LearningOutcomeRecord:
        focus_anchor = state.focus_anchor
        normalized_outcome = state.normalized_outcome
        normalized_summary = state.normalized_summary
        record = state.record
        resolved_workspace_id = state.resolved_workspace_id
        structured = state.structured
        normalized_strategy_context = self._normalize_teaching_strategy_context(teaching_strategy_context)
        if normalized_strategy_context is not None and normalized_outcome in _STRATEGY_RECORDABLE_OUTCOMES:
            structured.remember_teaching_strategy_effectiveness(
                scenario=scenario or normalized_outcome,
                focus_area=focus_area or focus_anchor,
                challenge_level=normalized_strategy_context["challenge_level"],
                hint_depth=normalized_strategy_context["hint_depth"],
                review_urgency=normalized_strategy_context["review_urgency"],
                explanation_mode=normalized_strategy_context["explanation_mode"],
                next_step_bias=normalized_strategy_context["next_step_bias"],
                outcome=normalized_outcome,
                summary=normalized_summary or normalized_outcome,
                verified_result=verified_result or "",
            )
        self._memory._persist_structured(resolved_workspace_id)
        return record

    def record_learning_outcome(
        self,
        *,
        workspace_id: str | None = None,
        concepts: list[str],
        outcome: str,
        summary: str = "",
        checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        action_type: str = "",
        repetition_count: int | None = None,
        focus_area: str | None = None,
        scenario: str | None = None,
        verified_result: str | None = None,
        blocked_reason: str | None = None,
        abandoned_reason: str | None = None,
        selected_teaching_asset_ids: list[str] | None = None,
        teaching_strategy_context: dict[str, str] | None = None,
        transfer_source_workspace_id: str | None = None,
        transfer_target_workspace_id: str | None = None,
        transfer_source_context: str | None = None,
        transfer_target_context: str | None = None,
        transfer_evidence_summary: str | None = None,
        verified_by_evaluator: bool = False,
        bind_evidence_to_current_plan: bool = True,
        assistance_level: str = "independent",
    ) -> LearningOutcomeRecord:
        state = SimpleNamespace()
        self._outcome_normalize(state, workspace_id, concepts, outcome, summary, checks, missing_requirements, action_type, repetition_count, focus_area, scenario, verified_result, blocked_reason, abandoned_reason, selected_teaching_asset_ids, teaching_strategy_context, transfer_source_workspace_id, transfer_target_workspace_id, transfer_source_context, transfer_target_context, transfer_evidence_summary, verified_by_evaluator, bind_evidence_to_current_plan, assistance_level)
        self._outcome_record(state, workspace_id, concepts, outcome, summary, checks, missing_requirements, action_type, repetition_count, focus_area, scenario, verified_result, blocked_reason, abandoned_reason, selected_teaching_asset_ids, teaching_strategy_context, transfer_source_workspace_id, transfer_target_workspace_id, transfer_source_context, transfer_target_context, transfer_evidence_summary, verified_by_evaluator, bind_evidence_to_current_plan, assistance_level)
        self._outcome_failure(state, workspace_id, concepts, outcome, summary, checks, missing_requirements, action_type, repetition_count, focus_area, scenario, verified_result, blocked_reason, abandoned_reason, selected_teaching_asset_ids, teaching_strategy_context, transfer_source_workspace_id, transfer_target_workspace_id, transfer_source_context, transfer_target_context, transfer_evidence_summary, verified_by_evaluator, bind_evidence_to_current_plan, assistance_level)
        self._outcome_evidence(state, workspace_id, concepts, outcome, summary, checks, missing_requirements, action_type, repetition_count, focus_area, scenario, verified_result, blocked_reason, abandoned_reason, selected_teaching_asset_ids, teaching_strategy_context, transfer_source_workspace_id, transfer_target_workspace_id, transfer_source_context, transfer_target_context, transfer_evidence_summary, verified_by_evaluator, bind_evidence_to_current_plan, assistance_level)
        self._outcome_profile(state, workspace_id, concepts, outcome, summary, checks, missing_requirements, action_type, repetition_count, focus_area, scenario, verified_result, blocked_reason, abandoned_reason, selected_teaching_asset_ids, teaching_strategy_context, transfer_source_workspace_id, transfer_target_workspace_id, transfer_source_context, transfer_target_context, transfer_evidence_summary, verified_by_evaluator, bind_evidence_to_current_plan, assistance_level)
        return self._outcome_finalize(state, workspace_id, concepts, outcome, summary, checks, missing_requirements, action_type, repetition_count, focus_area, scenario, verified_result, blocked_reason, abandoned_reason, selected_teaching_asset_ids, teaching_strategy_context, transfer_source_workspace_id, transfer_target_workspace_id, transfer_source_context, transfer_target_context, transfer_evidence_summary, verified_by_evaluator, bind_evidence_to_current_plan, assistance_level)

    def _preferred_strategy_record(
        self,
        lane_snapshot: LaneMemorySnapshot,
        *,
        scenario: str,
        focus_area: str,
    ) -> TeachingStrategyEffectivenessRecord | None:
        candidates = [
            item
            for item in (getattr(lane_snapshot, "teaching_strategy_effectiveness", []) or [])
            if item.total_count >= 3
        ]
        if not candidates:
            return None
        normalized_scenario = scenario.strip().lower()
        normalized_focus = focus_area.strip().lower()
        scenario_matches = [
            item for item in candidates
            if normalized_scenario and item.scenario.strip().lower() == normalized_scenario
        ]
        focus_matches = [
            item for item in scenario_matches
            if normalized_focus and item.focus_area.strip().lower() == normalized_focus
        ]
        positive_candidates = [
            item
            for item in (focus_matches or scenario_matches or candidates)
            if item.success_count >= 2 and item.total_count > 0 and (item.success_count / item.total_count) >= 0.67
        ]
        if not positive_candidates:
            return None
        return max(
            positive_candidates,
            key=lambda item: (
                1 if normalized_focus and item.focus_area.strip().lower() == normalized_focus else 0,
                1 if normalized_scenario and item.scenario.strip().lower() == normalized_scenario else 0,
                item.success_count / item.total_count if item.total_count else 0.0,
                item.success_count,
                item.total_count,
                item.last_updated_at,
            ),
        )
