"""LearningOutcomesCoordinator part 3/7: _practice_eval_payload, _practice_eval_finalize, _record_training_practice_evaluation_result_body."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

from ....core.event_ledger import (
    EVENT_EVALUATION_FEEDBACK_RECORDED,
    EVENT_PRACTICE_SUBMISSION_RECORDED,
)
from ....core.models import (
    EvidenceItem,
)
from .card_lifecycle import (
    _record_persisted_card_activity,
    _record_training_event,
)
from .handoff_return import _build_handoff_and_next_hop_payloads
from .outcomes_practice_eval_persist import LearningOutcomesCoordinatorPracticeEvalPersist


class LearningOutcomesCoordinatorPracticeEvalPayload(LearningOutcomesCoordinatorPracticeEvalPersist):

    def _practice_eval_payload(
        self,
        state: Any,
        evaluation_started_at: str,
        workspace_id: str | None,
        card_id: str | None,
        card_title: str | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None,
        missing_requirements: list[str] | None,
        evidence_source: str,
        verified_by_evaluator: bool,
        manual_verification: bool,
        verification_artifact: dict[str, str] | None,
        assistance_level: str | None,
    ) -> None:
        accepted_into = state.accepted_into
        blocked_by = state.blocked_by
        canonical_assistance = state.canonical_assistance
        cleaned_evidence_source = state.cleaned_evidence_source
        cleaned_summary = state.cleaned_summary
        continue_in = state.continue_in
        default_next = state.default_next
        evidence_origin = state.evidence_origin
        fallback_action = state.fallback_action
        handoff_completed = state.handoff_completed
        handoff_payload = state.handoff_payload
        handoff_record = state.handoff_record
        handoff_status = state.handoff_status
        manual_pass = state.manual_pass
        next_hop_status = state.next_hop_status
        normalized_failed_checks = state.normalized_failed_checks
        normalized_missing = state.normalized_missing
        resolved_workspace_id = state.resolved_workspace_id
        return_mode = state.return_mode
        selected_card_id = state.selected_card_id
        selected_card_next_after_completion = state.selected_card_next_after_completion
        selected_card_scenario_pack = state.selected_card_scenario_pack
        structured = state.structured
        title = state.title
        updated_card = state.updated_card
        verification_pending = state.verification_pending
        verification_state = state.verification_state
        verification_summary = state.verification_summary
        verified_pass = state.verified_pass
        why_now = state.why_now
        next_after_completion = selected_card_next_after_completion or default_next
        now_iso = self._memory._now().isoformat()
        source_chain = ["training", cleaned_evidence_source, evidence_origin]
        verification_steps = (
            normalized_failed_checks[:3]
            or normalized_missing[:3]
            or (
                ["Record one reflection, then complete Return."]
                if (verified_pass or manual_pass) and not handoff_completed
                else ["Verify the current IDE file."] if verification_pending else []
            )
        )
        handoff, next_hop = _build_handoff_and_next_hop_payloads(
            card_id=selected_card_id,
            card_type="practice",
            card_title=title,
            scenario_pack=selected_card_scenario_pack,
            handoff=handoff_record,
            handoff_payload=handoff_payload,
            continue_in=continue_in,
            accepted_into=accepted_into,
            handoff_status=handoff_status,
            next_hop_status=next_hop_status,
            summary=cleaned_summary,
            why_now=why_now,
            blocked_by=blocked_by,
            verification_steps=verification_steps,
            success_signal=cleaned_summary if handoff_completed else "",
            return_with=cleaned_summary if verification_pending or handoff_completed or manual_pass else blocked_by,
            next_after_completion=next_after_completion,
            fallback_action=fallback_action,
            return_mode=return_mode,
            return_summary=cleaned_summary or blocked_by,
            judged_at=now_iso,
            source_chain=source_chain,
        )
        handoff["learning_phase"] = handoff_record.phase.value
        handoff["verification_state"] = verification_state
        if verification_artifact is not None:
            handoff["verification_artifact"] = dict(verification_artifact)

        if manual_pass and updated_card is not None:
            self._memory.enqueue_evidence(
                resolved_workspace_id,
                EvidenceItem(
                    summary=cleaned_summary,
                    source="learner_return",
                    source_card_id=updated_card.card_id,
                    concepts=[item for item in [updated_card.target_skill, updated_card.focus_area] if item],
                    outcome="partial",
                    confidence=0.4,
                    assistance_level=canonical_assistance,
                ),
                verified=False,
                verification_source="self_reported",
            )
        if handoff_completed and updated_card is not None:
            self._memory.enqueue_evidence(
                resolved_workspace_id,
                EvidenceItem(
                    summary=verification_summary,
                    source="evaluation",
                    source_card_id=updated_card.card_id,
                    concepts=[item for item in [updated_card.target_skill, updated_card.focus_area] if item],
                    outcome="pass",
                    confidence=0.9,
                    assistance_level=canonical_assistance,
                    target_plan_stage_id=updated_card.plan_links[0] if updated_card.plan_links else "",
                ).model_copy(
                    update={"verification_artifact": verification_artifact} if verification_artifact is not None else {}
                ),
                verified=True,
                verification_source=cleaned_evidence_source,
            )

        if (
            structured._active_training_card_routing is not None
            and updated_card is not None
            and structured._active_training_card_routing.selected_card_id == updated_card.card_id
        ):
            structured._active_training_card_routing = structured._active_training_card_routing.model_copy(
                update={"selected_card": updated_card, "selected_card_id": updated_card.card_id}
            )
        state.handoff = handoff
        state.next_after_completion = next_after_completion
        state.next_hop = next_hop
        state.now_iso = now_iso
        state.source_chain = source_chain

    def _practice_eval_finalize(
        self,
        state: Any,
        evaluation_started_at: str,
        workspace_id: str | None,
        card_id: str | None,
        card_title: str | None,
        passed: bool,
        summary: str,
        next_step: str,
        focus_area: str,
        failed_checks: list[str] | None,
        missing_requirements: list[str] | None,
        evidence_source: str,
        verified_by_evaluator: bool,
        manual_verification: bool,
        verification_artifact: dict[str, str] | None,
        assistance_level: str | None,
    ) -> dict[str, Any]:
        blocked_by = state.blocked_by
        card = state.card
        cleaned_focus = state.cleaned_focus
        cleaned_next_step = state.cleaned_next_step
        cleaned_summary = state.cleaned_summary
        handoff = state.handoff
        handoff_completed = state.handoff_completed
        historical_result = state.historical_result
        manual_pass = state.manual_pass
        next_after_completion = state.next_after_completion
        next_hop = state.next_hop
        now_iso = state.now_iso
        resolved_workspace_id = state.resolved_workspace_id
        return_mode = state.return_mode
        selected_card_id = state.selected_card_id
        should_advance_dependency = state.should_advance_dependency
        source_chain = state.source_chain
        status = state.status
        structured = state.structured
        title = state.title
        verification_pending = state.verification_pending
        verified_pass = state.verified_pass
        workspace_update = structured.update_workspace(
            workspace_id=resolved_workspace_id,
            latest_training_submode="practice",
            latest_training_handoff=handoff,
            latest_training_next_hop=next_hop,
            latest_learning_focus_area=cleaned_focus,
            latest_learning_followup=cleaned_next_step or next_after_completion,
            latest_learning_verified_result=cleaned_summary if handoff_completed or should_advance_dependency else "",
            latest_learning_blocker=blocked_by,
            latest_learning_partial_progress="" if handoff_completed else cleaned_summary,
            latest_learning_outcome=(
                "tests_passed"
                if handoff_completed
                else "reflection_required"
                if verified_pass or manual_pass
                else "verification_pending"
                if verification_pending
                else "evaluation"
            ),
            **(
                {}
                if historical_result
                else {
                    "selected_card_id": selected_card_id,
                    "selected_card_type": "practice",
                    "selected_card_title": title,
                    "selected_card_status": status,
                    "selected_card_updated_at": now_iso,
                }
            ),
            **(
                {
                    "latest_training_verification": {
                        "card_id": selected_card_id,
                        "passed": passed,
                        "verification_artifact": dict(verification_artifact),
                    }
                }
                if verification_artifact is not None
                else {}
            ),
        )
        event = _record_training_event(
            structured,
            event_type="practice_evaluation_recorded",
            created_at=now_iso,
            payload={
                "selected_card_id": selected_card_id,
                "selected_card_type": "practice",
                "selected_card_title": title,
                "candidate_status": status,
                "candidate_status_reason": cleaned_summary or blocked_by,
                "return_mode": return_mode,
                "return_summary": cleaned_summary or blocked_by,
                "source_chain": source_chain,
                **({"verification_artifact": dict(verification_artifact)} if verification_artifact is not None else {}),
            },
        )
        self._memory._persist_structured(resolved_workspace_id)
        activity_type = (
            EVENT_EVALUATION_FEEDBACK_RECORDED
            if verified_by_evaluator or verification_artifact is not None
            else EVENT_PRACTICE_SUBMISSION_RECORDED
        )
        _record_persisted_card_activity(self._memory, resolved_workspace_id, card, activity_type, event["event_id"])
        return dict(workspace_update)

    def _record_training_practice_evaluation_result_body(
        self,
        *,
        evaluation_started_at: str = "",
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
        verification_artifact: dict[str, str] | None = None,
        assistance_level: str | None = None,
    ) -> dict[str, Any]:
        state = SimpleNamespace()
        self._practice_eval_context(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
        early_result = self._practice_eval_early_return(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
        if early_result is not None:
            return early_result
        self._practice_eval_manual_pass(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
        self._practice_eval_verification(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
        self._practice_eval_persist(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
        self._practice_eval_payload(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
        return self._practice_eval_finalize(state, evaluation_started_at, workspace_id, card_id, card_title, passed, summary, next_step, focus_area, failed_checks, missing_requirements, evidence_source, verified_by_evaluator, manual_verification, verification_artifact, assistance_level)
