"""Targeted regression tests for bugs discovered during deep debug audit."""

from __future__ import annotations

import asyncio
import base64
import io
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import patch

import pytest
from PIL import Image

from app.api.routes.browser_chat import _TRAINING_CARD_OPS
from app.core.model_domains.resources_and_training import TrainingCardCandidateSnapshot
from app.features.browser_bridge.service import BrowserBridgeService
from app.features.learning.memory.personal_memory import PersonalMemoryService
from app.features.learning.training.card_generator_core import CardGenerationContext
from app.features.learning.training.card_generator_parse_llm_json import _model_card_from_fields
from app.features.learning.training.coach_card_coercion import synthesize_expected_answer
from app.features.learning.training.coach_card_service import create_and_activate_review_card
from app.features.learning.training.drills_and_labs_submit_flashcard_answer import (
    DrillsAndLabsCoordinatorSubmitFlashcardAnswer,
)
from app.features.learning.training.evidence import try_adjust_answered_flashcard_rating
from app.features.learning.training.specs import TaskSpec
from app.features.library.resources.canonical_resolve import (
    resolve_canonical_markdown_file,
    resolve_canonical_original_file,
)
from app.features.repository import TrainerRepository
from app.features.verify.check_cache import CheckResultCache
from app.features.verify.models import CheckCommand, CheckResult, CheckStatus, EvaluationRequest
from app.features.verify.pipeline import EvaluationPipeline
from app.llm.mcp_client import MAX_TOOL_NAME_LENGTH, McpServerConfig, McpStdioClient
from app.llm.tool_handlers.registry_core import ToolContext
from app.llm.tool_handlers.review_cards_tool import (
    _handle_schedule_review,
    _normalize_fill_blank_answers,
)
from app.llm.tool_schemas import build_focused_tool_definitions
from app.llm.vision_challenge import _compact_preview_data_url, _flatten_image_to_rgb


def test_pipeline_refuses_empty_code_outside_project_root(tmp_path: Path) -> None:
    project = tmp_path / "proj"
    project.mkdir()
    outside = tmp_path / "secret.py"
    outside.write_text("SECRET = 'nope'\n", encoding="utf-8")
    pipeline = EvaluationPipeline()
    spec = TaskSpec(id="t1", title="T", objective="O")
    with pytest.raises(ValueError, match="project root"):
        pipeline.evaluate(EvaluationRequest(spec=spec, target_path=str(outside), code="", project_root=str(project)))


def test_check_cache_preserves_sandbox_flag_and_rejects_empty_tree_digest(tmp_path: Path) -> None:
    sandbox = tmp_path / "sbx"
    sandbox.mkdir()
    target = sandbox / "a.py"
    target.write_text("x = 1\n", encoding="utf-8")
    cache = CheckResultCache()
    cmd_a = CheckCommand(name="ruff", argv=["ruff", str(target)], project_root=str(tmp_path / "p1"), cwd=str(sandbox))
    cmd_b = CheckCommand(name="ruff", argv=["ruff", str(target)], project_root=str(tmp_path / "p2"), cwd=str(sandbox))
    res = CheckResult(
        name="ruff",
        status=CheckStatus.PASSED,
        command=["ruff", str(target)],
        stdout="ok",
        stderr="",
        exit_code=0,
        summary="ok",
        sandbox_backend="seatbelt",
        kernel_sandbox_enforced=True,
    )
    cache.put(cmd_a, str(sandbox), res)
    hit = cache.get(cmd_a, str(sandbox))
    assert hit is not None
    assert hit.kernel_sandbox_enforced is True
    assert cache.get(cmd_b, str(sandbox)) is None

    with patch.object(CheckResultCache, "_digest_tree", return_value=""):
        assert cache.key(cmd_a, str(sandbox)) is None


