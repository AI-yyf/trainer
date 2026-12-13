"""PlanRuntimeCoordinator part 4/4: _finish_runtime_advance, persist_plan_runtime_advance_after_adopt, persist_plan_runtime_advance_after_verify, _sync_live_evidence_binding."""

from __future__ import annotations

from typing import Any

from ....core.event_ledger import (
    EVENT_PLAN_REPLANNED_AFTER_FAILURE,
    EVENT_PLAN_STAGE_ADVANCED,
)
from ....core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ....core.workspace_plan_chrome import (
    live_evidence_binding,
)
from ....core.workspace_runtime_checkpoints import (
    build_plan_runtime_recovery,
)
from ....core.workspace_runtime_records import (
    build_plan_runtime_advance_after_adopt,
    build_plan_runtime_advance_after_verify,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    is_current_for_workspace,
    normalize_plan_runtime_recovery,
    stamp_workspace_scope,
)
from .plan_revision import save_plan_advancing_revision
from .plan_runtime_schedule_live_training import PlanRuntimeCoordinatorScheduleLiveTraining


class PlanRuntimeCoordinator(PlanRuntimeCoordinatorScheduleLiveTraining):

    def _finish_runtime_advance(
        self,
        workspace_id: str,
        structured: Any,
        record: dict[str, Any],
        *,
        event_type: str,
        title: str = "",
    ) -> dict[str, Any]:
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._refresh_training_next_challenge_after_runtime_advance(workspace_id, record)
        bound_plan_id = str(record.get("plan_id") or "").strip()

        def _record_stage_event(tx: Any) -> None:
            if self._memory._event_ledger is None or not bound_plan_id:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            payload_ref: dict[str, Any] = {
                "plan_id": bound_plan_id,
                "current_step_id": str(record.get("current_stage_id") or "").strip(),
            }
            if title:
                payload_ref["title"] = title
            self._memory._event_ledger.record_event(
                event_type,
                actor="system",
                scope="plan",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref=payload_ref,
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_stage_event if (self._memory._event_ledger is not None and bound_plan_id) else None,
        )
        return record

    def persist_plan_runtime_advance_after_adopt(
        self,
        workspace_id: str,
        evidence: Any,
        *,
        request_id: str = "",
    ) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        live_id = self.live_selected_training_card_id(workspace_id)
        plan = self._memory.repository.get_latest_plan(workspace_id)
        live_plan = formal_plan_is_live_runtime_identity(plan=plan, runtime=existing, existing=existing)
        if live_plan and plan and plan.frozen:
            return None
        record = build_plan_runtime_advance_after_adopt(
            existing=existing,
            evidence=evidence,
            request_id=request_id or str(getattr(evidence, "id", "") or "").strip(),
            workspace_id=workspace_id,
        )
        if record is None:
            return None
        record = stamp_workspace_scope(
            self._stamp_live_selected_card_id_on_advance(workspace_id, record, live_id=live_id),
            workspace_id,
        )
        if record is None:
            return None
        if live_plan and plan:
            plan.current_step = str(record.get("current_step") or "")
            plan.blocked_reason = str(record.get("blocked_reason") or "")
            plan.why_now = str(record.get("why_now") or "")
            plan.verify_method = list(record.get("verify_method") or [])
            plan.next_after_current = str(record.get("next_after_current") or "")
            plan.updated_at = self._memory._now().isoformat()
            record["current_stage_id"] = plan.current_stage_id
            save_plan_advancing_revision(self._memory.repository, workspace_id, plan)
        return self._finish_runtime_advance(
            workspace_id,
            structured,
            record,
            event_type=EVENT_PLAN_STAGE_ADVANCED,
        )

    def persist_plan_runtime_advance_after_verify(
        self,
        workspace_id: str,
        plan: Any,
        *,
        request_id: str = "",
        replanned_after_failure: bool = False,
    ) -> dict[str, Any] | None:
        """Keep recovered plan_runtime on the same live plan_id after evaluator verify."""
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        live_id = self.live_selected_training_card_id(workspace_id)
        record = build_plan_runtime_advance_after_verify(
            plan=plan,
            existing=existing,
            workspace_id=workspace_id,
            request_id=request_id,
        )
        if record is None:
            return None
        record = stamp_workspace_scope(
            self._stamp_live_selected_card_id_on_advance(workspace_id, record, live_id=live_id),
            workspace_id,
        )
        if record is None:
            return None
        return self._finish_runtime_advance(
            workspace_id,
            structured,
            record,
            event_type=(
                EVENT_PLAN_REPLANNED_AFTER_FAILURE if replanned_after_failure else EVENT_PLAN_STAGE_ADVANCED
            ),
            title=str(getattr(plan, "title", "") or "").strip(),
        )

    def _sync_live_evidence_binding(self, workspace_id: str) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        current = normalize_plan_runtime_recovery(existing)
        if current is None or not is_current_for_workspace(current, workspace_id):
            return current
        pending_ids = [item.id for item in self._memory.evidence_queue(workspace_id).pending]
        live = live_evidence_binding(
            binding=str(current.get("evidence_binding") or ""),
            pending_ids=pending_ids,
            recovered=True,
            current_step=str(current.get("current_step") or ""),
        )
        if live == str(current.get("evidence_binding") or "").strip():
            return current
        record = build_plan_runtime_recovery(
            plan=None,
            plan_runtime=current,
            existing=current,
            evidence_binding=live,
            replace_evidence_binding=True,
            request_id=str(current.get("request_id") or ""),
            workspace_id=workspace_id,
        )
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return current
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._memory._persist_structured(workspace_id)
        return record
