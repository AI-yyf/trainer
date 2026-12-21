"""Regression: the chat concept bridge must not reset an existing FSRS card.

Re-demonstrating a concept the learner already reviewed used to force
``fsrs_state="new"`` / ``reps=0`` onto the existing mastery record. That left
stability, difficulty, step and last_review_at intact while collapsing the
schedule from days back to a minute-scale learning step, so the next recall was
scheduled ~10 minutes out instead of days.
"""

from __future__ import annotations

from pathlib import Path

from app.features.learning.memory.review_scheduler import ReviewRating
from tests.client_fixtures import build_client
from tests.client_fixtures import runtime_of as _runtime

EXPLANATION = (
    "假设查询向量 `Q` 与键向量 `K` 的各个分量均独立同分布，期望为 0、方差为 1：\n"
    "$$\\operatorname{Var}(Q \\cdot K) = \\sum_{i=1}^{d_k} \\operatorname{Var}(q_i k_i) = d_k$$\n"
    "如果不除以 $\\sqrt{d_k}$，当维数较大时点积方差会线性放大，导致 Softmax 进入梯度极小的饱和区。"
)
FOLLOWUP = (
    "$$\\operatorname{Var}(Q \\cdot K) = d_k$$\n"
    "当 $d_k = 512$ 时标准差是 $22.6$，权重几乎全集中在最大值上，因此必须缩放。"
)


def _record_first_turn(runtime, workspace_id: str) -> list[dict]:
    return runtime.memory_service.record_chat_demonstrated_concepts(
        workspace_id,
        user_message="请推导一下为什么缩放点积注意力要除以 sqrt(d_k)，即 Var(Q·K) = d_k",
        reply_content=EXPLANATION,
        turn_key="turn-1",
        scenario="general",
        active_focus="缩放点积注意力",
        response_language="zh",
    )


def test_chat_bridge_keeps_an_existing_fsrs_card_state(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-fsrs-preserve"
        assert (
            client.post(
                "/v1/coach/sessions/action",
                json={"op": "start", "workspace_id": workspace_id, "workspace_name": "fsrs-preserve"},
            ).status_code
            == 200
        )

        first = _record_first_turn(runtime, workspace_id)
        assert first
        concept = first[0]["concept"]

        structured = runtime.memory_service._structured_for(workspace_id)
        scheduler = runtime.memory_service._review_scheduler

        mastery = structured._mastery[concept]
        for _ in range(2):
            mastery = scheduler.process_mastery_review(mastery, ReviewRating.GOOD)
            structured._mastery[concept] = mastery
        assert mastery.fsrs_state == "review"
        assert mastery.fsrs_reps == 2

        # schedule_mastery_review mutates the record in place, so the values have
        # to be captured before the bridge runs for the assertions to mean anything.
        expected = {
            "state": mastery.fsrs_state,
            "reps": mastery.fsrs_reps,
            "step": mastery.fsrs_step,
            "stability": mastery.fsrs_stability,
            "difficulty": mastery.fsrs_difficulty,
            "last_review_at": mastery.fsrs_last_review_at,
        }
        scheduled_before = mastery.next_review_at
        assert scheduled_before is not None

        second = runtime.memory_service.record_chat_demonstrated_concepts(
            workspace_id,
            user_message="再举个例子说明缩放点积注意力",
            reply_content=FOLLOWUP,
            turn_key="turn-2",
            scenario="general",
            active_focus="缩放点积注意力",
            response_language="zh",
        )
        assert second

        after = structured._mastery[concept]
        assert after.fsrs_state == expected["state"]
        assert after.fsrs_reps == expected["reps"]
        assert after.fsrs_step == expected["step"]
        assert after.fsrs_stability == expected["stability"]
        assert after.fsrs_difficulty == expected["difficulty"]
        assert after.fsrs_last_review_at == expected["last_review_at"]
        # The bridge still re-queues the concept sooner than the model had planned.
        assert after.next_review_at is not None
        assert after.next_review_at < scheduled_before

        reviewed = scheduler.process_mastery_review(after, ReviewRating.GOOD)
        assert reviewed.fsrs_state == "review"
        assert reviewed.fsrs_interval >= 1
        assert reviewed.fsrs_reps == 3


def test_chat_bridge_still_initializes_a_brand_new_concept(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        workspace_id = "ws-fsrs-fresh"
        assert (
            client.post(
                "/v1/coach/sessions/action",
                json={"op": "start", "workspace_id": workspace_id, "workspace_name": "fsrs-fresh"},
            ).status_code
            == 200
        )

        first = _record_first_turn(runtime, workspace_id)
        assert first
        concept = first[0]["concept"]

        mastery = runtime.memory_service._structured_for(workspace_id)._mastery[concept]
        assert mastery.fsrs_state == "new"
        assert mastery.fsrs_reps == 0
        assert mastery.fsrs_stability == 0.0
        assert mastery.review_source == "fsrs"
