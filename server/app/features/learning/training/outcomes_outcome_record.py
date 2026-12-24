"""LearningOutcomesCoordinator part 4/7: record_training_practice_evaluation_result, _outcome_normalize, _outcome_record, _outcome_failure."""

from __future__ import annotations

from typing import Any

from ....core.workspace_plan_chrome import (
    normalize_transfer_skill_state_record,
    resolve_skill_scene_key,
    workspace_language,
)
from ....features.learning.pedagogy.evidence_controls import (
    analyze_learning_evidence,
    resolve_pedagogy_controls,
    review_after_days_for_frequency,
)
from .assistance import (
    is_independent_mastery_eligible,
    normalize_assistance_level,
)
from .outcomes_practice_eval_payload import LearningOutcomesCoordinatorPracticeEvalPayload


class LearningOutcomesCoordinatorOutcomeRecord(LearningOutcomesCoordinatorPracticeEvalPayload):

    def record_training_practice_evaluation_result(
        self,
        *,
        workspace_id: str | None = None,
        card_id: str | None = None,
        card_title: str | None = None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        evidence_source: str = "ide_current_file",
        verified_by_evaluator: bool = False,
        manual_verification: bool = False,
        request_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
        verification_artifact: dict[str, str] | None = None,
        assistance_level: str | None = None,
    ) -> dict[str, Any]:
        evaluation_started_at = self._memory._now().isoformat()
        return self._memory.run_training_reliability(
            workspace_id,
            request_id=request_id,
            command_id="trainer.training.practiceReturn",
            card_id=card_id or "",
            idempotency_key=idempotency_key,
            revision=revision,
            timeout_ms=timeout_ms,
            cancel=cancel,
            learning_phase="verify",
            work=lambda: self._record_training_practice_evaluation_result_body(
                evaluation_started_at=evaluation_started_at,
                workspace_id=workspace_id,
                card_id=card_id,
                card_title=card_title,
                passed=passed,
                summary=summary,
                next_step=next_step,
                focus_area=focus_area,
                failed_checks=failed_checks,
                missing_requirements=missing_requirements,
                evidence_source=evidence_source,
                verified_by_evaluator=verified_by_evaluator,
                manual_verification=manual_verification,
                verification_artifact=verification_artifact,
                assistance_level=assistance_level,
            ),
        )

    def _outcome_normalize(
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
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        language = workspace_language(structured._workspace)
        canonical_assistance = normalize_assistance_level(assistance_level)
        normalized_concepts = [item.strip() for item in concepts if item and item.strip()]
        normalized_outcome = outcome.strip() or "unknown"
        normalized_summary = summary.strip()
        blocked_reason = (blocked_reason or "").strip()
        abandoned_reason = (abandoned_reason or "").strip()
        if normalized_outcome == "blocked" and not (blocked_reason or abandoned_reason or normalized_summary):
            blocked_reason = "The current slice is blocked."
        normalized_checks = [item.strip() for item in (checks or []) if item and item.strip()]
        normalized_missing = [item.strip() for item in (missing_requirements or []) if item and item.strip()]
        primary_concept = normalized_concepts[0] if normalized_concepts else ""
        focus_anchor = (focus_area or "").strip() or primary_concept or (scenario or "").strip() or "general"
        repetition = repetition_count or (
            1
            + sum(
                1
                for item in structured._learning_outcomes.values()
                if item.outcome == normalized_outcome and item.concept.strip().lower() == focus_anchor.lower()
            )
        )
        state.abandoned_reason = abandoned_reason
        state.blocked_reason = blocked_reason
        state.canonical_assistance = canonical_assistance
        state.focus_anchor = focus_anchor
        state.language = language
        state.normalized_checks = normalized_checks
        state.normalized_concepts = normalized_concepts
        state.normalized_missing = normalized_missing
        state.normalized_outcome = normalized_outcome
        state.normalized_summary = normalized_summary
        state.repetition = repetition
        state.resolved_workspace_id = resolved_workspace_id
        state.structured = structured

    def _outcome_record(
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
        canonical_assistance = state.canonical_assistance
        focus_anchor = state.focus_anchor
        normalized_checks = state.normalized_checks
        normalized_concepts = state.normalized_concepts
        normalized_missing = state.normalized_missing
        normalized_outcome = state.normalized_outcome
        normalized_summary = state.normalized_summary
        repetition = state.repetition
        resolved_workspace_id = state.resolved_workspace_id
        structured = state.structured
        record = structured.remember_learning_outcome(
            focus_anchor,
            normalized_outcome,
            summary=normalized_summary,
            checks=normalized_checks,
            missing_requirements=normalized_missing,
            repetition_count=repetition,
            action_type=action_type,
            verified_by_evaluator=verified_by_evaluator,
            verified_result=(verified_result or "").strip(),
        )

        is_success = verified_by_evaluator and normalized_outcome in self._memory._transfer._GLOBAL_PROMOTABLE_OUTCOMES
        is_independent_success = is_success and is_independent_mastery_eligible(canonical_assistance)
        scene_key = resolve_skill_scene_key(
            transfer_source_workspace_id=transfer_source_workspace_id or "",
            transfer_target_workspace_id=transfer_target_workspace_id or "",
            transfer_source_context=transfer_source_context or "",
            transfer_target_context=transfer_target_context or "",
            transfer_evidence_summary=transfer_evidence_summary or "",
            scenario=scenario or "",
        )
        if is_independent_success and (verified_result or "").strip():
            for concept in normalized_concepts:
                self._memory._transfer._record_verified_skill_scene(
                    workspace_id=resolved_workspace_id,
                    concept=concept,
                    scene_key=scene_key,
                )
        should_promote_to_global = (
            is_independent_success
            and bool((verified_result or "").strip())
            and self._memory._should_promote_verified_outcome_to_global(
                concepts=normalized_concepts,
                workspace_id=resolved_workspace_id,
                transfer_source_workspace_id=transfer_source_workspace_id,
                transfer_target_workspace_id=transfer_target_workspace_id,
                transfer_source_context=transfer_source_context,
                transfer_target_context=transfer_target_context,
                transfer_evidence_summary=transfer_evidence_summary,
                scenario=scenario,
            )
        )
        transfer_language = str(structured._workspace.get("response_language") or "")
        if is_independent_success and normalized_concepts:
            for concept in normalized_concepts:
                self._memory._transfer._persist_transfer_skill_state(
                    workspace_id=resolved_workspace_id,
                    concept=concept,
                    language=transfer_language,
                    schedule_review=should_promote_to_global,
                )
        elif normalized_outcome in self._memory._transfer._GLOBAL_FAILURE_OUTCOMES:
            existing_transfer = normalize_transfer_skill_state_record(structured._workspace.get("latest_transfer_state"))
            if existing_transfer and existing_transfer.get("state") == "transferable":
                structured.update_workspace(latest_transfer_state=existing_transfer)
        if should_promote_to_global and (verified_result or "").strip():
            per_concept_scenes = {
                concept: len(self._memory._transfer._verified_scenes_for_concept(concept))
                for concept in normalized_concepts
            }
            eligible_concepts = [
                concept for concept in normalized_concepts if per_concept_scenes.get(concept, 0) >= 2
            ]
            if eligible_concepts:
                self._memory._transfer._record_global_verified_outcome(
                    eligible_concepts,
                    normalized_outcome,
                    workspace_id=resolved_workspace_id,
                    scene_count=0,
                )
        state.is_independent_success = is_independent_success
        state.is_success = is_success
        state.record = record
        state.should_promote_to_global = should_promote_to_global

    def _outcome_failure(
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
        normalized_missing = state.normalized_missing
        normalized_outcome = state.normalized_outcome
        repetition = state.repetition
        structured = state.structured
        is_failure = normalized_outcome in self._memory._transfer._GLOBAL_FAILURE_OUTCOMES or bool(
            normalized_missing
        )
        repeated_failure = is_failure and repetition >= 2
        recent_outcomes = sorted(
            structured._learning_outcomes.values(),
            key=lambda item: item.updated_at,
            reverse=True,
        )
        transfer_record = normalize_transfer_skill_state_record(structured._workspace.get("latest_transfer_state"))
        evidence_controls = resolve_pedagogy_controls(
            analyze_learning_evidence(recent_outcomes),
            transfer_scene_count=int((transfer_record or {}).get("scene_count") or 0),
            transfer_state=str((transfer_record or {}).get("state") or ""),
            user_preference=str(structured._workspace.get("latest_user_feedback_kind") or ""),
        )
        review_days = review_after_days_for_frequency(
            evidence_controls.review_frequency,
            default=1 if repeated_failure else 2,
        )
        state.is_failure = is_failure
        state.repeated_failure = repeated_failure
        state.review_days = review_days
