from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Literal

from ..core.models import (
    CurrentFilePayload,
    MemorySnapshot,
    TeachingKnowledgeAsset,
    TurnRequest,
    UserProfile,
    WorkspaceUnderstandingSnapshot,
)
from .turn_decision import (
    TurnFacts,
    decide_turn,
    is_casual_greeting_or_smalltalk,
    is_exploratory_or_research_query,
    resolve_teaching_depth,
    resolve_teaching_depth_skill_state,
)
from .workspace_understanding import (
    build_workspace_understanding as _build_workspace_understanding,
)

GENERIC_FOCUS_LABEL = "current task"

TeachingMode = Literal[
    "onboarding",
    "idea_implementation",
    "project_idea_mining",
    "project_adaptation",
    "planning",
    "concept_teaching",
    "engineering_challenge",
    "review_reflection",
    "project_sourcing",
    "principle_explanation",
    "guided",
    "scaffold",
    "balanced",
    "direct_rescue",
    "challenge",
    "reflection",
]


@dataclass(slots=True)
class LearnerState:
    current_confidence: float
    frustration_level: float
    attempt_count_recent: int
    needs_rescue: bool
    needs_review: bool
    preferred_hint_depth: str
    learner_signal: str
    active_focus: str
    evidence: list[str] = field(default_factory=list)


@dataclass(slots=True)
class TeachingDecision:
    mode: TeachingMode = "guided"
    reason: str = ""
    primary_goal: str = ""
    lesson_shape: str = ""
    exercise_shape: str = ""
    teaching_strategy: str = ""
    closing_move: str = ""
    artifact_priority: list[str] = field(default_factory=list)
    should_end_with_question: bool = False
    should_generate_exercise: bool = False
    should_reveal_code: bool = False
    should_produce_plan_artifact: bool = False
    should_trigger_deep_analysis: bool = False
    should_focus_on_implementation_steps: bool = False
    tone_profile: str = "steady"
    scenario: str = "guided"
    focus_area: str = ""
    depth_level: int = 1
    depth_label: str = ""
    direct_answer_override: bool = False
    offer_light_practice: bool = False
    turn_mode: str = "chat"
    turn_source: str = "unknown"
    turn_confidence: str = "unknown"
    turn_allow_question: bool = False
    turn_allow_formal_task: bool = False
    turn_allow_formal_plan: bool = False
    turn_allow_review: bool = False
    turn_may_interrupt: bool = False
    closed_book_assessment: bool = False
    assessment_revealed_answer: bool = False
    evidence: list[str] = field(default_factory=list)


@dataclass(slots=True)
class PedagogyArtifacts:
    selected_teaching_assets: list[TeachingKnowledgeAsset] = field(default_factory=list)

    def to_payload(self) -> dict[str, Any]:
        if not self.selected_teaching_assets:
            return {}
        return {
            "selected_teaching_assets": [
                item.model_dump() for item in self.selected_teaching_assets
            ],
        }

_EXPLICIT_SCENARIO_MAP: dict[str, TeachingMode] = {
    "project_sourcing": "project_sourcing",
    "project_idea": "project_idea_mining",
    "project_idea_mining": "project_idea_mining",
    "project_adaptation": "project_adaptation",
    "idea_implementation": "idea_implementation",
}

_SYNTHETIC_DUE_CONCEPTS = frozenset({"new-workspace", "plan-discipline", "resource-grounding"})
_SYNTHETIC_FOCUS_MARKERS = (
    "current coaching focus:",
    "当前聚焦：先沿着「implementation」",
    "当前聚焦：先把事情压成一个可验证的小动作",
    "当前聚焦：继续围绕「implementation」",
)
_RELATIONSHIP_OPENERS = (
    "how do we start",
    "where should we start",
    "help me get started",
    "before we start",
    "want to practice with you",
    "coach me through",
    "先聊聊",
    "先对齐",
    "怎么开始",
    "先帮我看看怎么开始",
    "一步一步带我",
    "先陪我看看",
    "先一起定一下",
)


