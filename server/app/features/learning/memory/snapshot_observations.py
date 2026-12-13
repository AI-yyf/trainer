"""Stage 3 of build_memory_snapshot: curate the teaching observations and recent wins."""

from __future__ import annotations

from typing import Any


def _curate_snapshot_observations(state: Any, service: Any, workspace_id: str) -> None:
    active_lane_snapshot = state.active_lane_snapshot
    active_thread = state.active_thread
    current_focus = state.current_focus
    decision_summary = state.decision_summary
    goal_summary = state.goal_summary
    lane_snapshot = state.lane_snapshot
    latest_turn_summary = state.latest_turn_summary
    memory_scope = state.memory_scope
    personal_transfer_summary = state.personal_transfer_summary
    preference_summary = state.preference_summary
    progress_summary = state.progress_summary
    provider_recovery_blocked = state.provider_recovery_blocked
    recent_summary = state.recent_summary
    recent_wins = state.recent_wins
    remembered_preference_text = state.remembered_preference_text
    resources = state.resources
    session_highlights = state.session_highlights
    teaching_observations = state.teaching_observations
    teaching_signal_summary = state.teaching_signal_summary
    toggles = state.toggles
    weakness_pattern_summary = state.weakness_pattern_summary
    def ensure_observation(value: str, preferred_index: int | None = None) -> None:
        nonlocal teaching_observations
        if not value:
            return
        if value in teaching_observations:
            return
        if preferred_index is None:
            if len(teaching_observations) < 4:
                teaching_observations.append(value)
            else:
                teaching_observations[-1] = value
            return
        bounded_index = max(0, min(preferred_index, len(teaching_observations)))
        teaching_observations.insert(bounded_index, value)
        teaching_observations = teaching_observations[:4]

    if not provider_recovery_blocked and preference_summary and toggles["decisions"]:
        ensure_observation(preference_summary, preferred_index=2)
    if not provider_recovery_blocked and goal_summary:
        ensure_observation(goal_summary, preferred_index=2)
    if not provider_recovery_blocked and teaching_signal_summary and toggles["patterns"]:
        ensure_observation(teaching_signal_summary)
    if not provider_recovery_blocked and weakness_pattern_summary:
        ensure_observation(weakness_pattern_summary)
    if not provider_recovery_blocked and remembered_preference_text and toggles["decisions"]:
        ensure_observation(remembered_preference_text, preferred_index=3)
    if not provider_recovery_blocked and latest_turn_summary:
        ensure_observation(latest_turn_summary, preferred_index=1)
    if (
        not provider_recovery_blocked
        and decision_summary
        and toggles["decisions"]
        and decision_summary not in recent_wins
    ):
        recent_wins = [decision_summary, *recent_wins][:3]
    if (
        not provider_recovery_blocked
        and goal_summary
        and goal_summary not in recent_wins
        and memory_scope == "personal"
    ):
        recent_wins = [goal_summary, *recent_wins][:3]
    if (
        not provider_recovery_blocked
        and personal_transfer_summary
        and personal_transfer_summary not in recent_wins
        and memory_scope == "personal"
    ):
        recent_wins = [personal_transfer_summary, *recent_wins][:3]
    if (
        not provider_recovery_blocked
        and
        remembered_preference_text
        and remembered_preference_text not in recent_wins
        and memory_scope == "personal"
    ):
        recent_wins = [remembered_preference_text, *recent_wins][:3]
    if session_highlights and memory_scope != "project":
        recent_summary = " ".join([recent_summary, *session_highlights[-2:]]).strip()
    active_thread_next_step = (
        str(active_thread.next_step or "").strip() if active_thread and active_thread.next_step else ""
    )
    progress_repeats_active_thread_next_step = (
        bool(active_thread_next_step)
        and active_thread_next_step in current_focus
        and active_thread_next_step in progress_summary
    )
    if (
        not provider_recovery_blocked
        and progress_summary
        and toggles["patterns"]
        and progress_summary not in current_focus
        and not progress_repeats_active_thread_next_step
    ):
        current_focus = f"{current_focus} {progress_summary}".strip()
    if not toggles["patterns"]:
        recent_wins = [item for item in recent_wins if "progress" not in item.lower()]
    if not toggles["resources"]:
        resources = []

    foreground_observation = teaching_observations[0] if teaching_observations else ""
    preferred_observation = remembered_preference_text or (
        preference_summary if toggles["decisions"] else ""
    )
    curated_teaching_observations: list[str] = []

    def append_curated_observation(value: str) -> None:
        cleaned = value.strip()
        if not cleaned or cleaned in curated_teaching_observations:
            return
        curated_teaching_observations.append(cleaned)

    if provider_recovery_blocked:
        for candidate in (
            foreground_observation,
            latest_turn_summary,
        ):
            append_curated_observation(candidate)
    elif memory_scope == "personal":
        for candidate in (
            weakness_pattern_summary,
            personal_transfer_summary,
            preferred_observation,
            goal_summary,
            latest_turn_summary,
            foreground_observation,
            teaching_signal_summary,
        ):
            append_curated_observation(candidate)
    else:
        for candidate in (
            foreground_observation,
            latest_turn_summary,
            service._adaptation._onboarding_blocker_summary(active_lane_snapshot),
            preferred_observation,
            goal_summary,
            weakness_pattern_summary,
            teaching_signal_summary,
        ):
            append_curated_observation(candidate)

    for candidate in teaching_observations:
        append_curated_observation(candidate)

    transfer_observation = service._adaptation._transfer_skill_observation(active_lane_snapshot)
    if transfer_observation:
        curated_teaching_observations = [
            transfer_observation,
            *[item for item in curated_teaching_observations if item != transfer_observation],
        ]
    teaching_observations = curated_teaching_observations[:4]
    workspace_payload = dict(lane_snapshot.workspace)
    state.current_focus = current_focus
    state.recent_summary = recent_summary
    state.recent_wins = recent_wins
    state.resources = resources
    state.teaching_observations = teaching_observations
    state.workspace_payload = workspace_payload
