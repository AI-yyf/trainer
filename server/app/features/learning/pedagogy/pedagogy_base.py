"""PedagogyBase — focus, attempts and onboarding signals.

The pure signals every later layer reads: which concept is in focus, how
many attempts the learner made, and whether a turn is still onboarding.
"""

from __future__ import annotations

import re

from ....core.models import (
    CurrentFilePayload,
    MemorySnapshot,
    TurnRequest,
    UserProfile,
    WorkspaceUnderstandingSnapshot,
)
from .pedagogy_models import (
    _SYNTHETIC_DUE_CONCEPTS,
    _SYNTHETIC_FOCUS_MARKERS,
    GENERIC_FOCUS_LABEL,
)
from .workspace_understanding import build_workspace_understanding as _build_workspace_understanding


class PedagogyBase:
    """Focus, attempt and onboarding signal extraction."""

    def build_workspace_understanding(
        self,
        *,
        request: TurnRequest,
        memory_snapshot: MemorySnapshot | None = None,
        resource_context: dict[str, object] | None = None,
    ) -> WorkspaceUnderstandingSnapshot | None:
        return _build_workspace_understanding(
            request=request,
            memory_snapshot=memory_snapshot,
            resource_context=resource_context,
        )

    @staticmethod
    def _pick_focus(
        request: TurnRequest,
        memory_snapshot: MemorySnapshot | None,
        profile: UserProfile | None,
    ) -> str:
        for candidate in (
            request.focus_area,
            memory_snapshot.current_focus if memory_snapshot else "",
            memory_snapshot.coach_anchor if memory_snapshot else "",
            memory_snapshot.top_weakness if memory_snapshot else "",
            profile.long_term_goal if profile is not None else "",
        ):
            if candidate:
                return candidate
        return GENERIC_FOCUS_LABEL

    @staticmethod
    def _estimate_attempt_count(
        current_file: CurrentFilePayload | None,
        memory_snapshot: MemorySnapshot | None,
    ) -> int:
        count = 0
        if current_file is not None:
            count += min(len(current_file.diagnostics), 3)
            if current_file.selection_text:
                count += 1
        if memory_snapshot and memory_snapshot.reflections and (
            memory_snapshot.active_thread
            or memory_snapshot.learning_outcomes
            or memory_snapshot.top_weakness
            or memory_snapshot.due_reviews
        ):
            count += min(len(memory_snapshot.reflections), 2)
        return count

    @staticmethod
    def _build_primary_goal(scenario: str, focus_area: str, active_focus: str) -> str:
        target = focus_area or active_focus
        goals = {
            "onboarding": f"Understand the learner around '{target}' well enough to choose the right coaching lane.",
            "idea_implementation": f"Turn '{target}' into the next safe implementation step.",
            "planning": f"Turn '{target}' into one visible learning sequence with a stable next move.",
            "concept_teaching": f"Explain '{target}' through one concrete code anchor and one failure mode.",
            "engineering_challenge": f"Turn '{target}' into one project-backed engineering exercise.",
            "review_reflection": f"Reinforce the review loop around '{target}'.",
            "guided": f"Keep progress moving on '{target}' without widening scope.",
        }
        return goals.get(scenario, goals["guided"])

    @staticmethod
    def _has_established_global_relationship(
        *,
        request: TurnRequest,
        memory_snapshot: MemorySnapshot | None,
    ) -> bool:
        maturity = getattr(request, "user_relationship_maturity", None) or (
            getattr(memory_snapshot, "user_relationship_maturity", None)
            if memory_snapshot is not None
            else None
        )
        if isinstance(maturity, str):
            if maturity.strip().lower() in {"familiar", "long_term"}:
                return True
        elif isinstance(maturity, dict):
            if str(maturity.get("tier") or "").strip().lower() in {"familiar", "long_term"}:
                return True
            if maturity.get("has_explicit_profile") is True or int(maturity.get("session_count") or 0) > 1:
                return True
        elif maturity is not None:
            tier = str(getattr(maturity, "tier", "") or "").strip().lower()
            if tier in {"familiar", "long_term"}:
                return True
            if getattr(maturity, "has_explicit_profile", False) is True:
                return True
            if int(getattr(maturity, "session_count", 0) or 0) > 1:
                return True

        global_profile = getattr(request, "global_user_profile", None) or (
            getattr(memory_snapshot, "global_user_profile", None)
            if memory_snapshot is not None
            else None
        )
        if global_profile is not None:
            goals = getattr(global_profile, "long_term_goals", None)
            if isinstance(goals, list) and any(str(item).strip() for item in goals):
                return True
            for attr in ("background", "learner_instructions"):
                val = getattr(global_profile, attr, None)
                if isinstance(val, str) and val.strip():
                    return True
            libs = getattr(global_profile, "preferred_libraries", None)
            if isinstance(libs, list) and any(str(item).strip() for item in libs):
                return True
            weekly = getattr(global_profile, "weekly_hours", None)
            if isinstance(weekly, int) and weekly != 4:
                return True

        if memory_snapshot is not None:
            items = getattr(memory_snapshot, "personal_memory_items", None)
            if isinstance(items, list) and items:
                return True
            global_mem = getattr(memory_snapshot, "global_memory", None)
            if global_mem is not None:
                cap_profile = getattr(global_mem, "capability_profile", None)
                if isinstance(cap_profile, dict) and cap_profile:
                    return True
        return False

    @staticmethod
    def _profile_ready(profile: UserProfile | None, *, include_weekly_hours: bool) -> bool:
        return bool(
            profile
            and (
                (
                    profile.long_term_goal
                    and profile.long_term_goal.strip().lower() != "build stronger implementation habits"
                )
                or profile.background
                or profile.target_project
                or (include_weekly_hours and profile.weekly_hours != 4)
            )
        )

    @staticmethod
    def _extract_onboarding_signals(message: str) -> dict[str, str]:
        signals: dict[str, str] = {}
        goal_match = re.search(
            r"(?:长期目标是?|我的目标是|我希望成为|我想成为|我想学习|我想掌握|我希望学习)([^。！？\n]{4,80})",
            message,
            flags=re.IGNORECASE,
        )
        if goal_match:
            signals["goal"] = goal_match.group(1).strip(" ：:，,。.!")
        background_match = re.search(
            r"(?:我现在是|我目前是|我是(?:一名|一个)?(?:初级|中级|高级|资深|全栈|后端|前端|零基础|.*?(?:开发|工程师|学生|初学者)))([^。！？，,\n]{0,50})",
            message,
            flags=re.IGNORECASE,
        )
        if background_match:
            matched_bg = background_match.group(0).strip(" ：:，,。.!")
            if matched_bg:
                signals["background"] = matched_bg
        lane_match = re.search(
            r"(?:手上的项目是|当前项目是|我的项目是|项目背景是?)([^。！？\n]{3,60})",
            message,
            flags=re.IGNORECASE,
        )
        if lane_match:
            signals["project_or_lane"] = lane_match.group(1).strip(" ：:，,。.!")
        return signals

    @staticmethod
    def _has_only_synthetic_due_reviews(memory_snapshot: MemorySnapshot | None) -> bool:
        if memory_snapshot is None or not memory_snapshot.due_reviews:
            return False
        concepts = {str(item.concept or "").strip().lower() for item in memory_snapshot.due_reviews}
        return bool(concepts) and concepts.issubset(_SYNTHETIC_DUE_CONCEPTS)

    @staticmethod
    def _looks_like_synthetic_focus(memory_snapshot: MemorySnapshot | None) -> bool:
        if memory_snapshot is None:
            return False
        current_focus = str(memory_snapshot.current_focus or "").strip().lower()
        coach_anchor = str(memory_snapshot.coach_anchor or "").strip().lower()
        return (
            any(current_focus.startswith(marker) for marker in _SYNTHETIC_FOCUS_MARKERS)
            or coach_anchor == "implementation"
        )

    @staticmethod
    def _looks_like_synthetic_active_thread(memory_snapshot: MemorySnapshot | None) -> bool:
        active_thread = memory_snapshot.active_thread if memory_snapshot is not None else None
        if active_thread is None:
            return False
        focus_area = str(active_thread.focus_area or "").strip().lower()
        summary = str(active_thread.summary or "").strip().lower()
        next_step = str(active_thread.next_step or "").strip().lower()
        blocker = str(active_thread.blocker or "").strip().lower()
        verified = str(active_thread.verified_result or "").strip().lower()
        return (
            focus_area == "implementation"
            and not verified
            and (
                "当前聚焦点：先把这个想法收成一个很小、可验证的 patch" in summary
                or "one thin implementation slice" in summary
                or any(token in next_step for token in _SYNTHETIC_DUE_CONCEPTS)
                or "后续复习点" in blocker
                or "review point" in blocker
            )
        )
