"""The learning-phase order is derived, and an unknown phase never resets a card.

`_LEARNING_PHASE_ORDER` used to be a hand-written second copy of `TrainingPhase`.
Adding a phase to the enum without listing it there made `_normalize_learning_phase`
return "learn" for it, which silently walked every card that had reached the new phase
back to the start of the sequence.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import cast

from app.core.models import TrainingCardCandidateSnapshot
from app.features.learning.memory.service import MemoryService
from app.features.learning.training import _LEARNING_PHASE_ORDER, CardLifecycleCoordinator
from app.features.learning.training.handoff import TrainingPhase


class _StubStructured:
    def __init__(self) -> None:
        self._training_cards: dict[str, TrainingCardCandidateSnapshot] = {}


class _StubMemory:
    """Just enough of MemoryService for a phase write to land."""

    def __init__(self) -> None:
        self._structured = _StubStructured()

    def _now(self) -> datetime:
        return datetime(2026, 1, 1, tzinfo=timezone.utc)

    def _structured_for(self, workspace_id: str) -> _StubStructured:
        del workspace_id
        return self._structured


def test_the_phase_order_is_derived_from_the_enum() -> None:
    """The order must track `TrainingPhase`, not a second hand-written list.

    A phase added to the enum has to appear here without anyone remembering to add
    it: otherwise `_normalize_learning_phase` answers "learn" for it and every card
    that reached it is walked back to the start.
    """
    assert list(_LEARNING_PHASE_ORDER) == [phase.value for phase in TrainingPhase]
    assert list(_LEARNING_PHASE_ORDER.values()) == list(range(len(TrainingPhase)))


def test_an_unknown_phase_does_not_reset_an_advanced_card() -> None:
    """A phase the enum does not know must leave the card where it is.

    The coordinator's callers pass `TrainingPhase.value` and the snapshot's own
    `learning_phase` is a Literal, so this fires for a raw string from a caller that
    grew a phase the enum does not have. Normalizing it to "learn" there would turn a
    new phase into a silent regression on every card that reached it.
    """
    memory = _StubMemory()
    coordinator = CardLifecycleCoordinator(cast(MemoryService, memory))
    card = TrainingCardCandidateSnapshot(card_id="card-1", learning_phase="return")

    assert coordinator._apply_card_learning_phase("ws-1", card, "mastery") is card
    assert coordinator._apply_card_learning_phase("ws-1", card, "") is card
    assert memory._structured._training_cards == {}

    # A phase the enum does know still moves the card, backwards included: the
    # `active -> needs_primer` transition really does return a card to Learn.
    moved = coordinator._apply_card_learning_phase("ws-1", card, "learn")
    assert moved.learning_phase == "learn"
    assert memory._structured._training_cards["card-1"] is moved
