"""Coaching adaptation: teaching observations and recent wins derived from the lane."""

from __future__ import annotations

from ....core.models import (
    LearningPlan,
    ResourceRecord,
)
from ....core.workspace_scope_runtime import (
    PLAN_RUNTIME_KEY,
    live_coach_stage_label,
    select_plan_runtime_for_scope,
)
from .adaptation_weakness import CoachingAdaptationWeakness
from .models import (
    MemorySnapshot as LaneMemorySnapshot,
)
from .models import WeaknessRecord
from .snapshot_derivation_text import (
    _localized_memory_text,
    _memory_language_context,
    _normalize_text_items,
    _strip_visible_next_step_prefix,
)


class CoachingAdaptationObservations(CoachingAdaptationWeakness):

    def _derive_teaching_observations(
        self,
        plan: LearningPlan | None,
        lane_snapshot: LaneMemorySnapshot,
        weakness_records: list[WeaknessRecord],
        *,
        language_context: str | None = None,
    ) -> list[str]:
        observations: list[str] = []
        language_context = language_context or _memory_language_context(
            lane_snapshot.workspace,
            self._workspace_value(lane_snapshot, "summary"),
            self._workspace_value(lane_snapshot, "focus_area"),
        )
        active_thread = lane_snapshot.workspace.get("active_thread")
        if isinstance(active_thread, dict):
            thread_focus = str(active_thread.get("focus_area") or "").strip()
            thread_next_step = _strip_visible_next_step_prefix(active_thread.get("next_step") or "")
            thread_blocker = str(active_thread.get("blocker") or "").strip()
            thread_verified = str(active_thread.get("verified_result") or "").strip()
            thread_decision = str(active_thread.get("decision") or "").strip()
            thread_teaching_note = str(active_thread.get("teaching_note") or "").strip()
            thread_confidence = str(active_thread.get("confidence") or "").strip()
            thread_evidence = _normalize_text_items(active_thread.get("evidence"), limit=2)
            if self._is_provider_recovery_thread(active_thread):
                if thread_focus and thread_next_step:
                    observations.append(
                        _localized_memory_text(
                            f"Keep the coaching thread parked on '{thread_focus}' and resume it after this recovery step: {thread_next_step}",
                            f"先把这条教练主线稳在「{thread_focus}」上，先完成这个恢复动作，再回来继续：{thread_next_step}",
                            language_context or thread_focus or thread_next_step,
                        )
                    )
                elif thread_focus:
                    observations.append(
                        _localized_memory_text(
                            f"Keep the coaching thread parked on '{thread_focus}' until the provider path is trustworthy again.",
                            f"先把这条教练主线稳在「{thread_focus}」上，等 provider 链路恢复可信后再继续。",
                            language_context or thread_focus or thread_blocker,
                        )
                    )
                if thread_blocker:
                    observations.append(
                        _localized_memory_text(
                            f"Provider recovery blocker: {thread_blocker}",
                            f"当前需要先解开的 provider 恢复卡点：{thread_blocker}",
                            language_context or thread_blocker,
                        )
                    )
                return observations[:2]
            if thread_focus and thread_next_step:
                observations.append(
                    _localized_memory_text(
                        f"Active thread is still '{thread_focus}'. The next reply should continue this exact move: {thread_next_step}",
                        f"当前还在沿着「{thread_focus}」这条主线推进，下一轮也应该继续接这一步：{thread_next_step}",
                        language_context or thread_focus or thread_next_step,
                    )
                )
            if thread_blocker:
                observations.append(
                    _localized_memory_text(
                        f"Current blocker to respect: {thread_blocker}",
                        f"当前需要尊重的卡点：{thread_blocker}",
                        language_context or thread_blocker,
                    )
                )
            if thread_verified:
                observations.append(
                    _localized_memory_text(
                        f"Last verified result to build on: {thread_verified}",
                        f"上一轮已经验证过、可以继续接着走的结果：{thread_verified}",
                        language_context or thread_verified,
                    )
                )
            if thread_decision:
                observations.append(
                    _localized_memory_text(
                        f"Latest finalized decision to preserve: {thread_decision}",
                        f"要继续保留的最终决定：{thread_decision}",
                        language_context or thread_decision,
                    )
                )
            if thread_teaching_note:
                observations.append(
                    _localized_memory_text(
                        f"Teaching note to preserve: {thread_teaching_note}",
                        f"要继续保留的教学提示：{thread_teaching_note}",
                        language_context or thread_teaching_note,
                    )
                )
            if thread_confidence:
                observations.append(
                    _localized_memory_text(
                        f"Coach confidence signal: {thread_confidence}",
                        f"教练置信信号：{thread_confidence}",
                        language_context or thread_confidence,
                    )
                )
            if thread_evidence:
                observations.append(
                    _localized_memory_text(
                        f"Evidence trail to reuse: {'; '.join(thread_evidence)}",
                        f"可继续复用的证据链：{'; '.join(thread_evidence)}",
                        language_context or thread_evidence[0],
                    )
                )
        latest_focus_area = self._workspace_value(lane_snapshot, "focus_area")
        latest_next_step = _strip_visible_next_step_prefix(
            self._workspace_value(lane_snapshot, "next_step")
        )
        latest_review_note = str(lane_snapshot.workspace.get("latest_coach_review_note") or "").strip()
        latest_scenario = self._workspace_value(lane_snapshot, "scenario")
        latest_preference = lane_snapshot.preferences[0] if lane_snapshot.preferences else None
        latest_decision = lane_snapshot.decisions[0] if lane_snapshot.decisions else None

        if latest_focus_area and latest_next_step:
            observations.append(
                _localized_memory_text(
                    f"The last coach turn already narrowed the work to '{latest_focus_area}'. Keep going on that same line with: {latest_next_step}",
                    f"上一轮已经把范围压到「{latest_focus_area}」，这一轮继续沿着同一条主线推进：{latest_next_step}",
                    language_context or latest_focus_area or latest_next_step,
                )
            )
        elif latest_scenario and latest_next_step:
            observations.append(
                _localized_memory_text(
                    f"Latest {latest_scenario.replace('_', ' ')} turn already has a concrete next move; keep following it before expanding scope.",
                    "最近这一轮已经有了一个清楚的下一步，在它落地前先不要扩范围。",
                    language_context or latest_next_step or latest_scenario,
                )
            )

        if latest_review_note and not self._is_synthetic_bootstrap_review_text(latest_review_note):
            observations.append(
                _localized_memory_text(
                    f"Recent coaching friction to preserve: {latest_review_note}",
                    f"最近需要继续盯住的训练摩擦点：{latest_review_note}",
                    language_context or latest_review_note,
                )
            )
        if latest_preference:
            observations.append(
                _localized_memory_text(
                    f"Remembered learner preference: {latest_preference.key} = {latest_preference.value}.",
                    f"已记住你的偏好：{latest_preference.key} = {latest_preference.value}。",
                    language_context or latest_preference.value,
                )
            )
        if latest_decision:
            observations.append(
                _localized_memory_text(
                    f"Latest coaching decision to preserve: {latest_decision.decision}",
                    f"最近这条教练判断要继续保留：{latest_decision.decision}",
                    language_context or latest_decision.decision,
                )
            )

        active_stage = self._active_stage(plan)
        if active_stage:
            workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
            recovered_runtime = select_plan_runtime_for_scope(
                workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
                str(workspace.get("workspace_id") or "").strip(),
            )
            stage_label = live_coach_stage_label(
                plan=plan,
                runtime=recovered_runtime,
                existing=recovered_runtime,
                stage_title=active_stage.title,
            )
            if stage_label:
                observations.append(
                    _localized_memory_text(
                        f"Stay inside '{stage_label}' until one verifiable slice is complete.",
                        f"在拿到一个可验证结果之前，先别离开「{stage_label}」这个阶段。",
                        language_context or stage_label,
                    )
                )

        if weakness_records:
            concepts = ", ".join(record.concept for record in weakness_records[:2])
            observations.append(
                _localized_memory_text(
                    f"Repeated friction is clustering around {concepts}; keep the next step narrower than your first instinct.",
                    f"反复卡顿主要集中在 {concepts} 附近，这一轮下一步要比你第一反应再小一点。",
                    language_context or concepts,
                )
            )

        if lane_snapshot.reflections:
            observations.append(
                _localized_memory_text(
                    f"Recent reflection to reuse: {lane_snapshot.reflections[-1].summary}",
                    f"最近这条复盘值得继续拿来用：{lane_snapshot.reflections[-1].summary}",
                    language_context or lane_snapshot.reflections[-1].summary,
                )
            )

        if lane_snapshot.mastery:
            lowest = sorted(lane_snapshot.mastery, key=lambda item: item.score)[:1]
            if lowest:
                observations.append(
                    _localized_memory_text(
                        f"Keep revisiting {lowest[0].concept} through code, not only explanation.",
                        f"像「{lowest[0].concept}」这种薄弱概念，后面还要继续放回代码里练，不要只停在讲解上。",
                        language_context or lowest[0].concept,
                    )
                )

        if not observations:
            observations.append(
                _localized_memory_text(
                    "No repeated coaching pattern has solidified yet.",
                    "还没有形成特别稳定的训练模式，先继续沿着当前主线积累。",
                    language_context,
                )
            )

        return observations[:4]

    def _derive_recent_wins(
        self,
        plan: LearningPlan | None,
        resources: list[ResourceRecord],
        lane_snapshot: LaneMemorySnapshot,
    ) -> list[str]:
        wins: list[str] = []
        language_context = self._workspace_value(lane_snapshot, "summary") or self._workspace_value(
            lane_snapshot,
            "focus_area",
        )
        workspace = lane_snapshot.workspace if isinstance(lane_snapshot.workspace, dict) else {}
        toggles = self._memory._workspace_memory_toggles(workspace)
        active_thread = lane_snapshot.workspace.get("active_thread")
        if isinstance(active_thread, dict):
            verified_result = str(active_thread.get("verified_result") or "").strip()
            if verified_result:
                wins.append(
                    _localized_memory_text(
                        f"Last verified result is still available as the next coaching anchor: {verified_result}",
                        f"上一次已经验证过的结果还在，可以直接作为下一轮继续推进的起点：{verified_result}",
                        language_context or verified_result,
                    )
                )
        latest_focus_area = self._workspace_value(lane_snapshot, "focus_area")
        latest_summary = self._workspace_value(lane_snapshot, "summary")
        latest_next_step = _strip_visible_next_step_prefix(
            self._workspace_value(lane_snapshot, "next_step")
        )
        latest_progress = lane_snapshot.progress[0] if lane_snapshot.progress else None

        if latest_focus_area and latest_next_step:
            wins.append(
                _localized_memory_text(
                    f"The latest coach turn already reduced '{latest_focus_area}' into a concrete next move you can act on now.",
                    f"上一轮已经把「{latest_focus_area}」压成了一个可以直接动手的下一步。",
                    language_context or latest_focus_area,
                )
            )
        elif latest_summary:
            wins.append(
                _localized_memory_text(
                    f"The coach already condensed the current thread into a usable summary: {latest_summary}",
                    f"教练已经把当前这条主线压成了一段可直接接续的摘要：{latest_summary}",
                    language_context or latest_summary,
                )
            )
        elif latest_progress:
            anchor = latest_progress.focus_area or latest_progress.lane
            wins.append(
                _localized_memory_text(
                    f"Trainer kept a reusable progress thread for {anchor}.",
                    f"教练已经为「{anchor}」保留了一条可继续接上的进度主线。",
                    language_context or anchor,
                )
            )

        active_stage = self._active_stage(plan)
        if active_stage:
            recovered_runtime = select_plan_runtime_for_scope(
                workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
                str(workspace.get("workspace_id") or "").strip(),
            )
            stage_label = live_coach_stage_label(
                plan=plan,
                runtime=recovered_runtime,
                existing=recovered_runtime,
                stage_title=active_stage.title,
            )
            if stage_label:
                wins.append(
                    _localized_memory_text(
                        f"You already have a live stage to work inside: {stage_label}.",
                        f"你已经有一个正在推进的训练阶段：{stage_label}。",
                        language_context or stage_label,
                    )
                )

        if resources and toggles["resources"]:
            wins.append(
                _localized_memory_text(
                    "Workspace resources are available for grounded follow-up guidance.",
                    "当前工作区资料已经可用，后续回复可以更稳地贴着资料和代码继续推进。",
                    language_context,
                )
            )

        if lane_snapshot.reflections and toggles["decisions"]:
            wins.append(
                _localized_memory_text(
                    "A reflection trail now exists for future coaching loops.",
                    "现在已经积累了复盘轨迹，后续教练可以继续沿着你的真实训练过程来带。",
                    language_context,
                )
            )

        if not wins:
            wins.append(
                _localized_memory_text(
                    "The training workspace is ready for the first focused implementation loop.",
                    "当前工作区已经准备好开始第一轮聚焦实现了。",
                    language_context,
                )
            )

        return wins[:3]
