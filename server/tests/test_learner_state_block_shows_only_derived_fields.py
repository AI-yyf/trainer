"""The Tier 3 learner-state block must never present hardcoded values as measurements.

``infer_learner_state`` derives only ``attempt_count_recent``, ``needs_review``,
``active_focus`` and ``evidence``. It hardcodes ``current_confidence=0.6``,
``frustration_level=0.0``, ``needs_rescue=False``, ``preferred_hint_depth="medium"``
and ``learner_signal="steady"``. Rendering those would hand the model fake cognitive
readings it could adapt its depth and push to, so the block shows the derived fields only.

The payload here is built through the production path (pedagogy dataclass ->
``model_learner_state`` -> Pydantic dump) instead of a hand-written dict, so an upstream
shape change fails here rather than silently making the block render nothing.
"""

from __future__ import annotations

from app.api.domains.guided_focus import model_learner_state
from app.core.model_domains.memory_and_coach import MemorySnapshot
from app.features.learning.pedagogy.service import CurrentFilePayload, PedagogyService, TurnRequest
from app.llm.prompt_domains.scenario_and_context_blocks import _build_learner_state_block


def _production_learner_state() -> dict[str, object]:
    request = TurnRequest(
        workspace_id="ws-1",
        session_id="s-1",
        message="help me with the symplectic form",
        focus_area="symplectic",
        current_file=CurrentFilePayload(
            path="a.py",
            language_id="python",
            content="x = 1",
            diagnostics=["err one", "err two"],
            selection_text="sel",
        ),
    )
    # model_validate rather than the constructor: the constructor types due_reviews as
    # list[ReviewQueueItem], which pyright rejects for plain dicts even though Pydantic
    # accepts them at runtime.
    memory = MemorySnapshot.model_validate(
        {
            "due_review_count": 2,
            "due_reviews": [{"concept": "symplectic form", "reason": "due"}],
        }
    )
    raw = PedagogyService().infer_learner_state(request=request, memory_snapshot=memory)
    modeled = model_learner_state(raw)
    assert modeled is not None
    return modeled.model_dump()


def test_block_renders_the_derived_fields() -> None:
    rendered = _build_learner_state_block({"learner_state": _production_learner_state()})

    assert "Recent attempts 3" in rendered
    assert "Needs review: yes" in rendered
    assert "Active focus: symplectic" in rendered
    assert "due_reviews:2" in rendered


def test_block_never_presents_hardcoded_values_as_measurements() -> None:
    rendered = _build_learner_state_block({"learner_state": _production_learner_state()})

    for hardcoded in ("Confidence", "Frustration", "Needs rescue", "hint depth"):
        assert hardcoded not in rendered, hardcoded


def test_block_is_fail_closed() -> None:
    assert _build_learner_state_block({}) == ""
    assert _build_learner_state_block({"learner_state": None, "teaching_decision": None}) == ""
    # Dirty types degrade to a string instead of raising.
    dirty = _build_learner_state_block(
        {"learner_state": {"attempt_count_recent": "x", "evidence": 123}}
    )
    assert isinstance(dirty, str)
