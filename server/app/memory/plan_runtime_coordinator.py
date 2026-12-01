from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any, cast

from ..core.event_ledger import (
    EVENT_PLAN_CLEARED,
    EVENT_PLAN_GENERATED,
    EVENT_PLAN_REPLANNED_AFTER_FAILURE,
    EVENT_PLAN_STAGE_ADVANCED,
    EVENT_PLAN_UPDATED,
    EVENT_REVIEW_SCHEDULED,
)
from ..core.models import (
    EvidenceItem,
)
from ..core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ..core.workspace_plan_chrome import (
    COACH_TURN_KEY,
    TRAINING_CHROME_KEY,
    bound_plan_leftover_training_live_identity_updates,
    formal_card_is_live_runtime_identity,
    leftover_bound_plan_competing_identity_labels,
    live_evidence_binding,
)
from ..core.workspace_runtime_checkpoints import (
    bind_explicit_generated_plan_runtime,
    build_plan_runtime_recovery,
)
from ..core.workspace_runtime_records import (
    build_plan_runtime_advance_after_adopt,
    build_plan_runtime_advance_after_verify,
    build_plan_runtime_resume,
    build_waiting_composer_evidence,
    build_waiting_verify_evidence,
)
from ..core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    is_current_for_workspace,
    leftover_formal_plan_is_live_for_fill,
    leftover_formal_training_labels,
    normalize_plan_runtime_recovery,
    stamp_workspace_scope,
)
from .models import (
    utc_now,
)

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from .service import MemoryService


