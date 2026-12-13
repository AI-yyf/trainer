"""TrainingHandoffGenerator part 4/5: _restored_phase_history, _handoff_from_payload, resume_handoff, hydrate_handoff, _render_handoff_markdown."""

from __future__ import annotations

import json
import logging
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from uuid import uuid4

from .handoff_generate_handoff import TrainingHandoffGeneratorGenerateHandoff
from .handoff_models import (
    EvidenceRecord,
    HandoffStatus,
    ProjectHandoff,
    TrainingHandoffContent,
    TrainingPhase,
    TrainingPhaseEvent,
)

logger = logging.getLogger(__name__)


class TrainingHandoffGeneratorRenderHandoffMarkdown(TrainingHandoffGeneratorGenerateHandoff):

    @classmethod
    def _restored_phase_history(
        cls,
        value: object,
        *,
        phase: TrainingPhase,
        fallback_at: datetime,
    ) -> list[TrainingPhaseEvent]:
        if isinstance(value, list):
            events: list[TrainingPhaseEvent] = []
            for item in value:
                if not isinstance(item, dict):
                    events = []
                    break
                event_phase = cls._parse_phase(item.get("phase"))
                recorded_at = cls._parse_datetime(item.get("recorded_at"))
                if event_phase is None or recorded_at is None:
                    events = []
                    break
                events.append(
                    TrainingPhaseEvent(
                        phase=event_phase,
                        recorded_at=recorded_at,
                        detail=str(item.get("detail") or ""),
                    )
                )
            expected = list(cls._phase_sequence()[: len(events)])
            if events and [event.phase for event in events] == expected and events[-1].phase is phase:
                return events

        return [
            TrainingPhaseEvent(
                phase=phase,
                recorded_at=fallback_at,
                detail="Recovered handoff state; earlier phase history is unavailable.",
            )
        ]

    @classmethod
    def _handoff_from_payload(cls, payload: dict[str, Any]) -> ProjectHandoff | None:
        raw_content = payload.get("handoff_content")
        if not isinstance(raw_content, dict):
            return None
        try:
            content = TrainingHandoffContent(
                card_id=str(raw_content.get("card_id") or payload.get("card_id") or ""),
                card_title=str(raw_content.get("card_title") or payload.get("card_title") or "Training Card"),
                card_type=str(raw_content.get("card_type") or "practice"),
                concept_practiced=str(raw_content.get("concept_practiced") or "general"),
                key_takeaway=str(raw_content.get("key_takeaway") or ""),
                scenario_pack=str(raw_content.get("scenario_pack") or ""),
                next_after_completion=str(raw_content.get("next_after_completion") or ""),
                next_steps=[str(item) for item in raw_content.get("next_steps", []) if str(item).strip()],
                files_to_touch=[str(item) for item in raw_content.get("files_to_touch", []) if str(item).strip()],
                verification_checklist=[
                    str(item) for item in raw_content.get("verification_checklist", []) if str(item).strip()
                ],
                success_signal=str(raw_content.get("success_signal") or ""),
                project_scope=str(raw_content.get("project_scope") or "current"),
                evidence_location=str(raw_content.get("evidence_location") or "notes/training-handoffs/current"),
                status=HandoffStatus(str(raw_content.get("status") or HandoffStatus.GENERATED.value)),
                verification_state=str(raw_content.get("verification_state") or "evidence_required"),
                completion_claim=str(raw_content.get("completion_claim") or "No completion claim has been established."),
                reflection_prompt=str(raw_content.get("reflection_prompt") or ""),
                return_with=str(raw_content.get("return_with") or ""),
                resume_action=str(raw_content.get("resume_action") or ""),
            )
            evidence = [
                EvidenceRecord(
                    id=str(item.get("id") or ""),
                    card_id=str(item.get("card_id") or content.card_id),
                    concept=str(item.get("concept") or ""),
                    content=str(item.get("content") or ""),
                    source=str(item.get("source") or "learner_submission"),
                    created_at=cls._parse_datetime(item.get("created_at")) or datetime.now(timezone.utc),
                    project_scope=str(item.get("project_scope")) if item.get("project_scope") else None,
                    verified=bool(item.get("verified")),
                    verification_source=str(item.get("verification_source") or ""),
                    verified_at=cls._parse_datetime(item.get("verified_at")),
                    schema_version=int(item.get("schema_version") or 1),
                    trust_level=str(item.get("trust_level") or ""),
                    result=str(item.get("result") or ""),
                    artifact_hash=str(item.get("artifact_hash") or ""),
                    resource_id=str(item.get("resource_id") or ""),
                    resource_version_id=str(item.get("resource_version_id") or ""),
                    resource_content_hash=str(item.get("resource_content_hash") or ""),
                    resource_location=(
                        dict(item["resource_location"])
                        if isinstance(item.get("resource_location"), dict)
                        else {}
                    ),
                    resource_git_sha=(
                        str(item.get("resource_git_sha"))
                        if item.get("resource_git_sha")
                        else None
                    ),
                    attempt_evidence_id=str(item.get("attempt_evidence_id") or ""),
                )
                for item in payload.get("evidence", [])
                if isinstance(item, dict)
            ]
            status = HandoffStatus(str(payload.get("status") or HandoffStatus.GENERATED.value))
            verification_state = str(payload.get("verification_state") or content.verification_state)
            reflection = str(payload.get("reflection") or "")
            reflected_at = cls._parse_datetime(payload.get("reflected_at"))
            phase = cls._restored_phase(
                payload,
                verification_state=verification_state,
                reflection=reflection,
                status=status,
            )
            phase_history = cls._restored_phase_history(
                payload.get("phase_history"),
                phase=phase,
                fallback_at=reflected_at or datetime.now(timezone.utc),
            )
            return ProjectHandoff(
                handoff_id=str(payload.get("handoff_id") or ""),
                card_id=str(payload.get("card_id") or content.card_id),
                card_title=str(payload.get("card_title") or content.card_title),
                evidence=evidence,
                handoff_content=content,
                status=status,
                written_to_workspace=bool(payload.get("written_to_workspace")),
                workspace_path=str(payload.get("workspace_path")) if payload.get("workspace_path") else None,
                verification_state=verification_state,
                return_state=str(payload.get("return_state") or cls._return_state(verification_state)),
                resume_token=str(payload.get("resume_token") or f"resume-{uuid4().hex}"),
                reflected_at=reflected_at,
                reflection=reflection,
                phase=phase,
                phase_history=phase_history,
                returned_at=cls._parse_datetime(payload.get("returned_at")),
            )
        except (TypeError, ValueError):
            logger.warning("Unable to restore persisted training handoff", exc_info=True)
            return None

    def resume_handoff(
        self,
        handoff_id: str,
        workspace_root: Path | None = None,
    ) -> ProjectHandoff | None:
        """Restore a handoff after an interruption without upgrading its evidence state."""
        if handoff_id in self._handoff_cache:
            return self._handoff_cache[handoff_id]
        root = workspace_root or self._workspace_root
        if not root:
            return None
        handoff_root = root / "notes" / "training-handoffs"
        if not handoff_root.is_dir():
            return None
        for record_path in handoff_root.rglob("*.json"):
            try:
                payload = json.loads(record_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if not isinstance(payload, dict) or payload.get("handoff_id") != handoff_id:
                continue
            handoff = self._handoff_from_payload(payload)
            if handoff is not None:
                self._handoff_cache[handoff.handoff_id] = handoff
                return handoff
        return None

    def hydrate_handoff(self, payload: dict[str, Any]) -> ProjectHandoff | None:
        """Restore a persisted handoff into this generator's transition cache."""
        handoff = self._handoff_from_payload(payload)
        if handoff is not None and handoff.handoff_id:
            self._handoff_cache[handoff.handoff_id] = handoff
        return handoff

    def _render_handoff_markdown(
        self,
        handoff: ProjectHandoff,
        *,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str | None = None,
    ) -> str:
        """Render handoff as markdown for workspace storage."""
        content = handoff.handoff_content
        live_title = self._live_handoff_card_title(
            content.card_title,
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )
        heading = f"# Training Handoff: {live_title}" if live_title else "# Training Handoff"
        lines = [
            heading,
            "",
            f"**Card ID:** {content.card_id}",
            f"**Type:** {content.card_type}",
            f"**Concept:** {content.concept_practiced}",
            f"**Status:** {handoff.status.value}",
            f"**Learning Phase:** {handoff.phase.value}",
            f"**Verification State:** {handoff.verification_state}",
            f"**Return State:** {handoff.return_state}",
            f"**Generated:** {datetime.now(timezone.utc).isoformat()}",
            "",
            "## Context",
        ]
        if content.scenario_pack:
            lines.append(f"**Scenario Pack:** {content.scenario_pack}")
        lines.extend([
            f"**Project Scope:** {content.project_scope}",
            f"**Evidence Location:** `{content.evidence_location}`",
        ])
        if content.next_after_completion:
            lines.append(f"**Next After Completion:** {content.next_after_completion}")

        lines.extend([
            "",
            "## Key Takeaway",
            content.key_takeaway,
            "",
            "## Evidence Claim",
            content.completion_claim,
            "",
            "## Next Steps",
        ])
        for i, step in enumerate(content.next_steps, 1):
            lines.append(f"{i}. {step}")

        lines.extend([
            "",
            "## Verification Checklist",
        ])
        for item in content.verification_checklist:
            lines.append(f"- [ ] {item}")

        if content.reflection_prompt:
            lines.extend([
                "",
                "## Reflect",
                content.reflection_prompt,
            ])
        if handoff.reflection:
            lines.extend([
                "",
                "## Reflection Result",
                handoff.reflection,
            ])
        if content.return_with or content.resume_action:
            lines.extend([
                "",
                "## Return / Resume",
                f"**Return with:** {content.return_with or 'One inspectable verification result.'}",
                f"**Resume action:** {content.resume_action or 'Resume the first unfinished step.'}",
            ])

        if content.files_to_touch:
            lines.extend([
                "",
                "## Files to Touch",
            ])
            for f in content.files_to_touch:
                lines.append(f"- `{f}`")

        lines.extend([
            "",
            "## Success Signal",
            content.success_signal,
            "",
            "## Evidence",
        ])

        if handoff.evidence:
            for ev in handoff.evidence:
                state = "verified" if ev.verified else "unverified"
                lines.append(f"- [{state}] [{ev.id}] {ev.content[:100]}...")
        else:
            lines.append("*No evidence recorded yet*")

        lines.extend([
            "",
            "---",
            "*Auto-generated by Trainer handoff system*",
        ])

        return "\n".join(lines)
