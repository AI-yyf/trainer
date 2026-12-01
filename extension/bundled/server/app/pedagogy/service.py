from __future__ import annotations

from typing import Any

from ..core.models import (
    AffectState as CoreAffectState,
)
from ..core.models import (
    MemorySnapshot,
    TurnRequest,
    UserProfile,
    WorkspaceUnderstandingSnapshot,
)
from .goal_and_adaptation_mixin import GoalAndAdaptationMixin
from .implementation_coach import ImplementationCoachService
from .principle_explainer import PrincipleExplainerService
from .project_adaptation_coach import ProjectAdaptationCoachService
from .project_idea_miner import ProjectIdeaMinerService
from .project_source_scout import ProjectSourceScoutService
from .service_types import (
    AdaptiveCoachingBias,
)
from .service_types import (
    ImplementationGuide as ImplementationGuide,
)
from .service_types import (
    LearnerState as LearnerState,
)
from .service_types import (
    PedagogyArtifacts as PedagogyArtifacts,
)
from .service_types import (
    TeachingDecision as TeachingDecision,
)
from .service_types import (
    TeachingMode as TeachingMode,
)
from .smalltalk import is_casual_greeting_or_smalltalk, is_exploratory_or_research_query
from .teaching_depth import resolve_teaching_depth, resolve_teaching_depth_skill_state
from .turn_decision import TurnFacts, decide_turn

_EXPLICIT_SCENARIO_MAP: dict[str, TeachingMode] = {
    "project_sourcing": "project_sourcing",
    "project_idea": "project_idea_mining",
    "project_idea_mining": "project_idea_mining",
    "project_adaptation": "project_adaptation",
    "idea_implementation": "idea_implementation",
}


