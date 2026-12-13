"""Turn-memory turn persistence: recoverable turns, provenance stamping and the turn write."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ....core.models import (
    CoachDefaults,
)
from ....llm.turn_grounding import (
    sanitize_memory_anchor,
)
from .snapshot_derivation import _normalize_text_items
from .structured_memory_service import StructuredMemoryService
from .turn_memory_admission import (
    _admit_reflection_fields,
    _MemoryProvenanceAdmission,
    _resolve_memory_provenance_admission,
)
from .turn_memory_recovery import TurnMemoryRecovery
from .turn_memory_signals import _COACH_DEFAULT_PREF_FIELDS


class TurnMemoryTurn(TurnMemoryRecovery):

    def _stamp_coach_provenance(
        self,
        workspace_id: str,
        structured: StructuredMemoryService,
        admission: _MemoryProvenanceAdmission,
    ) -> None:
        if not admission.requested:
            return
        structured.update_workspace(
            latest_coach_provenance=dict(admission.provenance),
            latest_coach_grounding_outcome=admission.outcome,
        )

    def record_turn_memory(
        self,
        *,
        workspace_id: str | None = None,
        session_id: str | None,
        user_message: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        answer_mode: str | None = None,
        response_language: str | None = None,
        review_note: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        teaching_goal: str | None = None,
        exercise_prompt: dict[str, Any] | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        memory_provenance: Mapping[str, str] | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        admission = _resolve_memory_provenance_admission(memory_provenance)
        admitted = _admit_reflection_fields(
            admission,
            focus_area=focus_area,
            summary=summary,
            next_step=next_step,
            review_note=review_note,
            decision=decision,
            teaching_note=teaching_note,
            evidence=evidence,
        )
        cleaned_summary = admitted.summary.strip()
        cleaned_next_step = admitted.next_step.strip()
        cleaned_focus = sanitize_memory_anchor(
            (admitted.focus_area or "").strip(),
            (user_message or "").strip(),
        )
        normalized_answer_mode = (answer_mode or "").strip()
        normalized_response_language = (response_language or "").strip()
        normalized_teaching_goal = (teaching_goal or "").strip()
        normalized_decision = (admitted.decision or "").strip()
        normalized_teaching_note = (admitted.teaching_note or "").strip()
        normalized_confidence = (confidence or "").strip()
        normalized_evidence = _normalize_text_items(admitted.evidence, limit=4)

        if answer_mode:
            structured.remember_preference("answer_mode", answer_mode, source="coach-turn")
        if response_language:
            structured.remember_preference("response_language", response_language, source="coach-turn")
        if cleaned_focus:
            structured.remember_preference("focus_area", cleaned_focus, source="coach-turn")
            structured.remember_preference("last_focus_area", cleaned_focus, source="coach-turn")
        if normalized_teaching_goal:
            structured.remember_preference("latest_teaching_goal", normalized_teaching_goal, source="coach-turn")
        if normalized_decision:
            structured.remember_preference("latest_turn_decision", normalized_decision, source="coach-turn")
        if normalized_teaching_note:
            structured.remember_preference("latest_turn_teaching_note", normalized_teaching_note, source="coach-turn")
        if normalized_confidence:
            structured.remember_preference("latest_turn_confidence", normalized_confidence, source="coach-turn")
        if normalized_evidence:
            structured.remember_preference("latest_turn_evidence", " | ".join(normalized_evidence), source="coach-turn")
        if coach_defaults is not None:
            coach_defaults_dumped = coach_defaults.model_dump(exclude_unset=True)
            for key in _COACH_DEFAULT_PREF_FIELDS:
                if key in coach_defaults_dumped:
                    structured.remember_preference(key, getattr(coach_defaults, key), source="coach-defaults")

        blocker_text = (admitted.review_note or "").strip()
        existing_active_thread = structured.snapshot().workspace.get("active_thread")
        existing_verified_result = (
            str(existing_active_thread.get("verified_result") or "").strip()
            if isinstance(existing_active_thread, dict)
            else ""
        )
        verified_result = ""
        if (
            cleaned_summary
            and admission.summary_verification_trusted()
            and ("verified" in cleaned_summary.lower() or "通过" in cleaned_summary or "完成" in cleaned_summary)
        ):
            verified_result = cleaned_summary
        elif existing_verified_result and cleaned_focus:
            existing_focus = (
                str(existing_active_thread.get("focus_area") or "").strip()
                if isinstance(existing_active_thread, dict)
                else ""
            )
            if not existing_focus or existing_focus == cleaned_focus:
                verified_result = existing_verified_result

        teaching_signal = (
            normalized_teaching_note
            or normalized_teaching_goal
            or normalized_decision
            or blocker_text
            or cleaned_next_step
            or cleaned_summary
        ).strip()
        continuity_note = " | ".join(
            part
            for part in (cleaned_focus, cleaned_next_step, normalized_decision or blocker_text or normalized_teaching_goal)
            if part
        ).strip()
        workspace_patch: dict[str, Any] = {
            "workspace_id": resolved_workspace_id,
            "latest_turn_scenario": scenario,
            "latest_turn_summary": cleaned_summary,
            "latest_turn_next_step": cleaned_next_step,
            "latest_turn_focus_area": cleaned_focus,
            "latest_turn_verified_result": verified_result,
            "latest_turn_blocker": blocker_text,
            "latest_turn_teaching_signal": teaching_signal,
            "latest_turn_continuity_note": continuity_note,
            "latest_turn_decision": normalized_decision,
            "latest_turn_teaching_note": normalized_teaching_note,
            "latest_turn_confidence": normalized_confidence,
            "latest_turn_evidence": normalized_evidence,
        }
        if normalized_answer_mode:
            workspace_patch["answer_mode"] = normalized_answer_mode
        if response_language:
            workspace_patch["response_language"] = response_language
        if normalized_teaching_goal:
            workspace_patch["latest_turn_teaching_goal"] = normalized_teaching_goal
        if isinstance(exercise_prompt, dict) and exercise_prompt:
            workspace_patch["exercise_prompt"] = dict(exercise_prompt)
        if coach_defaults:
            workspace_patch.update(self._memory._coach_defaults_workspace_patch(structured, coach_defaults))
        structured.update_workspace(**workspace_patch)
        structured.update_active_thread(
            scenario=scenario,
            focus_area=cleaned_focus,
            summary=cleaned_summary,
            next_step=cleaned_next_step,
            blocker=blocker_text,
            verified_result=verified_result,
            decision=normalized_decision,
            teaching_note=normalized_teaching_note,
            confidence=normalized_confidence,
            evidence=normalized_evidence,
        )
        if session_id:
            structured.update_session_thread(
                session_id,
                focus_area=cleaned_focus,
                scenario=scenario,
                next_step=cleaned_next_step,
                blocker=blocker_text,
                verified_result=verified_result,
                teaching_signal=teaching_signal,
                decision=normalized_decision,
                teaching_note=normalized_teaching_note,
                confidence=normalized_confidence,
                evidence=normalized_evidence,
            )
        topic = cleaned_focus or scenario or "coach-turn"
        toggles = (
            coach_defaults.workspace_memory_toggles.model_dump()
            if coach_defaults
            else {"decisions": True, "patterns": True, "resources": True}
        )
        if cleaned_summary or cleaned_next_step:
            if toggles.get("decisions", True):
                structured.remember_decision(
                    topic,
                    normalized_decision or cleaned_summary or cleaned_next_step,
                    rationale=normalized_teaching_note or admitted.review_note or "",
                    next_step=cleaned_next_step,
                )
            if toggles.get("patterns", True):
                structured.remember_progress(
                    scenario,
                    cleaned_focus,
                    cleaned_summary or cleaned_next_step,
                    cleaned_next_step,
                )
            if teaching_signal:
                structured.remember_teaching_signal(
                    key=topic,
                    signal=teaching_signal,
                    source_focus=cleaned_focus,
                    scenario=scenario,
                    source="coach-turn",
                )
        if session_id and cleaned_next_step and toggles.get("patterns", True):
            structured.add_session_highlight(session_id, cleaned_next_step)
        if session_id and cleaned_summary and toggles.get("decisions", True):
            structured.add_session_highlight(session_id, cleaned_summary)
        if normalized_answer_mode:
            structured.remember_preference("teaching_preference.answer_mode", normalized_answer_mode, source="coach-turn")
        if normalized_response_language:
            structured.remember_preference(
                "teaching_preference.response_language",
                normalized_response_language,
                source="coach-turn",
            )
        self._stamp_coach_provenance(resolved_workspace_id, structured, admission)
        self._memory._persist_structured(resolved_workspace_id)
