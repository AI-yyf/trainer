"""TrainingHandoffGenerator part 3/5: generate_handoff, build_handoff_record, _atomic_write, _handoff_payload, _parse_phase, _restored_phase."""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from ....core.models import TrainingCardCandidateSnapshot
from ....platform.text import localized_text as _localized_text
from .handoff_generate_verification_checklist import (
    TrainingHandoffGeneratorGenerateVerificationChecklist,
)
from .handoff_models import (
    EvidenceRecord,
    HandoffStatus,
    ProjectHandoff,
    TrainingHandoffContent,
    TrainingPhase,
)

logger = logging.getLogger(__name__)


class TrainingHandoffGeneratorGenerateHandoff(TrainingHandoffGeneratorGenerateVerificationChecklist):

    def generate_handoff(
        self,
        card: TrainingCardCandidateSnapshot,
        learner_result: dict[str, Any],
        mastery_delta: float = 0.0,
        response_language: str | None = None,
    ) -> TrainingHandoffContent:
        """Generate handoff content from a completed training card.

        Args:
            card: The training card that was completed
            learner_result: The learner's answer/result
            mastery_delta: How much mastery improved
            response_language: Learner language for learner-facing templates
                (zh gets the zh catalog; other locales fall back to English)

        Returns:
            Structured handoff content ready to write to project
        """
        concept = getattr(card, "concept", "") or getattr(card, "target_skill", "") or "general"
        card_type = getattr(card, "card_type", "flash") or "flash"
        verification_state = self._verification_state(learner_result)

        # Determine key takeaway based on card type
        template_key = card_type if card_type in self.TAKEAWAY_TEMPLATES else "practice"
        takeaway = _localized_text(
            self.TAKEAWAY_TEMPLATES[template_key],
            self.TAKEAWAY_TEMPLATES_ZH[template_key],
            response_language,
        ).format(
            concept=concept,
            verification=getattr(card, "validation_method", ""),
        )

        # Extract next steps from card
        next_steps = self._extract_next_steps(card, response_language)

        # Identify files to touch
        files_to_touch = self._extract_files_to_touch(card)

        # Generate verification checklist
        verification = self._generate_verification_checklist(
            card, learner_result, response_language=response_language
        )

        # Determine success signal
        success_signal = self._generate_success_signal(
            card,
            learner_result,
            mastery_delta,
            verification_state=verification_state,
            response_language=response_language,
        )

        # Determine project scope
        project_scope = getattr(card, "project_scope", "current") or "current"
        scenario_pack = getattr(card, "scenario_pack", "") or ""
        card_next_after_completion = getattr(card, "next_after_completion", "") or ""

        # Generate evidence location
        evidence_location = self._generate_evidence_location(card, project_scope)

        live_card_title = self._live_handoff_card_title(
            getattr(card, "title", "") or getattr(card, "question", "") or "Training Card"
        )
        content = TrainingHandoffContent(
            card_id=card.card_id,
            card_title=live_card_title or "Training Card",
            card_type=card_type,
            concept_practiced=concept,
            key_takeaway=takeaway,
            scenario_pack=scenario_pack,
            next_after_completion=card_next_after_completion,
            next_steps=next_steps,
            files_to_touch=files_to_touch,
            verification_checklist=verification,
            success_signal=success_signal,
            project_scope=project_scope,
            evidence_location=evidence_location,
            status=HandoffStatus.GENERATED,
            verification_state=verification_state,
            completion_claim=self._completion_claim(
                concept, verification_state, response_language
            ),
            reflection_prompt=getattr(card, "reflection_prompt", "") or "",
            return_with=getattr(card, "return_with", "") or "",
            resume_action=(
                _localized_text(
                    "Return with the verifier output and one reflection on what changed.",
                    "带着验证器输出和一条关于变化的反思回来。",
                    response_language,
                )
                if verification_state == "verified"
                else _localized_text(
                    "Resume this card from the first unfinished verification step.",
                    "从第一个未完成的验证步骤恢复这张卡片。",
                    response_language,
                )
            ),
        )

        logger.info(
            f"Generated handoff for card {card.card_id}: "
            f"concept={concept}, scope={project_scope}"
        )
        return content

    def build_handoff_record(
        self,
        card: TrainingCardCandidateSnapshot,
        learner_result: dict[str, Any],
        mastery_delta: float = 0.0,
        response_language: str | None = None,
    ) -> ProjectHandoff:
        """Build a complete handoff record from card completion."""
        content = self.generate_handoff(
            card, learner_result, mastery_delta, response_language=response_language
        )

        evidence: list[EvidenceRecord] = []
        created_at = datetime.now(timezone.utc)
        phase = self._initial_phase(learner_result)
        evidence_values = self._clean_evidence_values(
            learner_result.get("verified_evidence")
            or learner_result.get("verification_output")
            or learner_result.get("evidence")
        )
        verification_source = self._verification_source(learner_result)
        trusted_verification = self._has_trusted_verification(learner_result)
        if evidence_values:
            for ev in evidence_values:
                evidence.append(EvidenceRecord(
                    id=f"ev-{card.card_id}-{uuid4().hex[:10]}",
                    card_id=card.card_id,
                    concept=getattr(card, "concept", "") or "",
                    content=str(ev),
                    source=verification_source,
                    created_at=created_at,
                    project_scope=getattr(card, "project_scope", None),
                    verified=trusted_verification,
                    verification_source=verification_source if trusted_verification else "",
                    verified_at=created_at if trusted_verification else None,
                ))

        handoff = ProjectHandoff(
            handoff_id=f"handoff-{card.card_id}-{uuid4().hex[:12]}",
            card_id=card.card_id,
            card_title=self._live_handoff_card_title(getattr(card, "title", "") or ""),
            evidence=evidence,
            handoff_content=content,
            status=HandoffStatus.GENERATED,
            verification_state=content.verification_state,
            return_state=self._return_state(content.verification_state),
            resume_token=f"resume-{uuid4().hex}",
            phase=phase,
            phase_history=self._phase_history_for(phase, created_at),
        )

        self._handoff_cache[handoff.handoff_id] = handoff
        return handoff

    @staticmethod
    def _atomic_write(path: Path, content: str) -> None:
        temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
        temporary.write_text(content, encoding="utf-8")
        temporary.replace(path)

    @staticmethod
    def _handoff_payload(handoff: ProjectHandoff) -> dict[str, Any]:
        content = handoff.handoff_content
        return {
            "version": 3,
            "handoff_id": handoff.handoff_id,
            "card_id": handoff.card_id,
            "card_title": handoff.card_title,
            "status": handoff.status.value,
            "written_to_workspace": handoff.written_to_workspace,
            "workspace_path": handoff.workspace_path,
            "verification_state": handoff.verification_state,
            "return_state": handoff.return_state,
            "resume_token": handoff.resume_token,
            "reflected_at": handoff.reflected_at.isoformat() if handoff.reflected_at else None,
            "reflection": handoff.reflection,
            "learning_phase": handoff.phase.value,
            "phase_history": [
                {
                    "phase": event.phase.value,
                    "recorded_at": event.recorded_at.isoformat(),
                    "detail": event.detail,
                }
                for event in handoff.phase_history
            ],
            "returned_at": handoff.returned_at.isoformat() if handoff.returned_at else None,
            "handoff_content": {
                "card_id": content.card_id,
                "card_title": content.card_title,
                "card_type": content.card_type,
                "concept_practiced": content.concept_practiced,
                "key_takeaway": content.key_takeaway,
                "scenario_pack": content.scenario_pack,
                "next_after_completion": content.next_after_completion,
                "next_steps": content.next_steps,
                "files_to_touch": content.files_to_touch,
                "verification_checklist": content.verification_checklist,
                "success_signal": content.success_signal,
                "project_scope": content.project_scope,
                "evidence_location": content.evidence_location,
                "status": content.status.value,
                "verification_state": content.verification_state,
                "completion_claim": content.completion_claim,
                "reflection_prompt": content.reflection_prompt,
                "return_with": content.return_with,
                "resume_action": content.resume_action,
            },
            "evidence": [
                {
                    "id": record.id,
                    "card_id": record.card_id,
                    "concept": record.concept,
                    "content": record.content,
                    "source": record.source,
                    "created_at": record.created_at.isoformat(),
                    "project_scope": record.project_scope,
                    "verified": record.verified,
                    "verification_source": record.verification_source,
                    "verified_at": record.verified_at.isoformat() if record.verified_at else None,
                    "schema_version": record.schema_version,
                    "trust_level": record.trust_level
                    or ("controlled_check" if record.verified else "self_reported"),
                    "result": record.result or ("passed" if record.verified else "unknown"),
                    "artifact_hash": record.artifact_hash,
                    "resource_id": record.resource_id,
                    "resource_version_id": record.resource_version_id,
                    "resource_content_hash": record.resource_content_hash,
                    "resource_location": record.resource_location,
                    "resource_git_sha": record.resource_git_sha,
                    "attempt_evidence_id": record.attempt_evidence_id,
                }
                for record in handoff.evidence
            ],
        }

    @staticmethod
    def _parse_phase(value: object) -> TrainingPhase | None:
        try:
            return TrainingPhase(str(value))
        except ValueError:
            return None

    @classmethod
    def _restored_phase(
        cls,
        payload: dict[str, Any],
        *,
        verification_state: str,
        reflection: str,
        status: HandoffStatus,
    ) -> TrainingPhase:
        requested = cls._parse_phase(payload.get("learning_phase"))
        # Self-reported manual results are a legitimate (untrusted) progression
        # source: the learner completed the task and is reflecting/returning.
        # Honour their persisted phase exactly like verified evidence, without
        # ever upgrading the verification state itself.
        progressed = verification_state in {"verified", "self_reported"}
        reflected = bool(reflection.strip())
        returned = status is HandoffStatus.COMPLETED or bool(payload.get("returned_at"))

        # A completed, reflected return has a durable timestamp. Older
        # snapshots can retain a stale Reflect/Verify display phase; restoring
        # them must not reopen a cycle whose Return already committed.
        if progressed and reflected and status is HandoffStatus.COMPLETED and payload.get("returned_at"):
            return TrainingPhase.RETURN

        if requested is TrainingPhase.RETURN and progressed and reflected and returned:
            return requested
        if requested is TrainingPhase.REFLECT and progressed and reflected:
            return requested
        if requested is TrainingPhase.VERIFY and progressed:
            return requested
        if requested is TrainingPhase.TRY:
            return requested
        if requested is TrainingPhase.LEARN:
            return requested

        if progressed:
            return TrainingPhase.REFLECT if reflected else TrainingPhase.VERIFY
        evidence = payload.get("evidence")
        return TrainingPhase.TRY if isinstance(evidence, list) and evidence else TrainingPhase.LEARN
