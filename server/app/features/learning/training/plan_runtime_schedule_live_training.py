"""PlanRuntimeCoordinator part 3/4: schedule_live_training_card_fsrs_after_verify, schedule_training_card_recall, _refresh_training_next_challenge_after_runtime_advance."""

from __future__ import annotations

from typing import Any

from ....core.event_ledger import (
    EVENT_REVIEW_SCHEDULED,
)
from ....core.workspace_live_identity import formal_plan_is_live_runtime_identity
from ....core.workspace_plan_chrome import (
    TRAINING_CHROME_KEY,
)
from ....core.workspace_scope_runtime import (
    leftover_formal_training_labels,
    stamp_workspace_scope,
)
from .assistance import (
    fsrs_rating_for_outcome,
    is_independent_mastery_eligible,
    normalize_assistance_level,
)
from .fsrs_scheduler import (
    TrainingRating,
    card_state_from_payload,
    card_state_to_payload,
    create_training_scheduler,
)
from .plan_runtime_enqueue_waiting_composer import PlanRuntimeCoordinatorEnqueueWaitingComposer


class PlanRuntimeCoordinatorScheduleLiveTraining(PlanRuntimeCoordinatorEnqueueWaitingComposer):

    def schedule_live_training_card_fsrs_after_verify(
        self,
        workspace_id: str,
        *,
        training_card_id: str,
        passed: bool,
        require_live: bool = True,
        rating: str | None = None,
        assistance_level: str = "independent",
        replace_last_review: bool = False,
    ) -> dict[str, Any] | None:
        """FSRS schedule for the live selected card only. Never mint. No global promote."""
        cleaned_card_id = str(training_card_id or "").strip()
        if not cleaned_card_id:
            return None
        if require_live and self.live_selected_training_card_id(workspace_id) != cleaned_card_id:
            return None
        card = self._memory.get_card(workspace_id, cleaned_card_id)
        if card is None:
            return None
        canonical_assistance = normalize_assistance_level(assistance_level)
        requested_rating = str(rating or "").strip().lower()
        explicit_again = requested_rating == "again"
        if passed and not explicit_again and canonical_assistance in {"demonstrated", "unknown"}:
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
        raw_states = workspace.get("latest_training_fsrs_states") or workspace.get("latestTrainingFsrsStates")
        state_map: dict[str, Any] = dict(raw_states) if isinstance(raw_states, dict) else {}

        scheduler = create_training_scheduler(deck_id=f"ws:{workspace_id}")
        existing_payload = state_map.get(cleaned_card_id)
        base_payload: dict[str, Any] | None = existing_payload if isinstance(existing_payload, dict) else None
        replaced_without_snapshot = False
        if replace_last_review and isinstance(base_payload, dict):
            pre_snapshot = base_payload.get("pre_review_snapshot")
            if isinstance(pre_snapshot, dict):
                base_payload = pre_snapshot
            else:
                replaced_without_snapshot = True
        if isinstance(base_payload, dict):
            existing_state = card_state_from_payload(base_payload)
            if existing_state is not None:
                scheduler.load_card_states([existing_state])
        concept = str(
            getattr(card, "target_skill", "") or getattr(card, "focus_area", "") or cleaned_card_id
        ).strip()
        if scheduler.get_card_state(cleaned_card_id) is None:
            created = scheduler.create_card(
                cleaned_card_id,
                concept or cleaned_card_id,
                card_type=str(getattr(card, "card_type", "") or "practice"),
                focus_area=str(getattr(card, "focus_area", "") or "").strip() or None,
            )
            created.project_scope = "current_project"
        pre_review_state = scheduler.get_card_state(cleaned_card_id)
        pre_review_snapshot = (
            {k: v for k, v in base_payload.items() if k != "pre_review_snapshot"}
            if isinstance(base_payload, dict)
            else (card_state_to_payload(pre_review_state) if pre_review_state is not None else None)
        )

        rating_map = {
            "again": TrainingRating.AGAIN,
            "hard": TrainingRating.HARD,
            "good": TrainingRating.GOOD,
            "easy": TrainingRating.EASY,
        }
        independent_pass = bool(
            passed and not explicit_again and is_independent_mastery_eligible(canonical_assistance)
        )
        derived_rating = fsrs_rating_for_outcome(passed, canonical_assistance)
        if explicit_again or not passed:
            rating_enum = TrainingRating.AGAIN
        elif rating is not None and not independent_pass and passed:
            rating_enum = TrainingRating.HARD
        else:
            rating_enum = rating_map.get(requested_rating) or rating_map.get(
                derived_rating, TrainingRating.GOOD if independent_pass else TrainingRating.AGAIN
            )
        if replaced_without_snapshot and isinstance(existing_payload, dict):
            existing_due = existing_payload.get("due")
            return {
                "card_id": cleaned_card_id,
                "rating": rating_enum.name.lower(),
                "assistance_level": canonical_assistance,
                "independent_mastery_recorded": independent_pass,
                "interval_days": existing_payload.get("interval", existing_payload.get("scheduled_days")),
                "next_due": existing_due if isinstance(existing_due, str) else None,
                "stability": existing_payload.get("stability"),
                "reps": existing_payload.get("reps"),
                "lapses": existing_payload.get("lapses"),
                "elapsed_days": existing_payload.get("elapsed_days", 0),
                "difficulty": str(getattr(card, "difficulty", "") or "medium").strip().lower(),
                "fsrs_difficulty": existing_payload.get("difficulty"),
                "global_promoted": False,
                "minted_card": False,
                "mastery_review_at": None,
                "mastery_concept": None,
                "skipped_double_advance": True,
            }
        result = scheduler.process_review(cleaned_card_id, rating_enum)
        updated_state = scheduler.get_card_state(cleaned_card_id)
        if updated_state is None:
            return None
        payload = card_state_to_payload(updated_state)
        if isinstance(pre_review_snapshot, dict):
            payload["pre_review_snapshot"] = pre_review_snapshot
        previous = base_payload if isinstance(base_payload, dict) else {}
        try:
            success_streak = int(previous.get("success_streak") or 0)
        except (TypeError, ValueError):
            success_streak = 0
        try:
            fail_streak = int(previous.get("fail_streak") or 0)
        except (TypeError, ValueError):
            fail_streak = 0
        if not replaced_without_snapshot:
            if independent_pass:
                success_streak += 1
                fail_streak = 0
            elif not passed:
                fail_streak += 1
                success_streak = 0
        payload["success_streak"] = success_streak
        payload["fail_streak"] = fail_streak
        ladder = ("easy", "medium", "hard")
        current_difficulty = str(getattr(card, "difficulty", "") or "medium").strip().lower()
        index = ladder.index(current_difficulty) if current_difficulty in ladder else 1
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
        self._memory.upsert_card(
            workspace_id,
            card.model_copy(update={"difficulty": next_difficulty, "review_schedule": review_schedule}),
            persist=False,
        )
        scheduled_mastery = None
        scheduled_concept = ""
        if result.next_due is not None:
            for candidate in (concept, str(getattr(card, "focus_area", "") or "").strip()):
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
            "assistance_level": canonical_assistance,
            "independent_mastery_recorded": independent_pass,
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
        assistance_level: str = "independent",
        replace_last_review: bool = False,
    ) -> dict[str, Any] | None:
        return self.schedule_live_training_card_fsrs_after_verify(
            workspace_id,
            training_card_id=training_card_id,
            passed=passed,
            require_live=False,
            rating=rating,
            assistance_level=assistance_level,
            replace_last_review=replace_last_review,
        )

    def _refresh_training_next_challenge_after_runtime_advance(
        self,
        workspace_id: str,
        runtime: dict[str, Any] | None,
    ) -> None:
        """Training chrome follows recovered current_step, not leftover formal titles."""
        if not isinstance(runtime, dict):
            return
        current_step = str(runtime.get("current_step") or "").strip()
        persist_chrome = self._memory._live_training_persist_chrome(workspace_id, card_title=current_step)
        live_title = current_step or persist_chrome["selected_card_title"]
        structured = self._memory._structured_for(workspace_id)
        handoff = structured._workspace.get("latest_training_handoff")
        next_hop = structured._workspace.get("latest_training_next_hop")
        recovered_why = str(runtime.get("why_now") or "").strip()
        updates: dict[str, Any] = {
            "selected_card_title": live_title,
            TRAINING_CHROME_KEY: stamp_workspace_scope({"selected_card_title": live_title}, workspace_id),
        }
        if isinstance(handoff, dict):
            updates["latest_training_handoff"] = stamp_workspace_scope(
                {**handoff, "card_title": live_title},
                workspace_id,
            )
        hop: dict[str, Any] | None = None
        if current_step:
            hop = {**(next_hop if isinstance(next_hop, dict) else {}), "title": live_title, "card_title": live_title}
            leftover_why = str(hop.get("why_now") or "").strip()
            if recovered_why:
                hop["why_now"] = recovered_why
            elif leftover_why:
                leftover_plan, leftover_runtime, leftover_task = self._memory._leftover_persist_context(workspace_id)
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
            updates["latest_training_next_hop"] = stamp_workspace_scope(cleared_hop, workspace_id)
        structured.update_workspace(**updates)
        if current_step and hop is not None:
            structured.update_workspace(latest_training_next_hop=stamp_workspace_scope(hop, workspace_id))
