"""Coaching adaptation: coach anchor, mastery/pace signals and preference observations."""

from __future__ import annotations

from ....core.models import (
    LearningPlan,
    ReviewQueueItem,
)
from ....core.workspace_plan_chrome import (
    live_coach_focus_area,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    select_plan_runtime_for_scope,
)
from ....core.workspace_snapshot_overlay import live_plan_snapshot_persist_chrome
from .adaptation_focus import CoachingAdaptationFocus
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .models import PreferenceRecord, WeaknessRecord
from .snapshot_derivation_text import (
    _admissible_anchor_value,
    _localized_memory_text,
)


class CoachingAdaptationSignals(CoachingAdaptationFocus):

    def _derive_coach_anchor(
        self,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
    ) -> str:
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        recovered = select_plan_runtime_for_scope(
            workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
            str(workspace.get("workspace_id") or "").strip(),
        )
        persist_chrome = live_plan_snapshot_persist_chrome(
            plan=plan,
            runtime=recovered,
            existing=recovered,
        )
        latest_focus_area = live_coach_focus_area(
            plan=plan,
            runtime=recovered,
            existing=recovered,
            candidate=self._workspace_value(lane_snapshot, "focus_area"),
        )
        latest_focus_area = _admissible_anchor_value(lane_snapshot, latest_focus_area)
        if latest_focus_area:
            return latest_focus_area
        if lane_snapshot.progress:
            latest_progress = lane_snapshot.progress[0]
            progress_focus = live_coach_focus_area(
                plan=plan,
                runtime=recovered,
                existing=recovered,
                candidate=latest_progress.focus_area.strip() or latest_progress.lane.strip(),
            )
            progress_focus = _admissible_anchor_value(lane_snapshot, progress_focus)
            if progress_focus:
                return progress_focus
        persist_chrome_anchor = _admissible_anchor_value(
            lane_snapshot,
            persist_chrome["focus"] or persist_chrome["stage_title"],
        )
        if persist_chrome_anchor:
            return persist_chrome_anchor
        mastery_anchor = ""
        if lane_snapshot.mastery:
            ranked_mastery = sorted(lane_snapshot.mastery, key=lambda item: item.score)
            for mastery_item in ranked_mastery:
                mastery_anchor = _admissible_anchor_value(
                    lane_snapshot,
                    mastery_item.concept,
                )
                if mastery_anchor:
                    break
        if mastery_anchor:
            return mastery_anchor
        return "implementation"

    def _derive_lowest_mastery_concepts(self, lane_snapshot: LaneMemorySnapshot) -> list[str]:
        if not lane_snapshot.mastery:
            return []
        ranked = sorted(
            lane_snapshot.mastery,
            key=lambda item: (item.score, item.updated_at),
        )
        concepts: list[str] = []
        for item in ranked:
            concept = item.concept.strip()
            if concept and ":next-step" not in concept and concept not in concepts:
                concepts.append(concept)
            if len(concepts) == 3:
                break
        return concepts

    def _derive_pace_signal(
        self,
        plan: LearningPlan | None,
        due_reviews: list[ReviewQueueItem],
        lane_snapshot: LaneMemorySnapshot,
    ) -> str:
        if len(due_reviews) >= 3:
            return "gentle"
        if any(item.surface_mode == "due" and item.severity == "high" for item in due_reviews):
            return "gentle"
        if plan and plan.cadence and "8" in plan.cadence and not due_reviews:
            return "intensive"
        if lane_snapshot.session and len(lane_snapshot.session.recent_messages) >= 6 and not due_reviews:
            return "steady"
        return "steady"

    def _normalize_focus_area(self, focus_area: str | None) -> str | None:
        if not focus_area:
            return None
        cleaned = focus_area.strip()
        if not cleaned:
            return None
        if cleaned.lower().startswith("current coaching focus:"):
            return None
        if len(cleaned.split()) > 8:
            return None
        return cleaned

    def _top_actionable_weakness(self, weakness_records: list[WeaknessRecord]) -> str:
        for record in weakness_records:
            if not self._is_synthetic_bootstrap_concept(record.concept):
                return record.concept
        return ""

    def _preferred_preference(self, lane_snapshot: LaneMemorySnapshot) -> PreferenceRecord | None:
        if not getattr(lane_snapshot, "preferences", None):
            return None
        ignored_keys = {
            "focus_area",
            "memory_scope",
            "working_set_mode",
            "review_cadence",
            "review_reminder_mode",
            "response_language",
            "answer_mode",
        }
        candidates = [
            preference
            for preference in lane_snapshot.preferences
            if preference.key not in ignored_keys
        ]
        # A long-term, explicit preference is the learner's habit; a single
        # turn's phrasing is not. Prefer durable evidence when it exists, then
        # fall back to the previous most-recent-first behaviour.
        durable = [
            preference
            for preference in candidates
            if getattr(preference, "durability", "") == "durable"
            and getattr(preference, "confidence", 0.0) >= 0.6
        ]
        if durable:
            return max(durable, key=lambda item: (item.confidence, item.updated_at))
        if candidates:
            return candidates[0]
        return lane_snapshot.preferences[0]

    def _personal_transfer_observation(self, lane_snapshot: LaneMemorySnapshot) -> str:
        language_context = self._workspace_value(lane_snapshot, "summary") or self._workspace_value(
            lane_snapshot,
            "focus_area",
        )
        current_focus = self._workspace_value(lane_snapshot, "focus_area").strip().lower()

        for progress in lane_snapshot.progress:
            anchor = (progress.focus_area or progress.lane).strip()
            if not anchor or anchor.lower() == current_focus:
                continue
            detail = progress.next_step.strip() or progress.summary.strip()
            if not detail:
                continue
            return _localized_memory_text(
                f"Carry forward a reusable lesson from '{anchor}': {detail}",
                f"个人长期记忆里还有一条可以迁移过来的经验，来自「{anchor}」：{detail}",
                language_context or anchor or detail,
            )

        for decision in lane_snapshot.decisions:
            topic = decision.topic.strip()
            if not topic or topic.lower() == current_focus:
                continue
            detail = decision.next_step.strip() or decision.decision.strip()
            if not detail:
                continue
            return _localized_memory_text(
                f"Keep a reusable judgment from '{topic}' available: {detail}",
                f"个人长期记忆里保留着一条可复用判断，来自「{topic}」：{detail}",
                language_context or topic or detail,
            )

        return ""
