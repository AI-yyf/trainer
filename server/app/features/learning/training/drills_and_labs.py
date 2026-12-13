"""DrillsAndLabsCoordinator part 3/3: apply_review_queue_action."""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from uuid import uuid4

from ....core.models import (
    ReviewQueueAction,
)
from ..memory.models import MasteryRecord
from ..memory.review_scheduler import ReviewRating
from .drills_and_labs_flash_layer_prompts import (
    free_text_answer_matches as free_text_answer_matches,
)
from .drills_and_labs_submit_flashcard_answer import DrillsAndLabsCoordinatorSubmitFlashcardAnswer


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
    ) -> list[ReviewQueueAction]:
        structured = self._memory._structured_for(workspace_id)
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
                if isinstance(raw_card_fsrs, dict):
                    norm_target = entry_concept.strip().lower()
                    for cid, card_state in list(raw_card_fsrs.items()):
                        if not isinstance(card_state, dict):
                            continue
                        candidates = {
                            str(card_state.get("concept") or "").strip().lower(),
                            str(card_state.get("focus_area") or "").strip().lower(),
                            str(card_state.get("concept_id") or "").strip().lower(),
                        }
                        if norm_target in candidates and hasattr(
                            self._memory, "schedule_training_card_recall"
                        ):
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
                    from ..memory.proactive_review_concepts import normalize_review_concept_key

                    target_key = normalize_review_concept_key(entry_concept)
                    updated_pending = dict(raw_pending)
                    changed_pending = False
                    for pk, pentry in list(updated_pending.items()):
                        if not isinstance(pentry, dict):
                            continue
                        if pk == target_key or normalize_review_concept_key(
                            str(pentry.get("concept") or "")
                        ) == target_key:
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
        if action in {"accept", "reset"}:
            structured.update_workspace(latest_training_submode="review_queue")
        self._memory._apply_review_queue_intervention(structured, action=action, now=now)
        self._memory._persist_structured(workspace_id)
        return created
