"""Training handoff reflect/return/rebind and return-evidence persistence."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from ..core.event_ledger import EVENT_PRACTICE_SUBMISSION_RECORDED
from ..core.models import EvidenceItem, TrainingCardCandidateSnapshot
from ..core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ..core.workspace_live_identity import (
    stale_formal_training_labels as leftover_formal_training_labels,
)
from ..core.workspace_plan_chrome import workspace_language
from ..core.workspace_scope_runtime import PLAN_RUNTIME_KEY, stamp_workspace_scope
from ..training.plan_revision import binding_matches_plan
from ..workspace.remote_identity import validate_remote_verification_artifact
from .assistance import merge_assistance_level, normalize_assistance_level
from .card_lifecycle import _record_persisted_card_activity, _record_training_event
from .handoff import (
    EvidenceRecord,
    HandoffStatus,
    ProjectHandoff,
    TrainingHandoffGenerator,
    TrainingPhase,
)

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from ..memory.service import MemoryService
    from ..memory.structured_memory_service import StructuredMemoryService

_PHASE_RANK = {
    TrainingPhase.LEARN: 0,
    TrainingPhase.TRY: 1,
    TrainingPhase.VERIFY: 2,
    TrainingPhase.REFLECT: 3,
    TrainingPhase.RETURN: 4,
}


def _build_handoff_and_next_hop_payloads(
    *,
    card_id: str,
    card_type: str,
    card_title: str,
    scenario_pack: str,
    handoff: ProjectHandoff,
    handoff_payload: dict[str, Any],
    continue_in: str,
    accepted_into: str,
    handoff_status: str,
    next_hop_status: str,
    summary: str,
    why_now: str,
    blocked_by: str,
    verification_steps: list[str],
    success_signal: str,
    return_with: str,
    next_after_completion: str,
    fallback_action: str,
    return_mode: str,
    return_summary: str,
    judged_at: str,
    source_chain: list[str],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build synchronized ``latest_training_handoff`` and ``latest_training_next_hop`` records."""
    handoff_state: dict[str, Any] = {
        "candidate_id": card_id,
        "candidate_type": "practice_candidate",
        "target_kind": "training_card",
        "target_id": card_id,
        "continue_in": continue_in,
        "accepted_into": accepted_into,
        "handoff_status": handoff_status,
        "handoff_summary": summary,
        "blocked_by": blocked_by,
        "coach_only": False,
        "card_type": card_type,
        "card_title": card_title,
        "scenario_pack": scenario_pack,
        "verification_steps": verification_steps,
        "success_signal": success_signal,
        "return_with": return_with,
        "next_after_completion": next_after_completion,
        "fallback_action": fallback_action,
        "return_mode": return_mode,
        "return_summary": return_summary,
        "judged_at": judged_at,
        "source_chain": source_chain,
    }
    handoff_state.update(handoff_payload)
    handoff_state["card_title"] = card_title
    handoff_state["handoff_status"] = handoff_status
    next_hop: dict[str, Any] = {
        "candidate_id": card_id,
        "candidate_type": "practice_candidate",
        "title": card_title,
        "summary": summary,
        "why_now": why_now,
        "project_scope": "current_project",
        "continue_in": continue_in,
        "target_kind": "training_card",
        "target_id": card_id,
        "accepted_into": accepted_into,
        "status": next_hop_status,
        "status_reason": return_summary,
        "blocked_by": blocked_by,
        "handoff_status": handoff_status,
        "handoff_summary": summary,
        "coach_only": False,
        "card_type": card_type,
        "card_title": card_title,
        "scenario_pack": scenario_pack,
        "return_mode": return_mode,
        "return_summary": return_summary,
        "judged_at": judged_at,
        "next_after_completion": next_after_completion,
        "fallback_action": fallback_action,
        "source_chain": source_chain,
        "handoff_id": handoff.handoff_id,
        "verification_state": handoff.verification_state,
        "return_state": handoff.return_state,
        "learning_phase": handoff.phase.value,
        "resume_token": handoff.resume_token,
        "completion_claim": handoff.handoff_content.completion_claim,
        "resume_action": handoff.handoff_content.resume_action,
    }
    return handoff_state, next_hop


