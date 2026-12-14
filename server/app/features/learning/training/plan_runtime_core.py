"""PlanRuntimeCoordinator part 1/4: __init__, persist_plan_runtime_recovery, bind_explicit_generated_plan, clear_workspace_plan, _enqueue_waiting_verify_payload, enqueue_waiting_verify_evidence, persist_plan_runtime_resume."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

from ....core.event_ledger import (
    EVENT_PLAN_CLEARED,
    EVENT_PLAN_GENERATED,
    EVENT_PLAN_UPDATED,
)
from ....core.models import EvidenceItem
from ....core.workspace_plan_chrome import (
    COACH_TURN_KEY,
    bound_plan_leftover_training_live_identity_updates,
    leftover_bound_plan_competing_identity_labels,
)
from ....core.workspace_runtime_checkpoints import (
    bind_explicit_generated_plan_runtime,
    build_plan_runtime_recovery,
)
from ....core.workspace_runtime_records import (
    build_plan_runtime_resume,
    build_waiting_verify_evidence,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    stamp_workspace_scope,
)

if TYPE_CHECKING:
    from ....features.learning.memory.service import MemoryService


class PlanRuntimeCoordinatorCore:

    """Coordinates plan runtime binding, advance persistence, and live-card FSRS scheduling."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    def persist_plan_runtime_recovery(
        self,
        workspace_id: str,
        *,
        plan: Any | None = None,
        plan_runtime: dict[str, Any] | None = None,
        evidence_binding: str = "",
        request_id: str = "",
        replace_evidence_binding: bool = False,
    ) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        record = build_plan_runtime_recovery(
            plan=plan,
            plan_runtime=plan_runtime,
            existing=existing if isinstance(existing, dict) else None,
            evidence_binding=evidence_binding,
            request_id=request_id,
            workspace_id=workspace_id,
            replace_evidence_binding=replace_evidence_binding,
        )
        if record is None:
            return None
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._memory._persist_structured(workspace_id)
        return record

    def bind_explicit_generated_plan(
        self,
        workspace_id: str,
        plan: Any,
    ) -> dict[str, Any] | None:
        """User-visible generate makes this plan live. Do not text-match leftover into it."""
        _leftover_plan, leftover_runtime, _leftover_task = self._memory._leftover_persist_context(workspace_id)
        existing = leftover_runtime if isinstance(leftover_runtime, dict) else {}
        structured = self._memory._structured_for(workspace_id)
        record = bind_explicit_generated_plan_runtime(
            plan=plan,
            existing=existing,
            workspace_id=workspace_id,
            evidence_binding=str(existing.get("evidence_binding") or existing.get("evidenceBinding") or ""),
            request_id=str(
                existing.get("request_id")
                or existing.get("requestId")
                or getattr(plan, "id", "")
                or getattr(plan, "plan_id", "")
                or ""
            ),
        )
        if record is None:
            return None
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        patch: dict[str, Any] = {PLAN_RUNTIME_KEY: record, "review_queue_cleared_plan_id": ""}
        turn = structured._workspace.get(COACH_TURN_KEY)
        if not isinstance(turn, dict):
            turn = structured._workspace.get("latestCoachTurn")
        if isinstance(turn, dict):
            cleaned = dict(turn)
            cleaned["suggested_actions"] = []
            cleaned.pop("suggestedActions", None)
            patch[COACH_TURN_KEY] = cleaned
        leftover_plans: list[Any] | tuple[Any, ...] | None = []
        list_plans = getattr(self._memory.repository, "list_plans", None)
        if callable(list_plans):
            leftover_plans = cast("list[Any]", list_plans(workspace_id))
        competing_labels = leftover_bound_plan_competing_identity_labels(
            plan=plan,
            runtime=record,
            existing=record,
            card_titles=[
                str(getattr(card, "title", "") or "")
                for card in self._memory.get_cards(workspace_id)
            ],
            leftover_plans=leftover_plans,
        )
        patch.update(
            bound_plan_leftover_training_live_identity_updates(
                workspace_id=workspace_id,
                generated_step=str(record.get("current_step") or ""),
                workspace=structured._workspace if isinstance(structured._workspace, dict) else {},
                competing_labels=competing_labels,
            )
        )
        previous_plan_id = str(existing.get("plan_id") or existing.get("planId") or "").strip()
        bound_plan_id = str(record.get("plan_id") or "").strip()
        structured.update_workspace(**patch)

        def _record_plan_bound(tx: Any) -> None:
            if self._memory._event_ledger is None or not bound_plan_id:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            event_kind = (
                EVENT_PLAN_UPDATED
                if previous_plan_id and previous_plan_id == bound_plan_id
                else EVENT_PLAN_GENERATED
            )
            self._memory._event_ledger.record_event(
                event_kind,
                actor="learner",
                scope="plan",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={
                    "plan_id": bound_plan_id,
                    "title": str(getattr(plan, "title", "") or "").strip(),
                    "current_step_id": str(
                        record.get("current_stage_id") or getattr(plan, "current_stage_id", "") or ""
                    ).strip(),
                },
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_plan_bound if (self._memory._event_ledger is not None and bound_plan_id) else None,
        )
        return record

    def clear_workspace_plan(
        self,
        workspace_id: str,
        *,
        reason: str = "",
        delete_persisted: bool = True,
    ) -> None:
        """Clear the active formal plan binding, delete persisted plan rows, and emit ``EVENT_PLAN_CLEARED``."""
        canonical_ws = self._memory._canonical_workspace_id(workspace_id)
        structured = self._memory._structured_for(workspace_id)
        structured._active_training_card_routing = None
        structured._workspace.pop("latestPlanRuntime", None)
        structured.update_workspace(
            **{
                PLAN_RUNTIME_KEY: None,
                "selected_card_id": "",
                "selected_card_status": "",
                "latest_training_next_hop": {},
                "live_training_selection": {},
                "latest_training_handoff": {},
                "review_queue_cleared_plan_id": "",
            }
        )
        if delete_persisted:
            delete_fn = getattr(self._memory.repository, "delete_plans", None)
            if callable(delete_fn):
                delete_fn(workspace_id)
                if canonical_ws and canonical_ws != workspace_id:
                    delete_fn(canonical_ws)

        def _record_plan_cleared(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            self._memory._event_ledger.record_event(
                EVENT_PLAN_CLEARED,
                actor="learner",
                scope="plan",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={"reason": str(reason or "").strip()},
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_plan_cleared if self._memory._event_ledger is not None else None,
        )
        self._memory._invalidate_snapshot_cache()

    def _enqueue_waiting_verify_payload(
        self,
        workspace_id: str,
        runtime: dict[str, Any] | None,
        payload: dict[str, Any],
    ) -> EvidenceItem | None:
        concepts = payload.get("concepts")
        current_step = str(concepts[0] if isinstance(concepts, list) and concepts else "").strip()
        if not current_step:
            return None
        existing = next(
            (
                item
                for item in self._memory.evidence_queue(workspace_id).pending
                if item.source == payload["source"]
                and item.summary == payload["summary"]
                and current_step in item.concepts
            ),
            None,
        )
        item = existing or self._memory.enqueue_evidence(
            workspace_id,
            EvidenceItem(
                summary=payload["summary"],
                source=payload["source"],
                concepts=list(payload["concepts"]),
                outcome=payload["outcome"],
                target_plan_stage_id=payload["target_plan_stage_id"],
            ),
            verified=False,
        )
        if runtime is not None and not str(runtime.get("evidence_binding") or "").strip():
            runtime["evidence_binding"] = item.id
            structured = self._memory._structured_for(workspace_id)
            structured.update_workspace(**{PLAN_RUNTIME_KEY: runtime})
            self._memory._persist_structured(workspace_id)
        return item

    def enqueue_waiting_verify_evidence(
        self,
        workspace_id: str,
        runtime: dict[str, Any] | None,
    ) -> EvidenceItem | None:
        payload = build_waiting_verify_evidence(runtime=runtime, workspace_id=workspace_id)
        if payload is None:
            return None
        return self._enqueue_waiting_verify_payload(workspace_id, runtime, payload)

    def persist_plan_runtime_resume(
        self,
        workspace_id: str,
        *,
        accepted: dict[str, Any] | None,
        request_id: str,
        reply_facts: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        record = build_plan_runtime_resume(
            existing=existing,
            accepted=accepted,
            request_id=request_id,
            workspace_id=workspace_id,
            reply_facts=reply_facts,
        )
        if record is None:
            return None
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._memory._persist_structured(workspace_id)
        self.enqueue_waiting_verify_evidence(workspace_id, record)
        latest = structured._workspace.get(PLAN_RUNTIME_KEY)
        return latest if isinstance(latest, dict) else record
