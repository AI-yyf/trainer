"""Turn-memory recovery: context pressure, provider capability and streaming checkpoints."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    CoachDefaults,
)
from ....core.workspace_plan_chrome import (
    AFFECT_STATE_KEY,
    STREAMING_CHECKPOINT_KEY,
    TRAINING_CHROME_KEY,
)
from ....core.workspace_runtime_checkpoints import (
    apply_training_chrome_scope,
    build_streaming_checkpoint,
    normalize_provider_capability_recovery,
    normalize_streaming_checkpoint,
    recover_streaming_checkpoint_after_restart,
    select_training_chrome_for_scope,
    select_training_record_for_scope,
)
from ....core.workspace_runtime_records import (
    select_provider_capability_for_scope,
    select_streaming_checkpoint_for_scope,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    PROVIDER_CAPABILITY_KEY,
    normalize_plan_runtime_recovery,
    select_plan_runtime_for_scope,
    stamp_workspace_scope,
)
from ....llm.turn_grounding import (
    sanitize_memory_anchor,
)
from .models import utc_now
from .snapshot_derivation import _normalize_text_items
from .turn_memory_signals import (
    _LATEST_FACT_SPECS,
    _PRESSURE_NORMALIZER_SPECS,
)
from .turn_memory_state import TurnMemoryState


class TurnMemoryRecovery(TurnMemoryState):

    def persist_turn_context_pressure(
        self,
        workspace_id: str,
        *,
        current_task: Any = None,
        affect_state: Any = None,
        learner_state: Any = None,
        teaching_decision: Any = None,
        tone_decision: Any = None,
        adaptation_guide: Any = None,
        project_sources: Any = None,
        principle_notes: Any = None,
        coach_focus: Any = None,
        coach_turn: Any = None,
        next_step_hint: Any = None,
        coaching_adaptation: Any = None,
    ) -> dict[str, Any]:
        """Persist the turn's current task, affect, and teaching chrome onto workspace latest_* facts."""
        inputs = {
            "current_task": current_task,
            "affect_state": affect_state,
            "learner_state": learner_state,
            "teaching_decision": teaching_decision,
            "tone_decision": tone_decision,
            "adaptation_guide": adaptation_guide,
            "project_sources": project_sources,
            "principle_notes": principle_notes,
            "coach_focus": coach_focus,
            "coach_turn": coach_turn,
            "next_step_hint": next_step_hint,
            "coaching_adaptation": coaching_adaptation,
        }
        patch: dict[str, Any] = {}
        for arg_name, storage_key, normalizer in _PRESSURE_NORMALIZER_SPECS:
            record = normalizer(inputs[arg_name], workspace_id, adopt_scope=True)
            if record is not None:
                patch[storage_key] = record
        if AFFECT_STATE_KEY in patch:
            patch["task_urgency"] = patch[AFFECT_STATE_KEY].get("urgency_level") or "medium"
        if not patch:
            return dict(self._memory._structured_for(workspace_id)._workspace)
        return self.update_workspace_state(workspace_id, **patch)

    def persist_provider_capability_recovery(
        self,
        workspace_id: str,
        payload: dict[str, Any],
    ) -> dict[str, Any] | None:
        stamped = {
            **payload,
            "workspace_id": workspace_id,
            "provider_profile_id": (
                payload.get("provider_profile_id")
                or payload.get("providerProfileId")
                or payload.get("profile_id")
                or payload.get("profileId")
                or ""
            ),
        }
        record = normalize_provider_capability_recovery(stamped)
        if record is None:
            return None
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        existing = normalize_provider_capability_recovery(
            self._memory._structured_for(workspace_id)._workspace.get(PROVIDER_CAPABILITY_KEY)
        )
        if existing:
            record["revision"] = int(existing.get("revision") or 0) + 1
        self.update_workspace_state(workspace_id, **{PROVIDER_CAPABILITY_KEY: record})
        return record

    def persist_streaming_checkpoint(
        self,
        workspace_id: str,
        *,
        request_id: str,
        phase: str,
        checkpoint_id: str = "",
        session_id: str = "",
        stream_message_id: str = "",
        stop_reason: str = "",
        error: str = "",
        provider_profile_id: str = "",
        provider_name: str = "",
        base_url: str = "",
        model: str = "",
    ) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        record = build_streaming_checkpoint(
            request_id=request_id,
            phase=phase,
            existing=(
                structured._workspace.get(STREAMING_CHECKPOINT_KEY)
                if isinstance(structured._workspace.get(STREAMING_CHECKPOINT_KEY), dict)
                else None
            ),
            checkpoint_id=checkpoint_id,
            session_id=session_id,
            stream_message_id=stream_message_id,
            stop_reason=stop_reason,
            error=error,
            workspace_id=workspace_id,
            provider_profile_id=provider_profile_id,
            provider_name=provider_name,
            base_url=base_url,
            model=model,
        )
        if record is None:
            return None
        structured.update_workspace(**{STREAMING_CHECKPOINT_KEY: record})
        self._memory._persist_structured(workspace_id)
        return record

    def recover_workspace_facts(self, workspace_id: str) -> dict[str, Any]:
        structured = self._memory._structured_for(workspace_id)
        streaming = recover_streaming_checkpoint_after_restart(
            structured._workspace.get(STREAMING_CHECKPOINT_KEY)
        )
        if streaming and streaming != structured._workspace.get(STREAMING_CHECKPOINT_KEY):
            structured.update_workspace(**{STREAMING_CHECKPOINT_KEY: streaming})
            self._memory._persist_structured(workspace_id)
        workspace = structured._workspace if isinstance(structured._workspace, dict) else {}
        chrome = apply_training_chrome_scope(workspace, workspace_id)
        return {
            PLAN_RUNTIME_KEY: stamp_workspace_scope(
                normalize_plan_runtime_recovery(workspace.get(PLAN_RUNTIME_KEY)),
                workspace_id,
            ),
            PROVIDER_CAPABILITY_KEY: stamp_workspace_scope(
                normalize_provider_capability_recovery(workspace.get(PROVIDER_CAPABILITY_KEY)),
                workspace_id,
            ),
            STREAMING_CHECKPOINT_KEY: stamp_workspace_scope(
                normalize_streaming_checkpoint(workspace.get(STREAMING_CHECKPOINT_KEY)),
                workspace_id,
            ),
            TRAINING_CHROME_KEY: chrome.get(TRAINING_CHROME_KEY),
            "latest_training_handoff": chrome.get("latest_training_handoff"),
            "latest_training_next_hop": chrome.get("latest_training_next_hop"),
            "selected_card_title": chrome.get("selected_card_title") or "",
            **{
                key: selector(
                    next((workspace.get(name) for name in (key, *aliases) if workspace.get(name)), None),
                    workspace_id,
                )
                for key, aliases, selector in _LATEST_FACT_SPECS
            },
        }

    def recover_workspace_facts_for_scope(
        self,
        workspace_id: str,
        *,
        provider_profile_id: str = "",
        provider_name: str = "",
        base_url: str = "",
        model: str = "",
    ) -> dict[str, Any]:
        recovered = self.recover_workspace_facts(workspace_id)
        training_chrome = select_training_chrome_for_scope(
            recovered.get(TRAINING_CHROME_KEY),
            workspace_id,
        )
        return {
            PLAN_RUNTIME_KEY: select_plan_runtime_for_scope(
                recovered.get(PLAN_RUNTIME_KEY),
                workspace_id,
            ),
            PROVIDER_CAPABILITY_KEY: select_provider_capability_for_scope(
                recovered.get(PROVIDER_CAPABILITY_KEY),
                workspace_id=workspace_id,
                provider_profile_id=provider_profile_id,
                provider_name=provider_name,
                base_url=base_url,
                model=model,
            ),
            STREAMING_CHECKPOINT_KEY: select_streaming_checkpoint_for_scope(
                recovered.get(STREAMING_CHECKPOINT_KEY),
                workspace_id=workspace_id,
                provider_profile_id=provider_profile_id,
                provider_name=provider_name,
                base_url=base_url,
                model=model,
            ),
            TRAINING_CHROME_KEY: training_chrome,
            "latest_training_handoff": select_training_record_for_scope(
                recovered.get("latest_training_handoff"),
                workspace_id,
            ),
            "latest_training_next_hop": select_training_record_for_scope(
                recovered.get("latest_training_next_hop"),
                workspace_id,
            ),
            "selected_card_title": (training_chrome or {}).get("selected_card_title") or "",
            **{
                key: selector(recovered.get(key), workspace_id)
                for key, _aliases, selector in _LATEST_FACT_SPECS
            },
        }

    def record_session_message(
        self,
        session_id: str,
        message: str,
        workspace_id: str | None = None,
    ) -> None:
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        self._memory._structured_for(resolved_workspace_id).append_session_message(session_id, message)
        self._memory._persist_structured(resolved_workspace_id)

    def record_recoverable_turn(
        self,
        *,
        workspace_id: str | None = None,
        session_id: str | None,
        user_message: str | None = None,
        scenario: str,
        focus_area: str | None,
        summary: str,
        next_step: str,
        blocker: str | None = None,
        decision: str | None = None,
        teaching_note: str | None = None,
        confidence: str | None = None,
        evidence: list[str] | None = None,
        answer_mode: str | None = None,
        response_language: str | None = None,
        coach_defaults: CoachDefaults | None = None,
        stop_reason: str = "",
    ) -> None:
        """Keep a failed turn resumable without turning it into learning evidence."""
        resolved_workspace_id = self._memory._resolve_workspace_for_write(workspace_id)
        structured = self._memory._structured_for(resolved_workspace_id)
        cleaned_summary = summary.strip()
        cleaned_next_step = next_step.strip()
        cleaned_blocker = str(blocker or "").strip()
        cleaned_decision = str(decision or "").strip()
        cleaned_teaching_note = str(teaching_note or "").strip()
        cleaned_confidence = str(confidence or "").strip()
        cleaned_evidence = _normalize_text_items(evidence, limit=4)
        cleaned_focus = sanitize_memory_anchor(
            str(focus_area or "").strip(),
            str(user_message or "").strip(),
        )

        recovery = {
            "scenario": scenario,
            "focus_area": cleaned_focus,
            "summary": cleaned_summary,
            "next_step": cleaned_next_step,
            "blocker": cleaned_blocker,
            "stop_reason": stop_reason.strip(),
            "updated_at": utc_now().isoformat(),
        }
        workspace_patch: dict[str, Any] = {"latest_recovery": recovery}
        if answer_mode:
            workspace_patch["answer_mode"] = answer_mode.strip()
        if response_language:
            workspace_patch["response_language"] = response_language.strip()
        if coach_defaults:
            workspace_patch.update(self._memory._coach_defaults_workspace_patch(structured, coach_defaults))
        structured.update_workspace(**workspace_patch)
        structured.update_active_thread(
            scenario=scenario,
            focus_area=cleaned_focus,
            summary=cleaned_summary,
            next_step=cleaned_next_step,
            blocker=cleaned_blocker,
            decision=cleaned_decision,
            teaching_note=cleaned_teaching_note,
            confidence=cleaned_confidence,
            evidence=cleaned_evidence,
            recovery_state="provider_or_local",
        )
        if session_id:
            structured.update_session_thread(
                session_id,
                focus_area=cleaned_focus,
                scenario=scenario,
                next_step=cleaned_next_step,
                blocker=cleaned_blocker,
                teaching_signal=cleaned_teaching_note or cleaned_blocker,
                decision=cleaned_decision,
                teaching_note=cleaned_teaching_note,
                confidence=cleaned_confidence,
                evidence=cleaned_evidence,
            )
        self._memory._persist_structured(resolved_workspace_id)
