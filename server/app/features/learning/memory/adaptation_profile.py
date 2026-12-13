"""Coaching adaptation: the coaching adaptation profile derived from the lane."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    CoachingAdaptationProfile,
    LearningPlan,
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
from ....features.learning.pedagogy.evidence_controls import (
    analyze_learning_evidence,
    pedagogy_evidence_confidence,
    profile_kwargs_from_controls,
    refresh_controls_after_strategy,
    resolve_pedagogy_controls,
)
from .adaptation_evidence import CoachingAdaptationEvidence
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .snapshot_derivation_text import _localized_memory_text
from .transfer_skills import (
    normalize_transfer_skill_state_record,
)


class CoachingAdaptationProfileDerivation(CoachingAdaptationEvidence):

    def _derive_coaching_adaptation_profile(
        self,
        lane_snapshot: LaneMemorySnapshot,
        *,
        profile: UserProfile | None = None,
        plan: LearningPlan | None = None,
        due_reviews: list[Any] | None = None,
        workspace_id: str = "",
    ) -> CoachingAdaptationProfile | None:
        outcomes = list(getattr(lane_snapshot, "learning_outcomes", []) or [])
        signals = analyze_learning_evidence(outcomes)
        focus_anchor = self._workspace_value(lane_snapshot, "focus_area")
        language_context = self._workspace_value(lane_snapshot, "summary") or focus_anchor
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        transfer_record = normalize_transfer_skill_state_record(workspace.get("latest_transfer_state"))
        coach_defaults = workspace.get("coach_defaults")
        teaching_style = ""
        if isinstance(coach_defaults, dict):
            teaching_style = str(coach_defaults.get("teaching_style") or "")
        pressure = self._context_pressure_from_lane(
            lane_snapshot,
            profile=profile,
            plan=plan,
            due_reviews=due_reviews,
            workspace_id=workspace_id,
        )
        scope_id = str(workspace_id or workspace.get("workspace_id") or "").strip()
        persisted_task = normalize_latest_current_task(
            workspace.get(CURRENT_TASK_KEY) or workspace.get("current_task") or workspace.get("currentTask"),
            scope_id,
        )
        persisted_affect = normalize_latest_affect_state(
            workspace.get(AFFECT_STATE_KEY) or workspace.get("affect_state") or workspace.get("affectState"),
            scope_id,
        )
        persisted_plan_runtime = (
            None
            if plan is not None
            else select_plan_runtime_for_pressure(
                workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
                scope_id,
            )
        )
        has_outcomes = bool(outcomes)
        has_pressure = bool(
            persisted_task
            or persisted_affect
            or persisted_plan_runtime
            or pressure.time_budget != "normal"
            or pressure.task_urgency != "medium"
            or pressure.project_complexity != "moderate"
            or pressure.evidence
        )
        if not has_outcomes and not has_pressure:
            return None

        controls = resolve_pedagogy_controls(
            signals,
            transfer_scene_count=int((transfer_record or {}).get("scene_count") or 0),
            transfer_state=str((transfer_record or {}).get("state") or ""),
            user_preference=str(workspace.get("latest_user_feedback_kind") or ""),
            preferred_teaching_style=teaching_style,
            time_budget=pressure.time_budget,
            task_urgency=pressure.task_urgency,
            project_complexity=pressure.project_complexity,
            current_ability=str(workspace.get("current_ability") or ""),
            evidence_confidence=pedagogy_evidence_confidence(
                verified_success=bool(signals.verified_success),
                success_count=int(signals.success_count or 0),
                outcomes=outcomes,
            ),
        )

        latest_outcome_action = ""
        if outcomes:
            latest = outcomes[0]
            latest_outcome_action = str(
                getattr(latest, "action_type", "") or (latest.get("action_type") if isinstance(latest, dict) else "")
                or ""
            )
        current_scenario = self._workspace_value(lane_snapshot, "scenario") or latest_outcome_action
        preferred_strategy = self._memory._outcomes._preferred_strategy_record(
            lane_snapshot,
            scenario=current_scenario,
            focus_area=focus_anchor,
        )
        strategy_preference_applied = False
        challenge_level = controls.challenge_level
        hint_depth = controls.hint_depth
        review_urgency = controls.review_urgency
        explanation_mode = controls.explanation_mode
        next_step_bias = controls.next_step_bias
        evidence = list(signals.evidence)
        if preferred_strategy is not None and has_outcomes:
            (
                challenge_level,
                hint_depth,
                review_urgency,
                explanation_mode,
                next_step_bias,
            ), strategy_preference_applied = self._memory._outcomes._apply_preferred_strategy_bias(
                preferred_record=preferred_strategy,
                challenge_level=challenge_level,
                hint_depth=hint_depth,
                review_urgency=review_urgency,
                explanation_mode=explanation_mode,
                next_step_bias=next_step_bias,
                repeated_failure=signals.repeated_failure,
                abandoned=signals.abandoned,
            )
            if strategy_preference_applied:
                evidence.insert(
                    0,
                    self._memory._outcomes._strategy_preference_evidence(
                        preferred_strategy,
                        language_context=language_context,
                    ),
                )
                controls = refresh_controls_after_strategy(
                    controls,
                    challenge_level=challenge_level,
                    hint_depth=hint_depth,
                    review_urgency=review_urgency,
                    explanation_mode=explanation_mode,
                    next_step_bias=next_step_bias,
                )

        summary = ""
        if challenge_level == "lower":
            summary = _localized_memory_text(
                "Adaptive coaching: recent failures mean the next loop should shrink scope, deepen hints, and close one recovery check first.",
                "自适应教学：最近失败较多，下一轮应继续缩小范围、加深提示，并先收口一个恢复性验证。",
                language_context,
            )
        elif challenge_level == "raise":
            summary = _localized_memory_text(
                "Adaptive coaching: recent wins justify lighter hints, wider transfer, and a slightly stronger next challenge.",
                "自适应教学：最近已有连续进展，下一轮可以少给一点提示，更多强调迁移，并适度提高挑战。",
                language_context,
            )
        elif signals.concept_success:
            summary = _localized_memory_text(
                "Adaptive coaching: the learner recently explained the concept back correctly, so connect the next step to transfer in real code.",
                "自适应教学：最近概念反馈是正确的，下一轮应把理解迁回真实代码里做迁移练习。",
                language_context,
            )
        elif signals.success_count or signals.failure_count:
            summary = _localized_memory_text(
                "Adaptive coaching: keep the next step grounded in the latest outcome instead of reopening a broader lane.",
                "自适应教学：下一轮继续贴着最近的结果推进，不要重新打开更宽的话题分支。",
                language_context,
            )
        if strategy_preference_applied and preferred_strategy is not None:
            strategy_summary = self._memory._outcomes._strategy_preference_evidence(
                preferred_strategy,
                language_context=language_context,
            )
            summary = f"{summary} {strategy_summary}".strip() if summary else strategy_summary

        if not has_outcomes and has_pressure:
            for item in pressure.evidence:
                if item and item not in evidence:
                    evidence.append(item)
                if len(evidence) >= 4:
                    break
            if persisted_affect is not None:
                evidence.append(f"affect_urgency:{persisted_affect.get('urgency_level') or pressure.task_urgency}")
            if persisted_task is not None:
                task_label = str(persisted_task.get("title") or persisted_task.get("id") or "current task").strip()
                if task_label:
                    evidence.append(f"current_task:{task_label}")
            evidence = evidence[:4]
            if not summary:
                if pressure.task_urgency == "high" or pressure.time_budget == "tight" or pressure.project_complexity == "complex":
                    summary = _localized_memory_text(
                        "Adaptive coaching: keep the next slice short and stay on this project. No learning outcome yet, so this is not global mastery.",
                        "自适应教学：先把下一步收短，停在当前项目。还没有学习结果，所以这不是全局掌握。",
                        language_context,
                    )
                else:
                    summary = _localized_memory_text(
                        "Adaptive coaching: next step follows current time, urgency, and project scope. No learning outcome yet.",
                        "自适应教学：下一步先跟着当前的时间、紧迫度和项目范围走。还没有学习结果。",
                        language_context,
                    )

        if not summary and not evidence:
            return None

        return CoachingAdaptationProfile(
            **profile_kwargs_from_controls(controls, summary=summary, evidence=evidence)
        )
