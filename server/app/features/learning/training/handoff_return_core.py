"""HandoffReturnCoordinator part 1/3: __init__, _verified_training_handoff_evidence, _training_return_evidence_for_card, _training_return_plan_runtime_bind, _bind_training_return_evidence_to_plan_runtime, _enqueue_training_return_evidence, _credit_returned_training_card."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any

from ....core.models import EvidenceItem, TrainingCardCandidateSnapshot
from ....core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ....core.workspace_live_identity import (
    stale_formal_training_labels as leftover_formal_training_labels,
)
from ....features.learning.training.plan_revision import binding_matches_plan
from ....features.workspace.remote_identity import validate_remote_verification_artifact
from .assistance import merge_assistance_level, normalize_assistance_level
from .handoff import (
    ProjectHandoff,
)

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService


class HandoffReturnCoordinatorCore:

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