def test_canonical_resolve_confines_absolute_and_traversal_paths(tmp_path: Path) -> None:
    data_root = tmp_path / "data"
    lib_root = tmp_path / "lib"
    outside = tmp_path / "outside.md"
    lib_root.mkdir()
    outside.write_text("secret", encoding="utf-8")
    inside = lib_root / "note.md"
    inside.write_text("ok", encoding="utf-8")

    assert resolve_canonical_markdown_file(data_root, "ws1", str(outside), library_root_path=lib_root) is None
    assert resolve_canonical_markdown_file(data_root, "ws1", "../outside.md", library_root_path=lib_root) is None
    assert resolve_canonical_original_file(data_root, "ws1", str(outside), library_root_path=lib_root) is None
    assert resolve_canonical_markdown_file(data_root, "ws1", str(inside), library_root_path=lib_root) == inside


def test_browser_bridge_allows_repair_after_origin_revocation(tmp_path: Path) -> None:
    svc = BrowserBridgeService(tmp_path / "data")
    origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    svc.register_pair_code(code="123456", workspace_id="ws1", workspace_name="WS1")
    _cred1, _tok1 = svc.exchange_pair_code("123456", origin=origin)
    assert svc.is_trusted_extension_origin(origin) is True
    svc.revoke_registered_pairing()
    assert svc.is_trusted_extension_origin(origin) is False

    svc.register_pair_code(code="654321", workspace_id="ws1", workspace_name="WS1")
    svc.exchange_pair_code("654321", origin=origin)
    assert svc.is_trusted_extension_origin(origin) is True


def test_browser_chat_forwards_rating_on_flashcard_answer() -> None:
    _path, fields = _TRAINING_CARD_OPS["flashcard_answer"]
    assert "rating" in fields


def test_personal_memory_does_not_merge_negation_conflict(tmp_path: Path) -> None:
    repo = TrainerRepository(tmp_path / "memory.sqlite3")
    store = PersonalMemoryService(repo)
    old = store.remember(
        kind="preference",
        title="讲解方式",
        content="不喜欢用例子讲解",
        provenance="model_inferred",
        confidence=0.6,
    )
    new = store.remember(
        kind="preference",
        title="讲解方式",
        content="喜欢用例子讲解",
        provenance="explicit_user",
        confidence=0.9,
    )
    assert new.id != old.id
    assert new.content == "喜欢用例子讲解"


