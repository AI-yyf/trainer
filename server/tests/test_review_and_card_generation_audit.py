"""End-to-end audit tests for review queue, FSRS scheduling, and card generation."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.core.config import AppSettings
from app.core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from app.features.learning.training.card_generator import (
    CardGenerationService,
    _has_expected_card_language,
    _parse_llm_json,
)
from app.features.learning.training.fsrs_scheduler import (
    FSRSTrainerCardScheduler,
    card_state_to_payload,
)
from app.main import create_app
from tests.client_fixtures import runtime_of


def _build_client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(AppSettings(
        app_name="Trainer Review Audit", host="127.0.0.1", port=8765,
        data_dir=tmp_path / "data", database_name="trainer-review-audit.db",
        default_session_stage="intake", summary_message_limit=6, enable_network_fetch=False,
    )))


def _start_session(client: TestClient, workspace_id: str) -> None:
    resp = client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": workspace_id, "workspace_name": workspace_id})
    assert resp.status_code == 200, resp.text


def _ctx(**overrides: object) -> CardGenerationContext:
    defaults: dict[str, Any] = {
        "workspace_id": "ws-review-audit",
        "workspace_name": "review-audit",
        "focus_area": "Python 装饰器",
        "target_skill": "理解 functools.wraps 保留元信息",
        "response_language": "zh-CN",
    }
    defaults.update(overrides)
    return CardGenerationContext(**defaults)


def _ws_dict(runtime: Any, workspace_id: str) -> dict[str, Any]:
    snap = runtime.memory_service.snapshot(workspace_id)
    assert isinstance(snap.workspace, dict)
    return snap.workspace


def test_zh_card_language_accepts_technical_answers_and_empty_fields() -> None:
    zh_tech_card = {
        "title": "快速排序时间复杂度",
        "question": "快速排序的平均时间复杂度是多少？",
        "expected_answer": "O(n log n)",
        "options": ["O(n)", "O(n log n)", "O(n^2)", "O(log n)"],
        "focus_area": "",
        "target_skill": "",
    }
    assert _has_expected_card_language(zh_tech_card, "zh-CN") is True

    all_english = {
        "title": "Quicksort average complexity",
        "question": "What is the average time complexity of quicksort?",
        "expected_answer": "O(n log n)",
    }
    assert _has_expected_card_language(all_english, "zh-CN") is False


def test_parse_llm_json_handles_thinking_blocks_minimal_flash_and_choice_aliases() -> None:
    raw = """<thinking>
    Let me craft a concise Chinese MCQ flashcard.
    </thinking>
    ```json
    {
      "card": {
        "title": "functools.wraps 的作用",
        "question": "装饰器中使用 functools.wraps 的主要目的是什么？",
        "answer_mode": "mcq",
        "choices": ["加快函数执行", "保留原函数名称与文档字符串", "自动缓存返回值",],
        "correct_option_index": "B",
      }
    }
    ```"""
    parsed = _parse_llm_json(raw)
    assert parsed is not None
    assert parsed["title"] == "functools.wraps 的作用"
    assert parsed["answer_mode"] == "single_choice"
    assert parsed["correct_option_index"] == 1
    assert parsed["options"][1] == "保留原函数名称与文档字符串"
    assert parsed["expected_answer"] == "保留原函数名称与文档字符串"

    svc = CardGenerationService(provider_service=None)
    card, reason = svc._validate_llm_data(parsed, _ctx(), "conversation_gap", "flash")
    assert reason is None
    assert card is not None
    assert card.focus_area == "Python 装饰器"


def test_coach_action_flashcard_create_and_review_queue_source_generate_flashcards() -> None:
    svc = CardGenerationService(provider_service=None)

    coach_ctx = _ctx(
        card_type="flash",
        focus_area="Python 闭包",
        context_hint=json.dumps(
            {
                "question": "为什么闭包中修改外层变量需要 nonlocal？",
                "answerMode": "single_choice",
                "options": ["声明全局变量", "绑定外层作用域变量", "创建静态方法"],
                "correctOptionIndex": 1,
                "expectedAnswer": "绑定外层作用域变量",
                "hintLadder": ["先区分局部与外层作用域"],
            },
            ensure_ascii=False,
        ),
    )
    coach_card = svc.generate_card("coach_action_flashcard_create", coach_ctx, allow_llm=False)
    assert coach_card.card_type == "flash"
    assert coach_card.answer_mode == "single_choice"
    assert coach_card.options == ["声明全局变量", "绑定外层作用域变量", "创建静态方法"]
    assert coach_card.correct_option_index == 1

    review_card = svc.generate_card("review_queue", _ctx(focus_area="Python 闭包"), allow_llm=False)
    assert review_card.card_type == "flash"
    assert review_card.created_from == "review_due"


def test_generate_card_stream_defaults_review_due_to_flash() -> None:
    class _FakeFlashProvider:
        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion_stream(self, *args: object, **kwargs: object) -> Any:
            payload = json.dumps(
                {
                    "title": "生成器惰性求值",
                    "question": "yield 与 return 的核心区别是什么？",
                    "answer_mode": "text",
                    "expected_answer": "yield 暂停并保留函数状态按需产出值",
                },
                ensure_ascii=False,
            )
            yield payload

    svc = CardGenerationService(provider_service=_FakeFlashProvider())

    async def _collect() -> list[Any]:
        events: list[Any] = []
        async for ev in svc.generate_card_stream("review_due", _ctx(focus_area="Python 生成器")):
            events.append(ev)
        return events

    events = asyncio.run(_collect())
    card_events = [ev for ev in events if ev.card is not None]
    assert len(card_events) == 1
    assert card_events[0].card.card_type == "flash"


def test_memory_service_coach_card_helpers_create_activate_and_schedule_fsrs(tmp_path: Path) -> None:
    workspace_id = "ws-coach-helpers"
    with _build_client(tmp_path) as client:
        _start_session(client, workspace_id)
        runtime = runtime_of(client)

        review_res = runtime.memory_service.create_and_activate_review_card(
            workspace_id,
            title="Python 装饰器复习",
            question="functools.wraps 会保留什么信息？",
            focus_area="Python 装饰器",
            answer_mode="mcq",
            options=["只保留参数类型", "保留 __name__ 和 __doc__", "自动做类型检查"],
            correct_option_index="B",
            hint_ladder=["回忆装饰器包装函数后的 __name__"],
        )
        assert review_res["ok"] is True
        assert review_res["card_created"] is True
        assert review_res["card_type"] == "flash"
        assert review_res["answer_mode"] == "single_choice"
        assert review_res["due_at"]

        ws = _ws_dict(runtime, workspace_id)
        assert ws["selected_card_id"] == review_res["card_id"]
        assert ws["selected_card_type"] == "flash"
        assert ws["selected_card_status"] == "active"
        assert review_res["card_id"] in ws["latest_training_fsrs_states"]
        saved_card = runtime.memory_service.get_card(workspace_id, review_res["card_id"])
        assert saved_card is not None
        assert saved_card.review_state == "saved"
        assert saved_card.correct_option_index == 1

        practice_res = runtime.memory_service.create_and_activate_practice_card(
            workspace_id,
            title="实现重试装饰器",
            problem_statement="编写支持最大重试次数的装饰器并使用 functools.wraps。",
            focus_area="Python 装饰器",
            acceptance_criteria=["保留被装饰函数元信息", "失败后最多重试指定次数"],
            hint_ladder=["先写外层参数工厂函数"],
        )
        assert practice_res["ok"] is True
        assert practice_res["card_type"] == "practice"
        ws_after = _ws_dict(runtime, workspace_id)
        assert ws_after["selected_card_id"] == practice_res["card_id"]
        assert ws_after["selected_card_type"] == "practice"
        assert ws_after["selected_card_status"] == "active"


def test_review_queue_accept_snooze_reset_and_verified_done_are_honest(tmp_path: Path) -> None:
    workspace_id = "ws-review-loop"
    with _build_client(tmp_path) as client:
        _start_session(client, workspace_id)
        runtime = runtime_of(client)
        now = datetime.now(timezone.utc)
        overdue = (now - timedelta(hours=4)).isoformat()

        fsrs_state = FSRSTrainerCardScheduler().create_card(
            card_id="fsrs-dec-1",
            concept_id="Python 装饰器",
        )
        fsrs_dict = card_state_to_payload(fsrs_state)
        fsrs_dict["due"] = overdue
        fsrs_dict["next_due_at"] = overdue
        runtime.memory_service.update_workspace_state(
            workspace_id,
            pending_verification_concepts={
                "Python 装饰器": {
                    "concept": "Python 装饰器",
                    "first_seen_at": overdue,
                    "independent_verified": False,
                    "next_review_at": overdue,
                }
            },
            latest_training_fsrs_states={"fsrs-dec-1": fsrs_dict},
        )

        # 1. Start review (accept) materializes & activates a real interactive Review Card
        accept_resp = client.post(
            "/v1/learning/reviews/action",
            json={
                "workspace_id": workspace_id,
                "concept": "Python 装饰器",
                "action": "accept",
                "focus_area": "Python 装饰器",
                "task_hint": "回忆 wraps 如何保留函数元信息",
            },
        )
        assert accept_resp.status_code == 200, accept_resp.text
        ws = _ws_dict(runtime, workspace_id)
        first_card_id = ws["selected_card_id"]
        assert first_card_id and ws["selected_card_type"] == "flash" and ws["selected_card_status"] == "active"

        # Calling accept again for the same concept reuses the open saved flashcard
        assert client.post(
            "/v1/learning/reviews/action",
            json={"workspace_id": workspace_id, "concept": "Python 装饰器", "action": "accept"},
        ).status_code == 200
        assert _ws_dict(runtime, workspace_id)["selected_card_id"] == first_card_id

        # 2. Snooze defers due dates without forging stability/reps or independent_verified
        before_fsrs = dict(_ws_dict(runtime, workspace_id)["latest_training_fsrs_states"]["fsrs-dec-1"])
        assert client.post(
            "/v1/learning/reviews/action",
            json={"workspace_id": workspace_id, "concept": "python 装饰器", "action": "snooze"},
        ).status_code == 200
        ws = _ws_dict(runtime, workspace_id)
        after_fsrs = ws["latest_training_fsrs_states"]["fsrs-dec-1"]
        assert after_fsrs["stability"] == before_fsrs["stability"] and after_fsrs["reps"] == before_fsrs["reps"]
        assert ws["pending_verification_concepts"]["Python 装饰器"]["independent_verified"] is False
        assert str(ws["pending_verification_concepts"]["Python 装饰器"]["next_review_at"]) > now.isoformat()
        due_after_snooze = runtime.memory_service.snapshot(workspace_id).due_reviews
        assert all(item.concept != "Python 装饰器" for item in due_after_snooze)

        # 3. Reset restores due visibility immediately
        assert client.post(
            "/v1/learning/reviews/action",
            json={"workspace_id": workspace_id, "concept": "Python 装饰器", "action": "reset"},
        ).status_code == 200
        due_after_reset = runtime.memory_service.snapshot(workspace_id).due_reviews
        assert any(item.concept == "Python 装饰器" for item in due_after_reset)

        # 4. Unverified HTTP done never forges independent_verified; server-verified recall done does
        assert client.post(
            "/v1/learning/reviews/action",
            json={"workspace_id": workspace_id, "concept": "Python 装饰器", "action": "done"},
        ).status_code == 200
        assert _ws_dict(runtime, workspace_id)["pending_verification_concepts"]["Python 装饰器"]["independent_verified"] is False
        runtime.memory_service.apply_review_queue_action(
            workspace_id, "Python 装饰器", "done", verified_recall=True,
        )
        assert _ws_dict(runtime, workspace_id)["pending_verification_concepts"]["Python 装饰器"]["independent_verified"] is True


def test_flashcard_answer_grading_retry_rating_clamping_and_card_status_activation(tmp_path: Path) -> None:
    workspace_id = "ws-flash-grading"
    with _build_client(tmp_path) as client:
        _start_session(client, workspace_id)
        runtime = runtime_of(client)

        mcq = runtime.memory_service.create_and_activate_review_card(
            workspace_id,
            title="HTTP 幂等性",
            question="哪个 HTTP 方法语义上是幂等的？",
            focus_area="HTTP 协议",
            answer_mode="single_choice",
            options=["POST", "PUT", "PATCH"],
            correct_option_index=1,
        )
        mcq_id = mcq["card_id"]

        wrong = client.post(
            "/v1/learning/training/cards",
            json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": mcq_id, "selected_option_index": 0, "learner_answer": "POST", "rating": "easy"},
        )
        assert wrong.status_code == 200 and wrong.json()["correct"] is False
        ws_wrong = _ws_dict(runtime, workspace_id)
        assert ws_wrong["selected_card_status"] == "needs_primer"
        assert ws_wrong["latest_training_fsrs_states"][mcq_id]["lapses"] >= 1

        # Retry directly via letter "B" without hitting 409
        retry = client.post(
            "/v1/learning/training/cards",
            json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": mcq_id, "learner_answer": "B", "rating": "good"},
        )
        assert retry.status_code == 200 and retry.json()["correct"] is True
        assert _ws_dict(runtime, workspace_id)["selected_card_status"] == "answered"

        # Text card: backtick tolerance works, 1-char cheat is rejected
        text_card = runtime.memory_service.create_and_activate_review_card(
            workspace_id, title="Git 暂存区", question="列出当前工作区变更状态的命令是什么？",
            focus_area="Git 基础", answer_mode="text", expected_answer="git status",
        )
        cheat = client.post("/v1/learning/training/cards", json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": text_card["card_id"], "learner_answer": "g"})
        assert cheat.status_code == 200 and cheat.json()["correct"] is False
        backtick = client.post("/v1/learning/training/cards", json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": text_card["card_id"], "learner_answer": "`git status`"})
        assert backtick.status_code == 200 and backtick.json()["correct"] is True

        # Fill-blank partial grading, passing answer, then post-answer FSRS rating-only adjustment
        blank_card = runtime.memory_service.create_and_activate_review_card(
            workspace_id, title="SQL 查询关键字", question="使用 ____ 过滤行，使用 ____ 分组。",
            focus_area="SQL", answer_mode="fill_blank", fill_blank_answers={0: "WHERE", 1: "GROUP BY"},
        )
        partial = client.post(
            "/v1/learning/training/cards",
            json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": blank_card["card_id"], "fill_blank_answers": {0: "where", 1: "HAVING"}},
        )
        assert partial.status_code == 200 and partial.json()["correct"] is False and 0.4 <= partial.json()["score"] <= 0.6
        passed_blank = client.post(
            "/v1/learning/training/cards",
            json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": blank_card["card_id"], "fill_blank_answers": {0: "WHERE", 1: "GROUP BY"}, "learner_answer": "WHERE | GROUP BY"},
        )
        assert passed_blank.status_code == 200 and passed_blank.json()["correct"] is True
        attempts_before = len(runtime.memory_service.structured_for_workspace(workspace_id)._recent_flash_attempts)
        reps_before = _ws_dict(runtime, workspace_id)["latest_training_fsrs_states"][blank_card["card_id"]]["reps"]
        rated = client.post(
            "/v1/learning/training/cards",
            json={"op": "flashcard_answer", "workspace_id": workspace_id, "card_id": blank_card["card_id"], "learner_answer": "WHERE | GROUP BY", "rating": "hard"},
        )
        assert rated.status_code == 200 and rated.json()["correct"] is True and rated.json()["recall_evidence"]["adjusted"] is True
        assert rated.json()["recall_evidence"]["rating"] == "hard"
        assert len(runtime.memory_service.structured_for_workspace(workspace_id)._recent_flash_attempts) == attempts_before
        assert _ws_dict(runtime, workspace_id)["latest_training_fsrs_states"][blank_card["card_id"]]["reps"] == reps_before

        # Coach-feed handoff reopens answered saved card cleanly and clears stale learner_answer
        reopen = client.post(
            "/v1/learning/training/cards",
            json={"op": "card_status", "workspace_id": workspace_id, "card_id": mcq_id, "new_status": "active", "reason": "continue_in_vs_code"},
        )
        assert reopen.status_code == 200, reopen.text
        ws_reopened = _ws_dict(runtime, workspace_id)
        reopened_card = runtime.memory_service.get_card(workspace_id, mcq_id)
        assert ws_reopened["selected_card_id"] == mcq_id and ws_reopened["selected_card_status"] == "active"
        assert reopened_card is not None and reopened_card.learner_answer == "" and not reopened_card.learner_selected_option_indices

        # Pending unsaved card must still be blocked on non-handoff status transitions
        runtime.memory_service.upsert_card(
            workspace_id,
            TrainingCardCandidateSnapshot(card_id="pending-leftover-1", card_type="practice", title="Unsaved leftover", status="candidate", review_state="pending"),
        )
        assert client.post(
            "/v1/learning/training/cards",
            json={"op": "card_status", "workspace_id": workspace_id, "card_id": "pending-leftover-1", "new_status": "skipped", "reason": "skip_check"},
        ).status_code == 409