class HandoffReturnCoordinator:
    """Hosts training handoff reflect, return, rebind, and return-evidence binding."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    @staticmethod
    def _verified_training_handoff_evidence(handoff: ProjectHandoff) -> tuple[str, str]:
        verified = [record for record in handoff.evidence if record.verified and record.content.strip()]
        if not verified:
            if handoff.verification_state == "self_reported":
                self_reported = [record for record in handoff.evidence if record.content.strip()]
                if self_reported:
                    summary = "\n".join(
                        dict.fromkeys(record.content.strip() for record in self_reported[-3:])
                    )
                    return summary, "self_reported"
                fallback = handoff.reflection.strip() or handoff.handoff_content.key_takeaway.strip()
                if fallback:
                    return fallback, "self_reported"
            raise ValueError("A completed Return requires trusted verification evidence.")
        summary = "\n".join(dict.fromkeys(record.content.strip() for record in verified[-3:]))
        source = next(
            (record.verification_source.strip() for record in reversed(verified) if record.verification_source.strip()),
            "",
        )
        if not source:
            raise ValueError("Trusted verification evidence is missing its verifier source.")
        return summary, source

    def _training_return_evidence_for_card(
        self,
        workspace_id: str,
        card_id: str,
    ) -> EvidenceItem | None:
        queue = self._memory.evidence_queue(workspace_id)
        for item in (*queue.pending, *queue.adopted, *queue.history, *queue.deferred):
            if item.source == "training_handoff_return" and item.source_card_id == card_id:
                return item
        return None

    def _training_return_plan_runtime_bind(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
    ) -> dict[str, Any]:
        """Reuse recovered runtime and the existing card. Do not invent a plan or next step."""
        leftover_plan, leftover_runtime, leftover_task = self._memory._leftover_persist_context(workspace_id)
        recovered = leftover_runtime if leftover_runtime else None
        recovered_step = str(
            (recovered or {}).get("current_step") or (recovered or {}).get("currentStep") or ""
        ).strip()
        recovered_next = str(
            (recovered or {}).get("next_after_current") or (recovered or {}).get("nextAfterCurrent") or ""
        ).strip()
        recovered_why = str(
            (recovered or {}).get("why_now") or (recovered or {}).get("whyNow") or ""
        ).strip()
        recovered_stage = str(
            (recovered or {}).get("current_stage_id") or (recovered or {}).get("currentStageId") or ""
        ).strip()
        live_plan = formal_plan_is_live_runtime_identity(
            plan=leftover_plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            current_step=recovered_step,
        )
        binding = card.plan_binding
        stale_binding = binding is not None and not binding_matches_plan(
            binding, leftover_plan, leftover_runtime or {}
        )
        leftover_labels = leftover_formal_training_labels(
            plan=leftover_plan,
            task_title=leftover_task,
            live_plan=live_plan,
            live_task=False,
        )
        leftover_stage_ids = {
            str(getattr(stage, "id", "") or "").strip()
            for stage in (getattr(leftover_plan, "stages", None) or [])
            if leftover_plan is not None and not live_plan and str(getattr(stage, "id", "") or "").strip()
        }
        card_title = (card.title or "").strip()
        card_next = (card.next_after_completion or "").strip()
        card_stage = card.plan_links[0] if card.plan_links else ""
        if live_plan:
            if recovered_step and recovered_step not in leftover_labels:
                current_step = recovered_step
            elif card_title and card_title not in leftover_labels:
                current_step = card_title
            else:
                current_step = recovered_step if recovered_step not in leftover_labels else ""
            if recovered_next and recovered_next not in leftover_labels:
                next_after = recovered_next
            elif card_next and card_next not in leftover_labels:
                next_after = card_next
            else:
                next_after = recovered_next if recovered_next not in leftover_labels else ""
            why_now = recovered_why
            current_stage_id = (
                recovered_stage
                if recovered_stage and recovered_stage not in leftover_stage_ids
                else (recovered_stage or card_stage)
            )
        else:
            current_step = (
                recovered_step
                if recovered_step and recovered_step not in leftover_labels
                else card_title
            )
            next_after = (
                recovered_next
                if recovered_next and recovered_next not in leftover_labels
                else card_next
            )
            why_now = recovered_why if recovered_why and recovered_why not in leftover_labels else ""
            current_stage_id = (
                recovered_stage
                if recovered_stage and recovered_stage not in leftover_stage_ids
                else ""
            )
        return {
            "current_step": current_step,
            "next_after_current": next_after,
            "why_now": why_now,
            "current_stage_id": current_stage_id,
            "leftover_labels": leftover_labels,
            "live_plan": live_plan,
            "stale_binding": stale_binding,
        }

    def _bind_training_return_evidence_to_plan_runtime(
        self,
        *,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        evidence: EvidenceItem,
    ) -> None:
        bind = self._training_return_plan_runtime_bind(workspace_id, card)
        if not bind["current_step"] or bind["stale_binding"]:
            return
        self._memory.persist_plan_runtime_recovery(
            workspace_id,
            plan_runtime={
                "current_step": bind["current_step"],
                "current_stage_id": bind["current_stage_id"],
                "why_now": bind["why_now"],
                "next_after_current": bind["next_after_current"],
                "verify_method": [evidence.summary] if evidence.summary else [],
                "resume_state": "waiting",
            },
            evidence_binding=evidence.id,
            request_id=evidence.id,
            replace_evidence_binding=True,
        )
        self._memory._plan_runtime._sync_live_evidence_binding(workspace_id)

    def _enqueue_training_return_evidence(
        self,
        *,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
        summary: str,
        verification_source: str,
        assistance_level: str = "independent",
    ) -> EvidenceItem:
        workspace = self._memory._structured_for(workspace_id)._workspace
        latest = workspace.get("latest_training_verification")
        artifact = None
        if workspace.get("remote_name") or str(workspace.get("canonical_project_path") or "").startswith("vscode-remote://"):
            if not isinstance(latest, dict) or latest.get("card_id") != card.card_id or latest.get("passed") is not True:
                raise ValueError("Remote Return requires verified bytes for this card.")
            artifact = validate_remote_verification_artifact(
                latest.get("verification_artifact"),
                str(workspace.get("canonical_project_path") or ""),
            )
        existing = self._training_return_evidence_for_card(workspace_id, card.card_id)
        if existing is not None and existing.verified:
            self._bind_training_return_evidence_to_plan_runtime(
                workspace_id=workspace_id,
                card=card,
                evidence=existing,
            )
            return existing
        bind = self._training_return_plan_runtime_bind(workspace_id, card)
        leftover_labels = bind["leftover_labels"]
        live_plan = bool(bind["live_plan"])
        concepts: list[str] = []
        binding = card.plan_binding
        bound_step = binding.step if binding else bind["current_step"]
        for item in (card.target_skill, card.focus_area, bound_step):
            text = str(item or "").strip()
            if text and text not in leftover_labels and text not in concepts:
                concepts.append(text)
        card_title = (card.title or "").strip()
        if live_plan and card_title and card_title not in concepts:
            concepts.append(card_title)
        trusted_source = verification_source != "self_reported"
        canonical_assistance = normalize_assistance_level(assistance_level)
        if not trusted_source:
            canonical_assistance = merge_assistance_level(canonical_assistance, "guided")
        item = self._memory.enqueue_evidence(
            workspace_id,
            EvidenceItem(
                summary=summary,
                source="training_handoff_return",
                source_card_id=card.card_id,
                concepts=concepts,
                outcome="pass",
                confidence=0.9,
                assistance_level=canonical_assistance,
                target_plan_stage_id=binding.stage_id if binding else (card.plan_links[0] if card.plan_links else ""),
                target_plan_id=binding.plan_id if binding else "",
            ).model_copy(update={"verification_artifact": artifact} if artifact is not None else {}),
            verified=trusted_source,
            verification_source=verification_source,
            auto_bind_current_plan=binding is None,
            bound_plan_step=binding.step if binding else "",
        )
        persisted = self._training_return_evidence_for_card(workspace_id, card.card_id)
        if persisted is None or persisted.id != item.id or (trusted_source and not persisted.verified):
            raise RuntimeError("Training return evidence was not persisted.")
        self._bind_training_return_evidence_to_plan_runtime(
            workspace_id=workspace_id,
            card=card,
            evidence=persisted,
        )
        return persisted

    def _credit_returned_training_card(
        self,
        workspace_id: str,
        card: TrainingCardCandidateSnapshot,
    ) -> TrainingCardCandidateSnapshot:
        current_card = card
        if current_card.status in {"candidate", "needs_primer", "blocked", "skipped"}:
            current_card = self._memory.transition_card_status(
                workspace_id,
                current_card.card_id,
                "active",
                reason="Return is applying already-trusted verification evidence.",
            ).card
        if current_card.status in {"active", "answered"}:
            current_card = self._memory.transition_card_status(
                workspace_id,
                current_card.card_id,
                "implemented",
                reason="Learn, Try, Verify, Reflect, and Return completed with persisted evidence.",
                verified_by_evaluator=True,
            ).card
        if current_card.status not in {"implemented", "completed"}:
            raise ValueError("Return can only credit a training card that is active or already implemented.")
        return current_card

    def _current_training_handoff(
        self,
        workspace_id: str,
        card_id: str,
        handoff_id: str = "",
    ) -> tuple[StructuredMemoryService, TrainingCardCandidateSnapshot, TrainingHandoffGenerator, ProjectHandoff]:
        structured = self._memory._structured_for(workspace_id)
        card = self._memory.get_card(workspace_id, card_id)
        if card is None:
            raise LookupError("Training card not found.")
        authoritative = getattr(self._memory, "_authoritative_training_handoffs", {}).get(
            (workspace_id, card.card_id)
        )
        live_payload = structured._workspace.get("latest_training_handoff")
        live_card_id = (
            str(
                (live_payload or {}).get("card_id")
                or (live_payload or {}).get("candidate_id")
                or (live_payload or {}).get("target_id")
                or ""
            ).strip()
            if isinstance(live_payload, dict)
            else ""
        )
        if (
            authoritative is not None
            and authoritative.card_id == card.card_id
            and live_card_id == card.card_id
        ):
            generator = self._memory._training_handoff_generator(workspace_id)
            generator._handoff_cache[authoritative.handoff_id] = authoritative
            return structured, card, generator, authoritative
        if not isinstance(live_payload, dict):
            raise LookupError("No training handoff is available for this card.")
        generator = self._memory._training_handoff_generator(workspace_id)
        handoff = generator.hydrate_handoff(live_payload)
        if handoff is None or not handoff.handoff_id:
            raise ValueError("The current training handoff is invalid.")
        if handoff.card_id != card.card_id:
            raise ValueError("The current training handoff belongs to a different card.")
        requested_handoff_id = handoff_id.strip()
        if requested_handoff_id and requested_handoff_id != handoff.handoff_id:
            raise ValueError("The requested training handoff is no longer current.")
        return structured, card, generator, handoff

    def _persist_training_handoff_progress(
        self,
        *,
        workspace_id: str,
        structured: StructuredMemoryService,
        card: TrainingCardCandidateSnapshot,
        handoff: ProjectHandoff,
        return_evidence_persisted: bool | None = None,
    ) -> dict[str, Any]:
        verified_summary, verification_source = self._verified_training_handoff_evidence(handoff)
        queued_return = self._training_return_evidence_for_card(workspace_id, card.card_id)
        evidence_persisted = (
            return_evidence_persisted
            if return_evidence_persisted is not None
            else bool(queued_return is not None and queued_return.verified)
        )
        evidence_failed = return_evidence_persisted is False or (
            handoff.phase is TrainingPhase.RETURN
            and handoff.status is HandoffStatus.COMPLETED
            and not evidence_persisted
        )
        self_reported = handoff.verification_state == "self_reported"
        returned = (
            handoff.phase is TrainingPhase.RETURN
            and handoff.status is HandoffStatus.COMPLETED
            and (evidence_persisted or self_reported)
        )
        return_mode = "result" if returned else "return_required"
        next_hop_status = (
            "continued_in_chat"
            if returned
            else "evidence_unverified"
            if evidence_failed
            else "return_required"
        )
        continue_in = "chat" if returned else "training"
        accepted_into = "coach" if returned else "training"
        handoff_status = (
            "self_reported"
            if self_reported and returned
            else "verified" if returned else "unverified" if evidence_failed else "ready_to_return"
        )
        default_next = (
            "Return to Coach with the self-reported result; it is not host-verified."
            if self_reported and returned
            else "Return to Coach with the verified result, then route the next card."
            if returned
            else "Retry Return so the verified result is persisted as plan evidence."
            if evidence_failed
            else "Complete Return to persist the verified result and credit this card."
        )
        fallback_action = (
            "Ask Coach for the next training card."
            if returned
            else "Retry Return. The last evidence write did not persist."
            if evidence_failed
            else "Complete Return when the recorded reflection is accurate."
        )
        why_now = (
            "This card returned a self-reported result; it is not host-verified."
            if self_reported and returned
            else "This card completed Learn, Try, Verify, Reflect, and Return with trusted evidence."
            if returned
            else "Return evidence was not persisted, so this card is not credited."
            if evidence_failed
            else "The reflection is recorded. Complete Return to persist the verified result."
        )
        card = self._memory._cards._apply_card_learning_phase(workspace_id, card, handoff.phase.value)
        live_card_title = self._memory._live_training_persist_chrome(
            workspace_id,
            card_title=card.title,
        )["selected_card_title"]
        handoff_payload = TrainingHandoffGenerator._handoff_payload(handoff)
        latest = structured._workspace.get("latest_training_verification")
        if isinstance(latest, dict) and latest.get("card_id") == card.card_id:
            handoff_payload["verification_artifact"] = latest.get("verification_artifact")
        now_iso = self._memory._now().isoformat()
        source_chain = ["training", verification_source, "training_handoff"]
        next_after = card.next_after_completion or default_next
        handoff_state, next_hop = _build_handoff_and_next_hop_payloads(
            card_id=card.card_id,
            card_type=card.card_type,
            card_title=live_card_title,
            scenario_pack=card.scenario_pack,
            handoff=handoff,
            handoff_payload=handoff_payload,
            continue_in=continue_in,
            accepted_into=accepted_into,
            handoff_status=handoff_status,
            next_hop_status=next_hop_status,
            summary=verified_summary,
            why_now=why_now,
            blocked_by="",
            verification_steps=[] if returned else ["Complete Return after reviewing the reflection."],
            success_signal="" if self_reported else verified_summary if returned else "",
            return_with=verified_summary,
            next_after_completion=next_after,
            fallback_action=fallback_action,
            return_mode=return_mode,
            return_summary=verified_summary,
            judged_at=now_iso,
            source_chain=source_chain,
        )
        workspace_update = structured.update_workspace(
            workspace_id=workspace_id,
            latest_training_submode="practice",
            latest_training_handoff=handoff_state,
            latest_training_next_hop=next_hop,
            latest_learning_focus_area=card.focus_area or card.target_skill,
            latest_learning_followup=next_after,
            latest_learning_verified_result=verified_summary if returned and not self_reported else "",
            latest_learning_blocker="",
            latest_learning_partial_progress=(
                verified_summary if self_reported and returned else "" if returned else handoff.reflection
            ),
            latest_learning_outcome=(
                "self_reported"
                if self_reported and returned
                else "tests_passed" if returned else "unverified" if evidence_failed else "return_required"
            ),
            selected_card_id=card.card_id,
            selected_card_type=card.card_type,
            selected_card_title=live_card_title,
            selected_card_status=card.status,
        )
        _record_training_event(
            structured,
            event_type="training_handoff_returned" if returned else "training_handoff_reflection_recorded",
            created_at=now_iso,
            payload={
                "selected_card_id": card.card_id,
                "candidate_status": card.status,
                "handoff_id": handoff.handoff_id,
                "learning_phase": handoff.phase.value,
                "return_mode": return_mode,
                "source_chain": source_chain,
            },
        )
        self._memory._persist_structured(workspace_id)
        return dict(workspace_update)

    def record_training_handoff_reflection(
        self,
        *,
        workspace_id: str,
        card_id: str,
        reflection: str,
        handoff_id: str = "",
        request_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
    ) -> dict[str, Any]:
        return self._memory.run_training_reliability(
            workspace_id,
            request_id=request_id,
            command_id="trainer.training.reflect",
            card_id=card_id,
            handoff_id=handoff_id,
            idempotency_key=idempotency_key,
            revision=revision,
            timeout_ms=timeout_ms,
            cancel=cancel,
            learning_phase="reflect",
            work=lambda: self._record_training_handoff_reflection_body(
                workspace_id=workspace_id,
                card_id=card_id,
                reflection=reflection,
                handoff_id=handoff_id,
            ),
        )

    def _record_training_handoff_reflection_body(
        self,
        *,
        workspace_id: str,
        card_id: str,
        reflection: str,
        handoff_id: str = "",
    ) -> dict[str, Any]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured, card, generator, handoff = self._current_training_handoff(
            resolved_workspace_id, card_id, handoff_id,
        )
        generator._handoff_cache[handoff.handoff_id] = handoff
        now = self._memory._now()
        if handoff.verification_state == "self_reported" and handoff.phase is TrainingPhase.TRY:
            generator._advance_phase(
                handoff,
                TrainingPhase.VERIFY,
                detail="Migrated self-reported manual result before reflection.",
                recorded_at=now,
            )
            generator._sync_handoff_verification_state(handoff, "self_reported")
        if handoff.phase is TrainingPhase.REFLECT and handoff.reflection.strip():
            return dict(structured._workspace)
        if handoff.phase is TrainingPhase.RETURN:
            raise ValueError("A completed training handoff cannot be reflected again.")
        reflected = generator.record_reflection(handoff.handoff_id, reflection, handoff=handoff)
        if reflected is None:
            raise LookupError("Training handoff not found.")
        self._memory._training_handoff_records[reflected.handoff_id] = reflected
        self._memory.record_reflection(
            card.card_id,
            reflected.reflection,
            ["Complete Return to persist the verified result."],
            workspace_id=resolved_workspace_id,
        )
        persisted = self._persist_training_handoff_progress(
            workspace_id=resolved_workspace_id,
            structured=structured,
            card=card,
            handoff=reflected,
        )
        _record_persisted_card_activity(
            self._memory,
            resolved_workspace_id,
            card,
            EVENT_PRACTICE_SUBMISSION_RECORDED,
            reflected.handoff_id,
        )
        return persisted

    def return_training_handoff(
        self,
        *,
        workspace_id: str,
        card_id: str,
        handoff_id: str = "",
        request_id: str = "",
        idempotency_key: str = "",
        revision: int = 0,
        timeout_ms: int = 30_000,
        cancel: bool = False,
    ) -> dict[str, Any]:
        return self._memory.run_training_reliability(
            workspace_id,
            request_id=request_id,
            command_id="trainer.training.return",
            card_id=card_id,
            handoff_id=handoff_id,
            idempotency_key=idempotency_key,
            revision=revision,
            timeout_ms=timeout_ms,
            cancel=cancel,
            learning_phase="return",
            work=lambda: self._return_training_handoff_body(
                workspace_id=workspace_id,
                card_id=card_id,
                handoff_id=handoff_id,
            ),
        )

    def _return_training_handoff_body(
        self,
        *,
        workspace_id: str,
        card_id: str,
        handoff_id: str = "",
    ) -> dict[str, Any]:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured, card, generator, handoff = self._current_training_handoff(
            resolved_workspace_id, card_id, handoff_id,
        )
        if handoff.verification_state == "self_reported":
            if handoff.phase is not TrainingPhase.REFLECT:
                raise ValueError("Return requires a recorded reflection before completion.")
            returned = generator.return_handoff(handoff.handoff_id, handoff=handoff)
            if returned is None:
                raise LookupError("Training handoff not found.")
            self._memory._training_handoff_records[returned.handoff_id] = returned
            return self._persist_training_handoff_progress(
                workspace_id=resolved_workspace_id,
                structured=structured,
                card=card,
                handoff=returned,
                return_evidence_persisted=True,
            )
        verified_summary, verification_source = self._verified_training_handoff_evidence(handoff)
        handoff_assistance = "independent"
        for rec in handoff.evidence:
            rec_level = getattr(rec, "assistance_level", None)
            if rec_level:
                handoff_assistance = merge_assistance_level(handoff_assistance, rec_level)
        already_returned = (
            handoff.phase is TrainingPhase.RETURN and handoff.status is HandoffStatus.COMPLETED
        )
        if already_returned:
            existing = self._training_return_evidence_for_card(resolved_workspace_id, card.card_id)
            if existing is None or not existing.verified:
                try:
                    self._enqueue_training_return_evidence(
                        workspace_id=resolved_workspace_id,
                        card=card,
                        summary=verified_summary,
                        verification_source=verification_source,
                        assistance_level=handoff_assistance,
                    )
                except Exception as exc:
                    logger.warning(
                        "Failed to record card progress for %s, falling back to handoff progress: %s",
                        resolved_workspace_id,
                        exc,
                    )
                    return self._persist_training_handoff_progress(
                        workspace_id=resolved_workspace_id,
                        structured=structured,
                        card=card,
                        handoff=handoff,
                        return_evidence_persisted=False,
                    )
            credited = self._credit_returned_training_card(resolved_workspace_id, card)
            return self._persist_training_handoff_progress(
                workspace_id=resolved_workspace_id,
                structured=structured,
                card=credited,
                handoff=handoff,
                return_evidence_persisted=True,
            )
        if handoff.phase is not TrainingPhase.REFLECT:
            raise ValueError("Return requires Learn, Try, trusted Verify, and Reflect in that order.")
        try:
            self._enqueue_training_return_evidence(
                workspace_id=resolved_workspace_id,
                card=card,
                summary=verified_summary,
                verification_source=verification_source,
                assistance_level=handoff_assistance,
            )
        except Exception as exc:
            logger.warning(
                "Failed to record outcome progress for %s, falling back to handoff progress: %s",
                resolved_workspace_id,
                exc,
            )
            return self._persist_training_handoff_progress(
                workspace_id=resolved_workspace_id,
                structured=structured,
                card=card,
                handoff=handoff,
                return_evidence_persisted=False,
            )
        returned = generator.return_handoff(handoff.handoff_id, handoff=handoff)
        if returned is None:
            raise LookupError("Training handoff not found.")
        credited = self._credit_returned_training_card(resolved_workspace_id, card)
        return self._persist_training_handoff_progress(
            workspace_id=resolved_workspace_id,
            structured=structured,
            card=credited,
            handoff=returned,
            return_evidence_persisted=True,
        )

    def rebind_training_handoff(self, workspace_id: str, card_id: str) -> dict[str, Any]:
        """Rebind the current training handoff to an existing card."""
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        card = self._memory.get_card(resolved_workspace_id, card_id)
        if card is None:
            raise LookupError("Training card not found.")
        if str(getattr(card, "status", "") or "").strip().lower() in {"implemented", "completed"}:
            raise ValueError("This training card is already finished; there is no handoff to rebind.")

        generator = self._memory._training_handoff_generator(resolved_workspace_id)
        payload = structured._workspace.get("latest_training_handoff")
        current = generator.hydrate_handoff(payload) if isinstance(payload, dict) else None
        own_records = [
            item
            for item in self._memory._training_handoff_records.values()
            if item.card_id == card.card_id and item.status is not HandoffStatus.COMPLETED
        ]
        if current is not None and current.card_id == card.card_id:
            handoff = current
        elif own_records:
            handoff = max(
                own_records,
                key=lambda item: (_PHASE_RANK.get(item.phase, 0), item.handoff_id),
            )
        else:
            handoff = generator.build_handoff_record(
                card, {}, response_language=workspace_language(structured._workspace),
            )
            own_evidence = [
                item
                for item in structured._evidence_items.values()
                if item.source_card_id == card.card_id and str(getattr(item, "summary", "") or "").strip()
            ]
            trusted = [item for item in own_evidence if item.verified]
            self_reported = [
                item for item in own_evidence
                if not item.verified and item.verification_source == "self_reported"
            ]
            supporting = trusted or self_reported
            if supporting:
                now = self._memory._now()
                for item in supporting[-3:]:
                    handoff.evidence.append(
                        EvidenceRecord(
                            id=f"ev-{card.card_id}-{uuid4().hex[:10]}",
                            card_id=card.card_id,
                            concept=handoff.handoff_content.concept_practiced,
                            content=item.summary,
                            source=str(item.source or "learner_return"),
                            created_at=now,
                            verified=bool(item.verified),
                            verification_source=str(item.verification_source or ""),
                        )
                    )
                generator._advance_phase(
                    handoff, TrainingPhase.TRY,
                    detail="Rebind restored this card's own recorded attempt.", recorded_at=now,
                )
                generator._advance_phase(
                    handoff, TrainingPhase.VERIFY,
                    detail="Rebind restored this card's own evidence.", recorded_at=now,
                )
                generator._sync_handoff_verification_state(
                    handoff, "verified" if trusted else "self_reported",
                )
        handoff_payload = TrainingHandoffGenerator._handoff_payload(handoff)
        self._memory._authoritative_training_handoffs[(resolved_workspace_id, card.card_id)] = handoff
        self._memory._training_handoff_records[handoff.handoff_id] = handoff
        workspace_patch: dict[str, Any] = {
            "latest_training_handoff": stamp_workspace_scope(handoff_payload, resolved_workspace_id),
            "selected_card_id": card.card_id,
            "selected_card_status": card.status,
        }
        existing_runtime = structured._workspace.get(PLAN_RUNTIME_KEY)
        if not isinstance(existing_runtime, dict):
            existing_runtime = structured._workspace.get("latestPlanRuntime")
        if isinstance(existing_runtime, dict):
            runtime_record = dict(existing_runtime)
            runtime_record["selected_card_id"] = card.card_id
            scoped_runtime = stamp_workspace_scope(runtime_record, resolved_workspace_id)
            if scoped_runtime is not None:
                workspace_patch[PLAN_RUNTIME_KEY] = scoped_runtime
        structured.update_workspace(**workspace_patch)
        self._memory._persist_structured(resolved_workspace_id)
        return {"handoff": handoff_payload, "card": card.model_dump()}
