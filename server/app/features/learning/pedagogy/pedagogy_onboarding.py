"""PedagogyOnboarding — whether this turn is still onboarding.

Reads the base signals to decide whether the learner has an established
relationship and a ready profile, or still needs the first-turn scaffold.
"""

from __future__ import annotations

from ....core.models import (
    MemorySnapshot,
    TurnRequest,
    UserProfile,
)
from .pedagogy_base import PedagogyBase
from .pedagogy_models import _RELATIONSHIP_OPENERS, LearnerState


class PedagogyOnboarding(PedagogyBase):
    """Onboarding-turn detection."""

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