class PedagogyService(GoalAndAdaptationMixin):
    """Factual turn summary and deterministic boundary adapter.

    Scenario playbooks, affect distortion, and forced closing-question rules
    have been retired. ``turn_decision.decide_turn`` supplies the hard boundary
    gates (closed-book spoiler protection, explicit-only formal plan/task/review
    authority, and direct-answer reveal rules).
    """

    def __init__(
        self,
        implementation_coach: ImplementationCoachService | None = None,
        project_idea_miner: ProjectIdeaMinerService | None = None,
        project_adaptation_coach: ProjectAdaptationCoachService | None = None,
        project_source_scout: ProjectSourceScoutService | None = None,
        principle_explainer: PrincipleExplainerService | None = None,
    ) -> None:
        self._implementation_coach = implementation_coach or ImplementationCoachService()
        self._project_idea_miner = project_idea_miner or ProjectIdeaMinerService()
        self._project_adaptation_coach = project_adaptation_coach or ProjectAdaptationCoachService()
        self._project_source_scout = project_source_scout or ProjectSourceScoutService()
        self._principle_explainer = principle_explainer or PrincipleExplainerService()

    def build_workspace_understanding(
        self,
        *,
        request: TurnRequest,
        memory_snapshot: MemorySnapshot | None = None,
        resource_context: dict[str, Any] | None = None,
    ) -> WorkspaceUnderstandingSnapshot | None:
        return self._project_idea_miner.build_workspace_understanding(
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
        affect_state: CoreAffectState | None = None,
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
            evidence.append(f"due_reviews:{max(memory_snapshot.due_review_count, len(memory_snapshot.due_reviews))}")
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
        affect_state: CoreAffectState | None = None,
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
        should_generate_exercise = bool(turn.allow_formal_task and not depth.direct_answer_override and turn.mode != "direct_answer")

        evidence = list(turn.evidence)
        if depth.evidence:
            evidence.extend(depth.evidence)

        return TeachingDecision(
            mode=mode,
            reason=turn.reason,
            primary_goal=self._build_primary_goal(scenario, focus_area, learner_state.active_focus),
            lesson_shape="",
            exercise_shape="",
            teaching_strategy="",
            closing_move="",
            artifact_priority=["plan_update"] if should_produce_plan_artifact else ["response"],
            should_end_with_question=False,
            should_generate_exercise=should_generate_exercise,
            should_reveal_code=should_reveal_code,
            should_produce_plan_artifact=should_produce_plan_artifact,
            should_trigger_deep_analysis=False,
            should_focus_on_implementation_steps=False,
            tone_profile="steady",
            scenario=scenario,
            focus_area=focus_area,
            depth_level=depth.level,
            depth_label=depth.label,
            direct_answer_override=depth.direct_answer_override,
            offer_light_practice=False,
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

    def _mode_playbook(
        self,
        *,
        mode: TeachingMode,
        scenario: str,
        focus_area: str,
        learner_state: LearnerState,
        memory_snapshot: MemorySnapshot | None,
        adaptive_bias: AdaptiveCoachingBias,
        decision_should_generate_exercise: bool,
        decision_should_produce_plan_artifact: bool,
    ) -> tuple[str, str, str, str, list[str]]:
        _ = (
            mode,
            scenario,
            focus_area,
            learner_state,
            memory_snapshot,
            adaptive_bias,
            decision_should_generate_exercise,
        )
        priority = ["plan_update"] if decision_should_produce_plan_artifact else ["response"]
        return ("", "", "", "", priority)

    def build_artifacts(
        self,
        *,
        request: TurnRequest,
        learner_state: LearnerState,
        decision: TeachingDecision,
        profile: UserProfile | None = None,
        memory_snapshot: MemorySnapshot | None = None,
        affect_state: CoreAffectState | None = None,
        external_references: list[dict[str, object]] | None = None,
    ) -> PedagogyArtifacts:
        """Build structured artifacts only for explicit scenario/action requests."""
        _ = affect_state
        artifacts = PedagogyArtifacts()
        if is_casual_greeting_or_smalltalk(request.message) or is_exploratory_or_research_query(request.message):
            return artifacts

        requested_scenario = str(getattr(request, "requested_scenario", "") or "").strip().lower()
        effective_mode = _EXPLICIT_SCENARIO_MAP.get(requested_scenario, "")
        selected_assets = self._relevant_teaching_assets(
            memory_snapshot,
            scenario=effective_mode or decision.mode,
            focus_area=decision.focus_area or learner_state.active_focus,
            limit=2,
        )
        if effective_mode == "project_sourcing" and not selected_assets:
            selected_assets = self._fallback_project_sourcing_assets(memory_snapshot, limit=2)
        artifacts.selected_teaching_assets = list(selected_assets)

        if effective_mode == "idea_implementation":
            artifacts.implementation_guide = self._implementation_coach.build_guide(
                request=request,
                learner_state=learner_state,
                decision=decision,
                profile=profile,
                memory_snapshot=memory_snapshot,
            )
        elif effective_mode == "project_idea_mining":
            artifacts.project_ideas = self._project_idea_miner.mine_ideas(
                request=request,
                learner_state=learner_state,
                decision=decision,
                profile=profile,
                memory_snapshot=memory_snapshot,
                selected_assets=selected_assets,
            )
        elif effective_mode == "project_adaptation":
            artifacts.adaptation_guide = self._project_adaptation_coach.build_guide(
                request=request,
                learner_state=learner_state,
                decision=decision,
                profile=profile,
                memory_snapshot=memory_snapshot,
            )
        elif effective_mode == "project_sourcing":
            grounded_reference_payload = self._grounded_reference_payload(
                external_references,
                fallback_focus_area=decision.focus_area or learner_state.active_focus,
            )
            artifacts.project_sources = self._project_source_scout.suggest_sources(
                request=request,
                focus_area=decision.focus_area,
                profile=profile,
                memory_snapshot=memory_snapshot,
                external_references=grounded_reference_payload,
            )

        if decision.should_generate_exercise:
            artifacts.exercise_prompt = self._build_exercise_prompt(
                request=request,
                learner_state=learner_state,
                decision=decision,
                implementation_guide=artifacts.implementation_guide,
                project_ideas=artifacts.project_ideas,
                adaptation_guide=artifacts.adaptation_guide,
                principle_note=artifacts.principle_note,
                memory_snapshot=memory_snapshot,
            )
        return artifacts

    def _grounded_reference_payload(
        self,
        external_references: list[dict[str, object]] | None,
        *,
        fallback_focus_area: str,
    ) -> list[dict[str, object]]:
        if not isinstance(external_references, list):
            return []
        payload: list[dict[str, object]] = []
        for item in external_references[:4]:
            if not isinstance(item, dict):
                continue
            source = str(item.get("source", "") or "").strip()
            snippet = str(item.get("snippet", "") or "").strip()
            if not source or not snippet:
                continue
            payload.append(
                {
                    "source": source,
                    "snippet": snippet,
                    "title": str(item.get("title", "") or "").strip() or fallback_focus_area,
                }
            )
        return payload
