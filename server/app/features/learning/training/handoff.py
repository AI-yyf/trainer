"""TrainingHandoffGenerator part 5/5: write_handoff_to_workspace, _persist_transition, record_try, record_verification, record_reflection, return_handoff, complete_return."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from .handoff_models import EvidenceRecord as EvidenceRecord
from .handoff_models import HandoffStatus as HandoffStatus
from .handoff_models import ProjectHandoff as ProjectHandoff
from .handoff_models import TrainingHandoffContent as TrainingHandoffContent
from .handoff_models import TrainingPhase as TrainingPhase
from .handoff_render_handoff_markdown import TrainingHandoffGeneratorRenderHandoffMarkdown

logger = logging.getLogger(__name__)


class TrainingHandoffGenerator(TrainingHandoffGeneratorRenderHandoffMarkdown):

    def write_handoff_to_workspace(
        self,
        handoff: ProjectHandoff,
        workspace_root: Path | None = None,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str | None = None,
    ) -> Path | None:
        """Write handoff evidence to workspace.

        Returns the path where evidence was written, or None if failed.
        """
        root = workspace_root or self._workspace_root
        if not root:
            logger.warning("No workspace root set, cannot write handoff")
            return None

        try:
            safe_scope = self._safe_path_segment(handoff.handoff_content.project_scope, "current")
            safe_card_id = self._safe_path_segment(handoff.card_id, "training-card")
            evidence_dir = root / "notes" / "training-handoffs" / safe_scope
            evidence_dir.mkdir(parents=True, exist_ok=True)

            if handoff.status is not HandoffStatus.COMPLETED:
                handoff.status = HandoffStatus.WRITTEN
            handoff.written_to_workspace = True
            handoff_file = evidence_dir / f"{safe_card_id}.md"
            handoff_content = self._render_handoff_markdown(
                handoff,
                leftover_plan=leftover_plan,
                leftover_runtime=leftover_runtime,
                leftover_task_title=leftover_task_title,
            )
            self._atomic_write(handoff_file, handoff_content)

            for ev in handoff.evidence:
                ev_file = evidence_dir / f"{self._safe_path_segment(ev.id, 'evidence')}.txt"
                self._atomic_write(ev_file, ev.content)

            handoff.workspace_path = str(handoff_file)
            payload_file = evidence_dir / f"{safe_card_id}.json"
            self._atomic_write(
                payload_file,
                json.dumps(self._handoff_payload(handoff), ensure_ascii=False, indent=2, sort_keys=True),
            )
            self._handoff_cache[handoff.handoff_id] = handoff

            logger.info(f"Wrote handoff to {handoff_file}")
            return handoff_file

        except Exception as e:
            logger.error(f"Failed to write handoff to workspace: {e}")
            handoff.status = HandoffStatus.FAILED
            handoff.written_to_workspace = False
            return None

    def _persist_transition(self, handoff: ProjectHandoff) -> None:
        if self._workspace_root is not None:
            persisted_path = self.write_handoff_to_workspace(handoff)
            if persisted_path is None or handoff.status is HandoffStatus.FAILED:
                raise OSError(f"Unable to persist training handoff {handoff.handoff_id}.")
        self._handoff_cache[handoff.handoff_id] = handoff

    def record_try(
        self,
        handoff_id: str,
        attempt: str | list[str],
        *,
        source: str = "learner_submission",
    ) -> ProjectHandoff | None:
        """Record an inspectable attempt before any verification can advance."""
        handoff = self.resume_handoff(handoff_id)
        if handoff is None:
            return None
        if handoff.phase is not TrainingPhase.LEARN:
            raise ValueError("A training attempt can only be recorded after Learn and before Verify.")

        values = self._clean_evidence_values(attempt)
        if not values:
            raise ValueError("A training attempt needs an inspectable result.")
        now = datetime.now(timezone.utc)
        normalized_source = str(source or "learner_submission").strip().lower()
        for value in values:
            handoff.evidence.append(
                EvidenceRecord(
                    id=f"ev-{handoff.card_id}-{uuid4().hex[:10]}",
                    card_id=handoff.card_id,
                    concept=handoff.handoff_content.concept_practiced,
                    content=value,
                    source=normalized_source,
                    created_at=now,
                    project_scope=handoff.handoff_content.project_scope,
                )
            )
        self._advance_phase(
            handoff,
            TrainingPhase.TRY,
            detail="Learner submitted an inspectable practice attempt.",
            recorded_at=now,
        )
        self._sync_handoff_verification_state(handoff, "verification_required")
        self._persist_transition(handoff)
        return handoff

    def record_verification(
        self,
        handoff_id: str,
        evidence: str | list[str],
        *,
        evidence_source: str,
        verified_by_evaluator: bool,
        reflection: str = "",
    ) -> ProjectHandoff | None:
        """Attach verifier evidence without permitting a Learn-to-Verify jump.

        Calling this with a learner-controlled source or without evaluator
        attestation leaves the handoff in ``verification_required``.
        """
        handoff = self.resume_handoff(handoff_id)
        if handoff is None:
            return None
        if handoff.phase is TrainingPhase.LEARN:
            logger.warning("Rejected verification before a training attempt for %s", handoff_id)
            return handoff
        if handoff.phase is TrainingPhase.RETURN:
            logger.warning("Rejected verification after a completed training return for %s", handoff_id)
            return handoff
        values = self._clean_evidence_values(evidence)
        source = self._canonical_verification_source(evidence_source)
        trusted = bool(values and verified_by_evaluator and source in self._TRUSTED_VERIFICATION_SOURCES)
        now = datetime.now(timezone.utc)
        for value in values:
            handoff.evidence.append(
                EvidenceRecord(
                    id=f"ev-{handoff.card_id}-{uuid4().hex[:10]}",
                    card_id=handoff.card_id,
                    concept=handoff.handoff_content.concept_practiced,
                    content=value,
                    source=source,
                    created_at=now,
                    project_scope=handoff.handoff_content.project_scope,
                    verified=trusted,
                    verification_source=source if trusted else "",
                    verified_at=now if trusted else None,
                )
            )
        if trusted and handoff.phase is TrainingPhase.TRY:
            self._advance_phase(
                handoff,
                TrainingPhase.VERIFY,
                detail=f"Trusted verification recorded from {source}.",
                recorded_at=now,
            )
        state = "verified" if trusted else handoff.verification_state
        if values and not trusted and state != "verified":
            state = "verification_required"
        self._sync_handoff_verification_state(handoff, state)

        reflection_text = reflection.strip()
        if reflection_text and handoff.phase is TrainingPhase.VERIFY and state == "verified":
            handoff.reflection = reflection_text
            handoff.reflected_at = now
            self._advance_phase(
                handoff,
                TrainingPhase.REFLECT,
                detail="Learner recorded a reflection after trusted verification.",
                recorded_at=now,
            )
        elif reflection_text:
            logger.warning("Reflection was not recorded before trusted verification for %s", handoff_id)
        self._persist_transition(handoff)
        return handoff

    def record_reflection(
        self,
        handoff_id: str,
        reflection: str,
        *,
        handoff: ProjectHandoff | None = None,
    ) -> ProjectHandoff | None:
        """Record reflection after trusted verification or a self-reported manual result."""
        handoff = handoff or self.resume_handoff(handoff_id)
        if handoff is None:
            return None
        if handoff.phase is not TrainingPhase.VERIFY or handoff.verification_state not in {
            "verified",
            "self_reported",
        }:
            raise ValueError(
                "Reflection requires verification or a self-reported manual result "
                "after a recorded training attempt."
            )
        reflection_text = reflection.strip()
        if not reflection_text:
            raise ValueError("A reflection is required before returning this training handoff.")
        now = datetime.now(timezone.utc)
        handoff.reflection = reflection_text
        handoff.reflected_at = now
        self._advance_phase(
            handoff,
            TrainingPhase.REFLECT,
            detail="Learner recorded a reflection after trusted verification.",
            recorded_at=now,
        )
        self._persist_transition(handoff)
        return handoff

    def return_handoff(
        self,
        handoff_id: str,
        *,
        handoff: ProjectHandoff | None = None,
    ) -> ProjectHandoff | None:
        """Complete Return only after the reflection phase is durable."""
        handoff = handoff or self.resume_handoff(handoff_id)
        if handoff is None:
            return None
        if handoff.phase is not TrainingPhase.REFLECT:
            raise ValueError("Return requires Learn, Try, trusted Verify, and Reflect in that order.")
        now = datetime.now(timezone.utc)
        self._advance_phase(
            handoff,
            TrainingPhase.RETURN,
            detail="Training handoff returned after reflection.",
            recorded_at=now,
        )
        handoff.returned_at = now
        handoff.status = HandoffStatus.COMPLETED
        self._persist_transition(handoff)
        return handoff

    def complete_return(self, handoff_id: str) -> ProjectHandoff | None:
        """Compatibility alias for the explicit Return transition."""
        return self.return_handoff(handoff_id)
