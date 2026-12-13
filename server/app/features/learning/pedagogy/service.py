"""PedagogyService — the composed public entry point.

The chain `PedagogyBase -> PedagogyOnboarding -> PedagogyAssets ->
PedagogyService` keeps one turn pipeline exactly as the single-class version
did, while each file stays readable.
"""

from __future__ import annotations

from typing import Any

from ....core.models import (
    CurrentFilePayload as CurrentFilePayload,
)
from ....core.models import (
    MemorySnapshot,
    UserProfile,
)
from ....core.models import (
    TurnRequest as TurnRequest,
)
from .pedagogy_assets import PedagogyAssets
from .pedagogy_base import PedagogyBase
from .pedagogy_models import (
    _EXPLICIT_SCENARIO_MAP,
    LearnerState,
    PedagogyArtifacts,
    TeachingDecision,
    TeachingMode,
)
from .pedagogy_models import (
    GENERIC_FOCUS_LABEL as GENERIC_FOCUS_LABEL,
)
from .pedagogy_onboarding import PedagogyOnboarding
from .turn_decision import (
    TurnFacts,
    decide_turn,
    is_casual_greeting_or_smalltalk,
    is_exploratory_or_research_query,
    resolve_teaching_depth,
    resolve_teaching_depth_skill_state,
)


class PedagogyService(PedagogyAssets):
    """Turn analysis, teaching decision and artifact assembly."""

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
        effective_answer_mode = getattr(request, "answer_mode", None) or (
            profile.answer_policy if profile else None
        )
        depth = resolve_teaching_depth(
            message=request.message,
            skill_state=effective_skill_state,
            affect_urgency=None,
            answer_mode=effective_answer_mode,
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
                answer_mode=effective_answer_mode,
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
                assessment_revealed_answer=bool(
                    getattr(request, "assessment_revealed_answer", None) is True
                ),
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


__all__ = [
    "LearnerState",
    "PedagogyArtifacts",
    "PedagogyAssets",
    "PedagogyBase",
    "PedagogyOnboarding",
    "PedagogyService",
    "TeachingDecision",
]
