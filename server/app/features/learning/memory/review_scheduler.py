"""Review scheduling: durable queue visibility, FSRS ratings and the scheduler chain."""

from __future__ import annotations

import re
from datetime import datetime

from ....core.models import LearningPlan, ReviewQueueAction, ReviewQueueItem
from .models import MemorySnapshot as LaneMemorySnapshot
from .models import WeaknessRecord
from .proactive_review_concepts import normalize_review_concept_key
from .review_item_builder import (
    _contains_chinese,
    _localized_text,
    _prefers_chinese,
    _prefers_explicit_non_chinese_locale,
)
from .review_scheduler_due import ReviewRating as ReviewRating
from .review_scheduler_rhythm import ReviewSchedulerRhythm


def visible_review_queue_items(
    items: list[ReviewQueueItem],
    actions: list[ReviewQueueAction],
    weaknesses: dict[str, WeaknessRecord],
    *,
    now: datetime,
) -> list[ReviewQueueItem]:
    """Honor durable queue decisions without hiding a later observed failure."""
    latest: dict[str, ReviewQueueAction] = {}
    for action in actions:
        exact_key = action.concept.strip()
        if exact_key:
            latest[exact_key] = action
        norm_key = normalize_review_concept_key(exact_key)
        if norm_key:
            latest[norm_key] = action
    deferred_exact: set[str] = set()
    deferred_norm: set[str] = set()
    weakness_by_norm = {
        normalize_review_concept_key(k): w for k, w in weaknesses.items() if normalize_review_concept_key(k)
    }
    for key, action in latest.items():
        if action.action not in {"snooze", "skip", "done"} or not action.next_review_at:
            continue
        try:
            deadline = datetime.fromisoformat(action.next_review_at)
            recorded_at = datetime.fromisoformat(action.created_at)
        except ValueError:
            # Legacy records with an invalid timestamp remain visible for recovery.
            continue
        if deadline.tzinfo is None or recorded_at.tzinfo is None:
            continue
        exact_concept = action.concept.strip()
        norm_concept = normalize_review_concept_key(exact_concept)
        weakness = weaknesses.get(exact_concept) or weakness_by_norm.get(norm_concept)
        if weakness and weakness.updated_at.tzinfo and weakness.updated_at > recorded_at:
            continue
        if deadline > now:
            if exact_concept:
                deferred_exact.add(exact_concept)
            if norm_concept:
                deferred_norm.add(norm_concept)
            deferred_exact.add(key)
    return [
        item
        for item in items
        if item.concept.strip() not in deferred_exact
        and normalize_review_concept_key(item.concept) not in deferred_norm
    ]


class ReviewScheduler(ReviewSchedulerRhythm):

    def _response_language(self, lane_snapshot: LaneMemorySnapshot) -> str:
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        response_language = str(workspace.get("response_language") or "").strip()
        if response_language:
            return response_language
        for preference in lane_snapshot.preferences:
            if preference.key not in {"response_language", "preferred_language"}:
                continue
            preferred = str(preference.value or "").strip()
            if preferred:
                return preferred
        return ""

    def _language_context(self, lane_snapshot: LaneMemorySnapshot, *fallbacks: str) -> str:
        response_language = self._response_language(lane_snapshot)
        if response_language:
            return response_language
        for fallback in fallbacks:
            cleaned = str(fallback or "").strip()
            if cleaned:
                return cleaned
        return ""

    def _sanitize_context_for_language(self, value: str, language_context: str) -> str:
        cleaned = str(value or "").strip()
        if not cleaned:
            return cleaned
        if _prefers_chinese(language_context):
            # A Chinese workspace must not show a prose-only English next step
            # (for example an evaluator recommendation) as review content.
            # Keep short technical tokens (`with self._lock`, `pytest`), drop
            # prose-length English so the localized fallback wins.
            if not _contains_chinese(cleaned) and len(re.findall(r"[A-Za-z]{3,}", cleaned)) >= 3:
                return ""
            return cleaned
        if not _prefers_explicit_non_chinese_locale(language_context):
            return cleaned
        parts = [part.strip() for part in cleaned.split("|")]
        filtered = [part for part in parts if part and not _contains_chinese(part)]
        if not filtered:
            return ""
        return " | ".join(filtered[:3])[:220]

    def _language_safe_context(self, value: str, language_context: str) -> str:
        """Drop prose-only foreign context while keeping Chinese/technical parts."""
        cleaned = str(value or "").strip()
        if not cleaned or not _prefers_chinese(language_context):
            return self._sanitize_context_for_language(cleaned, language_context)
        kept: list[str] = []
        for part in cleaned.split("|"):
            piece = part.strip()
            if not piece:
                continue
            if _contains_chinese(piece) or len(re.findall(r"[A-Za-z]{3,}", piece)) < 3:
                kept.append(piece)
        return " | ".join(kept)[:220]

    def _language_safe_dynamic_value(
        self,
        value: str,
        language_context: str,
        *,
        fallback_english: str,
        fallback_chinese: str,
    ) -> str:
        cleaned = self._sanitize_context_for_language(value, language_context)
        if cleaned:
            return cleaned
        return _localized_text(fallback_english, fallback_chinese, language_context)

    def _active_stage(self, plan: LearningPlan | None):
        if not plan or not plan.stages:
            return None
        return next(
            (stage for stage in plan.stages if stage.id == plan.current_stage_id or stage.status == "active"),
            plan.stages[0],
        )
