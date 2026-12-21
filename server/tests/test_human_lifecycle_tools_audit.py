"""Real-human mine-sweep regressions for Coach lifecycle tools & Browser Side Panel parity."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from app.api.router_support import _resolve_agent_loop_enabled
from app.core.config import Settings
from app.core.models import (
    ActiveCardSelectionResult,
    CapabilityFlags,
    LearningPlan,
    PlanStage,
    ProviderConfig,
    SessionMessageRequest,
    TrainingCardCandidateSnapshot,
)
from app.features.learning.memory.models import MasteryRecord, WeaknessRecord
from app.features.v1_provider_meta import (
    redacted_workspace_provider_summary as _redacted_workspace_provider,
)
from app.llm.agent_tool_context import _build_agent_tool_context_extra
from app.llm.learning_intent_cues import (
    learning_task_action_label,
    message_requests_formal_plan_creation,
)
from app.llm.prompts import build_static_coaching_prefix
from app.llm.provider_service import ProviderService
from app.llm.tool_handlers.learning_lifecycle import LEARNING_LIFECYCLE_ACTIONS
from app.llm.tool_primitives import build_orthogonal_primitive_tools
from app.llm.tools import ToolContext, build_default_tool_registry
from app.main import create_app


def _make_client(tmp_path: Path) -> TestClient:
    app = create_app(Settings(data_dir=tmp_path / "trainer_data"))
    return TestClient(app)


def _rt(client: TestClient) -> Any:
    return cast("Any", client.app).state.runtime


def _pair_browser(client: TestClient, workspace_id: str) -> str:
    reg = client.post("/v1/browser-bridge/action", json={"op": "pair_code", "code": "135790", "expires_in": 600, "workspace_id": workspace_id})
    assert reg.status_code == 200, reg.text
    paired = client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": "135790"})
    assert paired.status_code == 200, paired.text
    return str(paired.json()["credential"])


def _seed_unverified_tool_provider(runtime: Any) -> ProviderService:
    provider = ProviderConfig(
        name="Human Relay", baseUrl="https://relay.example.com/v1", apiKeyRef="trainer.human-audit",
        model="gpt-4o", protocol="openai_chat_completions_compatible",
        capabilities=CapabilityFlags(chat=True, responses=True, tools=True, streaming=True),
    )
    service = ProviderService(config=provider, api_key="sk-human-audit")
    runtime.provider_config, runtime.provider_api_key, runtime.provider_service = provider, "sk-human-audit", service
    runtime.provider_service_cache.clear()
    runtime.mark_provider_live_turn_succeeded(service)
    return service


def _seed_full_learning_state(runtime: Any, workspace_id: str, project_root: Path) -> tuple[LearningPlan, str]:
    project_root.mkdir(parents=True, exist_ok=True)
    (project_root / "app.py").write_text("x = 1\n", encoding="utf-8")
    runtime.register_workspace_path(workspace_id, str(project_root))
    lib_root = Path(runtime.sandbox_service.ensure_operation_root(workspace_id)).resolve()
    (lib_root / "my_note.md").write_text("# Keep Me\nImportant notes.\n", encoding="utf-8")
    plan = LearningPlan.model_validate({
        "id": f"plan-{workspace_id}", "workspace_id": workspace_id, "title": "旧学习计划",
        "current_step": "Stage 1", "current_stage_id": "stage-1", "why_now": "Old plan",
        "stages": [
            PlanStage(id="stage-1", title="阶段一：基础", goal="理解概念", status="active", outcomes=["掌握基础"]).model_dump(),
            PlanStage(id="stage-2", title="阶段二：进阶", goal="综合练习", status="pending", outcomes=["独立实现"]).model_dump(),
        ],
    })
    runtime.repository.save_plan(workspace_id, plan)
    runtime.memory_service.bind_explicit_generated_plan(workspace_id, plan)
    card1 = TrainingCardCandidateSnapshot.model_validate({
        "card_id": f"card-flash-{workspace_id}", "title": "不合理的复习卡", "prompt": "什么是状态机？",
        "expected_answer": "状态与转移",
        "card_type": "flash", "status": "active", "review_state": "saved", "concept": "state-machine", "focus_area": "state-machine",
    })
    card2 = TrainingCardCandidateSnapshot.model_validate({
        "card_id": f"card-practice-{workspace_id}", "title": "不合理的练习卡", "prompt": "实现一个状态机",
        "card_type": "practice", "status": "candidate", "review_state": "pending", "concept": "fsm-impl", "focus_area": "fsm-impl",
    })
    runtime.memory_service.upsert_card(workspace_id, card1)
    runtime.memory_service.upsert_card(workspace_id, card2)
    runtime.memory_service.persist_active_card_selection(
        workspace_id,
        ActiveCardSelectionResult(selected_card_id=card1.card_id, selected_card=card1),
    )
    structured = runtime.memory_service._structured_for(workspace_id)
    now = datetime.now(timezone.utc)
    structured._weaknesses["state-machine"] = WeaknessRecord(
        concept="state-machine", reason="Confused transitions", severity=3, next_review_at=now - timedelta(hours=2),
    )
    structured._mastery["state-machine"] = MasteryRecord(
        concept="state-machine", score=0.72, confidence=0.8, review_source="fsrs",
        next_review_at=now - timedelta(hours=1), fsrs_due=now - timedelta(hours=1),
    )
    structured.update_workspace(
        latest_training_fsrs_states={card1.card_id: {"concept": "state-machine", "next_due_at": (now - timedelta(hours=1)).isoformat()}},
        pending_verification_concepts={"fsm": {"concept": "fsm", "next_review_at": (now - timedelta(hours=1)).isoformat()}},
    )
    runtime.memory_service._persist_structured(workspace_id)
    runtime.memory_service._invalidate_snapshot_cache()
    return plan, card1.card_id


def test_screenshot_prompt_never_strips_tools_and_enables_agent_loop(tmp_path: Path) -> None:
    prompt = "我需要你清理掉目前的计划和训练内容 都不合理"
    with _make_client(tmp_path) as client:
        service = _seed_unverified_tool_provider(_rt(client))
        cf: dict[str, Any] = {"path": "app.py", "language_id": "python", "content": "def f(): return x\n", "diagnostics": ["NameError: name 'x' is not defined"]}
        req = SessionMessageRequest.model_validate({"session_id": "sess-diag", "workspace_id": "ws-diag", "message": prompt, "response_language": "zh-CN", "current_file": cf})
        assert _resolve_agent_loop_enabled(req, service) is True
        extra = _build_agent_tool_context_extra(coach_context={"active_view": "coach"}, attachment_delivery={}, answer_mode="auto", current_file=cf, learner_message=prompt)
        assert extra.get("tool_free_fast_lane") is not True and "manage_learning_task" in extra["allowed_tool_names"]


def test_screenshot_bug_end_to_end_vscode_and_browser_stream_wipe_state_cleanly(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    prompt = "我需要你清理掉目前的计划和训练内容 都不合理"

    async def _scripted_agent_stream(self: ProviderService, *args: Any, **kwargs: Any):
        coach_ctx = kwargs.get("coach_context") or {}
        registry = build_default_tool_registry()
        context = ToolContext(runtime=runtime, workspace_id=str(coach_ctx.get("workspace_id") or active_ws[0]), session_id=str(coach_ctx.get("session_id") or ""), response_language=str(kwargs.get("response_language") or "zh-CN"), extra=dict(coach_ctx) if isinstance(coach_ctx, dict) else {})
        call_args = {"action": "clear_learning_state", "reason": "learner_requested_reset"}
        yield {"type": "tool_call", "id": "call-clear-1", "name": "manage_learning_task", "arguments": call_args}
        result = await registry.invoke(context, "manage_learning_task", call_args)
        yield {"type": "tool_result", "id": "call-clear-1", "name": "manage_learning_task", "ok": bool(result.get("ok")), "result": result}
        reply_text = str(result.get("summary") or "已清理当前计划和训练内容。")
        yield {"type": "text", "delta": reply_text}
        yield {"type": "final", "content": reply_text, "stop_reason": "completed", "steps": [{"tool_results": [{"name": "manage_learning_task", "result": result}]}]}

    active_ws: list[str] = [""]
    monkeypatch.setattr(ProviderService, "coaching_reply_agentic_stream", _scripted_agent_stream)
    with _make_client(tmp_path) as client:
        runtime = _rt(client)
        _seed_unverified_tool_provider(runtime)
        for ws_id, via_browser in (("ws-vscode-clear", False), ("trainer-browser-personal", True)):
            active_ws[0] = ws_id
            project_root = tmp_path / f"proj-{ws_id}"
            _seed_full_learning_state(runtime, ws_id, project_root)
            lib_note = Path(runtime.sandbox_service.ensure_operation_root(ws_id)).resolve() / "my_note.md"
            if via_browser:
                headers = {"Authorization": f"Bearer {_pair_browser(client, ws_id)}"}
                boot = client.get("/v1/coach/snapshot?view=bootstrap", headers=headers)
                assert boot.status_code == 200, boot.text
                session_id = str(boot.json()["session_id"])
                with client.stream("POST", "/v1/coach/messages/stream", headers=headers, json={"session_id": session_id, "message": prompt, "response_language": "zh-CN"}) as res:
                    assert res.status_code == 200
                    raw = b"".join(res.iter_bytes()).decode("utf-8", errors="replace")
            else:
                started = client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws_id, "workspace_name": "VS Code"})
                assert started.status_code == 200, started.text
                session_id = str(started.json()["session_id"])
                with client.stream("POST", "/v1/coach/messages/stream", json={"mode": "message", "session_id": session_id, "workspace_id": ws_id, "message": prompt, "response_language": "zh-CN", "current_file": {"path": "app.py", "language_id": "python", "content": "x = 1\n", "diagnostics": ["err"]}}) as res:
                    assert res.status_code == 200
                    raw = b"".join(res.iter_bytes()).decode("utf-8", errors="replace")
            assert "清理计划与训练内容" in raw and "学习管理写入接口" not in raw and "已清理当前学习计划" in raw
            snap = client.get("/v1/coach/snapshot", params={"view": "snapshot", "workspace_id": ws_id, "session_id": session_id, "fields": "full"})
            assert snap.status_code == 200, snap.text
            s = snap.json()["snapshot"]
            assert s["plan"] is None and s["current_task"] is None
            assert s["memory"]["training_card_candidates"] == [] and s["memory"]["due_reviews"] == []
            assert s["memory"]["active_training_card_routing"] is None and s["memory"]["flash_deck"] is None
            assert runtime.repository.get_latest_plan(ws_id) is None
            assert runtime.memory_service._structured_for(ws_id)._mastery["state-machine"].score == 0.72
            assert (project_root / "app.py").read_text(encoding="utf-8") == "x = 1\n"
            assert lib_note.read_text(encoding="utf-8") == "# Keep Me\nImportant notes.\n"


@pytest.mark.asyncio
async def test_granular_lifecycle_tools_isolation_and_browse_only_safety(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        runtime = _rt(client)
        ws_a, ws_b = "ws-life-a", "ws-life-b"
        _seed_full_learning_state(runtime, ws_a, tmp_path / "proj-a")
        registry = build_default_tool_registry()
        # Note: NO live_formal_plan_for_task_mint flag + pressure_blocks=True -> lifecycle actions MUST still work.
        ctx_a = ToolContext(
            runtime=runtime,
            workspace_id=ws_a,
            session_id="sess-a",
            response_language="zh-CN",
            extra={"pressure_blocks_live_object_mint": True},
        )

        # 1. Remove one stage, keep stage-1.
        rm_stage = await registry.invoke(ctx_a, "manage_learning_task", {"action": "clear_plan", "stage_id": "stage-2"})
        assert rm_stage["ok"] is True
        assert rm_stage["remaining_stages"] == 1
        assert len(runtime.repository.get_latest_plan(ws_a).stages) == 1

        # 2. Archive active card without explicit card_id, and skip draft candidate card.
        arc = await registry.invoke(ctx_a, "manage_learning_task", {"action": "archive_card"})
        assert arc["ok"] is True and arc["status"] == "archived"
        skp = await registry.invoke(ctx_a, "manage_learning_task", {"action": "skip_card", "card_id": f"card-practice-{ws_a}"})
        assert skp["ok"] is True and skp["status"] == "skipped"

        # 3. Clear due reviews while keeping the active plan + mastery score.
        clr_rev = await registry.invoke(ctx_a, "manage_learning_task", {"action": "clear_reviews"})
        assert clr_rev["ok"] is True
        assert runtime.memory_service.snapshot(ws_a).due_reviews == []
        assert runtime.repository.get_latest_plan(ws_a) is not None

        # 4. Update & clear goal (verifying natural_language_goal & focus_area schema fields too).
        ug1 = await registry.invoke(ctx_a, "manage_learning_task", {"action": "update_goal", "natural_language_goal": "掌握状态机测试"})
        assert ug1["ok"] is True and runtime.goals().current(ws_a).title == "掌握状态机测试"
        ug2 = await registry.invoke(ctx_a, "manage_learning_task", {"action": "update_goal", "focus_area": "并发状态机"})
        assert ug2["ok"] is True and runtime.goals().current(ws_a).title == "并发状态机"
        cg = await registry.invoke(ctx_a, "manage_learning_task", {"action": "clear_goal"})
        assert cg["ok"] is True and runtime.goals().current(ws_a) is None

        # 5. Honest 1-Glance receipt when clearing without a plan vs already empty.
        runtime.memory_service.clear_workspace_plan(ws_a, reason="prep", delete_persisted=True)
        no_plan_clear = await registry.invoke(ctx_a, "manage_learning_task", {"action": "clear_learning_state"})
        assert no_plan_clear["ok"] is True and "当前学习计划" not in no_plan_clear["summary"]
        empty_clear = await registry.invoke(ctx_a, "manage_learning_task", {"action": "clear_learning_state"})
        assert empty_clear["ok"] is True and empty_clear.get("already_empty") is True and "干净状态" in empty_clear["summary"]

        # 6. Forget personal memory with strict cross-project isolation.
        mem_global = runtime.memory_service.remember_personal_memory(kind="preference", title="全局偏好", content="喜欢先看反例", scope="global")
        mem_b = runtime.memory_service.remember_personal_memory(kind="preference", title="项目B偏好", content="B项目专用", scope=f"project:{ws_b}")
        assert (await registry.invoke(ctx_a, "manage_learning_task", {"action": "forget_memory", "memory_id": mem_b.id}))["ok"] is False

        # 7. Browse-only workspace: project write calmly blocked (zero jargon), global forget_memory still allowed!
        runtime.set_workspace_admission_mode(ws_a, "browse")
        blocked = await registry.invoke(ctx_a, "manage_learning_task", {"action": "clear_learning_state"})
        assert blocked["ok"] is False and blocked.get("blocked") is True and "只读浏览模式" in blocked["message"] and "学习管理写入接口" not in blocked["message"]
        forgot_global = await registry.invoke(ctx_a, "manage_learning_task", {"action": "forget_memory", "query": "反例"})
        assert forgot_global["ok"] is True and forgot_global["memory_id"] == mem_global.id


def test_stage_removal_and_same_turn_clear_plus_remake_preserve_snapshot_plan(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    mode = ["stage_remove"]

    async def _scripted_stream(self: ProviderService, *args: Any, **kwargs: Any):
        coach_ctx = kwargs.get("coach_context") or {}
        registry = build_default_tool_registry()
        ws = str(coach_ctx.get("workspace_id") or active_ws[0])
        ctx = ToolContext(runtime=runtime, workspace_id=ws, session_id=str(coach_ctx.get("session_id") or ""), response_language="zh-CN", extra=dict(coach_ctx))
        if mode[0] == "stage_remove":
            c_args = {"action": "clear_plan", "stage_id": "stage-2"}
            yield {"type": "tool_call", "id": "c-rm", "name": "manage_learning_task", "arguments": c_args}
            res = await registry.invoke(ctx, "manage_learning_task", c_args)
            yield {"type": "tool_result", "id": "c-rm", "name": "manage_learning_task", "ok": bool(res.get("ok")), "result": res}
            yield {"type": "text", "delta": str(res["summary"])}
            yield {"type": "final", "content": str(res["summary"]), "stop_reason": "completed", "steps": [{"tool_results": [{"name": "manage_learning_task", "result": res}]}]}
            return
        clr_args = {"action": "clear_learning_state", "reason": "remake"}
        yield {"type": "tool_call", "id": "c-1", "name": "manage_learning_task", "arguments": clr_args}
        r1 = await registry.invoke(ctx, "manage_learning_task", clr_args)
        yield {"type": "tool_result", "id": "c-1", "name": "manage_learning_task", "ok": bool(r1.get("ok")), "result": r1}
        new_plan_args = {
            "title": "全新学习计划",
            "summary": "按新目标重新规划",
            "why_now": "按新目标重排",
            "stages": [{"id": "new-s1", "title": "新阶段一", "goal": "打牢基础", "outcomes": ["完成练习"]}],
        }
        yield {"type": "tool_call", "id": "c-2", "name": "save_formal_plan", "arguments": new_plan_args}
        r2 = await registry.invoke(ctx, "save_formal_plan", new_plan_args)
        assert r2.get("ok") is True, r2
        yield {"type": "tool_result", "id": "c-2", "name": "save_formal_plan", "ok": bool(r2.get("ok")), "result": r2}
        yield {"type": "text", "delta": "已清理旧计划并保存全新学习计划。"}
        yield {"type": "final", "content": "已清理旧计划并保存全新学习计划。", "stop_reason": "completed", "steps": [{"tool_results": [{"name": "manage_learning_task", "result": r1}, {"name": "save_formal_plan", "result": r2}]}]}

    active_ws = [""]
    monkeypatch.setattr(ProviderService, "coaching_reply_agentic_stream", _scripted_stream)
    with _make_client(tmp_path) as client:
        runtime = _rt(client)
        _seed_unverified_tool_provider(runtime)
        ws = "ws-stage-and-remake"
        active_ws[0] = ws
        _seed_full_learning_state(runtime, ws, tmp_path / "proj-remake")
        sid = str(client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws, "workspace_name": "Remake"}).json()["session_id"])

        with client.stream("POST", "/v1/coach/messages/stream", json={"mode": "message", "session_id": sid, "workspace_id": ws, "message": "删掉阶段二", "response_language": "zh-CN"}) as res:
            assert res.status_code == 200 and b"".join(res.iter_bytes())
        snap1 = client.get("/v1/coach/snapshot", params={"view": "snapshot", "workspace_id": ws, "session_id": sid, "fields": "full"}).json()["snapshot"]
        assert snap1["plan"] is not None and [st["id"] for st in snap1["plan"]["stages"]] == ["stage-1"]

        mode[0] = "clear_and_remake"
        with client.stream("POST", "/v1/coach/messages/stream", json={"mode": "message", "session_id": sid, "workspace_id": ws, "message": "清理掉旧计划，帮我重新制定一个新学习计划", "response_language": "zh-CN"}) as res:
            assert res.status_code == 200 and b"".join(res.iter_bytes())
        snap2 = client.get("/v1/coach/snapshot", params={"view": "snapshot", "workspace_id": ws, "session_id": sid, "fields": "full"}).json()["snapshot"]
        assert snap2["plan"] is not None and snap2["plan"]["title"] == "全新学习计划"


def test_host_and_browser_chat_parity_routes_and_edge_cases(tmp_path: Path) -> None:
    with _make_client(tmp_path) as client:
        runtime = _rt(client)
        ws = "ws-browser-parity"
        _, card_id = _seed_full_learning_state(runtime, ws, tmp_path / "proj-parity")
        headers = {"Authorization": f"Bearer {_pair_browser(client, ws)}"}
        ollama = ProviderConfig(name="Ollama", baseUrl="http://127.0.0.1:11434/v1", apiKeyRef="", model="qwen2.5:7b", credentialMode="local_no_auth", capabilities=CapabilityFlags(chat=True, tools=True, streaming=True))
        runtime.provider_config, runtime.provider_api_key, runtime.provider_service = ollama, "", ProviderService(config=ollama, api_key="")
        assert _redacted_workspace_provider(runtime, ws)["configured"] is True

        ans = client.post("/v1/learning/training/cards", headers=headers, json={"op": "flashcard_answer", "card_id": card_id, "learner_answer": "状态与转移", "rating": "easy"})
        assert ans.status_code == 200 and isinstance(ans.json().get("feedback"), dict)
        adjust = client.post("/v1/learning/training/cards", headers=headers, json={"op": "flashcard_answer", "card_id": card_id, "rating": "hard"})
        assert adjust.status_code == 200 and (adjust.json().get("rating_adjusted") is True or adjust.json().get("recall_evidence") is not None)
        for body in (
            {"op": "importance", "card_id": card_id, "important": True},
            {"op": "priority", "card_id": card_id, "priority": 2},
            {"op": "clear_reviews"},
            {"op": "reset_training", "include_reviews": True},
        ):
            assert client.post("/v1/learning/training/cards", headers=headers, json=body).status_code == 200
        assert client.post("/v1/learning/reviews/action", headers=headers, json={"concept": "state-machine", "action": "snooze"}).status_code == 200
        clr_plan = client.post("/v1/learning/plan/action", headers=headers, json={"op": "clear", "reason": "ui_clear"})
        assert clr_plan.status_code == 200 and clr_plan.json()["snapshot"]["plan"] is None
        assert client.get("/v1/learning/user?section=soul", headers=headers).status_code == 200
        assert client.get("/v1/learning/state?kind=telemetry_status", headers=headers).status_code == 200
        assert client.post("/v1/learning/user/action", headers=headers, json={"op": "skills_create", "id": "sk-audit-1", "title": "反例讲解", "trigger": "counterexample", "instructions": "先给反例"}).status_code == 200
        assert client.get("/v1/learning/user?section=skills", headers=headers).status_code == 200
        runtime.set_workspace_admission_mode(ws, "browse")
        assert client.post("/v1/coach/stream/control", headers=headers, json={"op": "cancel", "session_id": "s-browse", "stream_id": "st-1"}).status_code == 200
        for route_path, op in (
            ("/v1/learning/plan/action", "clear"),
            ("/v1/learning/training/cards", "reset"),
            ("/v1/learning/training/cards", "clear_reviews"),
        ):
            r = client.post(route_path, json={"op": op, "workspace_id": "ws-empty-host-clear", "response_language": "zh-CN"})
            assert r.status_code == 200 and r.json()["ok"] is True and isinstance(r.json()["snapshot"], dict)
        from app.features.browser_bridge.v1_bearer_sanitize import apply_browser_message_fields
        plan_payload: dict[str, Any] = {"workspace_id": ws, "message": "重新制定学习计划"}
        apply_browser_message_fields(plan_payload, {"intent": "plan"}, runtime=None, workspace_id=ws, stream=False)
        assert plan_payload.get("intent") == "plan" and plan_payload.get("formal_plan_mutation") is True
        review_payload: dict[str, Any] = {"workspace_id": ws, "message": "review"}
        apply_browser_message_fields(review_payload, {"intent": "review"}, runtime=None, workspace_id=ws, stream=False)
        assert "intent" not in review_payload and "formal_plan_mutation" not in review_payload


def test_tool_schema_budget_formal_plan_cues_and_1glance_labels() -> None:
    tools = build_orthogonal_primitive_tools()
    assert len(tools) == 15
    raw = json.dumps([{"name": t.name, "description": t.description, "parameters": t.parameters} for t in tools], ensure_ascii=False)
    assert len(raw) <= 12_000, f"schema exceeded budget: {len(raw)}"
    by_name = {t.name: t for t in tools}
    assert by_name["learning_inspect"].parameters["properties"]["action"]["enum"] == ["plan", "truth", "memory", "skills"]
    assert "goal" not in by_name["manage_learning_task"].parameters["properties"]
    for lang in ("zh-CN", "en-US"):
        assert len(build_static_coaching_prefix(soul_markdown="", response_language=lang, agent_loop_enabled=True)) <= 5_000
    assert message_requests_formal_plan_creation("清理掉旧计划，帮我重新制定一个新学习计划") is True
    assert message_requests_formal_plan_creation("Raft 领导者选举怎么配合？") is False
    for action in LEARNING_LIFECYCLE_ACTIONS:
        zh_label = learning_task_action_label(action, "zh-CN")
        en_label = learning_task_action_label(action, "en-US")
        assert "_" not in zh_label and "_" not in en_label and zh_label and en_label
