"""DrillsAndLabsCoordinator part 3/3: apply_review_queue_action."""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from uuid import uuid4

from ....core.models import (
    ReviewQueueAction,
)
from ..memory.models import MasteryRecord
from ..memory.proactive_review_concepts import normalize_review_concept_key
from ..memory.review_scheduler import ReviewRating
from .drills_and_labs_flash_layer_prompts import (
    free_text_answer_matches as free_text_answer_matches,
)
from .drills_and_labs_submit_flashcard_answer import DrillsAndLabsCoordinatorSubmitFlashcardAnswer


def _concept_matches_target(target_key: str, *candidates: object) -> bool:
    if not target_key:
        return False
    for raw in candidates:
        key = normalize_review_concept_key(str(raw or ""))
        if key and key == target_key:
            return True
    return False


class DrillsAndLabsCoordinator(DrillsAndLabsCoordinatorSubmitFlashcardAnswer):

    def apply_review_queue_action(
        self,
        workspace_id: str,
        concept: str,
        action: str,
        *,
        scope: str = "single",
        focus_area: str = "",
        task_hint: str = "",
        note: str = "",
        batch_limit: int = 4,
        verified_recall: bool = False,
        rating: str | None = None,
        skip_card_fsrs: bool = False,
        idempotency_key: str = "",
    ) -> list[ReviewQueueAction]:
        structured = self._memory._structured_for(workspace_id)
        cleaned_idem = str(idempotency_key or "").strip()
        if cleaned_idem:
            seen_idem = structured._workspace.get("review_queue_idempotency")
            if isinstance(seen_idem, dict) and cleaned_idem in seen_idem:
                existing_ids = set(seen_idem[cleaned_idem])
                return [item for item in structured._review_queue_actions if item.entry_id in existing_ids]
        concept = concept.strip()
        concepts = [concept]
        if scope == "focus_area" and focus_area:
            concepts = [
                item.concept
                for item in structured._weaknesses.values()
                if item.last_seen_context == focus_area
            ][: max(1, min(batch_limit, 20))] or [concept]
        now = self._memory._now()
        outcomes = {
            "accept": "queued",
            "reset": "needs_more_practice",
            "snooze": "deferred",
            "skip": "dismissed",
            "done": "completed",
        }
        created: list[ReviewQueueAction] = []
        for entry_concept in concepts:
            deadline = None
            target_key = normalize_review_concept_key(entry_concept)
            if action == "reset":
                structured.record_weakness(
                    entry_concept,
                    note or "Review queue signaled more practice is needed.",
                    severity=2,
                    review_after_days=0,
                    context=focus_area,
                )
                mastery = structured._mastery.get(entry_concept)
                if mastery is not None:
                    structured._mastery[entry_concept] = self._memory._process_mastery_again(mastery)
                raw_pending = structured._workspace.get("pending_verification_concepts")
                if isinstance(raw_pending, dict) and target_key:
                    updated_pending = dict(raw_pending)
                    changed_pending = False
                    for pk, pentry in list(updated_pending.items()):
                        if isinstance(pentry, dict) and _concept_matches_target(
                            target_key, pk, pentry.get("concept")
                        ):
                            updated_pending[pk] = {
                                **pentry,
                                "independent_verified": False,
                                "next_review_at": now.isoformat(),
                                "updated_at": now.isoformat(),
                            }
                            changed_pending = True
                    if changed_pending:
                        structured.update_workspace(pending_verification_concepts=updated_pending)
                raw_card_fsrs = structured._workspace.get("latest_training_fsrs_states")
                if isinstance(raw_card_fsrs, dict) and target_key:
                    updated_fsrs = dict(raw_card_fsrs)
                    changed_fsrs = False
                    for cid, card_state in list(updated_fsrs.items()):
                        if isinstance(card_state, dict) and _concept_matches_target(
                            target_key,
                            card_state.get("concept"),
                            card_state.get("focus_area"),
                            card_state.get("concept_id"),
                        ):
                            updated_fsrs[cid] = {
                                **card_state,
                                "due": now.isoformat(),
                                "next_due_at": now.isoformat(),
                            }
                            changed_fsrs = True
                    if changed_fsrs:
                        structured.update_workspace(latest_training_fsrs_states=updated_fsrs)
            elif action == "done" and verified_recall:
                existing_mastery = structured._mastery.get(entry_concept)
                base_mastery = (
                    existing_mastery
                    if existing_mastery is not None
                    else MasteryRecord(
                        concept=entry_concept,
                        score=0.0,
                        confidence=0.0,
                        updated_at=now,
                    )
                )
                rating_map = {
                    "again": ReviewRating.AGAIN,
                    "hard": ReviewRating.HARD,
                    "good": ReviewRating.GOOD,
                    "easy": ReviewRating.EASY,
                }
                fsrs_rating = rating_map.get(str(rating or "good").strip().lower(), ReviewRating.GOOD)
                updated_mastery = self._memory._review_scheduler.process_mastery_review(
                    base_mastery,
                    fsrs_rating,
                )
                structured._mastery[entry_concept] = updated_mastery
                deadline = updated_mastery.next_review_at or (now + timedelta(days=1))
                weakness = structured._weaknesses.get(entry_concept)
                if weakness is not None:
                    structured._weaknesses[entry_concept] = replace(
                        weakness, next_review_at=deadline, updated_at=now,
                    )
                raw_card_fsrs = structured._workspace.get("latest_training_fsrs_states")
                if isinstance(raw_card_fsrs, dict) and not skip_card_fsrs:
                    for cid, card_state in list(raw_card_fsrs.items()):
                        if not isinstance(card_state, dict):
                            continue
                        if _concept_matches_target(
                            target_key,
                            card_state.get("concept"),
                            card_state.get("focus_area"),
                            card_state.get("concept_id"),
                        ) and hasattr(self._memory, "schedule_training_card_recall"):
                            try:
                                self._memory.schedule_training_card_recall(
                                    workspace_id,
                                    training_card_id=str(cid),
                                    passed=fsrs_rating != ReviewRating.AGAIN,
                                    rating=str(rating or "good").strip().lower(),
                                )
                            except (RuntimeError, TypeError, ValueError):
                                pass
                raw_pending = structured._workspace.get("pending_verification_concepts")
                if isinstance(raw_pending, dict):
                    updated_pending = dict(raw_pending)
                    changed_pending = False
                    for pk, pentry in list(updated_pending.items()):
                        if not isinstance(pentry, dict):
                            continue
                        if _concept_matches_target(target_key, pk, pentry.get("concept")):
                            updated_pending[pk] = {
                                **pentry,
                                "independent_verified": fsrs_rating != ReviewRating.AGAIN,
                                "fsrs_state": updated_mastery.fsrs_state or "review",
                                "next_review_at": deadline.isoformat(),
                                "updated_at": now.isoformat(),
                            }
                            changed_pending = True
                    if changed_pending:
                        structured.update_workspace(pending_verification_concepts=updated_pending)
            elif action in {"snooze", "skip", "done"}:
                # Unverified self-claim "done" (without a graded recall answer)
                # only defers the queue item and MUST NOT forge FSRS stability,
                # difficulty, or reps (Product Contract §3).
                deadline = now + timedelta(days=1)
                mastery = structured._mastery.get(entry_concept)
                if mastery is not None:
                    structured._mastery[entry_concept] = replace(
                        mastery, next_review_at=deadline, due_date=deadline,
                    )
                weakness = structured._weaknesses.get(entry_concept)
                if weakness is not None:
                    structured._weaknesses[entry_concept] = replace(
                        weakness, next_review_at=deadline, updated_at=now,
                    )
                raw_pending = structured._workspace.get("pending_verification_concepts")
                if isinstance(raw_pending, dict) and target_key:
                    updated_pending = dict(raw_pending)
                    changed_pending = False
                    for pk, pentry in list(updated_pending.items()):
                        if isinstance(pentry, dict) and _concept_matches_target(
                            target_key, pk, pentry.get("concept")
                        ):
                            updated_pending[pk] = {
                                **pentry,
                                "next_review_at": deadline.isoformat(),
                                "updated_at": now.isoformat(),
                            }
                            changed_pending = True
                    if changed_pending:
                        structured.update_workspace(pending_verification_concepts=updated_pending)
                raw_card_fsrs = structured._workspace.get("latest_training_fsrs_states")
                if isinstance(raw_card_fsrs, dict) and target_key:
                    updated_fsrs = dict(raw_card_fsrs)
                    changed_fsrs = False
                    for cid, card_state in list(updated_fsrs.items()):
                        if isinstance(card_state, dict) and _concept_matches_target(
                            target_key,
                            card_state.get("concept"),
                            card_state.get("focus_area"),
                            card_state.get("concept_id"),
                        ):
                            updated_fsrs[cid] = {
                                **card_state,
                                "due": deadline.isoformat(),
                                "next_due_at": deadline.isoformat(),
                            }
                            changed_fsrs = True
                    if changed_fsrs:
                        structured.update_workspace(latest_training_fsrs_states=updated_fsrs)
            created.append(
                ReviewQueueAction(
                    entry_id=f"review-action-{uuid4().hex[:10]}",
                    concept=entry_concept,
                    action=action,
                    outcome=outcomes[action],
                    focus_area=focus_area,
                    task_hint=task_hint,
                    note=note,
                    scope=scope,
                    created_at=now.isoformat(),
                    next_review_at=deadline.isoformat() if deadline else "",
                )
            )
        structured._review_queue_actions.extend(created)
        materialized_card = False
        if action == "accept":
            primary_concept = next((c for c in concepts if c.strip()), "")
            if primary_concept and hasattr(self._memory, "materialize_review_card_for_concept"):
                self._memory.materialize_review_card_for_concept(
                    workspace_id,
                    concept=primary_concept,
                    focus_area=focus_area or primary_concept,
                    task_hint=task_hint,
                    card_generator=getattr(self._memory, "_card_generator", None),
                )
                materialized_card = True
        if action == "reset" or (action == "accept" and not materialized_card):
            structured.update_workspace(latest_training_submode="review_queue")
        if cleaned_idem:
            seen_idem = dict(structured._workspace.get("review_queue_idempotency") or {})
            seen_idem[cleaned_idem] = [item.entry_id for item in created]
            if len(seen_idem) > 100:
                for old_key in list(seen_idem.keys())[:-100]:
                    seen_idem.pop(old_key, None)
            structured.update_workspace(review_queue_idempotency=seen_idem)
        self._memory._apply_review_queue_intervention(structured, action=action, now=now)
        self._memory._persist_structured(workspace_id)
        return created
