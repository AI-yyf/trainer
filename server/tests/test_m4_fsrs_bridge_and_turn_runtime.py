"""M4 regression tests: FSRS closure, cross-domain chat-to-review bridge,
unified TurnRuntime, 1-call latency, cost_ledger stream parity, natural pedagogy,
and contextual proactive timing.
"""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI

from app.api.router_domains.context import RouterDomainContext
from app.api.router_domains.provider_recovery import ProviderRecoveryDomainMixin
from app.api.runtime import TrainerRuntime
from app.core.event_ledger import EVENT_COACH_TURN_RECORDED, EVENT_REVIEW_SCHEDULED
from app.core.models import (
    CoachTurnSummary,
    TurnRequest,
    UserProfile,
)
from app.llm.provider_service import ProviderService
from app.memory.models import MasteryRecord
from app.memory.proactive_budget import decide_proactive_timing
from app.memory.review_scheduler import ReviewScheduler
from app.memory.structured_memory_service import StructuredMemoryService
from tests.client_fixtures import build_client


def _runtime(client) -> TrainerRuntime:
    app = client.app
    assert isinstance(app, FastAPI)
    return app.state.runtime


def test_fsrs_schedule_initializes_missing_mastery_and_bridges_due_reviews() -> None:
    svc = StructuredMemoryService()
    svc.update_workspace(workspace_id="ws-fsrs", user_id="u-1")
    due_at = datetime.now(UTC) + timedelta(hours=6)

    created = svc.schedule_mastery_review(
        "Binary Search Bounds",
        next_review_at=due_at,
        fsrs_state="new",
        reps=0,
    )
    assert created is not None
    assert created.score == 0.0
    assert created.confidence == 0.0
    assert created.review_source == "fsrs"

    svc.update_workspace(
        latest_training_fsrs_states={
            "card-1": {
                "concept_id": "binary_search_bounds",
                "concept": "Binary Search Bounds",
                "focus_area": "Binary Search Bounds",
                "next_due_at": due_at.isoformat(),
                "fsrs_state": "review",
            }
        },
        pending_verification_concepts={
            "scaled dot product": {
                "concept": "Scaled Dot-Product Attention",
                "concept_key": "scaled dot product",
                "domain_kind": "math_theory",
                "assistance_level": "demonstrated",
                "independent_verified": False,
                "demonstrated_view_count": 1,
                "task_hint": "Derive Var(Q*K)=d_k without peeking.",
                "next_review_at": due_at.isoformat(),
            }
        },
    )
    snap = svc.snapshot()

    scheduler = ReviewScheduler()
    items = scheduler.derive_due_reviews(
        plan=None,
        lane_snapshot=snap,
        weakness_records=[],
    )
    concepts = [item.concept for item in items]
    # Binary Search Bounds from mastery + latest_training_fsrs_states must dedup into 1 item.
    bs_matches = [c for c in concepts if "binary" in c.lower()]
    assert len(bs_matches) == 1
    assert any("Scaled Dot-Product Attention" == c for c in concepts)