class PlanRuntimeCoordinator:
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
        record = build_plan_runtime_recovery(
            plan=plan,
            plan_runtime=plan_runtime,
            existing=structured._workspace.get(PLAN_RUNTIME_KEY)
            if isinstance(structured._workspace.get(PLAN_RUNTIME_KEY), dict)
            else None,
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
        patch: dict[str, Any] = {PLAN_RUNTIME_KEY: record}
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
        leftover_training = bound_plan_leftover_training_live_identity_updates(
            workspace_id=workspace_id,
            generated_step=str(record.get("current_step") or ""),
            workspace=structured._workspace if isinstance(structured._workspace, dict) else {},
            competing_labels=competing_labels,
        )
        patch.update(leftover_training)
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
                        record.get("current_stage_id")
                        or getattr(plan, "current_stage_id", "")
                        or ""
                    ).strip(),
                },
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_plan_bound if (self._memory._event_ledger is not None and bound_plan_id) else None,
        )
        return record


    def clear_workspace_plan(self, workspace_id: str, *, reason: str = "") -> None:
        """Clear the active formal plan binding and emit ``EVENT_PLAN_CLEARED`` atomically."""
        structured = self._memory._structured_for(workspace_id)
        structured._active_training_card_routing = None
        structured.update_workspace(
            **{
                PLAN_RUNTIME_KEY: None,
                "selected_card_id": "",
                "selected_card_status": "",
                "latest_training_next_hop": {},
            }
        )

        def _record_plan_cleared(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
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


    def enqueue_waiting_composer_evidence(
        self,
        workspace_id: str,
        submitted_text: str,
    ) -> EvidenceItem | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        current = normalize_plan_runtime_recovery(existing)
        payload = build_waiting_composer_evidence(
            runtime=current,
            workspace_id=workspace_id,
            submitted_text=submitted_text,
            pending_count=len(self._memory.evidence_queue(workspace_id).pending),
        )
        if payload is None or current is None:
            return None
        item = self._enqueue_waiting_verify_payload(workspace_id, current, payload)
        if item is None:
            return None
        stamped = build_plan_runtime_recovery(
            plan=None,
            plan_runtime={
                "current_step": current.get("current_step"),
                "current_stage_id": current.get("current_stage_id"),
                "blocked_reason": current.get("blocked_reason"),
                "why_now": current.get("why_now"),
                "verify_method": [payload["summary"]],
                "next_after_current": current.get("next_after_current") or "",
                "next_why_now": current.get("next_why_now") or "",
                "next_blocked_reason": current.get("next_blocked_reason") or "",
                "next_verify_method": list(current.get("next_verify_method") or []),
                "resume_state": "waiting",
            },
            existing=current,
            evidence_binding=item.id,
            request_id=str(current.get("request_id") or item.id),
            workspace_id=workspace_id,
        )
        stamped = stamp_workspace_scope(stamped, workspace_id)
        if stamped is None:
            return item
        structured.update_workspace(**{PLAN_RUNTIME_KEY: stamped})
        self._memory._persist_structured(workspace_id)
        return item


    def persist_plan_runtime_advance_after_adopt(
        self,
        workspace_id: str,
        evidence: Any,
        *,
        request_id: str = "",
    ) -> dict[str, Any] | None:
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        # Capture live id before advance mutates runtime overlay.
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
        record = self._stamp_live_selected_card_id_on_advance(
            workspace_id,
            record,
            live_id=live_id,
        )
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        if live_plan and plan:
            # Adoption advances the same formal plan. Leaving its old step in
            # SQLite would make the next hydrate reject the plan as leftover.
            plan.current_step = str(record.get("current_step") or "")
            plan.blocked_reason = str(record.get("blocked_reason") or "")
            plan.why_now = str(record.get("why_now") or "")
            plan.verify_method = list(record.get("verify_method") or [])
            plan.next_after_current = str(record.get("next_after_current") or "")
            plan.updated_at = utc_now().isoformat()
            record["current_stage_id"] = plan.current_stage_id
            from ..training.plan_revision import save_plan_advancing_revision

            save_plan_advancing_revision(self._memory.repository, workspace_id, plan)
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._refresh_training_next_challenge_after_runtime_advance(workspace_id, record)
        bound_plan_id = str(record.get("plan_id") or "").strip()

        def _record_stage_advanced(tx: Any) -> None:
            if self._memory._event_ledger is None or not bound_plan_id:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_PLAN_STAGE_ADVANCED,
                actor="system",
                scope="plan",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={
                    "plan_id": bound_plan_id,
                    "current_step_id": str(record.get("current_stage_id") or "").strip(),
                },
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_stage_advanced if (self._memory._event_ledger is not None and bound_plan_id) else None,
        )
        return record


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
        record = self._stamp_live_selected_card_id_on_advance(
            workspace_id,
            record,
            live_id=live_id,
        )
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._refresh_training_next_challenge_after_runtime_advance(workspace_id, record)
        bound_plan_id = str(record.get("plan_id") or "").strip()
        verify_event_type = (
            EVENT_PLAN_REPLANNED_AFTER_FAILURE
            if replanned_after_failure
            else EVENT_PLAN_STAGE_ADVANCED
        )

        def _record_verify_plan_event(tx: Any) -> None:
            if self._memory._event_ledger is None or not bound_plan_id:
                return
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                verify_event_type,
                actor="system",
                scope="plan",
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                payload_ref={
                    "plan_id": bound_plan_id,
                    "current_step_id": str(record.get("current_stage_id") or "").strip(),
                    "title": str(getattr(plan, "title", "") or "").strip(),
                },
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_verify_plan_event if (self._memory._event_ledger is not None and bound_plan_id) else None,
        )
        return record


    def _stamp_live_selected_card_id_on_advance(
        self,
        workspace_id: str,
        record: dict[str, Any],
        *,
        live_id: str | None = None,
    ) -> dict[str, Any]:
        """Fail-closed: stamp only live selected_card_id; never leftover title invent."""

        resolved = (
            live_id
            if live_id is not None
            else self.live_selected_training_card_id(workspace_id)
        )
        stamped = dict(record)
        # Preserve live id under every advance builder; clear leftover painted ids.
        stamped["selected_card_id"] = (resolved or None)
        return stamped


    def persist_verify_plan_advance_stamp(
        self,
        workspace_id: str,
        advance: dict[str, Any],
    ) -> dict[str, Any] | None:
        """Persist explainable verify advance onto live plan_runtime so hydrate can resurface it."""
        payload = dict(advance) if isinstance(advance, dict) else {}
        if not payload:
            return None
        structured = self._memory._structured_for(workspace_id)
        existing = structured._workspace.get(PLAN_RUNTIME_KEY)
        if not isinstance(existing, dict) or not existing:
            return None
        plan_id = str(payload.get("plan_id") or payload.get("planId") or "").strip()
        existing_plan_id = str(existing.get("plan_id") or existing.get("planId") or "").strip()
        if plan_id and existing_plan_id and plan_id != existing_plan_id:
            return None
        record = dict(existing)
        record["verify_plan_advance"] = {
            "advanced": bool(payload.get("advanced")),
            "what": str(payload.get("what") or "").strip(),
            "why": str(payload.get("why") or "").strip(),
            "next": str(payload.get("next") or "").strip(),
            "plan_id": plan_id or existing_plan_id or None,
        }
        record = stamp_workspace_scope(record, workspace_id)
        if record is None:
            return None
        structured.update_workspace(**{PLAN_RUNTIME_KEY: record})
        self._memory._persist_structured(workspace_id)
        return record["verify_plan_advance"]


    def _training_handoff_owner_card_id(self, workspace_id: str) -> str:
        """Return the open handoff owner id when it maps to a stored, actionable card.

        The handoff owner is the one card whose Learn..Return flow is in flight,
        so it stays live even after a later mint moved the selection elsewhere.
        Terminal (completed return) handoffs and finished cards never count.
        """

        structured = self._memory._structured_for(workspace_id)
        payload = structured._workspace.get("latest_training_handoff")
        if not isinstance(payload, dict):
            return ""
        owner_id = str(payload.get("card_id") or payload.get("candidate_id") or "").strip()
        if not owner_id:
            return ""
        learning_phase = str(payload.get("learning_phase") or "").strip().lower()
        handoff_status = str(payload.get("status") or "").strip().lower()
        if learning_phase == "return" and handoff_status == "completed":
            return ""
        card = self._memory.get_card(workspace_id, owner_id)
        if card is None:
            return ""
        card_status = str(getattr(card, "status", "") or "").strip().lower()
        if card_status in {"implemented", "completed", "archived", "skipped"}:
            return ""
        return owner_id


    def live_selected_training_card_id(self, workspace_id: str) -> str:
        """Return the live selected training card id, or empty when none is live.

        Leftover stored card / title / current_step text never counts as live.
        Same identity rule as plans: live only when recovered runtime still
        carries a matching card id (not title match).
        Guard exception: the current ``latest_training_handoff`` owner may pass
        live checks (reflect/return/grade/activate) so its handoff can finish;
        unrelated leftover cards stay guarded.
        """
        structured = self._memory._structured_for(workspace_id)
        workspace = structured._workspace if isinstance(structured._workspace, dict) else {}
        selected = str(
            workspace.get("selected_card_id") or workspace.get("selectedCardId") or ""
        ).strip()
        routing_selected = ""
        if structured._active_training_card_routing is not None:
            routing_selected = str(
                structured._active_training_card_routing.selected_card_id or ""
            ).strip()
        candidate = selected or routing_selected
        handoff_owner = self._training_handoff_owner_card_id(workspace_id)
        if not candidate:
            # No selection painted: the open handoff owner is the live card.
            return handoff_owner
        card = self._memory.get_card(workspace_id, candidate)
        if card is None:
            return handoff_owner
        if str(getattr(card, "status", "") or "").strip().lower() in {"skipped", "archived"}:
            return ""
        leftover_plan, leftover_runtime, _leftover_task = self._memory._leftover_persist_context(
            workspace_id
        )
        if leftover_runtime:
            carried = str(
                leftover_runtime.get("selected_card_id")
                or leftover_runtime.get("selectedCardId")
                or ""
            ).strip()
            # Live formal plan may still bind via workspace selection when runtime
            # has not yet stamped selected_card_id; leftover-not-live never does.
            if not carried and leftover_formal_plan_is_live_for_fill(
                plan=leftover_plan,
                runtime=leftover_runtime,
                existing=leftover_runtime,
            ):
                carried = candidate
            if not formal_card_is_live_runtime_identity(
                card=card,
                card_id=candidate,
                selected_card_id=carried,
            ):
                # Handoff-owner exception: the owner card stays live even when
                # the recovered runtime carries another (or no) card id.
                return handoff_owner if handoff_owner == candidate else ""
            return candidate
        # No recovered runtime overlay: workspace selected id matching stored card is live.
        return candidate


    def schedule_live_training_card_fsrs_after_verify(
        self,
        workspace_id: str,
        *,
        training_card_id: str,
        passed: bool,
        require_live: bool = True,
        rating: str | None = None,
        assistance_level: str = "independent",
    ) -> dict[str, Any] | None:
        """FSRS schedule for the live selected card only. Never mint. No global promote."""
        from ..training.assistance import (
            is_independent_mastery_eligible,
            normalize_assistance_level,
        )
        from ..training.fsrs_scheduler import (
            TrainingRating,
            card_state_from_payload,
            card_state_to_payload,
            create_training_scheduler,
        )

        cleaned_card_id = str(training_card_id or "").strip()
        if not cleaned_card_id:
            return None
        if require_live:
            live_id = self.live_selected_training_card_id(workspace_id)
            # Fail-closed: leftover-not-live / missing selectedCardId must not FSRS.
            if not live_id or live_id != cleaned_card_id:
                return None
        card = self._memory.get_card(workspace_id, cleaned_card_id)
        if card is None:
            return None
        canonical_assistance = normalize_assistance_level(assistance_level)
        if passed and not is_independent_mastery_eligible(canonical_assistance):
            # Contract v3: engineering passes achieved under hint/guided/demonstrated
            # never earn FSRS GOOD intervals, success streaks, or difficulty increases.
            return {
                "card_id": cleaned_card_id,
                "rating": None,
                "assistance_level": canonical_assistance,
                "engineering_passed": True,
                "independent_mastery_recorded": False,
                "global_promoted": False,
                "minted_card": False,
            }

        structured = self._memory._structured_for(workspace_id)
        workspace = structured._workspace if isinstance(structured._workspace, dict) else {}
        raw_states = workspace.get("latest_training_fsrs_states") or workspace.get(
            "latestTrainingFsrsStates"
        )
        state_map: dict[str, Any] = dict(raw_states) if isinstance(raw_states, dict) else {}
        # Fail-closed: never invent sibling cards — only touch this card_id.
        other_ids = [key for key in state_map if str(key).strip() and str(key).strip() != cleaned_card_id]
        _ = other_ids  # preserved as-is; we do not mint or wipe siblings

        scheduler = create_training_scheduler(deck_id=f"ws:{workspace_id}")
        existing_payload = state_map.get(cleaned_card_id)
        if isinstance(existing_payload, dict):
            existing_state = card_state_from_payload(existing_payload)
            if existing_state is not None:
                scheduler.load_card_states([existing_state])
        concept = str(
            getattr(card, "target_skill", "")
            or getattr(card, "focus_area", "")
            or cleaned_card_id
        ).strip()
        if scheduler.get_card_state(cleaned_card_id) is None:
            created = scheduler.create_card(
                cleaned_card_id,
                concept or cleaned_card_id,
                card_type=str(getattr(card, "card_type", "") or "practice"),
                focus_area=str(getattr(card, "focus_area", "") or "").strip() or None,
            )
            created.project_scope = "current_project"

        rating_map = {
            "again": TrainingRating.AGAIN,
            "hard": TrainingRating.HARD,
            "good": TrainingRating.GOOD,
            "easy": TrainingRating.EASY,
        }
        requested_rating = rating_map.get(str(rating or "").strip().lower())
        rating_enum = requested_rating or (
            TrainingRating.GOOD if passed else TrainingRating.AGAIN
        )
        result = scheduler.process_review(cleaned_card_id, rating_enum)
        updated_state = scheduler.get_card_state(cleaned_card_id)
        if updated_state is None:
            return None
        payload = card_state_to_payload(updated_state)
        previous = existing_payload if isinstance(existing_payload, dict) else {}
        try:
            success_streak = int(previous.get("success_streak") or 0)
        except (TypeError, ValueError):
            success_streak = 0
        try:
            fail_streak = int(previous.get("fail_streak") or 0)
        except (TypeError, ValueError):
            fail_streak = 0
        if passed:
            success_streak += 1
            fail_streak = 0
        else:
            fail_streak += 1
            success_streak = 0
        payload["success_streak"] = success_streak
        payload["fail_streak"] = fail_streak
        ladder = ("easy", "medium", "hard")
        current_difficulty = str(getattr(card, "difficulty", "") or "medium").strip().lower()
        if current_difficulty not in ladder:
            current_difficulty = "medium"
        index = ladder.index(current_difficulty)
        if passed and success_streak >= 2 and index < len(ladder) - 1:
            index += 1
        elif (not passed) and fail_streak >= 2 and index > 0:
            index -= 1
        next_difficulty = ladder[index]
        payload["pedagogy_difficulty"] = next_difficulty
        state_map[cleaned_card_id] = payload
        structured.update_workspace(latest_training_fsrs_states=state_map)
        review_schedule = dict(getattr(card, "review_schedule", None) or {})
        review_schedule.update(
            {
                "card_id": cleaned_card_id,
                "fsrs_difficulty": payload.get("difficulty"),
                "pedagogy_difficulty": next_difficulty,
                "reps": result.reps,
                "lapses": result.lapses,
                "success_streak": success_streak,
                "fail_streak": fail_streak,
            }
        )
        # One transaction boundary for verify: the card update, FSRS state and
        # mastery schedule are written by the single _persist_structured call
        # below. Persisting the card here first could leave a card marked
        # verified with no schedule if the second write failed.
        self._memory.upsert_card(
            workspace_id,
            card.model_copy(
                update={
                    "difficulty": next_difficulty,
                    "review_schedule": review_schedule,
                }
            ),
            persist=False,
        )
        scheduled_mastery = None
        scheduled_concept = ""
        if result.next_due is not None:
            # A card's evidence is labelled with its target skill AND its focus
            # area, and mastery may have been recorded under either. Attach the
            # schedule to the first of them that already has a record — never
            # mint one. Trying only the target skill left every card whose
            # mastery lived under its focus area on the heuristic schedule,
            # so its recall round never landed as an FSRS row.
            for candidate in (
                concept,
                str(getattr(card, "focus_area", "") or "").strip(),
            ):
                if not candidate:
                    continue
                scheduled_mastery = structured.schedule_mastery_review(
                    candidate,
                    next_review_at=result.next_due,
                    due_date=result.next_due,
                    fsrs_state=updated_state.state,
                    stability=result.new_stability,
                    difficulty=result.new_difficulty,
                    reps=result.reps,
                    lapses=result.lapses,
                    step=result.step,
                    last_reviewed_at=result.last_reviewed_at,
                    interval=result.new_interval,
                    retrievability=result.retrievability,
                )
                if scheduled_mastery is not None:
                    scheduled_concept = candidate
                    break
        def _record_review_scheduled(tx: Any) -> None:
            if result.next_due is None or self._memory._event_ledger is None:
                return
            due_at = result.next_due.isoformat()
            canonical_ws = self._memory._canonical_workspace_id(workspace_id)
            self._memory._event_ledger.record_event(
                EVENT_REVIEW_SCHEDULED,
                project_id=canonical_ws,
                workspace_id=canonical_ws,
                scope="learning",
                idempotency_key=f"review-scheduled:{cleaned_card_id}:{due_at}",
                payload_ref={"card_id": cleaned_card_id, "title": concept, "next_due": due_at},
                transaction=tx,
            )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_review_scheduled
            if (result.next_due is not None and self._memory._event_ledger is not None)
            else None,
        )
        return {
            "card_id": cleaned_card_id,
            "rating": rating_enum.name.lower(),
            "interval_days": result.new_interval,
            "next_due": result.next_due.isoformat() if result.next_due else None,
            "stability": result.new_stability,
            "reps": result.reps,
            "lapses": result.lapses,
            "elapsed_days": result.elapsed_days,
            "difficulty": next_difficulty,
            "fsrs_difficulty": payload.get("difficulty"),
            "global_promoted": False,
            "minted_card": False,
            "mastery_review_at": (
                scheduled_mastery.next_review_at.isoformat()
                if scheduled_mastery and scheduled_mastery.next_review_at
                else None
            ),
            "mastery_concept": scheduled_concept or None,
        }


    def schedule_training_card_recall(
        self,
        workspace_id: str,
        *,
        training_card_id: str,
        passed: bool,
        rating: str | None = None,
    ) -> dict[str, Any] | None:
        """FSRS schedule for a recall answer.

        Unlike Verify, recall is not tied to the selected practice card: a due
        flashcard can be answered while another card is selected. The card must
        still exist in this workspace, and the scheduler's ``elapsed_days`` is
        what decides whether this answer is delayed-retention evidence.
        """
        return self.schedule_live_training_card_fsrs_after_verify(
            workspace_id,
            training_card_id=training_card_id,
            passed=passed,
            require_live=False,
            rating=rating,
        )


    def record_chat_demonstrated_concepts(
        self,
        workspace_id: str,
        *,
        user_message: str,
        reply_content: str,
        turn_key: str,
        scenario: str = "",
        active_focus: str = "",
        closed_book: bool = False,
        response_language: str | None = None,
    ) -> list[dict[str, Any]]:
        """Extract 1-3 unverified concepts from a substantive explanation and queue for FSRS review.

        Zero LLM calls, idempotent by ``(workspace_id, concept_key)``, never auto-mints
        formal TrainingCards, and never counts answer display as independent mastery.
        """
        if closed_book:
            return []
        from datetime import timedelta

        from .chat_review_bridge import (
            build_pending_verification_concept_entry,
            extract_unverified_concepts_from_turn,
            normalize_review_concept_key,
        )

        extracted = extract_unverified_concepts_from_turn(
            user_message,
            reply_content,
            scenario=scenario,
            active_focus=active_focus,
            response_language=response_language,
            max_concepts=3,
        )
        if not extracted:
            return []

        structured = self._memory._structured_for(workspace_id)
        canonical_ws = self._memory._canonical_workspace_id(workspace_id)
        mastered_keys = {
            normalize_review_concept_key(m.concept)
            for m in structured._mastery.values()
            if m.score >= 0.72 and m.confidence >= 0.72
        }
        raw_pending = structured._workspace.get("pending_verification_concepts")
        pending_map: dict[str, Any] = dict(raw_pending) if isinstance(raw_pending, dict) else {}

        due_dt = utc_now() + timedelta(days=1)
        cleaned_turn = str(turn_key or "").strip()
        recorded: list[dict[str, Any]] = []
        for item in extracted:
            concept_key = str(item["concept_key"])
            if concept_key in mastered_keys:
                continue
            existing_entry = pending_map.get(concept_key)
            if isinstance(existing_entry, dict) and existing_entry.get("independent_verified") is True:
                continue
            entry = build_pending_verification_concept_entry(
                canonical_ws,
                concept=str(item["concept"]),
                concept_key=concept_key,
                task_hint=str(item["task_hint"]),
                domain_kind=str(item["domain_kind"]),
                turn_key=cleaned_turn,
                existing=existing_entry if isinstance(existing_entry, dict) else None,
                due_at=due_dt,
            )
            pending_map[concept_key] = entry
            structured.schedule_mastery_review(
                entry["concept"],
                next_review_at=due_dt,
                fsrs_state="new",
                reps=0,
            )
            recorded.append(entry)

        if not recorded:
            return []

        structured.update_workspace(pending_verification_concepts=pending_map)

        def _record_chat_review_events(tx: Any) -> None:
            if self._memory._event_ledger is None:
                return
            for entry in recorded:
                ck = str(entry["concept_key"])
                self._memory._event_ledger.record_event(
                    EVENT_REVIEW_SCHEDULED,
                    project_id=canonical_ws,
                    workspace_id=canonical_ws,
                    scope="learning",
                    idempotency_key=f"chat-review:{canonical_ws}:{ck}:{cleaned_turn or 'turn'}",
                    payload_ref={
                        "concept": entry["concept"],
                        "concept_key": ck,
                        "assistance_level": "demonstrated",
                        "next_due": entry["next_review_at"],
                    },
                    transaction=tx,
                )

        self._memory._persist_structured(
            workspace_id,
            in_tx=_record_chat_review_events if self._memory._event_ledger is not None else None,
        )
        return recorded


    def _refresh_training_next_challenge_after_runtime_advance(
        self,
        workspace_id: str,
        runtime: dict[str, Any] | None,
    ) -> None:
        """Training chrome follows recovered current_step, not leftover formal titles."""

        if not isinstance(runtime, dict):
            return
        current_step = str(runtime.get("current_step") or "").strip()
        persist_chrome = self._memory._live_training_persist_chrome(
            workspace_id,
            card_title=current_step,
        )
        # A recovered runtime step is authoritative; cleanup must not blank it.
        live_title = current_step or persist_chrome["selected_card_title"]
        structured = self._memory._structured_for(workspace_id)
        handoff = structured._workspace.get("latest_training_handoff")
        next_hop = structured._workspace.get("latest_training_next_hop")
        recovered_why = str(runtime.get("why_now") or "").strip()
        updates: dict[str, Any] = {
            "selected_card_title": live_title,
            TRAINING_CHROME_KEY: stamp_workspace_scope(
                {"selected_card_title": live_title},
                workspace_id,
            ),
        }
        if isinstance(handoff, dict):
            updates["latest_training_handoff"] = stamp_workspace_scope(
                {**handoff, "card_title": live_title},
                workspace_id,
            )
        hop: dict[str, Any] | None = None
        if current_step:
            hop = {
                **(next_hop if isinstance(next_hop, dict) else {}),
                "title": live_title,
                "card_title": live_title,
            }
            leftover_why = str(hop.get("why_now") or "").strip()
            if recovered_why:
                hop["why_now"] = recovered_why
            elif leftover_why:
                leftover_plan, leftover_runtime, leftover_task = self._memory._leftover_persist_context(
                    workspace_id
                )
                live_plan = formal_plan_is_live_runtime_identity(
                    plan=leftover_plan,
                    runtime=leftover_runtime,
                    existing=leftover_runtime,
                )
                leftover_labels = leftover_formal_training_labels(
                    plan=leftover_plan,
                    task_title=leftover_task,
                    live_plan=live_plan,
                    live_task=False,
                )
                if leftover_why in leftover_labels:
                    hop["why_now"] = ""
            updates["latest_training_next_hop"] = stamp_workspace_scope(hop, workspace_id)
        elif isinstance(next_hop, dict):
            cleared_hop = dict(next_hop)
            cleared_hop["title"] = ""
            cleared_hop["card_title"] = ""
            cleared_hop.pop("cardTitle", None)
            updates["latest_training_next_hop"] = stamp_workspace_scope(
                cleared_hop,
                workspace_id,
            )
        structured.update_workspace(**updates)
        if current_step and hop is not None:
            # Runtime advance is authoritative for the next training hop, even
            # when leftover-plan cleanup would otherwise blank its title.
            structured.update_workspace(
                latest_training_next_hop=stamp_workspace_scope(hop, workspace_id),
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
        stored = str(current.get("evidence_binding") or "").strip()
        if live == stored:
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