def test_fill_blank_sort_index_shift_and_zero_false_preservation() -> None:
    assert _normalize_fill_blank_answers(["", "GROUP BY"]) == {"1": "GROUP BY"}
    assert _normalize_fill_blank_answers({"0": "", "1": "WHERE"}) == {"1": "WHERE"}
    assert _normalize_fill_blank_answers({"0": 0, "1": False}) == {"0": "0", "1": "False"}
    assert _normalize_fill_blank_answers({"1": "WHERE", "2": "GROUP BY"}) == {"0": "WHERE", "1": "GROUP BY"}

    mixed_expected = synthesize_expected_answer(
        answer_mode="fill_blank",
        fill_blank_answers={"0": "SELECT", "blank_b": "FROM", "2": "WHERE"},
    )
    assert mixed_expected == "SELECT | WHERE | FROM"

    card = TrainingCardCandidateSnapshot(
        card_id="c1",
        card_type="flash",
        title="Blanks",
        question="Fill __0__ __1__",
        answer_mode="fill_blank",
        fill_blank_answers={"0": "x", "1": "x"},
        status="active",
        review_state="saved",
    )

    class _FakeMemory:
        def __init__(self) -> None:
            self._event_ledger = None
            self._structured = SimpleNamespace(
                _dependency_mastery={},
                _flash_deck=None,
                _training_cards={card.card_id: card},
                _active_training_card_routing=None,
                _recent_flash_attempts=[],
                update_mastery=lambda *_a, **_kw: None,
                update_workspace=lambda **_kw: None,
            )

        def _structured_for(self, _ws: str) -> SimpleNamespace:
            return self._structured

        def get_card(self, _ws: str, _cid: str) -> TrainingCardCandidateSnapshot:
            return card

        def live_selected_training_card_id(self, _ws: str) -> str:
            return card.card_id

        def persist_workspace(self, _ws: str) -> None:
            pass

        def _persist_structured(self, _ws: str) -> None:
            pass

        def transition_card_status(self, _ws: str, _cid: str, _status: str, reason: str = "") -> None:
            pass

        def upsert_card(self, _ws: str, updated: TrainingCardCandidateSnapshot) -> TrainingCardCandidateSnapshot:
            return updated

        def _now(self) -> Any:
            from datetime import UTC, datetime

            return datetime.now(UTC)

    class _Harness(DrillsAndLabsCoordinatorSubmitFlashcardAnswer):
        def __init__(self) -> None:
            self._memory = cast(Any, _FakeMemory())

        def _build_flash_deck_snapshot(self, structured: Any) -> Any:
            return None

    harness = _Harness()
    attempt_stolen = harness.submit_flashcard_answer("ws", "c1", fill_blank_answers={"1": "x"})
    assert attempt_stolen.correct is False
    assert attempt_stolen.score == 0.5
    attempt_one_based = harness.submit_flashcard_answer("ws", "c1", fill_blank_answers={"1": "x", "2": "x"})
    assert attempt_one_based.correct is True
    assert attempt_one_based.score == 1.0

    ctx = CardGenerationContext(source="conversation_gap", focus_area="sql", target_skill="sql", response_language="en-US")
    built = _model_card_from_fields(
        {"title": "T", "question": "Q", "answer_mode": "fill_blank", "fill_blank_answers": {"0": "A", "tail": "B"}},
        ctx,
        "conversation_gap",
        "flash",
    )
    assert built.answer_mode == "fill_blank"


def test_true_false_without_options_preserves_index_and_rating_adjust_guards() -> None:
    saved: dict[str, TrainingCardCandidateSnapshot] = {}

    class _Mem:
        def _structured_for(self, _ws: str) -> SimpleNamespace:
            ws_dict: dict[str, Any] = {"response_language": "en-US", "latest_training_fsrs_states": {}}
            return SimpleNamespace(
                _workspace=ws_dict,
                _training_cards=saved,
                update_workspace=lambda **kw: ws_dict.update(kw),
            )

        def get_card(self, _ws: str, cid: str) -> TrainingCardCandidateSnapshot | None:
            return saved.get(cid)

        def save_card(self, _ws: str, card: TrainingCardCandidateSnapshot) -> TrainingCardCandidateSnapshot:
            saved[card.card_id] = card
            return card

        def upsert_card(self, _ws: str, card: TrainingCardCandidateSnapshot) -> TrainingCardCandidateSnapshot:
            saved[card.card_id] = card
            return card

        def initialize_card_fsrs_state(self, _ws: str, _card: TrainingCardCandidateSnapshot) -> None:
            pass

        def _persist_structured(self, _ws: str) -> None:
            pass

        def schedule_training_card_recall(self, *_a: object, **_kw: object) -> dict[str, str]:
            return {"next_review_at": "2026-12-20T00:00:00Z"}

    mem = _Mem()
    out = create_and_activate_review_card(
        mem, "ws1", title="GIL", question="GIL prevents threads?", answer_mode="true_false", correct_option_index=1, activate=False,
    )
    created_card = out["card"]
    assert created_card["correct_option_index"] == 1
    assert created_card["correct_option_indices"] == [1]

    saved["p1"] = TrainingCardCandidateSnapshot(
        card_id="p1", card_type="practice", title="P", question="Q", status="reviewed", review_state="saved", last_feedback={},
    )
    rt = SimpleNamespace(memory_service=mem)
    assert try_adjust_answered_flashcard_rating(cast(Any, rt), workspace_id="ws1", card_id="p1", explicit_rating="good") is None

    saved["f1"] = TrainingCardCandidateSnapshot(
        card_id="f1", card_type="flash", title="F", question="Q", status="answered", review_state="saved", last_feedback={},
    )
    adjusted = try_adjust_answered_flashcard_rating(cast(Any, rt), workspace_id="ws1", card_id="f1", explicit_rating="good")
    assert adjusted is not None and adjusted["correct"] is False