def test_chat_review_bridge_cross_domain_idempotent_and_no_mastery_inflation(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        ws_id = "ws-bridge"
        start_res = client.post(
            "/session/start",
            json={"workspace_id": ws_id, "workspace_name": "transformer-study"},
        )
        assert start_res.status_code == 200

        # 1. Chinese math derivation turn
        recorded_math = runtime.memory_service.record_chat_demonstrated_concepts(
            ws_id,
            user_message="请推导一下为什么缩放点积注意力要除以 sqrt(d_k)，即 Var(Q·K) = d_k",
            reply_content=(
                "假设查询向量 `Q` 与键向量 `K` 的各个分量均独立同分布，期望为 0、方差为 1：\n"
                "$$\\operatorname{Var}(Q \\cdot K) = \\sum_{i=1}^{d_k} \\operatorname{Var}(q_i k_i) = d_k$$\n"
                "如果不除以 $\\sqrt{d_k}$，当维数较大时点积方差会线性放大，导致 Softmax 进入梯度极小的饱和区。"
            ),
            turn_key="turn-math-1",
            scenario="general",
            active_focus="缩放点积注意力",
            response_language="zh",
        )
        assert recorded_math
        assert recorded_math[0]["domain_kind"] == "math_theory"
        assert recorded_math[0]["assistance_level"] == "demonstrated"
        assert recorded_math[0]["independent_verified"] is False
        assert recorded_math[0]["demonstrated_view_count"] == 1
        assert "推导" in recorded_math[0]["task_hint"]

        # Replaying the exact same turn_key is strictly idempotent.
        replay_math = runtime.memory_service.record_chat_demonstrated_concepts(
            ws_id,
            user_message="请推导一下为什么缩放点积注意力要除以 sqrt(d_k)",
            reply_content=(
                "$$\\operatorname{Var}(Q \\cdot K) = d_k$$\n"
                "如果不除以 $\\sqrt{d_k}$，Softmax 会饱和，详细说明如下……"
            ),
            turn_key="turn-math-1",
            scenario="general",
            active_focus="缩放点积注意力",
            response_language="zh",
        )
        assert replay_math[0]["demonstrated_view_count"] == 1

        # Second distinct explanation turn increments view count without inflating mastery or minting cards.
        second_math = runtime.memory_service.record_chat_demonstrated_concepts(
            ws_id,
            user_message="再举个例子说明缩放点积注意力",
            reply_content=(
                "$$\\operatorname{Var}(Q \\cdot K) = d_k$$\n"
                "当 $d_k = 512$ 时标准差是 $22.6$，权重几乎全集中在最大值上。"
            ),
            turn_key="turn-math-2",
            scenario="general",
            active_focus="缩放点积注意力",
            response_language="zh",
        )
        assert second_math[0]["demonstrated_view_count"] == 2

        # Closed-book assessment must NOT mint chat-demonstrated pending concepts.
        closed = runtime.memory_service.record_chat_demonstrated_concepts(
            ws_id,
            user_message="闭卷默写梯度公式",
            reply_content="请先不要看笔记，尝试写出 `Softmax` 梯度。",
            turn_key="turn-cb-1",
            closed_book=True,
        )
        assert closed == []

        # Already mastered concepts (>=0.72 score & confidence) must be skipped.
        structured = runtime.memory_service._structured_for(ws_id)
        structured._mastery["lrucache"] = MasteryRecord(
            concept="LRUCache",
            score=0.85,
            confidence=0.90,
        )
        runtime.memory_service._persist_structured(ws_id)
        skipped = runtime.memory_service.record_chat_demonstrated_concepts(
            ws_id,
            user_message="解释 LRUCache 的复杂度",
            reply_content="```python\nclass LRUCache:\n    pass\n```\n`LRUCache` 使用哈希表与双向链表实现 O(1) 访问与淘汰。",
            turn_key="turn-mastered-1",
            active_focus="LRUCache",
        )
        assert all(item["concept"].lower() != "lrucache" for item in skipped)

        snap = runtime.memory_service.snapshot(ws_id)
        assert snap.training_card_candidates == []
        # Mastery for the unverified math concept stays at 0.0.
        math_mastery = [
            m for m in structured._mastery.values() if "缩放点积注意力" in m.concept
        ]
        assert math_mastery and math_mastery[0].score == 0.0
        assert runtime.event_ledger is not None
        assert (
            runtime.event_ledger.count(
                event_type=EVENT_REVIEW_SCHEDULED,
                project_id=ws_id,
            )
            >= 1
        )


def test_turn_grounding_defaults_zero_llm_retries_and_trims_deterministically(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        domain = RouterDomainContext(runtime)

        calls: list[str] = []

        async def _fail_if_called(**_kwargs):
            calls.append("called")
            return "regenerated"

        coach_turn: dict[str, object] = {
            "coach_turn": CoachTurnSummary(
                scenario="debug_loop",
                learner_signal="steady",
                summary="Checked loop.",
                next_step="Trace `row`.\nThen inspect `missing_fn_xyz()`.",
                requires_confirmation=False,
            )
        }
        req = TurnRequest(
            workspace_id="ws-ground",
            session_id="s-ground",
            message="Why does row mutate?",
            intent="coach",
        )
        provider = ProviderService()
        with patch.object(domain, "request_grounding_regeneration", _fail_if_called):
            decision = asyncio.run(
                domain.resolve_turn_grounding_async(
                    coach_turn_payload=coach_turn,
                    reply_content="Let's trace `row` directly in Python.",
                    request=req,
                    agent_meta={"agentic": False, "stop_reason": "completed"},
                    history_text="",
                    coaching_service=provider,
                )
            )
        assert calls == []
        assert decision.grounded is True or decision.corrected_next_step is not None


def test_sync_and_stream_turns_use_single_llm_call_log_cost_and_populate_bridge(
    tmp_path: Path,
) -> None:
    sync_calls: list[str] = []
    stream_calls: list[str] = []
    stream_finalize_calls: list[str] = []

    explanation = (
        "缩放点积注意力中，为了避免方差随维度 `d_k` 增大导致 Softmax 梯度消失，"
        "我们需要把点积结果除以 $\\sqrt{d_k}$。当各分量独立同分布且方差为 1 时，"
        "$$\n\\operatorname{Var}(Q \\cdot K) = \\sum_{i=1}^{d_k} q_i k_i = d_k\n$$\n"
        "因此除以 $\\sqrt{d_k}$ 能让输出的方差稳定在 1 附近。"
    )

    async def _fake_sync_reply(self, profile, message, *args, **kwargs) -> str:
        del self, profile, args, kwargs
        sync_calls.append(message)
        return explanation

    async def _fake_stream_reply(self, profile, message, *args, **kwargs):
        del profile, args, kwargs
        stream_calls.append(message)
        yield {"type": "text", "delta": explanation, "safe_to_stream": True}
        yield {
            "type": "final",
            "content": explanation,
            "summary": "Explained attention scaling variance.",
            "next_step": "Derive the softmax Jacobian on your own.",
            "stop_reason": "completed",
            "visible_finalized": True,
            "token_usage": {
                "estimate": "chars/4",
                "prompt_tokens_estimate": 42,
                "reply_tokens_estimate": 88,
                "tool_call_count": 0,
            },
        }

    def _spy_finalize(self, raw_reply: str, **kwargs) -> str:
        del self, kwargs
        stream_finalize_calls.append(raw_reply)
        return raw_reply

    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        ws_id = "ws-turn-runtime"
        start_sync = client.post(
            "/session/start",
            json={"workspace_id": ws_id, "workspace_name": "dl-notes"},
        )
        assert start_sync.status_code == 200
        sync_session_id = start_sync.json()["session_id"]

        with (
            patch.object(
                ProviderRecoveryDomainMixin,
                "provider_is_live_usable",
                return_value=True,
            ),
            patch.object(ProviderService, "has_usable_credential", return_value=True),
            patch.object(ProviderService, "coaching_reply", _fake_sync_reply),
        ):
            res_sync = client.post(
                "/session/message",
                json={
                    "workspace_id": ws_id,
                    "session_id": sync_session_id,
                    "request_id": "req-sync-1",
                    "message": "解释缩放点积注意力为什么除以 sqrt(d_k)",
                    "response_language": "zh",
                },
            )
        assert res_sync.status_code == 200
        assert len(sync_calls) == 1

        # Verify sync turn recorded cost entry, turn event, and pending verification concept.
        assert runtime.cost_ledger is not None
        ledger_dir = runtime.cost_ledger._storage_dir
        cost_files = list(Path(ledger_dir).glob("*.jsonl"))
        assert cost_files
        sync_entries = [
            json.loads(line)
            for p in cost_files
            for line in p.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        assert any(e.get("session_id") == sync_session_id for e in sync_entries)

        snap_after_sync = runtime.memory_service.snapshot(ws_id)
        assert snap_after_sync.workspace.get("pending_verification_concepts")
        assert snap_after_sync.training_card_candidates == []

        # Stream turn parity check: single LLM call + zero double finalization + cost entry
        ws_stream = "ws-turn-stream"
        start_stream = client.post(
            "/session/start",
            json={"workspace_id": ws_stream, "workspace_name": "dl-notes"},
        )
        assert start_stream.status_code == 200
        stream_session_id = start_stream.json()["session_id"]
        with (
            patch.object(
                ProviderRecoveryDomainMixin,
                "provider_is_live_usable",
                return_value=True,
            ),
            patch.object(
                ProviderRecoveryDomainMixin,
                "ensure_streaming_ready",
                return_value=None,
            ),
            patch(
                "app.api.routes.core_streaming._resolve_agent_loop_enabled",
                return_value=True,
            ),
            patch.object(ProviderService, "has_usable_credential", return_value=True),
            patch.object(ProviderService, "coaching_reply_agentic_stream", _fake_stream_reply),
            patch.object(ProviderService, "finalize_coaching_reply", _spy_finalize),
        ):
            with client.stream(
                "POST",
                "/session/message/stream",
                json={
                    "workspace_id": ws_stream,
                    "session_id": stream_session_id,
                    "request_id": "req-stream-1",
                    "stream_id": "str-1",
                    "message": "解释缩放点积注意力为什么除以 sqrt(d_k)",
                    "response_language": "zh",
                },
            ) as stream_res:
                assert stream_res.status_code == 200
                body = "".join(stream_res.iter_text())
        assert "complete" in body
        assert len(stream_calls) == 1
        assert stream_finalize_calls == []  # No double finalization when visible_finalized=True

        all_cost_entries = [
            json.loads(line)
            for p in Path(ledger_dir).glob("*.jsonl")
            for line in p.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        stream_costs = [e for e in all_cost_entries if e.get("session_id") == stream_session_id]
        assert len(stream_costs) == 1
        assert stream_costs[0]["reply_tokens_estimate"] == 88
        assert runtime.event_ledger is not None
        assert (
            runtime.event_ledger.count(
                event_type=EVENT_COACH_TURN_RECORDED,
                project_id=ws_stream,
            )
            >= 1
        )
        assert runtime.memory_service.snapshot(ws_stream).workspace.get(
            "pending_verification_concepts"
        )


def test_proactive_timing_six_regimes_and_natural_pedagogy() -> None:
    assert (
        decide_proactive_timing(
            repeated_error_count=2,
            repeated_error_concept="closure_capture",
            actively_coding=True,
        ).action
        == "targeted_explain"
    )
    assert decide_proactive_timing(active_view="resources", is_reading_source=True).action == "quiet_prep"
    assert decide_proactive_timing(actively_coding=True).action == "stay_quiet"
    assert decide_proactive_timing(hours_since_last_turn=14.0).action == "natural_continue"
    assert decide_proactive_timing(stage_completed=True).action == "propose_recap"
    assert (
        decide_proactive_timing(
            demonstrated_view_count=2,
            unverified_concept="binary_search",
        ).action
        == "offer_independent_check"
    )
    assert decide_proactive_timing().action == "idle"

    # Substantive explanation should stay clean without mechanical template suffixes.
    provider = ProviderService()
    profile = UserProfile(target_project="demo")
    substantive = (
        "我们先从不变式理解二分查找：`left` 左侧永远严格小于目标，`right` 右侧满足 >= 目标：\n"
        "```python\ndef lower_bound(nums: list[int], target: int) -> int:\n"
        "    lo, hi = 0, len(nums)\n"
        "    while lo < hi:\n"
        "        mid = (lo + hi) // 2\n"
        "        if nums[mid] < target:\n"
        "            lo = mid + 1\n"
        "        else:\n"
        "            hi = mid\n"
        "    return lo\n```\n"
        "每次循环都会把区间严格缩小一半，因此必然终止且边界不会漏解。"
    )
    structured = provider.finalize_coaching_reply(
        substantive,
        profile=profile,
        message="请帮我讲懂二分查找边界写法并给出完整代码",
        response_language="zh",
        coach_context={"scenario": "general", "active_view": "coach"},
    )
    assert "```python" in structured
    assert "下一步" not in structured
    assert "Next step" not in structured
