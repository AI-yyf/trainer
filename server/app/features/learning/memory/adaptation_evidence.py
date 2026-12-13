"""Coaching adaptation: memory evidence assembly and lane context pressure."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    LearningPlan,
    MemorySnapshot,
    UserProfile,
)
from ....core.workspace_plan_chrome import (
    AFFECT_STATE_KEY,
    CURRENT_TASK_KEY,
)
from ....core.workspace_runtime_records import (
    normalize_latest_affect_state,
    normalize_latest_current_task,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    select_plan_runtime_for_pressure,
)
from ....features.learning.pedagogy.context_pressure import derive_context_pressure
from .adaptation_signals import CoachingAdaptationSignals
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .snapshot_derivation_text import _localized_memory_text


class CoachingAdaptationEvidence(CoachingAdaptationSignals):

    def memory_evidence(self, workspace_id: str, *, limit: int = 5) -> list[str]:
        snapshot = self._memory.snapshot(workspace_id, readonly=True)
        return self._build_memory_evidence(snapshot, limit=limit)

    def _build_memory_evidence(self, snapshot: MemorySnapshot, *, limit: int) -> list[str]:
        evidence: list[str] = []

        if snapshot.active_thread:
            if snapshot.active_thread.verified_result:
                evidence.append(
                    _localized_memory_text(
                        f"Last verified result: {snapshot.active_thread.verified_result}",
                        f"上次已经验证过的结果：{snapshot.active_thread.verified_result}",
                        snapshot.active_thread.verified_result,
                    )
                )
            if snapshot.active_thread.blocker:
                evidence.append(
                    _localized_memory_text(
                        f"Current blocker: {snapshot.active_thread.blocker}",
                        f"当前卡点：{snapshot.active_thread.blocker}",
                        snapshot.active_thread.blocker,
                    )
                )
            if snapshot.active_thread.decision:
                evidence.append(
                    _localized_memory_text(
                        f"Latest finalized decision: {snapshot.active_thread.decision}",
                        f"最新最终决策：{snapshot.active_thread.decision}",
                        snapshot.active_thread.decision,
                    )
                )
            if snapshot.active_thread.teaching_note:
                evidence.append(
                    _localized_memory_text(
                        f"Teaching note: {snapshot.active_thread.teaching_note}",
                        f"教学提示：{snapshot.active_thread.teaching_note}",
                        snapshot.active_thread.teaching_note,
                    )
                )
            if snapshot.active_thread.confidence:
                evidence.append(
                    _localized_memory_text(
                        f"Coach confidence: {snapshot.active_thread.confidence}",
                        f"教练置信信号：{snapshot.active_thread.confidence}",
                        snapshot.active_thread.confidence,
                    )
                )
            if snapshot.active_thread.evidence:
                joined_evidence = "; ".join(snapshot.active_thread.evidence[:2])
                evidence.append(
                    _localized_memory_text(
                        f"Evidence trail: {joined_evidence}",
                        f"证据链：{joined_evidence}",
                        joined_evidence,
                    )
                )
            if snapshot.active_thread.focus_area and snapshot.active_thread.next_step:
                evidence.append(
                    _localized_memory_text(
                        f"Continue {snapshot.active_thread.focus_area} with this next move: {snapshot.active_thread.next_step}",
                        f"继续沿着「{snapshot.active_thread.focus_area}」推进，下一步是：{snapshot.active_thread.next_step}",
                        snapshot.active_thread.summary or snapshot.active_thread.next_step,
                    )
                )
            elif snapshot.active_thread.summary:
                evidence.append(snapshot.active_thread.summary)

        if snapshot.current_focus:
            evidence.append(snapshot.current_focus)

        goal = (
            snapshot.profile.long_term_goal
            if snapshot.profile and snapshot.profile.long_term_goal
            else snapshot.profile.long_term_goals[0]
            if snapshot.profile and snapshot.profile.long_term_goals
            else ""
        )
        if goal:
            evidence.append(
                _localized_memory_text(
                    f"Long-term goal: {goal}",
                    f"长期目标：{goal}",
                    goal,
                )
            )

        if snapshot.recent_wins:
            evidence.extend(snapshot.recent_wins[:1])

        if snapshot.teaching_observations:
            evidence.extend(snapshot.teaching_observations[:1])

        if snapshot.coaching_adaptation and snapshot.coaching_adaptation.summary:
            evidence.append(snapshot.coaching_adaptation.summary)

        if snapshot.teaching_assets:
            first_asset = snapshot.teaching_assets[0]
            summary = first_asset.summary.strip() or first_asset.title.strip()
            if summary:
                evidence.append(
                    _localized_memory_text(
                        f"Reusable teaching asset: {first_asset.kind} - {summary}",
                        f"可复用教学资产：{first_asset.kind} - {summary}",
                        summary,
                    )
                )

        if snapshot.due_reviews:
            for item in snapshot.due_reviews[:1]:
                evidence.append(
                    _localized_memory_text(
                        f"Due review: {item.concept} - {item.reason}",
                        f"待回看：{item.concept} - {item.reason}",
                        item.reason or item.concept,
                    )
                )

        deduped: list[str] = []
        seen: set[str] = set()
        for item in evidence:
            normalized = item.strip()
            if not normalized:
                continue
            key = normalized.lower()
            if key in seen:
                continue
            seen.add(key)
            deduped.append(normalized)
            if len(deduped) >= limit:
                break
        return deduped

    def _context_pressure_from_lane(
        self,
        lane_snapshot: LaneMemorySnapshot,
        *,
        profile: UserProfile | dict[str, Any] | None = None,
        plan: LearningPlan | None = None,
        due_reviews: list[Any] | None = None,
        workspace_id: str = "",
    ):
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        scope_id = str(workspace_id or workspace.get("workspace_id") or "").strip()
        current_task = normalize_latest_current_task(
            workspace.get(CURRENT_TASK_KEY) or workspace.get("current_task") or workspace.get("currentTask"),
            scope_id,
        )
        affect_state = normalize_latest_affect_state(
            workspace.get(AFFECT_STATE_KEY) or workspace.get("affect_state") or workspace.get("affectState"),
            scope_id,
        )
        return derive_context_pressure(
            profile=profile if profile is not None else lane_snapshot.profile,
            workspace=workspace,
            plan=plan,
            plan_runtime=select_plan_runtime_for_pressure(
                workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
                scope_id,
            ),
            current_task=current_task,
            affect_state=affect_state,
            due_reviews=due_reviews,
            workspace_understanding=self._workspace_understanding_snapshot(lane_snapshot),
            session=lane_snapshot.session,
            preferences=list(getattr(lane_snapshot, "preferences", []) or []),
            workspace_id=scope_id,
        )