def test_schedule_review_avoids_double_fsrs_advance_and_schema_includes_card_id() -> None:
    def _noop(*_a: object, **_kw: object) -> None:
        return None

    tool_map = {
        t.name: t
        for t in build_focused_tool_definitions(
            handle_project_read=_noop,
            handle_project_verify=_noop,
            handle_library_read=_noop,
            handle_library_write=_noop,
            handle_library_organize=_noop,
            handle_save_lecture_note_tool=_noop,
            handle_library_exec=_noop,
            handle_web_fetch=_noop,
            handle_learning_inspect=_noop,
            handle_save_formal_plan_tool=_noop,
            handle_record_learning_note_tool=_noop,
            handle_remember_personal_memory_tool=_noop,
            handle_manage_learning_task_tool=_noop,
            handle_invoke_skill_tool=_noop,
            handle_generate_image_tool=_noop,
        )
    }
    props = tool_map["manage_learning_task"].parameters["properties"]
    for name in ("card_id", "verified_recall", "note", "task_hint", "problem_statement", "verification_steps"):
        assert name in props

    fsrs_calls: list[str] = []
    fsrs_map = {"card-1": {"reps": 1}}

    class _Mem:
        def _structured_for(self, _ws: str) -> SimpleNamespace:
            return SimpleNamespace(_workspace={"latest_training_fsrs_states": fsrs_map})

        def apply_review_queue_action(self, *_a: object, **_kw: object) -> list[SimpleNamespace]:
            fsrs_map["card-1"]["reps"] = 2
            return [SimpleNamespace(concept="loops", next_review_at="2026-12-20T00:00:00Z")]

        def schedule_training_card_recall(self, _ws: str, **kw: object) -> dict[str, str]:
            fsrs_calls.append(str(kw["training_card_id"]))
            return {"next_review_at": "2026-12-21T00:00:00Z"}

    ctx = ToolContext(runtime=SimpleNamespace(memory_service=_Mem()), workspace_id="ws1")
    res = asyncio.run(_handle_schedule_review(ctx, {"concept": "loops", "card_id": "card-1", "review_action": "done", "verified_recall": True, "rating": "good"}))
    assert res["ok"] is True
    assert fsrs_calls == []


def test_vision_flatten_handles_pa_rgba_and_i16_and_mcp_guards() -> None:
    img_pa = Image.new("PA", (8, 8), (128, 0))
    assert _flatten_image_to_rgb(img_pa).getpixel((0, 0)) == (255, 255, 255)
    img_i16 = Image.new("I;16", (4, 4), 32768)
    px = _flatten_image_to_rgb(img_i16).getpixel((0, 0))
    assert isinstance(px, tuple) and px[0] == 128

    rgba = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    buf = io.BytesIO()
    rgba.save(buf, format="PNG")
    compacted = _compact_preview_data_url(buf.getvalue())
    assert compacted is not None
    mime, b64 = compacted
    assert mime == "image/jpeg"
    with Image.open(io.BytesIO(base64.b64decode(b64))) as out:
        rgb_px = out.getpixel((0, 0))
        assert isinstance(rgb_px, tuple) and rgb_px[:3] == (255, 255, 255)

    assert MAX_TOOL_NAME_LENGTH == 64
    client = McpStdioClient(McpServerConfig(name="t", command="echo"))
    loop = asyncio.new_event_loop()
    try:
        fut = loop.create_future()
        client._pending[1] = fut
        client._dispatch({"jsonrpc": "2.0", "id": True, "result": {"bad": True}})
        assert not fut.done()
    finally:
        loop.close()
