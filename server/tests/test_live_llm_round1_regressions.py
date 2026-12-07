"""Regression tests for real-LLM Round 1 defects (LIVE-BUG-01, 04, 05, 06, 07A, 07B)."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from fastapi.testclient import TestClient

from app.api.router_support import _normalize_resource_turn_request, _resolve_agent_loop_enabled
from app.core.config import AppSettings
from app.core.models import (
    CapabilityFlags,
    ProviderConfig,
    ProviderTestResponse,
    SessionMessageRequest,
    TurnRequest,
    UserProfile,
)
from app.llm.harness_memory_extraction import (
    _decode_json_array_resilient,
    get_memory_extraction_stats,
    reset_memory_extraction_stats,
    run_memory_extraction_hook,
)
from app.llm.prompts import build_coaching_messages
from app.llm.provider_service import ProviderService
from app.main import create_app


def test_unprobed_known_tool_capable_provider_keeps_tools_in_resources_and_chat() -> None:
    """LIVE-BUG-07A: Keyed unprobed tool-capable models (e.g. MiniMax via NewAPI) must
    not lose library_write/project_read tools when the user skips Settings -> Test."""
    unprobed_service = ProviderService(
        ProviderConfig(
            name="custom-openai-compatible",
            baseUrl="https://example.invalid",
            model="MiniMax-M2.7-highspeed",
            apiKeyRef="secret-ref",
            capabilities=CapabilityFlags(chat=True, tools=False, thinking=False),
        ),
        api_key="sk-test-unprobed-key",
    )

    res_req = _normalize_resource_turn_request(
        TurnRequest(
            workspace_id="ws-1",
            intent="resources",
            activeView="resources",
            resource_ids=["res-1"],
            message="请直接修改资料库里的 notes/attention.md，补一个对比表格。",
        )
    )
    assert _resolve_agent_loop_enabled(res_req, unprobed_service) is True

    # Also verify SessionMessageRequest directly (what /session/message/stream sends)
    stream_res_req = SessionMessageRequest(
        workspace_id="ws-1",
        activeView="resources",
        resource_ids=["res-1"],
        message="请直接修改资料库里的 notes/attention.md，补一个对比表格。",
    )
    assert _resolve_agent_loop_enabled(stream_res_req, unprobed_service) is True

    chat_req = SessionMessageRequest(
        workspace_id="ws-1",
        activeView="coach",
        message="请检查当前项目的 calc.py 并给我两条重构建议。",
    )
    assert _resolve_agent_loop_enabled(chat_req, unprobed_service) is True


def test_reasoning_model_gets_generous_output_budget_even_without_declared_thinking() -> None:
    """LIVE-BUG-07B: Any model whose hidden reasoning is observed at runtime (via probe or
    empty-response recovery) must receive generous generation & agentic headroom without
    hardcoding vendor names."""
    generic_cfg = ProviderConfig(
        name="custom-openai-compatible",
        baseUrl="https://example.invalid/v1",
        model="acme-custom-model-v1",
        apiKeyRef="secret-ref",
        capabilities=CapabilityFlags(chat=True, tools=True, thinking=False),
    )
    generic_svc = ProviderService(generic_cfg, api_key="sk-test-key")
    # Before observing reasoning or declaring thinking=True, stays vendor-neutral default.
    assert generic_svc.recommended_generation_max_tokens(1024) == 1024
    # Once hidden reasoning is observed dynamically, both generation & agentic budgets expand.
    generic_svc._note_hidden_reasoning(generic_cfg)
    assert generic_svc.recommended_generation_max_tokens(1024) >= 8192
    budget_after_obs = generic_svc._coaching_requested_output_tokens(
        "修改 notes/attention.md",
        {"active_view": "resources"},
        agent_loop_enabled=True,
    )
    assert budget_after_obs is not None and budget_after_obs >= 4096


def test_closed_book_request_fields_and_prompt_withhold_spoilers_without_contradiction() -> None:
    """LIVE-BUG-04: SessionMessageRequest preserves closed_book_assessment &
    assessment_revealed_answer, and the active closed-book prompt block does not
    self-contradict by telling the model to stop withholding."""
    req = SessionMessageRequest.model_validate(
        {
            "workspace_id": "ws-1",
            "message": "把答案给我",
            "closed_book_assessment": True,
            "assessment_revealed_answer": False,
        }
    )
    assert req.closed_book_assessment is True
    assert req.assessment_revealed_answer is False

    msgs = build_coaching_messages(
        UserProfile(target_project="demo"),
        "把答案给我",
        None,
        response_language="zh-CN",
        coach_context={"closed_book_assessment": True, "assessment_revealed_answer": False},
    )
    joined = "\n".join(str(m.get("content") or "") for m in msgs)
    assert "Closed-Book Assessment" in joined
    assert "stop withholding and explain thoroughly" not in joined


def test_explicit_closed_book_false_exits_sticky_closed_book_state(tmp_path: Path) -> None:
    """LIVE-BUG-05: Passing closed_book_assessment=False or assessment_revealed_answer=True
    cleanly exits sticky active_closed_book workspace state."""
    from app.api.domains.coach_context import resolve_coach_turn
    from app.api.domains.state import DomainState

    app = create_app(
        AppSettings(
            app_name="Test",
            host="127.0.0.1",
            port=8765,
            data_dir=tmp_path / "lib",
            database_name="trainer.db",
            default_session_stage="intake",
            summary_message_limit=6,
        )
    )
    runtime = app.state.runtime
    domain = DomainState(runtime=runtime)
    ws_id = "ws-cb-sticky"
    state = runtime.ensure_session(None, workspace_id=ws_id)
    runtime.memory_service.update_workspace_state(ws_id, active_closed_book=True)

    turn = resolve_coach_turn(
        domain,
        state=state,
        profile=UserProfile(target_project="demo"),
        request=SessionMessageRequest(
            workspace_id=ws_id,
            message="请用 library_exec 算一下 sum(range(1, 101))",
            closedBookAssessment=False,
        ),
        message="请用 library_exec 算一下 sum(range(1, 101))",
        coaching_service=runtime.provider_service,
    )
    coach_ctx = turn.get("coach_context") or {}
    assert coach_ctx.get("closed_book_assessment") is False


def test_memory_extraction_uses_workspace_provider_and_strips_think_tags(tmp_path: Path) -> None:
    """LIVE-BUG-06: Background memory extraction must resolve runtime.workspace_provider_service(ws)
    instead of the unconfigured global runtime.provider_service, and strip <think> blocks
    containing brackets before decoding JSON."""
    parsed, ok = _decode_json_array_resilient(
        '<think>Consider [1, 2] and [foo] carefully before formatting JSON.</think>\n'
        '[{"kind": "preference", "title": "反例优先", "content": "偏好先看最小可运行反例再看定义", '
        '"scope": "global", "confidence": 0.9, "evidence_summary": "learner explicitly stated"}]'
    )
    assert ok is True
    assert isinstance(parsed, list) and len(parsed) == 1
    assert parsed[0]["kind"] == "preference"

    class _FakeWorkspaceProvider:
        def has_usable_credential(self) -> bool:
            return True

        async def chat_completion(
            self,
            messages: list[dict[str, str]],
            *,
            temperature: float = 0.1,
            max_tokens: int | None = None,
        ) -> str:
            _ = (messages, temperature, max_tokens)
            return (
                '<think>Notes [internal]: extract learner habit.</think>\n'
                '[{"kind": "cognitive_habit", "title": "反例先行", '
                '"content": "喜欢先看最小可运行反例再看数学定义", "scope": "global", '
                '"confidence": 0.9, "evidence_summary": "turn 1"}]'
            )

    class _UnconfiguredGlobalProvider:
        def has_usable_credential(self) -> bool:
            return False

        async def chat_completion(self, *args: Any, **kwargs: Any) -> str:
            raise AssertionError("Should never call unconfigured global provider")

    saved: list[dict[str, Any]] = []

    class _FakeMemorySvc:
        def remember_personal_memory(self, **kwargs: Any) -> dict[str, Any]:
            saved.append(kwargs)
            return kwargs

    fake_ws_provider = _FakeWorkspaceProvider()
    fake_runtime = SimpleNamespace(
        provider_service=_UnconfiguredGlobalProvider(),
        memory_service=_FakeMemorySvc(),
        enable_async_memory_extraction=True,
        workspace_provider_service=lambda ws: fake_ws_provider if ws == "ws-mem" else None,
    )
    reset_memory_extraction_stats()
    result = asyncio.run(
        run_memory_extraction_hook(
            messages=[
                {
                    "role": "user",
                    "content": "记住我的学习习惯：我喜欢先看最小可运行反例，再看数学定义，以后都按这个节奏讲。",
                },
                {
                    "role": "assistant",
                    "content": "好的，后面讲解概念时我会先给你最小可运行反例，再展开数学定义和直觉。",
                },
            ],
            runtime=fake_runtime,
            workspace_id="ws-mem",
            session_id="sess-1",
            reason="compaction:test",
        )
    )
    stats = get_memory_extraction_stats()
    assert stats["attempts"] == 1
    assert stats["succeeded"] == 1
    assert result is not None and len(saved) == 1
    assert saved[0]["kind"] == "cognitive_habit"


def test_provider_test_zh_localizes_english_template_even_with_cjk_model_preview(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """LIVE-BUG-01: When a real Chinese model replies '提供商已就绪' inside the English probe
    template, /provider/test in zh-CN must still localize the English wrapper."""
    app = create_app(
        AppSettings(
            app_name="Test",
            host="127.0.0.1",
            port=8765,
            data_dir=tmp_path / "lib",
            database_name="trainer.db",
            default_session_stage="intake",
            summary_message_limit=6,
        )
    )

    def _fake_test(
        self: ProviderService,
        provider: ProviderConfig,
        api_key: str | None = None,
        response_language: str | None = None,
    ) -> ProviderTestResponse:
        _ = (self, api_key, response_language)
        return ProviderTestResponse(
            ok=True,
            detail=(
                f"Provider reachable. Chat probe succeeded with model {provider.model}. "
                "Response: 提供商已就绪。"
            ),
            diagnostics=[
                f"Chat probe succeeded with model {provider.model}.",
                "Probe response preview: 提供商已就绪。",
            ],
            provider_reachable=True,
            model_supported=True,
        )

    monkeypatch.setattr(ProviderService, "test", _fake_test)
    with TestClient(app) as client:
        resp = client.post(
            "/provider/test",
            json={
                "provider": {
                    "name": "openai-compatible",
                    "base_url": "https://example.invalid/v1",
                    "model": "MiniMax-M2.7-highspeed",
                },
                "api_key": "sk-test-key",
                "response_language": "zh-CN",
            },
        ).json()
    assert resp["ok"] is True
    assert "Provider reachable." not in resp["detail"]
    assert "Chat probe succeeded" not in resp["detail"]
    assert "提供商已就绪" in resp["detail"]
    assert all("Probe response preview:" not in d for d in resp["diagnostics"])


def test_gemini_v1beta_custom_relay_uses_native_gemini_protocol() -> None:
    """MULTI-BUG-01: Explicit /v1beta or :generateContent relay URLs speak native Gemini,
    while /v1 or bare non-Google gateways keep OpenAI-compatible fallback."""
    from app.llm.provider.model_catalog import gemini_base_url_is_google_native

    assert gemini_base_url_is_google_native(
        ProviderConfig(
            name="gemini-relay",
            baseUrl="https://example.invalid/v1beta",
            apiKeyRef="trainer.test",
            model="MiniMax-M2.7-highspeed",
            protocol="gemini_generate_content",
        )
    ) is True
    assert gemini_base_url_is_google_native(
        ProviderConfig(
            name="gemini-relay-endpoint",
            baseUrl="https://example.invalid/v1beta/models/MiniMax-M2.7-highspeed:generateContent",
            apiKeyRef="trainer.test",
            model="MiniMax-M2.7-highspeed",
            protocol="gemini_generate_content",
        )
    ) is True
    assert gemini_base_url_is_google_native(
        ProviderConfig(
            name="openai-compat-v1",
            baseUrl="https://example.invalid/v1",
            apiKeyRef="trainer.test",
            model="MiniMax-M3",
            protocol="gemini_generate_content",
        )
    ) is False
    assert gemini_base_url_is_google_native(
        ProviderConfig(
            name="openai-compat-bare",
            baseUrl="https://example.invalid",
            apiKeyRef="trainer.test",
            model="MiniMax-M3",
            protocol="gemini_generate_content",
        )
    ) is False

    from app.llm.agent_binding_codecs import resolve_agent_protocol

    assert (
        resolve_agent_protocol("gemini_generate_content", base_url="https://example.invalid/v1beta")
        == "gemini_generate_content"
    )
    assert (
        resolve_agent_protocol("gemini_generate_content", base_url="https://example.invalid/v1")
        == "openai_chat_completions"
    )


def test_provider_test_zh_localizes_native_protocol_probe_detail(
    tmp_path: Path, monkeypatch: Any
) -> None:
    """MULTI-BUG-02: /provider/test in zh-CN must also localize the 'Native <proto> probe succeeded'
    wrapper when the response preview contains Chinese text."""
    app = create_app(
        AppSettings(
            app_name="Test",
            host="127.0.0.1",
            port=8765,
            data_dir=tmp_path / "lib",
            database_name="trainer.db",
            default_session_stage="intake",
            summary_message_limit=6,
        )
    )

    def _fake_test(
        self: ProviderService,
        provider: ProviderConfig,
        api_key: str | None = None,
        response_language: str | None = None,
    ) -> ProviderTestResponse:
        _ = (self, api_key, response_language)
        return ProviderTestResponse(
            ok=True,
            protocol="anthropic_messages",
            detail=(
                f"Provider reachable. Native anthropic_messages probe succeeded with model "
                f"{provider.model}. Response: 服务商已就绪。"
            ),
            diagnostics=["Using native anthropic_messages probe."],
            provider_reachable=True,
            model_supported=True,
        )

    monkeypatch.setattr(ProviderService, "test", _fake_test)
    with TestClient(app) as client:
        resp = client.post(
            "/provider/test",
            json={
                "provider": {
                    "name": "Anthropic Relay",
                    "base_url": "https://example.invalid",
                    "model": "MiniMax-M2.7-highspeed",
                    "protocol": "anthropic_messages",
                },
                "api_key": "sk-test-key",
                "response_language": "zh-CN",
            },
        ).json()
    assert resp["ok"] is True
    assert "Provider reachable." not in resp["detail"]
    assert "Native anthropic_messages probe succeeded" not in resp["detail"]
    assert "服务商已就绪" in resp["detail"]


def test_call_stream_closes_inner_protocol_generator_on_early_exit(monkeypatch: Any) -> None:
    """MULTI-BUG-03: Closing ProviderAgentBinding._call_stream early must deterministically
    close the inner protocol stream so httpx client.stream() does not leak to loop shutdown."""
    from collections.abc import AsyncGenerator

    from app.llm.agent_binding import ProviderAgentBinding

    svc = ProviderService(
        ProviderConfig(
            name="Anthropic Relay",
            baseUrl="https://example.invalid",
            apiKeyRef="trainer.test",
            model="MiniMax-M2.7-highspeed",
            protocol="anthropic_messages",
        ),
        api_key="sk-test-key",
    )
    binding = ProviderAgentBinding(provider_service=svc, protocol="anthropic_messages")
    inner_closed = False

    async def _fake_anthropic_stream(
        messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
    ) -> AsyncGenerator[dict[str, Any], None]:
        nonlocal inner_closed
        _ = (messages, tools)
        try:
            yield {"type": "delta", "delta": "part-1"}
            yield {"type": "delta", "delta": "part-2"}
        finally:
            inner_closed = True

    monkeypatch.setattr(binding, "_anthropic_stream", _fake_anthropic_stream)

    async def _exercise() -> bool:
        stream = binding._call_stream([{"role": "user", "content": "hi"}], None)  # noqa: SLF001
        first = await stream.__anext__()
        assert first == {"type": "delta", "delta": "part-1"}
        await stream.aclose()
        # Must be closed deterministically before loop shutdown_asyncgens().
        return inner_closed

    assert asyncio.run(_exercise()) is True
