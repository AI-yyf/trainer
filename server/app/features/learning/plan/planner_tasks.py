"""PlannerTasks — plan updates, lifecycle refresh and task specs.

Turns a stored plan into the next concrete task spec, and keeps the plan's
lifecycle fields consistent with what the workspace actually shows.
"""

from __future__ import annotations

from ....core.models import (
    LearningPlan as ApiLearningPlan,
)
from ....core.models import (
    MemorySnapshot as ApiMemorySnapshot,
)
from ....core.models import (
    PlanUpdateRequest,
    UserProfile,
)
from ....core.models import (
    TaskSpec as ApiTaskSpec,
)
from ....features.learning.memory.models import WeaknessRecord, utc_now
from .models import (
    NextTaskContext,
    NextTaskRecommendation,
)
from .planner_localize import PlannerLocalize
from .text import localized_text


class PlannerTasks(PlannerLocalize):
    """Plan mutation and task-spec projection."""

    def update_plan(self, current: ApiLearningPlan, request: PlanUpdateRequest) -> ApiLearningPlan:
        updated = current.model_copy(deep=True)
        if request.title:
            updated.title = request.title
        if request.weekly_cadence:
            updated.cadence = request.weekly_cadence
            updated.weekly_cadence = request.weekly_cadence
        updated.frozen = request.freeze if request.freeze else bool(request.frozen) if request.frozen is not None else updated.frozen

        if request.instructions.strip():
            focus_concepts = self._planner._extract_concepts(request.instructions)
            if focus_concepts:
                primary_focus = focus_concepts[0]
                updated.summary = (
                    f"Refocused on {request.instructions.strip()}. Keep the next stage narrow, verifiable, and aligned with the learner's latest instruction."
                )
                if updated.stages:
                    active_index = next(
                        (index for index, stage in enumerate(updated.stages) if stage.id == updated.current_stage_id or stage.status == "active"),
                        0,
                    )
                    active_stage = updated.stages[active_index]
                    active_stage.goal = f"Push {primary_focus} through one narrow implementation slice before broadening scope."
                    outcomes = list(active_stage.outcomes)
                    if outcomes:
                        outcomes[0] = f"Ship one visible patch around {primary_focus}"
                        active_stage.outcomes = outcomes
                    updated.current_step = active_stage.goal
                    updated.why_now = f"User steering changed toward {primary_focus}; keep the live stage narrow and verifiable."
                    updated.verify_method = list(active_stage.outcomes or [f"Verify the patch around {primary_focus}."])
                    updated.next_after_current = (
                        updated.stages[active_index + 1].goal
                        if active_index + 1 < len(updated.stages)
                        else "Review the patch and decide whether to widen scope."
                    )
                    updated.blocked_reason = ""
            else:
                updated.summary = f"{updated.summary} Update request: {request.instructions}".strip()
                updated.why_now = updated.summary
        return updated

    def refresh_plan_lifecycle(
        self,
        plan: ApiLearningPlan,
        *,
        current_step: str | None = None,
        why_now: str | None = None,
        verify_method: list[str] | None = None,
        blocked_reason: str | None = None,
        next_after_current: str | None = None,
    ) -> ApiLearningPlan:
        updated = plan.model_copy(deep=True)
        if current_step is not None:
            updated.current_step = current_step
        if why_now is not None:
            updated.why_now = why_now
        if verify_method is not None:
            updated.verify_method = [item for item in verify_method if item]
        if blocked_reason is not None:
            updated.blocked_reason = blocked_reason
        if next_after_current is not None:
            updated.next_after_current = next_after_current
        # model_copy(deep=True) resets every stage status to the persisted default
        # ("pending"), which would silently drop the current active stage. Re-apply
        # the live stage status after the copy so refresh never claims the plan has
        # no active stage.
        active_stage_id = plan.current_stage_id or (
            plan.stages[0].id if plan.stages else None
        )
        if active_stage_id:
            for stage in updated.stages:
                if stage.id == active_stage_id and stage.status != "active":
                    stage.status = "active"
        updated.updated_at = utc_now().isoformat()
        return updated


    def next_task(
        self,
        profile: UserProfile | None,
        focus_area: str | None = None,
        *,
        current_plan: ApiLearningPlan | None = None,
        memory_snapshot: ApiMemorySnapshot | None = None,
        response_language: str | None = None,
        recent_attempts: list[dict[str, object]] | None = None,
        coach_defaults: dict[str, object] | None = None,
    ) -> ApiTaskSpec:
        if profile is None:
            profile = UserProfile(long_term_goal="Build a reliable coding habit", weekly_hours=4)

        plan_source = current_plan or (memory_snapshot.active_plan if memory_snapshot and memory_snapshot.active_plan else None)
        plan = (
            self._api_plan_to_domain(plan_source, profile)
            if plan_source is not None
            else self._planner.generate_plan(
                goal=profile.long_term_goal,
                weekly_hours=profile.weekly_hours,
                teaching_style=profile.teaching_style,
                direct_answer_policy=profile.answer_policy,
            )
        )

        resolved_focus_area = focus_area or (memory_snapshot.coach_anchor if memory_snapshot else None) or None
        resolved_defaults = coach_defaults or {}
        review_cadence = str(resolved_defaults.get("review_cadence") or "").strip()
        review_reminder_mode = str(resolved_defaults.get("review_reminder_mode") or "").strip()
        working_set_mode = str(resolved_defaults.get("working_set_mode") or "").strip()
        derived_weaknesses: list[WeaknessRecord] = []
        if memory_snapshot and memory_snapshot.top_weakness and not resolved_focus_area:
            derived_weaknesses.append(
                WeaknessRecord(
                    concept=memory_snapshot.top_weakness,
                    reason=(
                        memory_snapshot.weaknesses[0]
                        if memory_snapshot.weaknesses
                        else "Recent coaching friction is clustering here."
                    ),
                    severity=2,
                    updated_at=utc_now(),
                    next_review_at=utc_now(),
                )
            )

        recommendation = self._planner.recommend_next_task(
            NextTaskContext(
                plan=plan,
                weaknesses=derived_weaknesses,
                mastery=[],
                due_reviews=list(memory_snapshot.due_reviews) if memory_snapshot else [],
                resources=[],
                recent_attempts=list(recent_attempts or []),
                session_summary=memory_snapshot.recent_summary if memory_snapshot else None,
                focus_override=resolved_focus_area,
            )
        )
        if review_cadence == "active" and recommendation.review:
            recommendation.reason = "Active review cadence keeps this due item in the foreground."
        elif review_cadence == "light" and recommendation.review:
            recommendation.reason = "Light review cadence keeps this due item in the background until it is needed."
        if review_reminder_mode == "ahead" and recommendation.review:
            if recommendation.metadata.get("review_surface_mode") != "ahead":
                recommendation.prompt = f"Surface this review ahead of the next lane change: {recommendation.prompt}"
        elif review_reminder_mode == "digest" and recommendation.review:
            if recommendation.metadata.get("review_surface_mode") != "digest":
                recommendation.prompt = f"Bundle this review with adjacent follow-ups rather than interrupting often: {recommendation.prompt}"
        if working_set_mode == "focused" and not recommendation.review:
            recommendation.prompt = f"Use a focused working set and stay inside the smallest local boundary: {recommendation.prompt}"
        elif working_set_mode == "focused" and recommendation.review:
            recommendation.prompt = f"Use a focused working set while you revisit this review item: {recommendation.prompt}"
        elif working_set_mode == "broad" and not recommendation.review:
            recommendation.prompt = f"It is okay to reference directly connected context while still keeping the slice narrow: {recommendation.prompt}"
        return self._recommendation_to_task_spec(recommendation, response_language)


    def _recommendation_to_task_spec(
        self,
        recommendation: NextTaskRecommendation,
        response_language: str | None,
    ) -> ApiTaskSpec:
        localized_title = self._localize_task_title(
            recommendation.title,
            recommendation.review,
            response_language,
        )
        localized_prompt = self._localize_task_prompt(
            recommendation.prompt,
            recommendation.title,
            response_language,
        )
        acceptance_items = [
            self._localize_task_line(item, response_language)
            for item in recommendation.acceptance_criteria
        ]
        verification_items = [
            self._localize_task_line(item, response_language)
            for item in recommendation.verification_hints
        ]
        acceptance_lines = "\n".join(f"- {item}" for item in acceptance_items)
        verification_lines = "\n".join(f"- {item}" for item in verification_items)
        natural_language_goal = localized_prompt
        if acceptance_lines:
            natural_language_goal += (
                localized_text("\n\nAcceptance:\n", "\n\n验收标准：\n", response_language)
                + acceptance_lines
            )
        if verification_lines:
            natural_language_goal += (
                localized_text("\n\nVerify by:\n", "\n\n先这样验证：\n", response_language)
                + verification_lines
            )

        return ApiTaskSpec(
            id=recommendation.task_id,
            title=localized_title,
            natural_language_goal=natural_language_goal,
            inputs=[
                localized_text("Current project context", "当前项目上下文", response_language),
                localized_text("Current file or selected code when relevant", "当前文件或相关选区", response_language),
                localized_text("Existing plan and memory state", "当前计划与训练记忆", response_language),
            ],
            outputs=[
                localized_text("One reviewable implementation slice", "一个可评审的小实现切片", response_language),
                localized_text("A concrete verification result", "一个具体的验证结果", response_language),
                localized_text("A short reflection note", "一段简短复盘", response_language),
            ],
            constraints=[
                localized_text("Do not broaden into a refactor.", "不要扩散成重构。", response_language),
                localized_text("Keep the change small enough to review in one pass.", "改动必须小到可以一遍看完。", response_language),
            ],
            edge_cases=[
                localized_text("What should fail if the patch is still wrong?", "如果这次补丁仍然错误，哪里应该先暴露问题？", response_language),
                localized_text("Which boundary or branch needs explicit coverage?", "哪个边界或分支需要显式覆盖？", response_language),
            ],
            failure_conditions=[
                localized_text("The task turns into explanation without a visible patch.", "任务只停留在解释，没有落成可见补丁。", response_language),
                localized_text("The learner solves the easy path but skips the stated pressure point.", "只解决了简单路径，没有真正碰到这轮压力点。", response_language),
            ],
            verification_strategy=verification_items
            or [
                localized_text("Run the smallest relevant check.", "运行最小相关检查。", response_language),
                localized_text("Explain why the patch now holds.", "说明为什么这次补丁现在成立。", response_language),
            ],
            metadata={
                "concepts": list(recommendation.concepts),
                "acceptance_criteria": acceptance_items,
                "source": recommendation.metadata.get("source"),
                "source_phase_id": recommendation.metadata.get("phase_id"),
                "pace": recommendation.metadata.get("pace"),
                "review": recommendation.review,
                "focus_override": recommendation.metadata.get("focus_override"),
            },
        )
