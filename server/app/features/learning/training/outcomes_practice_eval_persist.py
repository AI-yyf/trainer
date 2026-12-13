"""LearningOutcomesCoordinator part 2/7: _practice_eval_verification, _practice_eval_persist."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    TrainingCardCandidateSnapshot,
)
from .assistance import (
    is_independent_mastery_eligible,
)
from .card_lifecycle import (
    _normalize_dependency_key,
)
from .handoff import (
    TrainingHandoffGenerator,
)
from .outcomes_core import LearningOutcomesCoordinatorCore


class LearningOutcomesCoordinatorPracticeEvalPersist(LearningOutcomesCoordinatorCore):

    def _practice_eval_verification(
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
        canonical_assistance = state.canonical_assistance
        card = state.card
        cleaned_summary = state.cleaned_summary
        handoff_record = state.handoff_record
        recovered_handoff = state.recovered_handoff
        resolved_workspace_id = state.resolved_workspace_id
        structured = state.structured
        self._memory._authoritative_training_handoffs[(resolved_workspace_id, card.card_id)] = handoff_record
        self._memory._training_handoff_records[handoff_record.handoff_id] = handoff_record
        handoff_payload = TrainingHandoffGenerator._handoff_payload(handoff_record)
        verification_state = handoff_record.verification_state
        handoff_completed = recovered_handoff is not None and passed
        verified_pass = verification_state == "verified"
        verification_pending = not handoff_completed and verification_state in {
            "verified",
            "verification_required",
            "evidence_required",
        }
        dependency_key = _normalize_dependency_key(str(getattr(card, "dependency_key", "") or ""))
        dependency_mastery = structured._dependency_mastery.get(dependency_key) or {}
        current_dependency_stage = str(dependency_mastery.get("mastery_stage") or "understood")
        should_advance_dependency = (
            verified_by_evaluator
            and passed
            and verified_pass
            and is_independent_mastery_eligible(canonical_assistance)
            and bool(dependency_key)
            and dependency_key in structured._dependency_mastery
            and self._memory._drills._preserve_highest_mastery_stage(current_dependency_stage, "applied")
            != current_dependency_stage
        )
        if should_advance_dependency:
            existing_dep = structured._dependency_mastery.get(dependency_key) or {}
            structured.upsert_dependency_mastery(
                dependency_key,
                dependency_name=str(existing_dep.get("dependency_name") or dependency_key),
                apis=list(existing_dep.get("apis") or []),
                use_cases=list(existing_dep.get("use_cases") or []),
                scenarios=list(existing_dep.get("scenarios") or []),
                weakest_points=list(existing_dep.get("weakest_points") or []),
                evidence=[
                    *list(existing_dep.get("evidence") or []),
                    cleaned_summary or "Current-file practice verified.",
                ][-8:],
                mastery_stage="applied",
                mastery_stage_progress=self._memory._drills._ensure_stage_progress(
                    list(existing_dep.get("mastery_stage_progress") or []),
                    "applied",
                ),
            )
        if (
            verified_by_evaluator
            and passed
            and verified_pass
            and is_independent_mastery_eligible(canonical_assistance)
        ):
            from ..memory.proactive_review_concepts import (
                mark_pending_verification_concepts_verified,
            )

            mark_pending_verification_concepts_verified(
                self._memory,
                resolved_workspace_id,
                [
                    focus_area,
                    str(getattr(card, "focus_area", "") or ""),
                    str(getattr(card, "title", "") or ""),
                    str(getattr(card, "target_skill", "") or ""),
                ],
                persist=False,
            )
        state.handoff_completed = handoff_completed
        state.handoff_payload = handoff_payload
        state.should_advance_dependency = should_advance_dependency
        state.verification_pending = verification_pending
        state.verification_state = verification_state
        state.verified_pass = verified_pass

    def _practice_eval_persist(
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
        card = state.card
        cleaned_card_id = state.cleaned_card_id
        cleaned_focus = state.cleaned_focus
        cleaned_next_step = state.cleaned_next_step
        cleaned_summary = state.cleaned_summary
        handoff_completed = state.handoff_completed
        handoff_record = state.handoff_record
        manual_pass = state.manual_pass
        resolved_workspace_id = state.resolved_workspace_id
        structured = state.structured
        verification_pending = state.verification_pending
        verified_pass = state.verified_pass
        evidence_origin = "evaluation" if handoff_completed else "learner_return"
        try:
            current_card = card
            if handoff_completed:
                if current_card.status in {"candidate", "needs_primer", "blocked"}:
                    current_card = self._memory.transition_card_status(
                        resolved_workspace_id, current_card.card_id, "active",
                        reason="Practice verification resumed with new evidence.",
                    ).card
                if current_card.status == "active":
                    current_card = self._memory.transition_card_status(
                        resolved_workspace_id, current_card.card_id, "implemented",
                        reason=cleaned_summary or "Practice verification passed from evidence.",
                        verified_by_evaluator=True,
                    ).card
            elif manual_pass:
                if current_card.status in {"candidate", "needs_primer", "blocked"}:
                    current_card = self._memory.transition_card_status(
                        resolved_workspace_id, current_card.card_id, "active",
                        reason="Self-reported manual result; reflection and return are still required.",
                    ).card
                if current_card.status == "active":
                    current_card = self._memory.transition_card_status(
                        resolved_workspace_id, current_card.card_id, "answered",
                        reason="Self-reported manual result recorded; reflection and return are required.",
                    ).card
            elif verification_pending:
                if current_card.status in {"candidate", "needs_primer", "blocked"}:
                    current_card = self._memory.transition_card_status(
                        resolved_workspace_id,
                        current_card.card_id,
                        "active",
                        reason=(
                            "Trusted verification is recorded; reflection and an explicit return are still required."
                            if verified_pass
                            else "Learner result submitted; waiting for server-side verification."
                        ),
                    ).card
            elif current_card.status in {"candidate", "active", "needs_primer"}:
                current_card = self._memory.transition_card_status(
                    resolved_workspace_id, current_card.card_id, "blocked",
                    reason=cleaned_summary or cleaned_next_step or "Practice verification returned with a blocker.",
                ).card
            updated_card: TrainingCardCandidateSnapshot | None = current_card
        except ValueError:
            updated_card = self._memory.get_card(resolved_workspace_id, card.card_id) or card

        raw_title = (
            (updated_card.title if updated_card is not None else "")
            or (card_title or "").strip()
            or cleaned_focus
        )
        persist_chrome = self._memory._live_training_persist_chrome(
            resolved_workspace_id,
            card_title=raw_title,
            summary=cleaned_summary,
        )
        title = persist_chrome["selected_card_title"]
        verification_summary = persist_chrome["verification_summary"]
        selected_card_id = cleaned_card_id or (updated_card.card_id if updated_card is not None else "")
        status = (
            updated_card.status
            if updated_card is not None
            else ("implemented" if handoff_completed else "active" if verification_pending else "blocked")
        )
        selected_card_scenario_pack = (
            getattr(updated_card, "scenario_pack", "") or getattr(card, "scenario_pack", "") or ""
        ).strip()
        selected_card_next_after_completion = (
            getattr(updated_card, "next_after_completion", "") or getattr(card, "next_after_completion", "") or ""
        ).strip()
        if (
            updated_card is not None
            and selected_card_scenario_pack
            and not getattr(updated_card, "scenario_pack", "").strip()
        ):
            updated_card = updated_card.model_copy(update={"scenario_pack": selected_card_scenario_pack})
        if updated_card is not None:
            updated_card = self._memory._cards._apply_card_learning_phase(
                resolved_workspace_id, updated_card, handoff_record.phase.value,
            )
            structured._training_cards[updated_card.card_id] = updated_card

        if handoff_completed:
            return_mode, blocked_by, handoff_status = "result", "", "verified"
            continue_in, accepted_into, next_hop_status = "chat", "coach", "continued_in_chat"
            default_next = "Return to Coach with the verified result, then route the next card."
            fallback_action = "Ask Coach for the next training card."
            why_now = "This card completed Learn, Try, Verify, Reflect, and Return with trusted evidence."
        elif manual_pass:
            return_mode, blocked_by, handoff_status = "reflection_required", "", "needs_reflection"
            continue_in, accepted_into, next_hop_status = "training", "training", "reflection_required"
            default_next = (
                "Record one reflection, then complete Return. This result is self-reported, not host-verified."
            )
            fallback_action = "Explain the evidence in your own words, then return through the training handoff."
            why_now = (
                "A self-reported manual result is recorded; reflection and an explicit Return are required "
                "before this card can leave the training flow."
            )
        elif verified_pass:
            return_mode, blocked_by, handoff_status = "reflection_required", "", "needs_reflection"
            continue_in, accepted_into, next_hop_status = "training", "training", "reflection_required"
            default_next = "Record one reflection, then complete Return before this card can count."
            fallback_action = "Explain what the verifier proved, then return through the training handoff."
            why_now = (
                "Trusted evidence is recorded, but reflection and an explicit Return are required "
                "before this card can count as implemented."
            )
        elif verification_pending:
            return_mode, blocked_by, handoff_status = "verification_required", "", "needs_verification"
            continue_in, accepted_into, next_hop_status = "training", "training", "verification_required"
            default_next = "Run Verify current file before this result can count as mastery."
            fallback_action = "Run Verify current file, then return with the evaluation result."
            why_now = "The learner submitted a result; run current-file verification before it counts as mastery."
        else:
            return_mode = "blocker"
            blocked_by = cleaned_next_step or cleaned_summary
            handoff_status = "needs_revision"
            continue_in, accepted_into, next_hop_status = "training", "training", "blocked"
            default_next = "Fix the first failing signal, then re-run current file verification."
            fallback_action = "Bring the blocker back to Coach if the same check fails twice."
            why_now = "This card still has a concrete verification blocker."
        state.accepted_into = accepted_into
        state.blocked_by = blocked_by
        state.continue_in = continue_in
        state.default_next = default_next
        state.evidence_origin = evidence_origin
        state.fallback_action = fallback_action
        state.handoff_status = handoff_status
        state.next_hop_status = next_hop_status
        state.return_mode = return_mode
        state.selected_card_id = selected_card_id
        state.selected_card_next_after_completion = selected_card_next_after_completion
        state.selected_card_scenario_pack = selected_card_scenario_pack
        state.status = status
        state.title = title
        state.updated_card = updated_card
        state.verification_summary = verification_summary
        state.why_now = why_now
