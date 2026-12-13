"""Structured memory lane: preference, decision, progress, signal and outcome records."""

from __future__ import annotations

from dataclasses import replace

from .models import (
    DecisionRecord,
    LearningOutcomeRecord,
    PreferenceRecord,
    ProgressRecord,
    TeachingSignalRecord,
    TeachingStrategyEffectivenessRecord,
    utc_now,
)
from .structured_memory_records import StructuredMemoryRecords
from .structured_memory_support import (
    _PREFERENCE_DURABILITY_RANK,
    _PREFERENCE_SOURCE_PROFILES,
    _stronger_durability,
)


class StructuredMemoryPreferences(StructuredMemoryRecords):

    def remember_preference(
        self,
        key: str,
        value: str,
        *,
        source: str = "derived",
        confidence: float | None = None,
        durability: str | None = None,
        context: str = "",
    ) -> PreferenceRecord:
        """Remember one preference value with evidence strength.

        Repeating the same value raises ``observations``/``confidence``;
        changing it records ``superseded_value`` so the correction is an
        explicit override, not a silent overwrite. Explicit learner sources
        outrank a single turn's phrasing via ``durability``.
        """
        normalized_source = source.strip().lower() or "derived"
        base_confidence, base_durability = _PREFERENCE_SOURCE_PROFILES.get(
            normalized_source, (0.5, "session")
        )
        resolved_confidence = base_confidence if confidence is None else confidence
        resolved_confidence = min(1.0, max(0.0, resolved_confidence))
        resolved_durability = durability or base_durability
        if resolved_durability not in _PREFERENCE_DURABILITY_RANK:
            resolved_durability = base_durability
        existing = self._preferences.get(key)
        if existing is None:
            record = PreferenceRecord(
                key=key,
                value=value,
                source=source,
                updated_at=utc_now(),
                confidence=resolved_confidence,
                observations=1,
                durability=resolved_durability,
                context=context,
            )
        elif existing.value == value:
            record = replace(
                existing,
                updated_at=utc_now(),
                confidence=min(1.0, max(existing.confidence, resolved_confidence) + 0.05),
                observations=min(99, existing.observations + 1),
                durability=_stronger_durability(existing.durability, resolved_durability),
                context=context or existing.context,
            )
        else:
            record = replace(
                existing,
                value=value,
                source=source,
                updated_at=utc_now(),
                confidence=resolved_confidence,
                observations=1,
                durability=resolved_durability,
                superseded_value=existing.value,
                context=context or existing.context,
            )
        self._preferences[key] = record
        return record

    def remember_decision(
        self,
        topic: str,
        decision: str,
        *,
        rationale: str = "",
        next_step: str = "",
        source: str = "coach",
    ) -> DecisionRecord:
        record = DecisionRecord(
            topic=topic,
            decision=decision,
            rationale=rationale,
            next_step=next_step,
            source=source,
            updated_at=utc_now(),
        )
        self._decisions[topic] = record
        return record

    def remember_progress(
        self,
        lane: str,
        focus_area: str,
        summary: str,
        next_step: str,
    ) -> ProgressRecord:
        key = focus_area.strip() or lane.strip() or "active-thread"
        record = ProgressRecord(
            lane=lane,
            focus_area=focus_area,
            summary=summary,
            next_step=next_step,
            updated_at=utc_now(),
        )
        self._progress[key] = record
        return record

    def remember_teaching_signal(
        self,
        key: str,
        signal: str,
        *,
        source_focus: str = "",
        scenario: str = "",
        source: str = "coach",
    ) -> TeachingSignalRecord:
        record = TeachingSignalRecord(
            key=key,
            signal=signal,
            source_focus=source_focus,
            scenario=scenario,
            source=source,
            updated_at=utc_now(),
        )
        self._teaching_signals[key] = record
        return record

    def remember_learning_outcome(
        self,
        concept: str,
        outcome: str,
        *,
        summary: str = "",
        checks: list[str] | None = None,
        missing_requirements: list[str] | None = None,
        repetition_count: int = 1,
        action_type: str = "",
        verified_by_evaluator: bool = False,
        verified_result: str = "",
    ) -> LearningOutcomeRecord:
        trusted = bool(verified_by_evaluator) and bool((verified_result or "").strip())
        record = LearningOutcomeRecord(
            concept=concept,
            outcome=outcome,
            summary=summary,
            checks=list(checks or []),
            missing_requirements=list(missing_requirements or []),
            repetition_count=max(1, repetition_count),
            action_type=action_type,
            verified_by_evaluator=trusted,
            verified_result=(verified_result or "").strip() if trusted else "",
            created_at=utc_now(),
            updated_at=utc_now(),
        )
        key = "::".join(
            [
                concept.strip().lower() or "concept",
                outcome.strip().lower() or "outcome",
                action_type.strip().lower() or "general",
            ]
        )
        self._learning_outcomes[key] = record
        return record

    def remember_teaching_strategy_effectiveness(
        self,
        *,
        scenario: str,
        focus_area: str = "",
        challenge_level: str = "steady",
        hint_depth: str = "guided",
        review_urgency: str = "normal",
        explanation_mode: str = "grounded",
        next_step_bias: str = "steady",
        outcome: str,
        summary: str = "",
        verified_result: str = "",
    ) -> TeachingStrategyEffectivenessRecord:
        normalized_scenario = scenario.strip().lower() or "general"
        key = "::".join(
            [
                normalized_scenario,
                challenge_level.strip().lower() or "steady",
                hint_depth.strip().lower() or "guided",
                review_urgency.strip().lower() or "normal",
                explanation_mode.strip().lower() or "grounded",
                next_step_bias.strip().lower() or "steady",
            ]
        )
        existing = self._teaching_strategy_effectiveness.get(key)
        success_outcomes = {"code_landed", "tests_passed", "concept_answered_correctly"}
        failure_outcomes = {"evaluation", "repeated_error", "task_abandoned", "blocked"}
        success_count = existing.success_count if existing else 0
        failure_count = existing.failure_count if existing else 0
        normalized_outcome_name = outcome.strip().lower()
        # Fail-closed: client tests_passed/code_landed labels need non-empty verified_result.
        trusted_label_success = (
            normalized_outcome_name == "concept_answered_correctly"
            or (
                normalized_outcome_name in {"code_landed", "tests_passed"}
                and bool(verified_result.strip())
            )
        )
        if normalized_outcome_name in success_outcomes and trusted_label_success:
            success_count += 1
        elif normalized_outcome_name in failure_outcomes:
            failure_count += 1
        total_count = success_count + failure_count
        record = TeachingStrategyEffectivenessRecord(
            key=key,
            scenario=normalized_scenario,
            focus_area=focus_area,
            challenge_level=challenge_level,
            hint_depth=hint_depth,
            review_urgency=review_urgency,
            explanation_mode=explanation_mode,
            next_step_bias=next_step_bias,
            success_count=success_count,
            failure_count=failure_count,
            total_count=total_count,
            last_outcome=outcome.strip(),
            last_summary=summary.strip(),
            last_verified_result=verified_result.strip(),
            last_updated_at=utc_now(),
        )
        self._teaching_strategy_effectiveness[key] = record
        return record
