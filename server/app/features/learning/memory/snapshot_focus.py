"""Stage 2 of build_memory_snapshot: derive focus, weaknesses, reviews and teaching observations."""

from __future__ import annotations

from typing import Any

from .models import utc_now
from .review_scheduler import visible_review_queue_items
from .snapshot_derivation import (
    _localized_memory_text,
    _memory_language_context,
    _strip_visible_next_step_prefix,
)
from .snapshot_support import (
    _localized_plan_next_after,
    _prefers_chinese_text,
)


def _derive_snapshot_focus(state: Any, service: Any, workspace_id: str) -> None:
    allowed_project_scopes = state.allowed_project_scopes
    coach_defaults = state.coach_defaults
    lane_snapshot = state.lane_snapshot
    memory_scope = state.memory_scope
    personal_memory_items = state.personal_memory_items
    plan = state.plan
    profile = state.profile
    resources = state.resources
    structured_service = state.structured_service
    toggles = state.toggles
    workspace = state.workspace
    if memory_scope == "project":
        personal_memory_items = [
            item
            for item in personal_memory_items
            if item.scope in allowed_project_scopes
        ]
    else:
        personal_memory_items = [
            item
            for item in personal_memory_items
            if not item.scope.startswith("project:")
            or item.scope in allowed_project_scopes
        ]
    active_lane_snapshot = lane_snapshot
    active_thread = service._adaptation._active_thread_snapshot(lane_snapshot)
    provider_recovery_blocked = service._adaptation._is_provider_recovery_thread(
        lane_snapshot.workspace.get("active_thread")
    )
    workspace_understanding = service._adaptation._workspace_understanding_snapshot(lane_snapshot)
    current_focus_context = _memory_language_context(
        workspace,
        service._adaptation._workspace_value(active_lane_snapshot, "summary"),
        service._adaptation._workspace_value(active_lane_snapshot, "focus_area"),
    )
    plan = _localized_plan_next_after(plan, current_focus_context)
    profile_goal = (
        profile.long_term_goal
        if profile and profile.long_term_goal
        else profile.long_term_goals[0]
        if profile and profile.long_term_goals
        else ""
    )
    if not profile_goal:
        for preference in getattr(active_lane_snapshot, "preferences", []):
            if preference.key == "long_term_goal":
                profile_goal = preference.value.strip()
                if profile_goal:
                    break
    raw_weakness_records = service._adaptation._derive_weakness_records(resources, plan, active_lane_snapshot)
    visible_weakness_records = service._adaptation._visible_weakness_records(raw_weakness_records)
    weaknesses = [item.reason for item in visible_weakness_records]
    reflections = [item.summary for item in active_lane_snapshot.reflections[-5:]]
    if not reflections:
        reflections = [
            _localized_memory_text(
                "Prefer spec-first feedback over direct answers.",
                "优先先对齐目标和约束，再决定要不要直接给答案。",
                current_focus_context,
            ),
            _localized_memory_text(
                "Track repeated boundary-condition misses.",
                "持续盯住那些容易被跳过的边界条件和验证点。",
                current_focus_context,
            ),
        ]
    if not toggles["decisions"]:
        reflections = reflections[:1]
    recent_summary = lane_snapshot.session.rolling_summary if lane_snapshot.session else ""
    session_highlights = lane_snapshot.session.highlights if lane_snapshot.session else []
    if not recent_summary:
        recent_summary = _localized_memory_text(
            "Trainer is maintaining a local memory snapshot for this workspace.",
            "教练正在为当前工作区持续维护一份本地训练记忆。",
            current_focus_context,
        )
    due_reviews = service._adaptation._visible_due_reviews(
        service._adaptation._prepend_transfer_review(
            service._derive_due_reviews(plan, active_lane_snapshot, raw_weakness_records),
            active_lane_snapshot,
        )
    )
    due_reviews = visible_review_queue_items(
        due_reviews, structured_service._review_queue_actions,
        structured_service._weaknesses, now=utc_now(),
    )
    teaching_observations = service._adaptation._derive_teaching_observations(
        plan,
        active_lane_snapshot,
        visible_weakness_records,
        language_context=current_focus_context,
    )
    recent_wins = service._adaptation._derive_recent_wins(plan, resources, active_lane_snapshot)
    current_focus = service._adaptation._derive_current_focus(
        plan,
        recent_summary,
        active_lane_snapshot,
        language_context=current_focus_context,
    )
    review_rhythm = service._adaptation._derive_review_rhythm(due_reviews, active_lane_snapshot)
    coach_anchor = service._adaptation._derive_coach_anchor(plan, active_lane_snapshot)
    top_weakness = service._adaptation._top_actionable_weakness(raw_weakness_records)
    lowest_mastery_concepts = service._adaptation._derive_lowest_mastery_concepts(active_lane_snapshot)
    pace_signal = service._adaptation._derive_pace_signal(plan, due_reviews, active_lane_snapshot)
    remembered_preference_record = service._preferred_preference(active_lane_snapshot)
    remembered_preference_text = ""
    preference_summary = service._adaptation._summarize_preferences(active_lane_snapshot)
    personal_transfer_summary = service._adaptation._personal_transfer_observation(active_lane_snapshot)
    decision_summary = service._adaptation._summarize_decisions(active_lane_snapshot)
    progress_summary = service._adaptation._summarize_progress(active_lane_snapshot)
    goal_summary = service._adaptation._summarize_goal(profile_goal, active_lane_snapshot)
    latest_turn_summary = service._adaptation._summarize_latest_turn(active_lane_snapshot)
    teaching_signal_summary = service._adaptation._summarize_teaching_signal(active_lane_snapshot)
    weakness_pattern_summary = service._adaptation._summarize_weakness_patterns(active_lane_snapshot)
    prefers_chinese = _prefers_chinese_text(
        " ".join(
            [
                current_focus_context,
                recent_summary,
                active_lane_snapshot.session.rolling_summary if active_lane_snapshot.session else "",
            ]
        )
    )
    if (
        remembered_preference_record
        and toggles["decisions"]
        and memory_scope != "session"
        and not provider_recovery_blocked
    ):
        remembered_preference_text = _localized_memory_text(
            f"Remembered preference: {remembered_preference_record.key} = {remembered_preference_record.value}",
            f"已记住你的偏好：{remembered_preference_record.key} = {remembered_preference_record.value}",
            current_focus_context or recent_summary or remembered_preference_record.value,
        )
    if provider_recovery_blocked:
        pass
    elif memory_scope == "session":
        thread_focus = active_thread.focus_area if active_thread else ""
        thread_next_step = (
            _strip_visible_next_step_prefix(active_thread.next_step) if active_thread else ""
        )
        session_anchor = thread_next_step or (lane_snapshot.session.rolling_summary if lane_snapshot.session else "")
        if thread_focus or session_anchor:
            current_focus = _localized_memory_text(
                f"Current coaching focus: stay on the live session thread around '{thread_focus}' and keep the next reply attached to: {session_anchor}"
                if thread_focus and session_anchor
                else f"Current coaching focus: stay on the live session thread and keep the next reply attached to: {session_anchor or thread_focus}",
                f"当前聚焦：先紧贴这次会话里正在推进的主线继续，不要切题。下一轮继续接着这一步：{session_anchor}"
                if session_anchor
                else f"当前聚焦：先紧贴这次会话里正在推进的主线继续，不要切题。当前主线是：{thread_focus}",
                current_focus_context or recent_summary or thread_focus or session_anchor,
            )
        if lane_snapshot.session and lane_snapshot.session.rolling_summary:
            recent_summary = lane_snapshot.session.rolling_summary
        if lane_snapshot.session and lane_snapshot.session.highlights:
            recent_wins = lane_snapshot.session.highlights[-3:] + recent_wins
        due_reviews = due_reviews[:1]
        current_focus = (
            f"{current_focus} 当前记忆范围：仅本次会话。"
            if prefers_chinese
            else f"{current_focus} Memory scope is session."
        )
    elif memory_scope == "personal":
        base_focus = current_focus
        personal_prefix = (
            _localized_memory_text(
                f"Long-term goal remains in view: {profile_goal}.",
                f"长期目标仍在前面：{profile_goal}。",
                current_focus_context or recent_summary or profile_goal,
            )
            if goal_summary
            else _localized_memory_text(
                "Personal memory is active, so keep the reusable habits and judgment in play.",
                "个人长期记忆已开启，继续把那些可迁移的习惯和判断带在身上。",
                current_focus_context or recent_summary or current_focus,
            )
        )
        if preference_summary:
            personal_prefix = f"{personal_prefix} {preference_summary}".strip()
        current_focus = f"{base_focus} {personal_prefix}".strip()
        if remembered_preference_text:
            recent_wins = [remembered_preference_text] + recent_wins
        if personal_transfer_summary and personal_transfer_summary not in teaching_observations:
            teaching_observations = [personal_transfer_summary, *teaching_observations][:4]
        if teaching_signal_summary and teaching_signal_summary not in teaching_observations:
            teaching_observations = [teaching_signal_summary, *teaching_observations][:4]
        if weakness_pattern_summary and weakness_pattern_summary not in teaching_observations:
            teaching_observations = [weakness_pattern_summary, *teaching_observations][:4]
        relevant_insights = [
            item.content
            for item in personal_memory_items
            if item.status == "active"
            and item.kind in {"teaching_insight", "coach_correction", "cognitive_habit"}
            and (
                item.scope == "global"
                or item.scope == f"project:{workspace_id}"
                or item.scope.startswith("domain:")
            )
            and item.content
        ]
        for insight_text in relevant_insights[:3]:
            if insight_text not in teaching_observations:
                teaching_observations = [*teaching_observations, insight_text][:4]
        if active_lane_snapshot.mastery:
            lowest_mastery_concepts = service._adaptation._derive_lowest_mastery_concepts(active_lane_snapshot)[:2]
        current_focus = (
            f"{current_focus} 当前记忆范围：个人长期记忆。"
            if prefers_chinese
            else f"{current_focus} Memory scope is personal."
        )
    else:
        current_focus = current_focus.strip()
    if (
        not provider_recovery_blocked
        and coach_defaults.get("working_set_mode") == "focused"
        and current_focus
    ):
        current_focus = _localized_memory_text(
            f"{current_focus} Focused working set: stay tight on the smallest verifiable slice and only the nearest files.",
            f"{current_focus} 当前工作集策略：尽量只盯住最小可验证切片和最近的相关文件。",
            current_focus,
        )
    elif (
        not provider_recovery_blocked
        and coach_defaults.get("working_set_mode") == "broad"
        and current_focus
    ):
        current_focus = _localized_memory_text(
            f"{current_focus} You may widen into directly connected context if it helps verify the patch.",
            f"{current_focus} 如果有助于验证这次改动，可以适度带上直接相关的更宽上下文。",
            current_focus,
        )
    teaching_observations = teaching_observations[:4]
    state.active_lane_snapshot = active_lane_snapshot
    state.active_thread = active_thread
    state.coach_anchor = coach_anchor
    state.current_focus = current_focus
    state.current_focus_context = current_focus_context
    state.decision_summary = decision_summary
    state.due_reviews = due_reviews
    state.goal_summary = goal_summary
    state.latest_turn_summary = latest_turn_summary
    state.lowest_mastery_concepts = lowest_mastery_concepts
    state.pace_signal = pace_signal
    state.personal_memory_items = personal_memory_items
    state.personal_transfer_summary = personal_transfer_summary
    state.plan = plan
    state.preference_summary = preference_summary
    state.progress_summary = progress_summary
    state.provider_recovery_blocked = provider_recovery_blocked
    state.recent_summary = recent_summary
    state.recent_wins = recent_wins
    state.reflections = reflections
    state.remembered_preference_text = remembered_preference_text
    state.review_rhythm = review_rhythm
    state.session_highlights = session_highlights
    state.teaching_observations = teaching_observations
    state.teaching_signal_summary = teaching_signal_summary
    state.top_weakness = top_weakness
    state.weakness_pattern_summary = weakness_pattern_summary
    state.weaknesses = weaknesses
    state.workspace_understanding = workspace_understanding
