"""Regression suite for the end-to-end Backend Tool Calling & Agent Loop audit."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from app.core.models import CapabilityFlags, ProviderConfig, ProviderProtocol
from app.features.learning.memory.service import MemoryService
from app.features.repository import TrainerRepository
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.agent_binding_codecs import (
    _format_gemini_payload,
    _format_openai_messages,
    _format_openai_responses_input,
    _parse_anthropic_response,
    _parse_gemini_response,
    _parse_openai_responses_response,
    _split_anthropic_messages,
)
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.agent_loop_helpers import _tool_results_signature
from app.llm.agent_loop_replies import clip_before_trainer_image_ref
from app.llm.agent_tool_context import _build_agent_tool_context_extra
from app.llm.harness import is_prompt_too_long_error, split_tool_result_channels
from app.llm.mcp_client import McpProtocolError, McpSessionManager, normalize_tool_call_result
from app.llm.provider.agentic_execution import _downgrade_plain_attachment_delivery
from app.llm.provider.thinking import (
    chat_parameter_repairs,
    repair_chat_parameters,
    response_rejects_responses_reasoning,
)
from app.llm.provider_service import ProviderRuntimeResponseError
from app.llm.tool_handlers.argument_parsing import (
    coerce_arguments_for_schema,
    coerce_tool_arguments_dict,
    ensure_json_arguments_str,
    normalize_relative_posix_path,
)
from app.llm.tool_handlers.registry_core import ToolContext, ToolDefinition, ToolRegistry
from app.llm.tool_handlers.workspace_files import _handle_list_workspace_files
from app.llm.tool_primitives import ORTHOGONAL_PRIMITIVE_NAMES, register_orthogonal_primitives


def _cfg(protocol: ProviderProtocol, base_url: str, model: str, **kw: Any) -> ProviderConfig:
    return ProviderConfig(name="test", apiKeyRef="test", protocol=protocol, baseUrl=base_url, model=model, **kw)


def test_argument_parsing_repairs_schema_coercion_and_dotfile_paths() -> None:
    assert coerce_tool_arguments_dict('"{\\"path\\": \\"a.py\\", \\"limit\\": 5}"') == {"path": "a.py", "limit": 5}
    assert coerce_tool_arguments_dict('```json\n{"action": "read"}\n```') == {"action": "read"}
    assert coerce_tool_arguments_dict('{"a": 1}{"b": 2}') == {"a": 1, "b": 2}
    assert coerce_tool_arguments_dict('{"a": 1} trailing-garbage') == {"a": 1}
    assert coerce_tool_arguments_dict('{"path": "a.py"') == {"_raw_arguments": '{"path": "a.py"'}
    assert ensure_json_arguments_str('{"focus":"api"}') == '{"focus":"api"}'
    schema = {
        "type": "object",
        "properties": {
            "limit": {"type": "integer"}, "timeout_seconds": {"type": "number"},
            "replace_all": {"type": "boolean"}, "options": {"type": "array", "items": {"type": "string"}},
            "meta": {"type": "object"},
        },
    }
    coerced = coerce_arguments_for_schema(
        {"limit": "10", "timeout_seconds": "2.5", "replace_all": "true", "options": '["A", "B"]', "meta": '{"k": 1}'},
        schema,
    )
    assert coerced == {"limit": 10, "timeout_seconds": 2.5, "replace_all": True, "options": ["A", "B"], "meta": {"k": 1}}
    assert normalize_relative_posix_path(".github/workflows/ci.yml") == ".github/workflows/ci.yml"
    assert normalize_relative_posix_path("./.env") == ".env"
    assert normalize_relative_posix_path("./src/app.py") == "src/app.py"


def test_thinking_reasoning_effort_and_responses_reasoning_repairs() -> None:
    repairs = chat_parameter_repairs(Exception("HTTP 400: Unknown parameter: 'reasoning_effort'"))
    assert repairs == ("reasoning_effort",)
    repaired = repair_chat_parameters(
        {"model": "deepseek-chat", "reasoning_effort": "high", "extra_body": {"reasoning_effort": "high", "keep": 1}},
        repairs,
    )
    assert repaired is not None and "reasoning_effort" not in repaired and repaired["extra_body"] == {"keep": 1}
    assert response_rejects_responses_reasoning(Exception("HTTP 400: Unknown parameter: 'reasoning'")) is True


def test_four_protocol_codecs_multimodal_system_dedup_and_responses_text() -> None:
    strict_msgs = _format_openai_messages(
        [
            {"role": "system", "content": "static prefix"}, {"role": "user", "content": "hi"},
            {"role": "system", "content": "[compacted summary]"},
            {"role": "control", "content": "<system-reminder>keep going</system-reminder>"},
        ],
        strict_single_system=True,
    )
    assert [m["role"] for m in strict_msgs] == ["system", "user", "user", "user"]
    assert strict_msgs[0]["content"] == "static prefix"

    multimodal = [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": [
            {"type": "text", "text": "inspect this"},
            {"type": "image_url", "image_url": {"url": "data:image/jpg;base64,QUFB"}},
        ]},
    ]
    camel_att = [{"kind": "image", "mimeType": "image/jpg", "dataBase64": "data:image/jpg;base64,QkJC"}]
    oai = _format_openai_messages(multimodal, attachments=camel_att, vision_enabled=True)
    assert [p["image_url"]["url"] for p in oai[1]["content"] if p.get("type") == "image_url"] == [
        "data:image/jpeg;base64,QUFB", "data:image/jpeg;base64,QkJC",
    ]
    _inst, resp_items = _format_openai_responses_input(multimodal, attachments=camel_att, vision_enabled=True)
    assert any(p.get("type") == "input_image" and p["image_url"] == "data:image/jpeg;base64,QUFB" for p in resp_items[0]["content"])
    gem = _format_gemini_payload(multimodal, None, attachments=camel_att, vision_enabled=True)
    assert [p["inlineData"]["mimeType"] for p in gem["contents"][0]["parts"] if "inlineData" in p] == ["image/jpeg", "image/jpeg"]

    parsed_resp = _parse_openai_responses_response({
        "output_text": "hello world",
        "output": [
            {"type": "message", "content": [{"type": "output_text", "text": "hello world"}]},
            {"type": "function_call", "call_id": "dup", "name": "project_read", "arguments": '{"action":"list"}'},
            {"type": "function_call", "call_id": "dup", "name": "project_read", "arguments": '{"action":"modules"}'},
        ],
    })
    assert parsed_resp["content"] == "hello world" and len({tc["id"] for tc in parsed_resp["tool_calls"]}) == 2

    _sys, anth_msgs = _split_anthropic_messages(
        [
            {"role": "system", "content": "sys"}, {"role": "user", "content": "q1"}, {"role": "control", "content": "reminder"},
            {
                "role": "assistant", "content": "", "tool_calls": [{"id": "tu_1", "name": "project_read", "arguments": "{}"}],
                "_provider_reasoning": {"anthropic_blocks": [
                    {"type": "thinking", "thinking": "unsigned", "signature": ""},
                    {"type": "thinking", "thinking": "signed", "signature": "sig_ok"},
                ]},
            },
            {"role": "tool", "tool_call_id": "tu_1", "name": "project_read", "content": '{"ok":true}'},
            {"role": "user", "content": "steer now"},
        ],
        attachments=None, vision_enabled=False,
    )
    assert [m["role"] for m in anth_msgs] == ["user", "assistant", "user"]
    assert [b.get("signature") for b in anth_msgs[1]["content"] if b.get("type") == "thinking"] == ["sig_ok"]
    anth_parsed = _parse_anthropic_response({
        "content": [
            {"type": "text", "text": "<think>secret</think>visible"},
            {"type": "tool_use", "id": "tu_dup", "name": "project_read", "input": {"action": "list"}},
            {"type": "tool_use", "id": "tu_dup", "name": "project_read", "input": {"action": "modules"}},
        ]
    })
    assert anth_parsed["content"] == "visible" and len({tc["id"] for tc in anth_parsed["tool_calls"]}) == 2

    gem_parsed = _parse_gemini_response({
        "candidates": [{"finishReason": "STOP", "content": {"parts": [
            {"functionCall": {"name": "project_read", "args": {"action": "list"}}, "thoughtSignature": "sig1"},
            {"functionCall": {"name": "project_read", "args": {"action": "modules"}}, "thoughtSignature": "sig2"},
        ]}}]
    })
    assert len({tc["id"] for tc in gem_parsed["tool_calls"]}) == 2
    assert gem_parsed["provider_reasoning"]["gemini_thought_signatures"] == ["sig1", "sig2"]


@pytest.mark.asyncio
async def test_streaming_openai_chat_and_responses_edge_cases() -> None:
    async def _aiter(items: list[Any]):
        for item in items:
            yield item

    async def _mk_stream(items: list[Any]):
        return _aiter(items)

    chat_chunks = [
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "project_read", "arguments": '{"action":'}}]}, "finish_reason": None}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c1", "function": {"arguments": '"list"}'}}]}, "finish_reason": None}]},
        {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "c2", "function": {"name": "library_read", "arguments": '{"action":"list_folders"}'}}]}, "finish_reason": None}]},
        {"choices": [{"delta": {"tool_calls": [{"function": {"name": "learning_inspect", "arguments": '{"action":"plan"}'}}]}, "finish_reason": "tool_calls"}]},
    ]
    chat_svc = SimpleNamespace(
        _config=_cfg("openai_chat_completions", "https://relay.example/v1", "deepseek-chat"),
        _api_key="sk-test", _resolve_model=lambda: "deepseek-chat", _model_candidates=lambda m: [m],
        _uses_loopback_transport=lambda: False, _apply_request_defaults=lambda payload, **_kw: payload,
        _get_client=lambda: SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=lambda **_kw: _mk_stream(chat_chunks)))),
    )
    done_event = None
    async for ev in ProviderAgentBinding(provider_service=chat_svc, protocol="openai_chat_completions")._openai_chat_stream([{"role": "user", "content": "hi"}], None):
        if ev.get("type") == "final":
            done_event = ev
    assert done_event is not None
    assert [tc["name"] for tc in done_event["tool_calls"]] == ["project_read", "library_read", "learning_inspect"]
    assert [json.loads(tc["arguments"]) for tc in done_event["tool_calls"]] == [{"action": "list"}, {"action": "list_folders"}, {"action": "plan"}]

    class _StreamCM:
        def __init__(self, items: list[Any], final_resp: Any = None) -> None: self._items, self._final_resp = items, final_resp
        async def __aenter__(self) -> Any: return self
        async def __aexit__(self, *_a: Any) -> bool: return False
        def __aiter__(self) -> Any: return _aiter(self._items)
        async def get_final_response(self) -> Any: return self._final_resp

    fc_done_item = SimpleNamespace(type="function_call", id="fc_1", call_id="call_1", name="project_read", arguments="")
    resp_events = [
        SimpleNamespace(type="response.output_item.added", item=fc_done_item),
        SimpleNamespace(type="response.function_call_arguments.delta", item_id="fc_1", delta='{"action":"read","path":"a.py"}'),
        SimpleNamespace(type="response.output_item.done", item=fc_done_item),
        SimpleNamespace(type="response.completed", response=SimpleNamespace(status="completed", usage=None)),
    ]
    def _mk_resp_svc(items: list[Any], final_resp: Any = None) -> Any:
        return SimpleNamespace(
            _config=_cfg("openai_responses", "https://api.openai.com/v1", "gpt-4.1"),
            _api_key="sk-test", _resolve_model=lambda: "gpt-4.1", _model_candidates=lambda m: [m],
            _uses_loopback_transport=lambda: False, _is_model_not_supported_error=lambda _e: False,
            _get_client=lambda: SimpleNamespace(responses=SimpleNamespace(stream=lambda **_kw: _StreamCM(items, final_resp))),
        )

    resp_done = None
    completed_final = SimpleNamespace(status="completed", output=[fc_done_item], usage=None)
    async for ev in ProviderAgentBinding(provider_service=_mk_resp_svc(resp_events, completed_final), protocol="openai_responses")._openai_responses_stream([{"role": "user", "content": "hi"}], None):
        if ev.get("type") == "final":
            resp_done = ev
    assert resp_done is not None and json.loads(resp_done["tool_calls"][0]["arguments"]) == {"action": "read", "path": "a.py"}

    eof_events = [
        SimpleNamespace(type="response.output_item.added", item=SimpleNamespace(type="function_call", id="fc_2", call_id="call_2", name="project_read", arguments="")),
        SimpleNamespace(type="response.function_call_arguments.delta", item_id="fc_2", delta='{"action":'),
    ]
    with pytest.raises(ProviderRuntimeResponseError):
        async for _ev in ProviderAgentBinding(provider_service=_mk_resp_svc(eof_events), protocol="openai_responses")._openai_responses_stream([{"role": "user", "content": "hi"}], None):
            pass


@pytest.mark.asyncio
async def test_tool_batch_cancellation_always_emits_paired_tool_result() -> None:
    started = asyncio.Event()

    async def _slow(_ctx: ToolContext, _args: dict[str, Any]) -> dict[str, Any]:
        started.set()
        await asyncio.sleep(5.0)
        return {"ok": True}

    registry = ToolRegistry([
        ToolDefinition(name="project_read", description="r", parameters={"type": "object", "properties": {}}, handler=_slow),
        ToolDefinition(name="library_read", description="r", parameters={"type": "object", "properties": {}}, handler=_slow),
        ToolDefinition(name="library_write", description="w", parameters={"type": "object", "properties": {}}, handler=_slow),
    ])

    async def _run_and_cancel(batch: list[dict[str, Any]]) -> list[dict[str, Any]]:
        started.clear()
        events: list[dict[str, Any]] = []

        async def _call(_msgs: Any, _tools: Any) -> dict[str, Any]:
            return {"content": "", "tool_calls": batch}

        async def _call_stream(_msgs: Any, _tools: Any):
            yield {"type": "final", "content": "", "tool_calls": batch, "stop_reason": "tool_calls"}

        agent = CoachAgentLoop(
            provider=AgentProvider(protocol="openai_chat_completions", call=_call, call_stream=_call_stream),
            registry=registry,
            context=ToolContext(runtime=None, workspace_id="ws", extra={"stabilize_orthogonal_schema": False}),
        )

        async def _consume() -> None:
            async for ev in agent.run_stream([{"role": "user", "content": "go"}]):
                events.append(ev)

        task = asyncio.create_task(_consume())
        await asyncio.wait_for(started.wait(), timeout=2.0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        return events

    for batch in (
        [{"id": "p1", "name": "project_read", "arguments": "{}"}, {"id": "p2", "name": "library_read", "arguments": "{}"}],
        [{"id": "s1", "name": "library_write", "arguments": "{}"}, {"id": "s2", "name": "library_write", "arguments": "{}"}],
    ):
        events = await _run_and_cancel(batch)
        emitted_calls = [ev["id"] for ev in events if ev.get("type") == "tool_call"]
        emitted_results = [ev for ev in events if ev.get("type") == "tool_result"]
        assert emitted_calls and set(emitted_calls) == {ev["id"] for ev in emitted_results}
        assert all(ev["ok"] is False and ev.get("cancelled") is True and ev["result"]["skipped"] is True for ev in emitted_results)


def test_doom_loop_canonical_signature_search_refinement_and_guards() -> None:
    sig_a = _tool_results_signature([{"id": "c1", "name": "project_read", "result": {"ok": True, "items": [1]}}], [{"id": "c1", "name": "project_read", "arguments": '{"b": 2, "a": 1}'}])
    sig_b = _tool_results_signature([{"id": "c2", "name": "project_read", "result": {"ok": True, "items": [1]}}], [{"id": "c2", "name": "project_read", "arguments": '{"a":1,"b":2}'}])
    assert sig_a == sig_b
    empty_q1 = _tool_results_signature([{"id": "c1", "name": "learning_inspect", "result": {"ok": True, "folders": [], "total": 0}}], [{"id": "c1", "name": "learning_inspect", "arguments": '{"action":"memory","query":"first"}'}])
    empty_q2 = _tool_results_signature([{"id": "c2", "name": "learning_inspect", "result": {"ok": True, "folders": [], "total": 0}}], [{"id": "c2", "name": "learning_inspect", "arguments": '{"action":"memory","query":"second"}'}])
    assert empty_q1 != empty_q2
    assert is_prompt_too_long_error(ValueError("Unsupported parameter: max_tokens is not supported")) is False
    assert is_prompt_too_long_error(ValueError("Request exceeds max_tokens limit")) is True
    assert clip_before_trainer_image_ref("Look ![diag](trainer-image://img_1") == "Look"
    downgraded = _downgrade_plain_attachment_delivery({"attachments_present": True, "attachments_delivered_to_model": True}, reason="plain_fallback")
    assert downgraded["attachments_delivered_to_model"] is False and downgraded["attachments_delivery_reason"] == "plain_fallback"
    extra_no_tools = _build_agent_tool_context_extra(
        coach_context={"active_view": "coach"}, attachment_delivery={"attachments_present": True, "attachments_delivered_to_model": True},
        answer_mode="auto", current_file=None, tools_supported=False,
        provider_config=_cfg("openai_chat_completions", "https://api.openai.com/v1", "gpt-4o", capabilities=CapabilityFlags(vision=True, tools=False)),
    )
    assert extra_no_tools["allowed_tool_names"] == []


@pytest.mark.asyncio
async def test_schema_scoping_coercion_path_hygiene_and_mcp_protocol_error(tmp_path: Path) -> None:
    registry = ToolRegistry()
    register_orthogonal_primitives(registry)
    registry.register(ToolDefinition(name="mcp_demo_list", description="mcp", parameters={"type": "object", "properties": {}}, handler=lambda _c, _a: {"ok": True}))

    narrowed = registry.as_protocol_schemas(
        "openai_chat_completions",
        allowed_tool_names=["learning_inspect", "save_formal_plan", "project_read"],
        denied_tool_names=["save_formal_plan"], stabilize_orthogonal_schema=True,
    )
    assert [s["function"]["name"] for s in narrowed] == ["project_read", "learning_inspect"]
    full = registry.as_protocol_schemas(
        "openai_chat_completions", allowed_tool_names=list(ORTHOGONAL_PRIMITIVE_NAMES),
        denied_tool_names=["save_formal_plan"], stabilize_orthogonal_schema=True,
    )
    assert len(full) == 16

    (tmp_path / "demo.py").write_text("x = 42\n", encoding="utf-8")
    ctx = ToolContext(runtime=SimpleNamespace(resolve_workspace_path=lambda _ws: str(tmp_path)), workspace_id="ws")
    read_res = await registry.invoke(ctx, "project_read", {"action": "read", "file": "demo.py", "limit": "5"})
    assert read_res["ok"] is True and "x = 42" in str(read_res.get("content", ""))
    abs_dir = await _handle_list_workspace_files(ctx, {"directory": "/etc"})
    assert abs_dir["ok"] is False and abs_dir["error"] == "absolute_pattern_rejected"

    mgr = McpSessionManager()
    closed = {"flag": False}

    class _AliveClient:
        is_running = True
        async def call_tool(self, *_a: Any, **_kw: Any) -> dict[str, Any]: raise McpProtocolError("MCP error -32602: Invalid params")
        async def close(self) -> None: closed["flag"] = True

    mgr._sessions["demo"] = cast(Any, _AliveClient())
    mcp_res = await mgr.call("demo", "list_repos", {"page": 1})
    assert mcp_res["ok"] is False and mcp_res["error"] == "mcp_protocol_error"
    assert closed["flag"] is False and "demo" in mgr._sessions
    norm = normalize_tool_call_result({"isError": True, "content": [{"type": "resource", "resource": {"text": "bad query"}}]})
    assert norm["ok"] is False and norm["detail"] == "bad query"


@pytest.mark.asyncio
async def test_coach_review_and_practice_cards_and_fsrs_scheduling(tmp_path: Path) -> None:
    memory_service = MemoryService(TrainerRepository(tmp_path / "cards.db"))
    refreshed: list[str] = []
    runtime = SimpleNamespace(memory_service=memory_service, refresh_workspace_sessions=lambda ws: refreshed.append(ws))
    registry = ToolRegistry()
    register_orthogonal_primitives(registry)
    ctx = ToolContext(runtime=runtime, workspace_id="ws-cards")

    review_res = await registry.invoke(ctx, "manage_learning_task", {
        "action": "create_review_card", "title": "Python Closures", "question": "What does a closure capture?",
        "focus_area": "closures", "answer_mode": "mcq",
        "choices": ["Copy of globals", "Free variables from enclosing scope"],
        "correct_option_index": "B", "hint_ladder": ["Think about LEGB"],
    })
    assert review_res["ok"] is True and review_res["card_created"] is True
    assert review_res["card_type"] == "flash" and review_res["quiz_type"] == "single_choice"
    assert review_res["card"]["correct_option_index"] == 1 and review_res["sessions_refreshed"] is True
    llm_text, ui_details = split_tool_result_channels("manage_learning_task", review_res)
    assert "card_type=flash" in llm_text and "_llm_content" not in ui_details and refreshed == ["ws-cards"]

    practice_res = await registry.invoke(ctx, "manage_learning_task", {
        "action": "create_practice_card", "title": "Implement LRU Cache",
        "question": "Build an O(1) LRU cache with get/put.", "focus_area": "lru_cache",
        "deliverable": "lru.py", "acceptance_criteria": ["O(1) get and put"],
    })
    assert practice_res["ok"] is True and practice_res["card_type"] == "practice"
    blocked = await registry.invoke(ToolContext(runtime=runtime, workspace_id="ws-cards", extra={"closed_book_assessment": True}), "manage_learning_task", {"action": "create_practice_card", "title": "Nope"})
    assert blocked["ok"] is False and blocked["error"] == "closed_book_practice_card_blocked"

    sched = await registry.invoke(ctx, "manage_learning_task", {"action": "schedule_review", "concept": "closures", "review_action": "done", "verified_recall": True, "rating": "good"})
    assert sched["ok"] is True and sched["review_action"] == "done" and sched["next_review_at"]
    inspected = await registry.invoke(ctx, "learning_inspect", {"action": "review"})
    assert inspected["ok"] is True and any(c["card_id"] == review_res["card_id"] for c in inspected["review_cards"])
    assert any(c["card_id"] == practice_res["card_id"] for c in inspected["practice_cards"])
    refused = await registry.invoke(ctx, "manage_learning_task", {"action": "specify_task", "natural_language_goal": "test"})
    assert refused["ok"] is False and refused["error"] == "live_formal_plan_required"

    multi_res = await registry.invoke(ctx, "manage_learning_task", {"action": "create_review_card", "title": "Multi", "question": "Pick all", "answer_mode": "multiple_choice", "options": ["A", "B", "C"], "correct_option_indices": [0, 2]})
    assert multi_res["ok"] is True and multi_res["quiz_type"] == "multiple_choice" and multi_res["card"]["correct_option_indices"] == [0, 2]
    tf_res = await registry.invoke(ctx, "manage_learning_task", {"action": "create_review_card", "title": "TF", "question": "GIL?", "answer_mode": "true_false", "options": ["True", "False"], "correct_option_index": 0})
    assert tf_res["ok"] is True and tf_res["quiz_type"] == "true_false"
    fill_res = await registry.invoke(ctx, "manage_learning_task", {"action": "create_review_card", "title": "Fill", "question": "SQL __1__ ... __2__", "answer_mode": "fill_blank", "fill_blank_answers": {"1": "WHERE", "2": "GROUP BY"}})
    assert fill_res["ok"] is True and fill_res["quiz_type"] == "fill_blank" and fill_res["card"]["fill_blank_answers"] == {"0": "WHERE", "1": "GROUP BY"}
    fill_list = await registry.invoke(ctx, "manage_learning_task", {"action": "create_review_card", "title": "Fill2", "question": "SQL __0__ ... __1__", "answer_mode": "fill_blank", "fill_blank_answers": ["WHERE", "GROUP BY"]})
    assert fill_list["ok"] is True and fill_list["card"]["fill_blank_answers"] == {"0": "WHERE", "1": "GROUP BY"}
    seen_del: dict[str, Any] = {}
    def _fake_delegate(workspace_id: str, **kw: Any) -> dict[str, Any]:
        seen_del.update(kw)
        return {"card": {"card_id": "del-card-1", "card_type": "flash", "title": kw["title"], "question": kw["question"], "answer_mode": kw["answer_mode"], "correct_sort_order": kw["correct_sort_order"]}, "due_at": "2026-12-15T00:00:00Z"}
    delegated_rt = SimpleNamespace(memory_service=SimpleNamespace(create_and_activate_review_card=_fake_delegate), refresh_workspace_sessions=lambda _ws: None)
    del_res = await registry.invoke(ToolContext(runtime=delegated_rt, workspace_id="ws-del"), "manage_learning_task", {"action": "create_review_card", "title": "Order Steps", "question": "Sort", "answer_mode": "sort", "options": ["s2", "s1"], "correct_sort_order": [1, 0]})
    assert del_res["ok"] is True and del_res["card_id"] == "del-card-1" and seen_del["answer_mode"] == "sorting" and seen_del["correct_sort_order"] == [1, 0] and seen_del["fill_blank_answers"] == {}
