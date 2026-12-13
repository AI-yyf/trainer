"""PlannerLocalize — plan and task localization.

Rewrites plan titles, summaries, stages and task lines into the learner's
response language through a fixed template vocabulary.
"""

from __future__ import annotations

from ....core.models import (
    LearningPlan as ApiLearningPlan,
)
from ....core.models import (
    PlanStage,
)
from .planner_live import PlannerLive


class PlannerLocalize(PlannerLive):
    """Language switching for plan and task surfaces."""

    _PLAN_GOAL_TEMPLATES = (
        ("Build enough vocabulary and one tiny working slice around ", ".", "先围绕 {arg} 建立必要上下文，再做一个很小的可运行切片。"),
        ("Repeat ", " through constrained patches with clear feedback.", "围绕 {arg} 通过受限补丁反复练习，并拿到清晰反馈。"),
        ("Combine ", " into a project-shaped change you can still review easily.", "把 {arg} 组合进一个仍然容易评审的项目形改动里。"),
        ("Push ", " through one narrow implementation slice before broadening scope.", "围绕 {arg} 推进一个窄实现切片，再决定要不要扩展范围。"),
    )
    _PLAN_LINE_PATTERNS = (
        ("Land the first visible slice around ", ".", "先落地围绕 {arg} 的第一个可见切片。"),
        ("Focus on ", " first so the learner can verify one small win before expanding.", "先聚焦 {arg}，让学习者先验证一个小成果，再考虑扩展。"),
        ("After ", " into the existing project boundary.", "完成 {arg} 后，再把后续概念接入现有项目边界。"),
        ("Connect ", " without broadening into a refactor.", "连接 {arg}，但不要扩展成重构。"),
        ("Check the concrete behavior around ", " first.", "先检查 {arg} 附近的具体行为。"),
        ("Implement one narrow patch centered on ", ".", "实现一个围绕 {arg} 的窄补丁。"),
        ("Implement one visible slice that proves ", ".", "实现一个可见切片来证明 {arg}。"),
        ("Land one small patch that exercises ", ".", "落地一个围绕 {arg} 的小补丁。"),
    )
    _PLAN_LINE_DIRECT = {
        "Review the result and decide whether to widen scope.": "复核结果，再决定是否扩大范围。",
        "Verify the slice with at least one concrete check.": "至少用一个具体检查验证这个切片。",
        "Explain why this still fits the current project boundary.": "说明为什么这仍然符合当前项目边界。",
        "Write one short reflection about why this is the right next move now.": "写一段简短复盘，说明为什么这是现在正确的下一步。",
        "Confirm the patch is still reviewable in one pass.": "确认这个补丁仍然能一遍看完。",
        "Run the smallest relevant check.": "运行最小相关检查。",
        "Explain why the patch now holds.": "说明为什么这次补丁现在成立。",
    }
    _PLAN_LINE_PREFIXES = (
        ("Connect ", "连接 "),
        (" without broadening into a refactor.", "，但不要扩展成重构。"),
        ("Implement one narrow patch centered on ", "实现一个围绕 "),
    )

    _PHASE_ZH_MAP = {
        "Foundation": "基础",
        "Practice": "练习",
        "Integration": "整合",
        "Next exercise": "下一练习",
    }
    _TASK_PROMPT_PREFIXES = (
        ("Use a focused working set and stay inside the smallest local boundary: ", "使用聚焦 working set，并把边界收在最小本地范围内："),
        ("Use a focused working set while you revisit this review item: ", "复习这个条目时也保持聚焦 working set："),
        ("It is okay to reference directly connected context while still keeping the slice narrow: ", "可以参考直接相关的上下文，但仍要把切片保持得很窄："),
        ("Surface this review ahead of the next lane change: ", "在切换到下一条主线前，先把这个复习项提到前面："),
        ("Bundle this review with adjacent follow-ups rather than interrupting often: ", "把这个复习项和相邻跟进动作打包处理，不要频繁打断："),
    )
    _TASK_LINE_DIRECT_MAP = {
        "Add or run one check that proves the change, not only a happy path read-through.": "添加或运行一个检查来证明这次改动成立，而不只是走读最简单的 happy path。",
        "State which existing file, feature boundary, or workflow this integrates with.": "说明这次改动接入了哪个现有文件、功能边界或工作流。",
        "Write one short reflection about why this is the right next move now.": "写一段简短复盘，说明为什么这一步是当前最合适的下一步。",
        "Confirm the patch is still reviewable in one pass.": "确认这次补丁仍然可以一遍评审完。",
        "Point at the exact nearby code path, branch, or file context this review is tied to.": "指出这个复习项所对应的精确附近代码路径、分支或文件上下文。",
        "Keep the patch small enough that nearby review items could still be bundled after this one.": "让补丁保持足够小，这样附近的复习项之后仍然可以继续打包处理。",
        "Run the smallest relevant check or manual verification.": "运行最小相关检查，或做一次最小手动验证。",
        "Confirm the specific review reason is now resolved, not merely discussed.": "确认这次真正解决了具体复习原因，而不只是口头讨论。",
        "Verify the nearby linked context directly, not just the easiest happy path.": "直接验证附近关联上下文，不要只验证最容易的 happy path。",
        "Repeat the weak branch once more after the first pass so the concept sticks.": "第一遍通过后，把薄弱分支再走一遍，让这个概念真正留下来。",
        "Show the exact edge, branch, or boundary that used to fail.": "展示过去会失败的那个精确边界、分支或条件。",
        "Explain how the new patch avoids repeating the same mistake.": "说明这次新补丁是怎样避免重复同一个错误的。",
        "Verify the previously weak path directly.": "直接验证之前薄弱的那条路径。",
        "Keep the patch smaller than a refactor.": "把补丁控制在小于一次重构的范围内。",
    }
    _TASK_LINE_TEMPLATES = (
        ("Implement one narrow patch centered on ", ".", "围绕 {arg} 实现一个收口很窄的小补丁。"),
        ("Connect ", " without losing the narrow slice boundary.", "把 {arg} 连接进来，但不要丢掉这次窄切片的边界。"),
        ("Check the concrete behavior around ", " first.", "先检查 {arg} 附近的具体行为。"),
        ("Land one small patch that exercises '", "'.", "落一个围绕「{arg}」的小补丁来完成这次练习。"),
    )

    def localize_plan(self, plan: ApiLearningPlan, response_language: str | None) -> ApiLearningPlan:
        if response_language != "zh-CN":
            return plan

        localized = plan.model_copy(deep=True)
        localized.title = self._localize_plan_title(localized.title, localized.objective)
        localized.summary = self._localize_plan_summary(localized.summary, localized.objective)
        localized.stages = [self._localize_plan_stage(stage) for stage in localized.stages]
        localized.current_step = self._localize_plan_line(localized.current_step)
        localized.why_now = self._localize_plan_line(localized.why_now)
        localized.verify_method = [self._localize_plan_line(item) for item in localized.verify_method if item]
        localized.next_after_current = self._localize_plan_line(localized.next_after_current)
        localized.blocked_reason = self._localize_plan_line(localized.blocked_reason)
        return localized


    def _localize_plan_title(self, title: str, objective: str | None) -> str:
        if title.startswith("Trainer plan for "):
            title_anchor = title.removeprefix("Trainer plan for ").strip()
            raw_obj = (objective or "").strip()
            if raw_obj.startswith(("Move '", "Keep the plan for '", "Use the plan for '")):
                anchor = title_anchor or raw_obj[:60].strip()
            else:
                anchor = raw_obj[:60].strip() or title_anchor
            return f"训练计划：{anchor}"
        return self._localize_plan_phase_title(title)


    def _localize_plan_summary(self, summary: str, objective: str | None) -> str:
        anchor = (objective or "")[:48].strip() or (objective or "").strip() or "当前目标"
        rules = (
            ("Keep the plan for '", "land one thin slice, verify it, then expand only after review.", f"围绕「{anchor}」把计划保持得足够窄：先落地一个薄切片，验证后再扩展。"),
            ("Use the plan for '", "without losing patch discipline.", f"围绕「{anchor}」在快速实现、复核和项目化整合之间切换，同时不丢补丁纪律。"),
            ("Move '", "through thin implementation slices, repeated checks, and staged integration.", f"围绕「{anchor}」通过薄切片、重复检查和分阶段整合往前推。"),
            ("Refocused on ", "Keep the next stage narrow, verifiable, and aligned with the learner's latest instruction.", "围绕最新指令重新聚焦：保持下一阶段足够窄、可验证，并和学习者当前要求一致。"),
        )
        for prefix, marker, zh in rules:
            if summary.startswith(prefix) and marker in summary:
                return zh
        return summary


    def _localize_plan_stage(self, stage: PlanStage) -> PlanStage:
        return stage.model_copy(update={
            "title": self._localize_plan_phase_title(stage.title),
            "goal": self._localize_plan_goal(stage.goal),
            "outcomes": [self._localize_plan_line(item) for item in stage.outcomes if item],
        })


    def _localize_plan_phase_title(self, title: str) -> str:
        return self._PHASE_ZH_MAP.get(title, title)


    @staticmethod
    def _match_line_templates(line: str, rules: tuple[tuple[str, str, str], ...]) -> str | None:
        for prefix, suffix, template in rules:
            if line.startswith(prefix) and line.endswith(suffix):
                return template.format(arg=line.removeprefix(prefix).removesuffix(suffix))
        return None


    def _localize_plan_goal(self, goal: str) -> str:
        return self._match_line_templates(goal, self._PLAN_GOAL_TEMPLATES) or goal


    def _localize_plan_line(self, line: str) -> str:
        if (direct := self._PLAN_LINE_DIRECT.get(line) or self._TASK_LINE_DIRECT_MAP.get(line)) is not None:
            return direct
        if (matched := self._match_line_templates(line, self._PLAN_LINE_PATTERNS)) is not None:
            return matched
        for prefix, zh_prefix in self._PLAN_LINE_PREFIXES:
            if line == prefix:
                return zh_prefix
            if line.startswith(prefix) and line.endswith(".") and prefix.endswith(" "):
                return zh_prefix + line.removeprefix(prefix).removesuffix(".") + "。"
        return line


    def _localize_task_title(self, title: str, is_review: bool, language: str | None) -> str:
        if language != "zh-CN":
            return title
        if is_review and title.startswith("Review: "):
            return "复习：" + title.removeprefix("Review: ")
        if ": " in title:
            phase, remainder = title.split(": ", 1)
            if localized_phase := self._PHASE_ZH_MAP.get(phase):
                return f"{localized_phase}：{remainder}"
        return title


    def _localize_task_prompt(self, prompt: str, title: str, language: str | None) -> str:
        if language != "zh-CN":
            return prompt
        localized = prompt
        for english_prefix, chinese_prefix in self._TASK_PROMPT_PREFIXES:
            if localized.startswith(english_prefix):
                localized = chinese_prefix + localized.removeprefix(english_prefix)
                break
        title_head = title.split(": ", 1)[0]
        localized_phase = self._PHASE_ZH_MAP.get(title_head, title_head)
        progression_prefix = f"You are in the '{title_head}' phase. Write one small, reviewable change that practices "
        progression_suffix = ". Stay inside the current project context, keep the slice narrow, and match the teaching style "
        if localized.startswith(progression_prefix) and progression_suffix in localized:
            concepts, _, tail = localized[len(progression_prefix) :].partition(progression_suffix)
            teaching_style = tail.strip().strip(".").strip("'")
            return (
                f"你现在处在「{localized_phase}」阶段。写一个小而可评审的改动来练习 {concepts}。"
                f"保持在当前项目上下文里，把切片收窄，并遵循「{teaching_style}」的 teaching style。"
            )
        weakness_prefix, weakness_mid = "Re-implement a focused exercise on '", "' and explicitly avoid this failure mode: "
        if localized.startswith(weakness_prefix) and weakness_mid in localized:
            concept, _, reason = localized[len(weakness_prefix) :].partition(weakness_mid)
            return f"围绕「{concept}」重新做一个聚焦练习，并明确避开这个失败模式：{reason.rstrip('.')}"
        return localized


    def _localize_task_line(self, line: str, language: str | None) -> str:
        if language != "zh-CN":
            return line
        if line in self._TASK_LINE_DIRECT_MAP:
            return self._TASK_LINE_DIRECT_MAP[line]
        for prefix, suffix, template in self._TASK_LINE_TEMPLATES:
            if line.startswith(prefix) and line.endswith(suffix):
                return template.format(arg=line.removeprefix(prefix).removesuffix(suffix))
        if line.startswith("Land the specific review move around '") and "': " in line:
            concept, _, task_hint = line.removeprefix("Land the specific review move around '").partition("': ")
            return f"围绕「{concept}」落下这次明确的复习动作：{task_hint}"
        return line