class PedagogyService:
    """Factual turn summary and deterministic boundary adapter.

    Scenario playbooks, affect distortion, and forced closing-question rules
    have been retired. ``turn_decision.decide_turn`` supplies the hard boundary
    gates (closed-book spoiler protection, explicit-only formal plan/task/review
    authority, and direct-answer reveal rules).
    """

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

    def analyze_turn(
        self,
        *,
        request: TurnRequest,
        profile: UserProfile | None = None,
        memory_snapshot: MemorySnapshot | None = None,
        affect_state: object | None = None,
        external_references: list[dict[str, object]] | None = None,
    ) -> tuple[LearnerState, TeachingDecision, PedagogyArtifacts]:
        learner_state = self.infer_learner_state(
            request=request,
            profile=profile,
            memory_snapshot=memory_snapshot,
        )
        decision = self.decide_teaching(
            request=request,
            learner_state=learner_state,
            profile=profile,
            memory_snapshot=memory_snapshot,
            affect_state=affect_state,
        )
        artifacts = self.build_artifacts(
            request=request,
            learner_state=learner_state,
            decision=decision,
            profile=profile,
            memory_snapshot=memory_snapshot,
            affect_state=affect_state,
            external_references=external_references,
        )
        return learner_state, decision, artifacts

    def infer_learner_state(
        self,
        *,
        request: TurnRequest,
        profile: UserProfile | None = None,
        memory_snapshot: MemorySnapshot | None = None,
    ) -> LearnerState:
        """Summarize objective learner state from memory and request metadata."""
        attempt_count_recent = self._estimate_attempt_count(request.current_file, memory_snapshot)
        synthetic_due_only = self._has_only_synthetic_due_reviews(memory_snapshot)
        needs_review = bool(
            memory_snapshot
            and not synthetic_due_only
            and (memory_snapshot.due_review_count > 0 or memory_snapshot.due_reviews)
        )
        active_focus = self._pick_focus(request=request, profile=profile, memory_snapshot=memory_snapshot)
        evidence: list[str] = []
        if needs_review and memory_snapshot is not None:
            evidence.append(
                f"due_reviews:{max(memory_snapshot.due_review_count, len(memory_snapshot.due_reviews))}"
            )
        return LearnerState(
            current_confidence=0.6,
            frustration_level=0.0,
            attempt_count_recent=attempt_count_recent,
            needs_rescue=False,
            needs_review=needs_review,
            preferred_hint_depth="medium",
            learner_signal="steady",
            active_focus=active_focus,
            evidence=evidence,
        )

    def decide_teaching(
        self,
        *,
        request: TurnRequest,
        learner_state: LearnerState,
        profile: UserProfile | None = None,
        memory_snapshot: MemorySnapshot | None = None,
        affect_state: object | None = None,
        skill_state: str | None = None,
        skill_projection: dict[str, Any] | None = None,
        active_goal: bool | None = None,
        intervention_allowed: bool | None = None,
        intervention_reason: str = "",
        active_closed_book: bool = False,
    ) -> TeachingDecision:
        """Produce factual turn boundaries without scenario or tone micromanagement."""
        _ = affect_state
        focus_area = self._pick_focus(request=request, profile=profile, memory_snapshot=memory_snapshot)
        if not focus_area:
            focus_area = learner_state.active_focus

        requested_scenario = str(getattr(request, "requested_scenario", "") or "").strip().lower()
        effective_skill_state = (
            skill_state
            if skill_state is not None
            else resolve_teaching_depth_skill_state(
                skill_projection=skill_projection,
                scenario=requested_scenario or "general",
            )
        )
        depth = resolve_teaching_depth(
            message=request.message,
            skill_state=effective_skill_state,
            affect_urgency=None,
            needs_rescue=False,
        )
        effective_intervention_allowed = intervention_allowed is not False
        onboarding_needed = self._needs_onboarding_turn(
            request=request,
            learner_state=learner_state,
            memory_snapshot=memory_snapshot,
            profile=profile,
            scenario=requested_scenario or "general",
        )
        turn = decide_turn(
            TurnFacts(
                message=request.message,
                requested_intent=getattr(request, "intent", "coach"),
                intent_source=getattr(request, "intent_source", "explicit"),
                answer_mode=profile.answer_policy if profile else None,
                needs_rescue=False,
                needs_review=learner_state.needs_review,
                due_review_count=memory_snapshot.due_review_count if memory_snapshot else 0,
                has_active_goal=(
                    bool(active_goal)
                    if active_goal is not None
                    else bool(profile and profile.long_term_goals)
                ),
                has_trusted_evidence=effective_skill_state in {"assisted", "independent", "repeat_verified"},
                activity_in_progress=bool(
                    memory_snapshot
                    and memory_snapshot.active_thread
                    and memory_snapshot.active_thread.blocker
                ),
                intervention_allowed=effective_intervention_allowed,
                intervention_reason=intervention_reason,
                onboarding_needed=onboarding_needed,
                active_closed_book=active_closed_book,
            )
        )

        requested_action = str(getattr(request, "requested_action", "") or "").strip().lower()
        mode: TeachingMode = "guided"
        scenario = requested_scenario or "general"
        if requested_scenario in _EXPLICIT_SCENARIO_MAP:
            mode = _EXPLICIT_SCENARIO_MAP[requested_scenario]
        elif turn.allow_review and requested_action in {"review", "retry_review"}:
            mode = "review_reflection"
            scenario = "review"
        elif turn.allow_formal_plan and requested_action == "plan":
            mode = "planning"
            scenario = "plan"
        elif request.answer_mode == "balanced":
            mode = "balanced"

        if turn.closed_book_assessment:
            should_reveal_code = False
        else:
            should_reveal_code = bool(depth.direct_answer_override or turn.mode == "direct_answer")

        should_produce_plan_artifact = bool(turn.allow_formal_plan)
        should_generate_exercise = bool(
            turn.allow_formal_task and not depth.direct_answer_override and turn.mode != "direct_answer"
        )

        evidence = list(turn.evidence)
        if depth.evidence:
            evidence.extend(depth.evidence)

        return TeachingDecision(
            mode=mode,
            reason=turn.reason,
            primary_goal=self._build_primary_goal(scenario, focus_area, learner_state.active_focus),
            artifact_priority=["plan_update"] if should_produce_plan_artifact else ["response"],
            should_generate_exercise=should_generate_exercise,
            should_reveal_code=should_reveal_code,
            should_produce_plan_artifact=should_produce_plan_artifact,
            scenario=scenario,
            focus_area=focus_area,
            depth_level=depth.level,
            depth_label=depth.label,
            direct_answer_override=depth.direct_answer_override,
            turn_mode=turn.mode,
            turn_source=turn.source,
            turn_confidence=turn.confidence,
            turn_allow_question=turn.allow_question,
            turn_allow_formal_task=turn.allow_formal_task,
            turn_allow_formal_plan=turn.allow_formal_plan,
            turn_allow_review=turn.allow_review,
            turn_may_interrupt=turn.may_interrupt,
            closed_book_assessment=turn.closed_book_assessment,
            assessment_revealed_answer=turn.assessment_revealed_answer,
            evidence=evidence,
        )

    def build_artifacts(
        self,
        *,
        request: TurnRequest,
        learner_state: LearnerState,
        decision: TeachingDecision,
        profile: UserProfile | None = None,
        memory_snapshot: MemorySnapshot | None = None,
        affect_state: object | None = None,
        external_references: list[dict[str, object]] | None = None,
    ) -> PedagogyArtifacts:
        """Select matching reusable teaching assets without forging scenario guides."""
        _ = (profile, affect_state, external_references)
        if is_casual_greeting_or_smalltalk(request.message) or is_exploratory_or_research_query(
            request.message
        ):
            return PedagogyArtifacts()

        requested_scenario = str(getattr(request, "requested_scenario", "") or "").strip().lower()
        effective_mode = _EXPLICIT_SCENARIO_MAP.get(requested_scenario, "")
        selected_assets = self._relevant_teaching_assets(
            memory_snapshot,
            scenario=effective_mode or decision.mode,
            focus_area=decision.focus_area or learner_state.active_focus,
            limit=2,
        )
        return PedagogyArtifacts(selected_teaching_assets=list(selected_assets))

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

    def _needs_onboarding_turn(
        self,
        *,
        request: TurnRequest,
        learner_state: LearnerState,
        memory_snapshot: MemorySnapshot | None,
        profile: UserProfile | None,
        scenario: str,
    ) -> bool:
        if self._has_established_global_relationship(
            request=request,
            memory_snapshot=memory_snapshot,
        ):
            return False
        extracted = self._extract_onboarding_signals(request.message)
        synthetic_due_review = self._has_only_synthetic_due_reviews(memory_snapshot)
        synthetic_focus = self._looks_like_synthetic_focus(memory_snapshot)
        synthetic_active_thread = self._looks_like_synthetic_active_thread(memory_snapshot)
        if scenario in {"project_sourcing", "project_idea_mining"}:
            return False
        if memory_snapshot is not None:
            if (
                memory_snapshot.active_thread
                and (
                    memory_snapshot.active_thread.focus_area
                    or memory_snapshot.active_thread.next_step
                    or memory_snapshot.active_thread.summary
                )
                and not synthetic_active_thread
            ):
                return False
            if memory_snapshot.learning_outcomes:
                return False
            if (memory_snapshot.current_focus or memory_snapshot.coach_anchor) and not synthetic_focus:
                return False
        if self._profile_ready(profile, include_weekly_hours=True):
            return False
        if request.current_file is not None and not extracted:
            return False
        if (
            memory_snapshot is not None
            and memory_snapshot.due_reviews
            and not synthetic_due_review
            and not extracted
        ):
            return False
        if request.current_file is not None and scenario == "idea_implementation" and extracted:
            return True
        if learner_state.needs_rescue and extracted:
            return True
        message = request.message.strip()
        if not message or extracted:
            return True
        return self._looks_like_relationship_first_opening(
            message=message,
            memory_snapshot=memory_snapshot,
            profile=profile,
            has_current_file=request.current_file is not None,
        )

    def _looks_like_relationship_first_opening(
        self,
        *,
        message: str,
        memory_snapshot: MemorySnapshot | None,
        profile: UserProfile | None,
        has_current_file: bool,
    ) -> bool:
        if has_current_file or self._profile_ready(profile, include_weekly_hours=False):
            return False
        synthetic_bootstrap = bool(
            memory_snapshot is not None
            and self._has_only_synthetic_due_reviews(memory_snapshot)
            and self._looks_like_synthetic_focus(memory_snapshot)
        )
        if memory_snapshot is not None and (
            (memory_snapshot.active_thread and not self._looks_like_synthetic_active_thread(memory_snapshot))
            or memory_snapshot.learning_outcomes
        ):
            return False
        if memory_snapshot is not None and not synthetic_bootstrap and (
            memory_snapshot.recent_wins or memory_snapshot.teaching_observations
        ):
            return False
        if memory_snapshot is not None and not synthetic_bootstrap and (
            (memory_snapshot.current_focus or memory_snapshot.coach_anchor)
            and not self._looks_like_synthetic_focus(memory_snapshot)
        ):
            return False
        lowered = message.lower()
        return any(token in lowered for token in _RELATIONSHIP_OPENERS)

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

    def _relevant_teaching_assets(
        self,
        memory_snapshot: MemorySnapshot | None,
        *,
        scenario: str,
        focus_area: str,
        limit: int,
    ) -> list[TeachingKnowledgeAsset]:
        if memory_snapshot is None or not memory_snapshot.teaching_assets:
            return []
        normalized_scenario = {
            "review": "review_reflection",
            "principle": "principle_explanation",
            "project_idea": "project_idea_mining",
        }.get((scenario or "").strip().lower(), (scenario or "").strip().lower())
        focus_tokens = self._asset_tokens(" ".join([focus_area, normalized_scenario]))
        allowed_kinds: dict[str, set[str]] = {
            "onboarding": {"concept_card", "explanation_recipe", "implementation_pattern"},
            "idea_implementation": {"implementation_pattern", "exercise_seed", "common_pitfall"},
            "project_adaptation": {"implementation_pattern", "common_pitfall", "exercise_seed"},
            "engineering_challenge": {"exercise_seed", "implementation_pattern", "common_pitfall"},
            "concept_teaching": {"explanation_recipe", "concept_card", "common_pitfall"},
            "principle_explanation": {"explanation_recipe", "concept_card", "common_pitfall"},
            "review_reflection": {"common_pitfall", "implementation_pattern", "exercise_seed"},
            "planning": {"exercise_seed", "implementation_pattern"},
            "project_idea_mining": {"exercise_seed", "implementation_pattern", "common_pitfall"},
            "project_sourcing": {"exercise_seed", "implementation_pattern", "concept_card", "explanation_recipe"},
        }
        ranked = sorted(
            memory_snapshot.teaching_assets,
            key=lambda item: self._asset_rank(item, normalized_scenario, focus_area, focus_tokens),
            reverse=True,
        )
        filtered: list[TeachingKnowledgeAsset] = []
        for asset in ranked:
            if normalized_scenario in allowed_kinds and asset.kind not in allowed_kinds[normalized_scenario]:
                continue
            asset_scenario = asset.scenario.strip().lower()
            asset_focus = asset.focus_area.strip().lower()
            overlap = len(
                self._asset_tokens(
                    " ".join([asset.title, asset.summary, asset.focus_area, " ".join(asset.tags)])
                )
                & focus_tokens
            )
            scenario_match = (
                not asset_scenario
                or asset_scenario == normalized_scenario
                or normalized_scenario in asset_scenario
            )
            focus_match = bool(
                focus_area
                and (focus_area.lower() in asset_focus or asset_focus in focus_area.lower())
            )
            if not scenario_match and not focus_match and overlap == 0:
                continue
            filtered.append(asset)
            if len(filtered) >= limit:
                break
        return filtered

    def _asset_rank(
        self,
        asset: TeachingKnowledgeAsset,
        scenario: str,
        focus_area: str,
        focus_tokens: set[str],
    ) -> tuple[float, float, float, float, str]:
        kind_weights: dict[str, dict[str, float]] = {
            "idea_implementation": {"implementation_pattern": 6.0, "exercise_seed": 4.0, "common_pitfall": 4.0},
            "project_adaptation": {"implementation_pattern": 5.0, "common_pitfall": 5.0, "exercise_seed": 3.0},
            "engineering_challenge": {"exercise_seed": 6.0, "implementation_pattern": 5.0},
            "concept_teaching": {"explanation_recipe": 6.0, "concept_card": 5.0, "common_pitfall": 3.0},
            "principle_explanation": {"explanation_recipe": 6.0, "concept_card": 5.0, "common_pitfall": 3.0},
            "review_reflection": {"common_pitfall": 6.0, "implementation_pattern": 5.0, "exercise_seed": 3.0},
            "planning": {"exercise_seed": 4.0, "implementation_pattern": 3.0},
            "project_idea_mining": {"exercise_seed": 6.0, "implementation_pattern": 3.0},
            "project_sourcing": {"exercise_seed": 5.0, "implementation_pattern": 2.0},
        }
        scenario_score = kind_weights.get(scenario, {}).get(asset.kind, 1.0)
        asset_scenario = asset.scenario.strip().lower()
        if asset_scenario == scenario:
            scenario_score += 4.0
        elif asset_scenario and scenario and scenario in asset_scenario:
            scenario_score += 2.0

        overlap_score = 0.0
        if focus_area and focus_area.lower() in asset.focus_area.lower():
            overlap_score += 6.0
        asset_tokens = self._asset_tokens(
            " ".join([asset.title, asset.summary, asset.focus_area, asset.scenario, " ".join(asset.tags)])
        )
        overlap_score += float(len(asset_tokens & focus_tokens)) * 3.0 if focus_tokens else 0.0

        scope_score = 3.0 if asset.scope == "project" else 2.0 if asset.scope == "personal" else 1.0
        trust_and_usage = float(asset.trust_score or 0.0) + min(float(asset.usage_count or 0), 6.0) * 0.15
        return overlap_score, scenario_score, scope_score, trust_and_usage, asset.updated_at or ""

    @staticmethod
    def _asset_tokens(value: str) -> set[str]:
        cleaned = value.replace("/", " ").replace("-", " ").replace("_", " ")
        return {
            token
            for token in re.findall(r"[\w\u4e00-\u9fff]+", cleaned.lower())
            if len(token) > 1
        }
