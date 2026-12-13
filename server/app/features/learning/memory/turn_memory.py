"""Turn-memory coordinator facade: coach settings, reflections and evaluation feedback."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ....core.models import (
    CoachDefaults,
    UserProfile,
)
from ....core.workspace_plan_chrome import (
    COACHING_FOCUS_KEY,
    EVALUATION_KEY,
)
from ....core.workspace_runtime_records import (
    normalize_latest_coaching_focus,
    normalize_latest_evaluation,
)
from ....llm.turn_grounding import (
    sanitize_memory_anchor,
)
from .snapshot_derivation import _normalize_text_items
from .turn_memory_admission import (
    _admit_reflection_fields,
    _resolve_memory_provenance_admission,
)
from .turn_memory_signals import (
    _BACKED_PROVENANCES,
    _COACH_DEFAULT_PREF_FIELDS,
)
from .turn_memory_signals import explanation_feedback as explanation_feedback
from .turn_memory_signals import (
    message_requests_explicit_learning_note as message_requests_explicit_learning_note,
)
from .turn_memory_signals import (
    message_requests_lecture_note_save as message_requests_lecture_note_save,
)
from .turn_memory_turn import TurnMemoryTurn


class TurnMemoryCoordinator(TurnMemoryTurn):

    def save_coach_settings(
        self,
        *,
        workspace_id: str | None = None,
        response_language: str | None = None,
        answer_mode: str | None = None,
        teaching_style: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        follow_current_file: bool | None = None,
        context_detail: str | None = None,
        include_current_file: bool | None = None,
        include_selection: bool | None = None,
        include_diagnostics: bool | None = None,
        include_related_files: bool | None = None,
        resource_search_mode: str | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        workspace_patch: dict[str, Any] = {"workspace_id": resolved_workspace_id}

        if answer_mode:
            structured.remember_preference("answer_mode", answer_mode, source="coach-settings")
            workspace_patch["answer_mode"] = answer_mode
        if response_language:
            structured.remember_preference("response_language", response_language, source="coach-settings")
            workspace_patch["response_language"] = response_language
        normalized_teaching_style = (teaching_style or "").strip()
        if normalized_teaching_style:
            structured.remember_preference("teaching_style", normalized_teaching_style, source="coach-settings")
            existing_profile = self._memory.repository.get_profile(resolved_workspace_id) or UserProfile()
            updated_profile = existing_profile.model_copy(update={"teaching_style": normalized_teaching_style})
            self._memory.repository.save_profile(resolved_workspace_id, updated_profile)
            structured.update_profile(**updated_profile.model_dump())
        if coach_defaults is not None:
            coach_defaults_dumped = coach_defaults.model_dump(exclude_unset=True)
            for key in _COACH_DEFAULT_PREF_FIELDS:
                if key in coach_defaults_dumped:
                    structured.remember_preference(key, getattr(coach_defaults, key), source="coach-settings")
            workspace_patch.update(self._memory._coach_defaults_workspace_patch(structured, coach_defaults))
        for flag_key, flag_value in (
            ("follow_current_file", follow_current_file),
            ("include_current_file", include_current_file),
            ("include_selection", include_selection),
            ("include_diagnostics", include_diagnostics),
            ("include_related_files", include_related_files),
        ):
            if flag_value is not None:
                workspace_patch[flag_key] = flag_value
        if context_detail:
            workspace_patch["context_detail"] = context_detail
        normalized_resource_search_mode = (resource_search_mode or "").strip()
        if normalized_resource_search_mode:
            workspace_patch["resource_search_mode"] = normalized_resource_search_mode
            structured.remember_preference(
                "resource_search_mode",
                normalized_resource_search_mode,
                source="coach-settings",
            )

        structured.update_workspace(**workspace_patch)
        personal_service = getattr(self._memory, "personal_memory_service", None)
        if personal_service is not None:
            global_updates: dict[str, Any] = {}
            if response_language:
                global_updates["response_language"] = response_language
            if answer_mode:
                global_updates["answer_policy"] = answer_mode
            if normalized_teaching_style:
                global_updates["teaching_style"] = normalized_teaching_style
            if coach_defaults is not None and "custom_skills" in coach_defaults.model_dump(exclude_unset=True):
                global_updates["custom_skills"] = list(coach_defaults.custom_skills)
            if global_updates:
                personal_service.update_profile(workspace_id=resolved_workspace_id, **global_updates)
        self._memory._persist_structured(resolved_workspace_id)

    def record_reflection(
        self,
        task_id: str,
        summary: str,
        action_items: list[str] | None = None,
        workspace_id: str | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        self._memory._structured_for(resolved_workspace_id).add_reflection(task_id, summary, action_items)
        self._memory._persist_structured(resolved_workspace_id)

    def record_coaching_reflection(
        self,
        *,
        workspace_id: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        review_note: str | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        user_message: str | None = None,
        memory_provenance: Mapping[str, str] | None = None,
    ) -> None:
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
        cleaned_review_note = (admitted.review_note or "").strip()
        cleaned_decision = (admitted.decision or "").strip()
        cleaned_teaching_note = (admitted.teaching_note or "").strip()
        cleaned_confidence = (confidence or "").strip()
        cleaned_evidence = _normalize_text_items(admitted.evidence, limit=4)
        cleaned_focus = sanitize_memory_anchor(str(admitted.focus_area or "").strip(), user_message)
        reflection_parts = [cleaned_summary, cleaned_next_step, cleaned_decision, cleaned_teaching_note]
        if admitted.review_note:
            reflection_parts.append(cleaned_review_note)
        reflection_summary = " ".join(part for part in reflection_parts if part).strip()
        if not reflection_summary:
            if workspace_id:
                resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
                self._stamp_coach_provenance(
                    resolved_workspace_id,
                    self._memory._structured_for(resolved_workspace_id),
                    admission,
                )
                self._memory._persist_structured(resolved_workspace_id)
            return

        if not workspace_id:
            return
        task_id = cleaned_focus or scenario or "coach-turn"
        action_items = [
            item
            for item in (cleaned_next_step, cleaned_decision, cleaned_teaching_note, cleaned_review_note)
            if item
        ]
        self.record_reflection(task_id, reflection_summary, action_items, workspace_id=workspace_id)
        structured = self._memory._structured_for(workspace_id)
        teaching_signal = (
            cleaned_teaching_note or cleaned_decision or cleaned_review_note or cleaned_next_step or cleaned_summary
        )
        structured.update_workspace(
            workspace_id=workspace_id,
            latest_coach_scenario=scenario,
            latest_coach_summary=cleaned_summary,
            latest_coach_next_step=cleaned_next_step,
            latest_coach_review_note=cleaned_review_note,
            latest_coach_focus_area=cleaned_focus,
            latest_coach_reflection=reflection_summary,
            latest_coach_teaching_signal=teaching_signal,
            latest_coach_decision=cleaned_decision,
            latest_coach_teaching_note=cleaned_teaching_note,
            latest_coach_confidence=cleaned_confidence,
            latest_coach_evidence=cleaned_evidence,
            **{
                COACHING_FOCUS_KEY: normalize_latest_coaching_focus(
                    {
                        "summary": cleaned_summary,
                        "next_step": cleaned_next_step,
                        "focus_area": cleaned_focus,
                        "teaching_goal": cleaned_teaching_note,
                    },
                    workspace_id,
                    adopt_scope=True,
                ),
            },
        )

        latest_session = structured.snapshot().session
        if latest_session:
            structured.update_session_thread(
                latest_session.session_id,
                focus_area=cleaned_focus,
                scenario=scenario,
                blocker=cleaned_review_note,
                teaching_signal=teaching_signal,
                decision=cleaned_decision,
                teaching_note=cleaned_teaching_note,
                confidence=cleaned_confidence,
                evidence=cleaned_evidence,
            )

        normalized_focus = self._memory._adaptation._normalize_focus_area(cleaned_focus)
        focus_backing = admission.focus_backing()
        mastery_allowed = focus_backing is None or focus_backing in _BACKED_PROVENANCES

        if normalized_focus and mastery_allowed:
            structured.update_mastery(normalized_focus, delta=0.05, confidence=0.62, review_after_days=2)
        if cleaned_next_step and normalized_focus and mastery_allowed:
            structured.update_mastery(
                f"{normalized_focus.lower().replace(' ', '-')}:next-step",
                delta=0.08,
                confidence=0.68,
                review_after_days=1,
            )

        if cleaned_review_note:
            weakness_key = (
                normalized_focus.lower().replace(" ", "-")
                if normalized_focus
                else f"{scenario}-review"
            )
            structured.record_weakness(
                weakness_key,
                cleaned_review_note,
                severity=2,
                review_after_days=2,
                context=cleaned_summary or cleaned_next_step,
            )
        if cleaned_review_note or cleaned_next_step or cleaned_summary:
            structured.remember_teaching_signal(
                key=normalized_focus or scenario or "coach-reflection",
                signal=cleaned_review_note or cleaned_next_step or cleaned_summary,
                source_focus=(admitted.focus_area or "").strip(),
                scenario=scenario,
                source="coach-reflection",
            )
        self._memory.record_teaching_assets_from_reflection(
            workspace_id,
            scenario=scenario,
            focus_area=admitted.focus_area,
            summary=cleaned_summary,
            next_step=cleaned_next_step,
            review_note=cleaned_review_note or None,
        )
        self._stamp_coach_provenance(workspace_id, structured, admission)
        self._memory._persist_structured(workspace_id)

    def record_evaluation_feedback(
        self,
        *,
        workspace_id: str | None = None,
        concepts: list[str],
        failed_checks: list[str],
        missing_requirements: list[str],
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        normalized_concepts = [item.strip() for item in concepts if item and item.strip()]
        normalized_failed_checks = [item.strip() for item in failed_checks if item and item.strip()]
        normalized_missing = [item.strip() for item in missing_requirements if item and item.strip()]
        feedback_summary = "; ".join(normalized_failed_checks or normalized_missing or normalized_concepts)
        focus_anchor = normalized_concepts[0] if normalized_concepts else "evaluation"

        structured.update_workspace(
            **{
                "latest_evaluation_feedback": feedback_summary,
                "latest_evaluation_failed_checks": list(normalized_failed_checks),
                "latest_evaluation_missing_requirements": list(normalized_missing),
                EVALUATION_KEY: normalize_latest_evaluation(
                    {
                        "summary": feedback_summary,
                        "next_step": "; ".join(normalized_failed_checks or normalized_missing),
                        "headline": focus_anchor,
                    },
                    resolved_workspace_id,
                    adopt_scope=True,
                ),
            }
        )
        if feedback_summary:
            structured.remember_teaching_signal(
                key=f"{focus_anchor}::evaluation-feedback",
                signal=feedback_summary,
                source_focus=focus_anchor,
                scenario="review_reflection",
                source="evaluation-feedback",
            )
        self._memory._persist_structured(resolved_workspace_id)
