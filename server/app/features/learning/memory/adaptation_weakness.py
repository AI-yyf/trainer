"""Coaching adaptation: weakness records, transfer-skill observations and due reviews."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, cast

from ....core.models import (
    ActiveThreadSnapshot,
    LearningPlan,
    ResourceRecord,
    ReviewQueueItem,
    WorkspaceUnderstandingSnapshot,
)
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .models import WeaknessRecord
from .transfer_skills import (
    describe_transfer_skill_state,
    normalize_transfer_skill_state_record,
)

if TYPE_CHECKING:
    from .service import MemoryService


class CoachingAdaptationWeakness:

    """Hosts the coaching-adaptation/evidence-summarization methods of ``MemoryService``."""

    # Implemented by a later link of this split class; declared here so every
    # link type-checks against the same signatures.
    def _active_stage(self, plan: LearningPlan | None) -> Any:
        ...
    @staticmethod
    def _is_provider_recovery_thread(
        active_thread: ActiveThreadSnapshot | dict[str, Any] | None,
    ) -> bool:
        ...
    def _is_synthetic_bootstrap_review_text(self, text: str | None) -> bool:
        ...
    def _workspace_understanding_snapshot(
        self,
        lane_snapshot: LaneMemorySnapshot | None,
    ) -> WorkspaceUnderstandingSnapshot | None:
        ...
    def _workspace_value(self, lane_snapshot: LaneMemorySnapshot, field: str) -> str:
        ...

    def __init__(self, memory: MemoryService | None = None) -> None:
        self._memory = cast("MemoryService", memory)

    def _derive_weakness_records(
        self,
        resources: list[ResourceRecord],
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot | None = None,
    ) -> list[WeaknessRecord]:
        derived = list(lane_snapshot.weaknesses if lane_snapshot else [])
        if resources and not derived:
            derived.append(
                WeaknessRecord(
                    concept="resource-grounding",
                    reason="Resource grounding coverage needs verification",
                    severity=1,
                )
            )
        if plan and not plan.frozen:
            derived.append(
                WeaknessRecord(
                    concept="plan-discipline",
                    reason="Plan still mutable; freeze milestones after alignment",
                    severity=1,
                )
            )
        if not derived:
            derived.append(
                WeaknessRecord(
                    concept="new-workspace",
                    reason="Start with one tiny review-oriented move before opening a broader lane.",
                    severity=2,
                )
            )
        return derived

    def _transfer_skill_observation(self, lane_snapshot: LaneMemorySnapshot) -> str:
        record = normalize_transfer_skill_state_record(lane_snapshot.workspace.get("latest_transfer_state"))
        if not record:
            return ""
        language = str(lane_snapshot.workspace.get("response_language") or "")
        copy = describe_transfer_skill_state(record["state"], record["concept"], language)
        return f"{copy['why']} {copy['next']}".strip()

    def _prepend_transfer_review(
        self,
        due_reviews: list[ReviewQueueItem],
        lane_snapshot: LaneMemorySnapshot,
    ) -> list[ReviewQueueItem]:
        transfer = normalize_transfer_skill_state_record(lane_snapshot.workspace.get("latest_transfer_state"))
        review = lane_snapshot.workspace.get("latest_transfer_review")
        if not transfer or transfer.get("state") != "transferable" or not isinstance(review, dict):
            return due_reviews
        concept = str(review.get("concept") or transfer.get("concept") or "").strip()
        reason = str(review.get("reason") or transfer.get("next") or "").strip()
        if not concept or not reason:
            return due_reviews
        if any(item.concept.strip().casefold() == concept.casefold() and "transfer" in str(item.linked_context or "") for item in due_reviews):
            return due_reviews
        return [
            ReviewQueueItem(
                concept=concept,
                reason=reason,
                source="plan",
                severity="medium",
                linked_context="transfer",
                focus_area=str(review.get("focus_area") or concept),
                task_hint=str(review.get("task_hint") or transfer.get("why") or ""),
            ),
            *due_reviews,
        ]

    def _derive_due_reviews(
        self,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
    ) -> list[ReviewQueueItem]:
        due_reviews = self._memory._review_scheduler.derive_due_reviews(
            plan=plan,
            lane_snapshot=lane_snapshot,
            weakness_records=weakness_records,
        )
        active_thread = lane_snapshot.workspace.get("active_thread")
        if not self._is_provider_recovery_thread(active_thread) or not isinstance(active_thread, dict):
            return due_reviews

        focus_area = str(active_thread.get("focus_area") or "").strip()
        next_step = str(active_thread.get("next_step") or "").strip()
        blocker = str(active_thread.get("blocker") or "").strip()
        if not focus_area or not next_step:
            return due_reviews

        # Keep historical review evidence visible, but never let the recovery
        # sentence or provider error become a Learning review card. The focus
        # area alone is not a marker: it can be a legitimate learning topic.
        recovery_markers: list[str] = []
        for text in (next_step, blocker):
            cleaned = text.strip()
            if len(cleaned) < 8:
                continue
            # The UI/card layer may truncate a long recovery sentence, so the
            # full marker alone is not enough. Prefix markers keep the filter
            # effective on the clamped review text.
            for marker in (cleaned, cleaned[:24], cleaned[:12], cleaned[:8]):
                if len(marker) >= 8 and marker not in recovery_markers:
                    recovery_markers.append(marker)

        def is_recovery_review(item: ReviewQueueItem) -> bool:
            if not recovery_markers:
                return False
            haystack = " ".join(
                str(getattr(item, field, "") or "")
                for field in ("concept", "reason", "task_hint", "focus_area", "linked_context")
            )
            return any(marker in haystack for marker in recovery_markers)

        return [item for item in due_reviews if not is_recovery_review(item)]
