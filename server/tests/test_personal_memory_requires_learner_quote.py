"""A personal memory is learner-confirmed only when the learner's words are verifiable.

``remember_personal_memory`` used to stamp every write ``explicit_user`` with
confidence 1.0, so a model inference entered the prompt through the same
"confirmed" gate as something the learner actually said. The tool now verifies a
verbatim quote against this turn's learner message; without one the memory is
stored as a model inference below the confirmation threshold.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from app.llm.tool_handlers.personal_memory import _handle_remember_personal_memory
from app.llm.tools import ToolContext
from tests.client_fixtures import build_client, runtime_of

_WORKSPACE_ID = "ws-learner-quote"
_LEARNER_MESSAGE = "以后请先 trace tensor shapes 再算梯度，别直接给结论。"
#: The gate in coach_context treats ``explicit_user`` / ``verified_outcome`` or
#: confidence >= 0.7 as confirmed.
_CONFIRMED_PROVENANCE = {"explicit_user", "verified_outcome"}
_CONFIRMED_CONFIDENCE = 0.7


def _context(runtime: Any, *, learner_message: str | None) -> ToolContext:
    extra: dict[str, Any] = {}
    if learner_message is not None:
        extra["learner_message"] = learner_message
    return ToolContext(
        runtime=runtime,
        workspace_id=_WORKSPACE_ID,
        session_id="sess-quote",
        response_language="zh-CN",
        extra=extra,
    )


def _memory_args(**overrides: Any) -> dict[str, Any]:
    args: dict[str, Any] = {
        "kind": "cognitive_habit",
        "title": "Trace shapes first",
        "content": "Always trace tensor shapes before computing gradients.",
    }
    args.update(overrides)
    return args


@pytest.mark.asyncio
async def test_verbatim_learner_quote_is_recorded_as_explicit_user(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = runtime_of(client)
        saved = await _handle_remember_personal_memory(
            _context(runtime, learner_message=_LEARNER_MESSAGE),
            _memory_args(learner_quote="先 trace tensor shapes，再算梯度"),
        )
        assert saved["ok"] is True, saved
        assert saved["provenance"] == "explicit_user"
        assert saved["confidence"] == 1.0
        assert saved["learner_quote_verified"] is True
        assert saved["item"]["provenance"] == "explicit_user"
        assert saved["item"]["confidence"] == 1.0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("label", "learner_message", "quote"),
    [
        ("paraphrased quote", _LEARNER_MESSAGE, "trace shapes before gradients"),
        ("quote from another turn", "今天讲讲 KV cache。", "先 trace tensor shapes 再算梯度"),
        ("no quote", _LEARNER_MESSAGE, ""),
        ("quote too short", _LEARNER_MESSAGE, "好"),
        ("no learner message", None, "先 trace tensor shapes 再算梯度"),
    ],
    ids=["paraphrased", "other-turn", "missing", "too-short", "no-message"],
)
async def test_unverifiable_quote_is_stored_as_model_inference(
    tmp_path: Path, label: str, learner_message: str | None, quote: str
) -> None:
    with build_client(tmp_path) as client:
        runtime = runtime_of(client)
        saved = await _handle_remember_personal_memory(
            _context(runtime, learner_message=learner_message),
            _memory_args(learner_quote=quote),
        )
        assert saved["ok"] is True, saved
        assert saved["provenance"] == "model_inferred", label
        assert saved["learner_quote_verified"] is False, label
        assert saved["item"]["provenance"] == "model_inferred", label
        # The confirmation gate reads exactly these two fields.
        assert saved["item"]["provenance"] not in _CONFIRMED_PROVENANCE, label
        assert float(saved["item"]["confidence"]) < _CONFIRMED_CONFIDENCE, label
