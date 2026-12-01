"""Practice verification results, learning outcomes, and strategy effectiveness bias."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import HTTPException

from ..core.event_ledger import (
    EVENT_EVALUATION_FEEDBACK_RECORDED,
    EVENT_PRACTICE_SUBMISSION_RECORDED,
)
from ..core.models import (
    EvidenceItem,
    TheoryDrillHistoryEntry,
    TrainingCardCandidateSnapshot,
)
from ..core.workspace_plan_chrome import (
    localized_memory_text,
    normalize_transfer_skill_state_record,
    resolve_skill_scene_key,
    workspace_language,
)
from ..pedagogy.evidence_controls import (
    analyze_learning_evidence,
    resolve_pedagogy_controls,
    review_after_days_for_frequency,
)
from .assistance import is_independent_mastery_eligible, normalize_assistance_level
from .card_lifecycle import (
    _normalize_dependency_key,
    _record_persisted_card_activity,
    _record_training_event,
)
from .handoff import (
    EvidenceRecord,
    HandoffStatus,
    TrainingHandoffGenerator,
    TrainingPhase,
)
from .handoff_return import _build_handoff_and_next_hop_payloads

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from ..memory.models import (
        LearningOutcomeRecord,
        TeachingStrategyEffectivenessRecord,
    )
    from ..memory.models import (
        MemorySnapshot as LaneMemorySnapshot,
    )
    from ..memory.service import MemoryService

_PENDING_VERIFICATION_MARKERS = (
    "verification is still required",
    "run at least one dynamic verifier",
    "verify current file",
    "current ide file evidence",
    "current-file evidence",
    "仍需验证",
    "动态验证器",
    "验证当前文件",
    "当前 ide 文件证据",
    "当前文件证据",
)
_STRATEGY_RECORDABLE_OUTCOMES = frozenset(
    {
        "code_landed",
        "tests_passed",
        "concept_answered_correctly",
        "evaluation",
        "repeated_error",
        "task_abandoned",
        "blocked",
    }
)
_STRATEGY_CONTEXT_RULES: tuple[tuple[str, set[str], str], ...] = (
    ("challenge_level", {"lower", "steady", "raise"}, "steady"),
    ("hint_depth", {"direct", "guided", "lighter"}, "guided"),
    ("review_urgency", {"high", "normal", "low"}, "normal"),
    ("explanation_mode", {"rebuild", "grounded", "transfer"}, "grounded"),
    ("next_step_bias", {"shrink", "steady", "widen"}, "steady"),
)


class LearningOutcomesCoordinator:
    """Hosts practice evaluation persistence, learning outcome recording, and strategy bias."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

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
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        canonical_assistance = (
            normalize_assistance_level(assistance_level) if assistance_level is not None else "independent"
        )
        structured = self._memory._structured_for(resolved_workspace_id)
        cleaned_card_id = (card_id or "").strip()
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_focus = focus_area.strip() or "practice verification"
        normalized_failed_checks = [item.strip() for item in (failed_checks or []) if item and item.strip()]
        normalized_missing = [item.strip() for item in (missing_requirements or []) if item and item.strip()]
        cleaned_evidence_source = evidence_source.strip() or "ide_current_file"

        if not cleaned_card_id:
            raise ValueError("A training card is required for practice verification.")
        card = self._memory.get_card(resolved_workspace_id, cleaned_card_id)
        if card is None:
            raise ValueError(f"Training card {cleaned_card_id!r} not found")
        if card.review_state != "saved" or card.status == "archived":
            raise HTTPException(status_code=409, detail="Select an available card from your library.")
        if card.reviewed_at and card.status == "candidate":
            raise HTTPException(status_code=409, detail="Open this card for practice before verifying.")

        selection_moved_at = str(structured._workspace.get("selected_card_updated_at") or "")
        historical_result = bool(
            selection_moved_at and evaluation_started_at and selection_moved_at > evaluation_started_at
        )

        recovered_handoff = None
        live_open_handoff = None
        previous_handoff = structured._workspace.get("latest_training_handoff")
        if isinstance(previous_handoff, dict):
            candidate_handoff = TrainingHandoffGenerator._handoff_from_payload(previous_handoff)
            if candidate_handoff is not None and candidate_handoff.card_id == card.card_id:
                if (
                    candidate_handoff.phase is TrainingPhase.RETURN
                    and candidate_handoff.status is HandoffStatus.COMPLETED
                    and candidate_handoff.verification_state == "verified"
                    and candidate_handoff.reflection.strip()
                ):
                    recovered_handoff = candidate_handoff
                else:
                    live_open_handoff = candidate_handoff

        handoff_generator = self._memory._training_handoff_generator(resolved_workspace_id)
        if recovered_handoff is not None and passed and not verified_by_evaluator:
            return dict(structured._workspace)
        if recovered_handoff is not None and passed:
            handoff_record = recovered_handoff
        elif live_open_handoff is not None and passed and verified_by_evaluator:
            handoff_generator._handoff_cache[live_open_handoff.handoff_id] = live_open_handoff
            advanced = live_open_handoff
            if advanced.phase is TrainingPhase.LEARN:
                advanced = (
                    handoff_generator.record_try(
                        advanced.handoff_id,
                        [cleaned_summary or "practice attempt submitted"],
                        source=cleaned_evidence_source,
                    )
                    or advanced
                )
            handoff_record = (
                handoff_generator.record_verification(
                    advanced.handoff_id,
                    [cleaned_summary] if cleaned_summary else [],
                    evidence_source=cleaned_evidence_source,
                    verified_by_evaluator=True,
                )
                or advanced
            )
            structured._workspace["latest_training_handoff"] = TrainingHandoffGenerator._handoff_payload(
                handoff_record
            )
            self._memory._persist_structured(resolved_workspace_id)
        else:
            handoff_record = handoff_generator.build_handoff_record(
                card,
                {
                    "correct": passed,
                    "evidence": [cleaned_summary] if passed and cleaned_summary else [],
                    "evidence_source": cleaned_evidence_source,
                    "verified_by_evaluator": verified_by_evaluator,
                },
                response_language=workspace_language(structured._workspace),
            )

        summary_next_step_text = " ".join([cleaned_summary, cleaned_next_step]).lower()
        if not passed and not verified_by_evaluator and any(m in summary_next_step_text for m in _PENDING_VERIFICATION_MARKERS):
            handoff_generator._sync_handoff_verification_state(handoff_record, "verification_required")
        now = self._memory._now()
        manual_pass = bool(manual_verification and passed and not verified_by_evaluator)
        if manual_pass:
            if handoff_record.phase is TrainingPhase.LEARN:
                handoff_generator._advance_phase(
                    handoff_record, TrainingPhase.TRY,
                    detail="Self-reported manual attempt recorded.", recorded_at=now,
                )
            if handoff_record.phase is TrainingPhase.TRY:
                handoff_generator._advance_phase(
                    handoff_record, TrainingPhase.VERIFY,
                    detail="Self-reported manual result recorded; reflection required.", recorded_at=now,
                )
            handoff_generator._sync_handoff_verification_state(handoff_record, "self_reported")
            if cleaned_summary and not any(
                record.content.strip() == cleaned_summary and not record.verified
                for record in handoff_record.evidence
            ):
                handoff_record.evidence.append(
                    EvidenceRecord(
                        id=f"ev-{handoff_record.card_id}-{uuid4().hex[:10]}",
                        card_id=handoff_record.card_id,
                        concept=handoff_record.handoff_content.concept_practiced,
                        content=cleaned_summary,
                        source="learner_return",
                        created_at=now,
                        verified=False,
                        verification_source="self_reported",
                        assistance_level=canonical_assistance,
                    )
                )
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
            self._memory.apply_dependency_skill_map_action(
                resolved_workspace_id,
                dependency_key=dependency_key,
                action="mark_applied",
                note=cleaned_summary or "Current-file practice verified.",
                verified_result=cleaned_summary,
                verified_by_evaluator=True,
                verification_source=cleaned_evidence_source,
            )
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
            primary_scenes = (
                self._memory._transfer._verified_scenes_for_concept(normalized_concepts[0])
                if normalized_concepts
                else []
            )
            self._memory._transfer._record_global_verified_outcome(
                normalized_concepts,
                normalized_outcome,
                workspace_id=resolved_workspace_id,
                scene_count=len(primary_scenes),
            )
        is_failure = normalized_outcome in self._memory._transfer._GLOBAL_FAILURE_OUTCOMES or bool(
            normalized_missing or normalized_checks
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
                            "Transferable mastery needs a proven source and target project migration."
                        )
                else:
                    next_stage = self._memory._drills._preserve_highest_mastery_stage(next_stage, "practiced")
                    progress = self._memory._drills._ensure_stage_progress(progress, next_stage)
            elif is_failure:
                progress = self._memory._drills._ensure_stage_progress(progress, next_stage)
            structured.upsert_dependency_mastery(
                normalized_key,
                dependency_name=str(current.get("dependency_name") or concept),
                apis=list(current.get("apis") or []),
                use_cases=list(current.get("use_cases") or []),
                scenarios=[scenario] if scenario else list(current.get("scenarios") or []),
                weakest_points=[normalized_summary] if is_failure and normalized_summary else list(current.get("weakest_points") or []),
                evidence=[normalized_summary] if normalized_summary else list(current.get("evidence") or []),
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
        self._memory._drills._sync_dependency_training_views(structured)
        if repeated_failure and structured._dependency_mastery:
            if structured._theory_drill is None:
                structured._theory_drill = self._memory._drills._build_theory_drill_snapshot(structured)
                if structured._theory_drill is not None:
                    structured._theory_drill_history.append(
                        TheoryDrillHistoryEntry(
                            entry_id=f"hist-{uuid4().hex[:10]}",
                            theory_drill_id=structured._theory_drill.id,
                            action="created",
                            version=structured._theory_drill.version,
                            note="Created after repeated learning failure.",
                            before_snapshot={},
                            after_snapshot=structured._theory_drill.model_dump(mode="json"),
                        )
                    )
            structured.update_workspace(latest_training_submode="review", latest_learning_scenario="theory_drill")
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

    def _apply_preferred_strategy_bias(
        self,
        *,
        preferred_record: TeachingStrategyEffectivenessRecord,
        challenge_level: str,
        hint_depth: str,
        review_urgency: str,
        explanation_mode: str,
        next_step_bias: str,
        repeated_failure: bool,
        abandoned: bool,
    ) -> tuple[tuple[str, str, str, str, str], bool]:
        safety_locked = repeated_failure or abandoned or next_step_bias == "shrink"

        def apply_value(current: str, preferred: str, *, blocked: set[str]) -> str:
            return current if (safety_locked and preferred in blocked) else preferred

        blended = (
            apply_value(challenge_level, preferred_record.challenge_level, blocked={"raise"}),
            apply_value(hint_depth, preferred_record.hint_depth, blocked={"lighter"}),
            apply_value(review_urgency, preferred_record.review_urgency, blocked={"low"}),
            apply_value(explanation_mode, preferred_record.explanation_mode, blocked={"transfer"}),
            apply_value(next_step_bias, preferred_record.next_step_bias, blocked={"widen"}),
        )
        return blended, blended != (
            challenge_level,
            hint_depth,
            review_urgency,
            explanation_mode,
            next_step_bias,
        )

    def _strategy_preference_evidence(
        self,
        preferred_record: TeachingStrategyEffectivenessRecord,
        *,
        language_context: str,
    ) -> str:
        focus_label = preferred_record.focus_area.strip() or preferred_record.scenario.strip() or "current lane"
        strategy_label = (
            f"{preferred_record.challenge_level}/{preferred_record.hint_depth}/"
            f"{preferred_record.explanation_mode}/{preferred_record.next_step_bias}"
        )
        return localized_memory_text(
            f"Evidence-backed coaching preference for {focus_label}: {preferred_record.success_count}/{preferred_record.total_count} useful outcomes with {strategy_label}.",
            f"证据支持的教学偏好：在「{focus_label}」这类训练里，{preferred_record.success_count}/{preferred_record.total_count} 次更有效，策略组合是 {strategy_label}。",
            language_context or focus_label,
        )
