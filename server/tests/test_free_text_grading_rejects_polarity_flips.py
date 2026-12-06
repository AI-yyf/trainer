"""Free-text grading must not credit a polarity flip or an antonym swap as recall.

Both matchers used to be polarity-blind: an answer that negated the key, or
swapped a key term for its negation-prefixed antonym, scored as correct and
flowed straight into recall evidence. Chinese antonym substitution (失效 vs
生效) still needs semantic matching and is not covered here.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.core.model_domains.memory_and_coach import TheoryDrillQuestion
from app.core.model_domains.resources_and_training import TrainingCardCandidateSnapshot
from app.db.repository import TrainerRepository
from app.memory.service import MemoryService
from app.training.drills_and_labs import theory_answer_matches

_KEY = "the cache must be invalidated after every write"
_PROMPT = "What happens to the cache on write?"

_THEORY_CASES = [
    ("exact", _PROMPT, _KEY, "The cache must be invalidated after every write.", True),
    ("paraphrase", _PROMPT, _KEY, "after every write the cache must be invalidated", True),
    ("negated", _PROMPT, _KEY, "the cache must not be invalidated after every write", False),
    ("antonym", _PROMPT, _KEY, "the cache must be validated after every write", False),
    (
        "negated reusing prompt words",
        "Why must the cache be invalidated after a write?",
        _KEY,
        "the cache must not be invalidated after a write",
        False,
    ),
    (
        "prompt echo",
        "Why must the cache be invalidated after a write?",
        _KEY,
        "Why must the cache be invalidated after a write?",
        False,
    ),
    ("unrelated", _PROMPT, _KEY, "the sky is blue today", False),
    ("empty", _PROMPT, _KEY, "", False),
    ("cjk paraphrase", "写入后缓存会怎样？", "写入后必须让缓存失效", "写入之后必须让缓存失效", True),
    ("cjk negated", "写入后缓存会怎样？", "写入后必须让缓存失效", "写入后不需要让缓存失效", False),
    ("paraphrase drops the modal", _PROMPT, _KEY, "invalidate the cache after every write", True),
    (
        "paraphrase rewords the modal",
        _PROMPT,
        _KEY,
        "we must invalidate the cache after each write",
        True,
    ),
    (
        "negation on an unrelated verb",
        _PROMPT,
        _KEY,
        "don't forget to invalidate the cache after every write",
        True,
    ),
    (
        "cjk clause with its own negation",
        "写入后缓存会怎样？",
        "写入后必须让缓存失效",
        "写入后必须让缓存失效，不要直接读库",
        True,
    ),
]

_FLASH_CASES = [
    (
        "exact",
        "The cache must be invalidated after every write.",
        "The cache must be invalidated after every write.",
        True,
    ),
    (
        "negated",
        "The cache must be invalidated after every write.",
        "The cache must not be invalidated after every write.",
        False,
    ),
    (
        "antonym",
        "The cache must be invalidated after every write.",
        "The cache must be validated after every write.",
        False,
    ),
    ("containment negated", "invalidate the cache", "do not invalidate the cache", False),
    (
        "unrelated",
        "The cache must be invalidated after every write.",
        "This discusses an unrelated CSS animation topic.",
        False,
    ),
    ("cjk paraphrase", "写入后必须让缓存失效", "写入之后必须让缓存失效", True),
    ("cjk negated", "写入后必须让缓存失效", "写入后不需要让缓存失效", False),
    (
        "superset answer",
        "invalidate the cache",
        "we must invalidate the cache when the profile changes",
        True,
    ),
    ("cjk reordered", "必须让缓存失效", "缓存必须失效", True),
    (
        "cjk clause with its own negation",
        "写入后必须让缓存失效",
        "写入后必须让缓存失效，不要直接读库",
        True,
    ),
]


@pytest.mark.parametrize(
    ("label", "prompt", "key", "answer", "expected"),
    _THEORY_CASES,
    ids=[case[0] for case in _THEORY_CASES],
)
def test_theory_grading_rejects_polarity_flips(
    label: str, prompt: str, key: str, answer: str, expected: bool
) -> None:
    question = TheoryDrillQuestion(id="q1", prompt=prompt, answer=key)
    assert theory_answer_matches(question, answer) is expected, label


@pytest.mark.parametrize(
    ("label", "expected_answer", "learner_answer", "expected"),
    _FLASH_CASES,
    ids=[case[0] for case in _FLASH_CASES],
)
def test_flashcard_grading_rejects_polarity_flips(
    tmp_path: Path, label: str, expected_answer: str, learner_answer: str, expected: bool
) -> None:
    service = MemoryService(TrainerRepository(tmp_path / "flash-grading.db"))
    workspace_id = "ws-flash-grading"
    card_id = "flash-grading"
    service.upsert_card(
        workspace_id,
        TrainingCardCandidateSnapshot(
            card_id=card_id,
            card_type="flash",
            title="Grading",
            status="active",
            answer_mode="text",
            expected_answer=expected_answer,
        ),
    )
    attempt = service.submit_flashcard_answer(
        workspace_id,
        card_id,
        learner_answer=learner_answer,
        selected_option_index=None,
    )
    assert attempt.correct is expected, label
    assert attempt.keyword_fallback is False, label
