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
            "/v1/providers/action",
            json={"op": "test", "provider": {
                    "name": "openai-compatible",
                    "base_url": "https://example.invalid/v1",
                    "model": "MiniMax-M2.7-highspeed",
                },
                "api_key": "sk-test-key",
                "response_language": "zh-CN",},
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
            "/v1/providers/action",
            json={"op": "test", "provider": {
                    "name": "Anthropic Relay",
                    "base_url": "https://example.invalid",
                    "model": "MiniMax-M2.7-highspeed",
                    "protocol": "anthropic_messages",
                },
                "api_key": "sk-test-key",
                "response_language": "zh-CN",},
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


def test_opencode_host_auto_injects_stable_session_header_across_protocols() -> None:
    """OC-BUG-02: OpenCode Go / Zen endpoints require x-opencode-session on every inference
    request; non-opencode hosts must receive zero extra headers."""
    oc_chat = ProviderConfig(
        name="OpenCode Go",
        baseUrl="https://opencode.ai/zen/go/v1",
        apiKeyRef="trainer.test",
        model="deepseek-v4.1-flash",
        protocol="openai_chat_completions",
    )
    oc_anthropic = ProviderConfig(
        name="OpenCode Go Anthropic",
        baseUrl="https://opencode.ai/inference/go/anthropic/v1",
        apiKeyRef="trainer.test",
        model="claude-haiku-5-5",
        protocol="anthropic_messages",
    )
    oc_gemini = ProviderConfig(
        name="OpenCode Go Google",
        baseUrl="https://opencode.ai/inference/go/google/v1beta",
        apiKeyRef="trainer.test",
        model="gemini-4-argon",
        protocol="gemini_generate_content",
    )
    other = ProviderConfig(
        name="Other",
        baseUrl="https://example.invalid/v1",
        apiKeyRef="trainer.test",
        model="gpt-4o-mini",
        protocol="openai_chat_completions",
    )

    svc = ProviderService(oc_chat, api_key="sk-test-key")
    h1 = svc._extra_headers_from_defaults(oc_chat)  # noqa: SLF001
    h2 = svc._extra_headers_from_defaults(oc_chat)  # noqa: SLF001
    assert h1.get("x-opencode-session"), "expected x-opencode-session for opencode.ai"
    assert h1["x-opencode-session"] == h2["x-opencode-session"], "session header must stay stable for prompt caching"
    assert "x-opencode-session" in svc._anthropic_probe_headers(oc_anthropic, "sk-test-key")  # noqa: SLF001
    assert "x-opencode-session" in svc._gemini_probe_headers(oc_gemini, "sk-test-key")  # noqa: SLF001
    req = svc._apply_request_defaults({"model": oc_chat.model, "messages": []}, oc_chat)  # noqa: SLF001
    assert isinstance(req.get("extra_headers"), dict)
    assert req["extra_headers"].get("x-opencode-session") == h1["x-opencode-session"]
    assert svc._extra_headers_from_defaults(other) == {}  # noqa: SLF001


def test_vision_probe_retries_responses_without_temperature_and_escalates_reasoning(
    monkeypatch: Any,
) -> None:
    """OC-BUG-04: Vision probe must retry OpenAI Responses without temperature when
    reasoning models reject temperature=0, and escalate budget once on reasoning_only/truncated."""
    from app.llm.provider.connectivity_and_probes import probe_vision_capability
    from app.llm.vision_challenge import VisionChallenge

    fake_challenge = VisionChallenge(
        prompt="Read 3 numbers",
        image_url="data:image/png;base64,iVBORw0KGgo=",
        expected=("11", "22", "33"),
    )
    monkeypatch.setattr(
        "app.llm.provider_service.build_vision_challenge",
        lambda: fake_challenge,
    )

    # 1) OpenAI Responses rejects temperature=0 on first call, succeeds without temperature
    resp_calls: list[dict[str, Any]] = []

    class _FakeResponses:
        def create(self, **kwargs: Any) -> Any:
            resp_calls.append(dict(kwargs))
            if "temperature" in kwargs:
                raise RuntimeError("Unsupported parameter: 'temperature' is not supported with this model.")
            return SimpleNamespace(
                output_text='{"left":"11","middle":"22","right":"33"}',
                status="completed",
            )

    cfg_resp = ProviderConfig(
        name="gpt56",
        baseUrl="https://example.invalid/v1",
        apiKeyRef="trainer.test",
        model="custom-reasoning-model",
        protocol="openai_responses",
    )
    svc_resp = ProviderService(cfg_resp, api_key="sk-test-key")
    monkeypatch.setattr(
        svc_resp, "_create_sync_client", lambda *_a, **_kw: SimpleNamespace(responses=_FakeResponses())
    )
    monkeypatch.setattr(svc_resp, "_close_sync_client", lambda *_a, **_kw: None)
    obs_resp, _ = probe_vision_capability(svc_resp, cfg_resp, "sk-test-key")
    assert obs_resp is True
    assert len(resp_calls) == 2
    assert "temperature" in resp_calls[0] and "temperature" not in resp_calls[1]

    # 2) Gemini native truncates with MAX_TOKENS on attempt 1, succeeds with larger budget on attempt 2
    gem_budgets: list[int] = []

    class _FakeHttpResp:
        def __init__(self, status_code: int, payload: dict[str, Any]) -> None:
            self.status_code = status_code
            self._payload = payload
            self.text = str(payload)

        def json(self) -> dict[str, Any]:
            return self._payload

    class _FakeHttpClient:
        def __enter__(self) -> _FakeHttpClient:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]) -> _FakeHttpResp:
            _ = (url, headers)
            budget = int((json.get("generationConfig") or {}).get("maxOutputTokens") or 0)
            gem_budgets.append(budget)
            if len(gem_budgets) == 1:
                return _FakeHttpResp(
                    200,
                    {"candidates": [{"content": {"parts": []}, "finishReason": "MAX_TOKENS"}]},
                )
            return _FakeHttpResp(
                200,
                {
                    "candidates": [
                        {
                            "content": {"parts": [{"text": '{"left":"11","middle":"22","right":"33"}'}]},
                            "finishReason": "STOP",
                        }
                    ]
                },
            )

    cfg_gem = ProviderConfig(
        name="gemini4",
        baseUrl="https://example.invalid/v1beta",
        apiKeyRef="trainer.test",
        model="gemini-4-argon",
        protocol="gemini_generate_content",
    )
    svc_gem = ProviderService(cfg_gem, api_key="sk-test-key")
    monkeypatch.setattr(svc_gem, "_direct_http_client", lambda *_a, **_kw: _FakeHttpClient())
    obs_gem, _ = probe_vision_capability(svc_gem, cfg_gem, "sk-test-key")
    assert obs_gem is True
    assert len(gem_budgets) == 2 and gem_budgets[1] > gem_budgets[0]


def test_anthropic_thinking_probe_falls_back_to_adaptive_when_enabled_rejected(
    monkeypatch: Any,
) -> None:
    """OC-BUG-06: Claude 4.5/5.5 models reject thinking.type='enabled' and require 'adaptive'."""
    from app.llm.provider.connectivity_and_probes import probe_thinking_capability

    sent_thinkings: list[Any] = []

    class _FakeHttpResp:
        def __init__(self, status_code: int, payload: dict[str, Any], text: str = "") -> None:
            self.status_code = status_code
            self._payload = payload
            self.text = text or str(payload)

        def json(self) -> dict[str, Any]:
            return self._payload

    class _FakeHttpClient:
        def __enter__(self) -> _FakeHttpClient:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]) -> _FakeHttpResp:
            _ = (url, headers)
            thinking = json.get("thinking")
            sent_thinkings.append(thinking)
            if isinstance(thinking, dict) and thinking.get("type") == "enabled":
                return _FakeHttpResp(
                    400,
                    {"error": {"message": 'thinking.type.enabled is not supported. Use "thinking.type.adaptive".'}},
                    '{"error":{"message":"thinking.type.enabled is not supported. Use \\"thinking.type.adaptive\\"."}}',
                )
            return _FakeHttpResp(
                200,
                {"content": [{"type": "text", "text": "THINKING_OK"}], "stop_reason": "end_turn"},
            )

    cfg = ProviderConfig(
        name="claude55",
        baseUrl="https://example.invalid",
        apiKeyRef="trainer.test",
        model="claude-haiku-5-5",
        protocol="anthropic_messages",
    )
    svc = ProviderService(cfg, api_key="sk-test-key")
    monkeypatch.setattr(svc, "_direct_http_client", lambda *_a, **_kw: _FakeHttpClient())
    obs, _ = probe_thinking_capability(svc, cfg, "sk-test-key")
    assert obs is True
    assert len(sent_thinkings) == 2
    assert sent_thinkings[0]["type"] == "enabled"
    assert sent_thinkings[1] == {"type": "adaptive"}


def test_anthropic_agent_binding_retries_with_adaptive_thinking_on_call_and_stream(
    monkeypatch: Any,
) -> None:
    """OC-BUG-07: Claude 4.5/5.5 models reject thinking.type='enabled' on normal
    chat/agent calls and streams when reasoning_effort is set. Both _anthropic_call
    and _anthropic_stream must retry once with thinking={'type': 'adaptive'} +
    output_config.effort and learn adaptive for subsequent turns."""
    import asyncio
    from collections.abc import AsyncIterator
    from contextlib import asynccontextmanager

    from app.llm.agent_binding import ProviderAgentBinding
    from app.llm.provider.thinking import reset_learned_policies

    reset_learned_policies()
    try:
        sent_call_payloads: list[dict[str, Any]] = []
        sent_stream_payloads: list[dict[str, Any]] = []

        class _FakeResp:
            def __init__(self, status_code: int, payload: dict[str, Any], text: str = "") -> None:
                self.status_code = status_code
                self._payload = payload
                self.text = text or str(payload)

            def json(self) -> dict[str, Any]:
                return self._payload

        class _FakeStreamResp:
            def __init__(self, status_code: int, body_text: str, lines: list[str] | None = None) -> None:
                self.status_code = status_code
                self._body_text = body_text
                self._lines = lines or []

            async def aread(self) -> bytes:
                return self._body_text.encode("utf-8")

            async def aiter_lines(self) -> Any:
                for line in self._lines:
                    yield line

        cfg = ProviderConfig(
            name="claude55-chat",
            baseUrl="https://opencode.ai/inference/go/anthropic/v1",
            apiKeyRef="trainer.test",
            model="claude-haiku-5-5",
            protocol="anthropic_messages",
            requestDefaults={"reasoning_effort": "medium"},
        )
        svc = ProviderService(cfg, api_key="sk-test-key")
        binding = ProviderAgentBinding(provider_service=svc, max_tokens=1024)

        async def _fake_post(payload: dict[str, Any], api_key: str) -> Any:
            _ = api_key
            sent_call_payloads.append(dict(payload))
            thinking = payload.get("thinking")
            if isinstance(thinking, dict) and thinking.get("type") == "enabled":
                return _FakeResp(
                    400,
                    {"error": {"message": '"thinking.type.enabled" is not supported. Use "thinking.type.adaptive".'}},
                    '{"error":{"message":"\\"thinking.type.enabled\\" is not supported. Use \\"thinking.type.adaptive\\"."}}',
                )
            return _FakeResp(
                200,
                {"content": [{"type": "text", "text": "391"}], "stop_reason": "end_turn"},
            )

        monkeypatch.setattr(binding, "_anthropic_post_payload", _fake_post)
        res = asyncio.run(binding._anthropic_call([{"role": "user", "content": "17*23"}], None))  # noqa: SLF001
        assert res["content"] == "391"
        assert len(sent_call_payloads) == 2
        assert sent_call_payloads[0]["thinking"]["type"] == "enabled"
        assert sent_call_payloads[1]["thinking"] == {"type": "adaptive"}
        assert sent_call_payloads[1].get("output_config") == {"effort": "medium"}

        # Subsequent call should send adaptive proactively (1 attempt, zero wasted 400).
        sent_call_payloads.clear()
        res2 = asyncio.run(binding._anthropic_call([{"role": "user", "content": "17*23"}], None))  # noqa: SLF001
        assert res2["content"] == "391"
        assert len(sent_call_payloads) == 1
        assert sent_call_payloads[0]["thinking"] == {"type": "adaptive"}

        # Reset learned state and verify _anthropic_stream also retries cleanly on 400!
        reset_learned_policies()

        class _FakeAsyncClient:
            async def __aenter__(self) -> _FakeAsyncClient:
                return self

            async def __aexit__(self, *args: object) -> None:
                return None

            @asynccontextmanager
            async def stream(
                self, method: str, url: str, *, json: dict[str, Any], headers: dict[str, str]
            ) -> AsyncIterator[_FakeStreamResp]:
                _ = (method, url, headers)
                sent_stream_payloads.append(dict(json))
                thinking = json.get("thinking")
                if isinstance(thinking, dict) and thinking.get("type") == "enabled":
                    yield _FakeStreamResp(
                        400,
                        '{"error":{"message":"\\"thinking.type.enabled\\" is not supported. Use \\"thinking.type.adaptive\\"."}}',
                    )
                    return
                yield _FakeStreamResp(
                    200,
                    "",
                    [
                        'event: content_block_delta',
                        'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"391"}}',
                        'event: message_delta',
                        'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
                        'event: message_stop',
                        'data: {"type":"message_stop"}',
                    ],
                )

        monkeypatch.setattr(binding, "_async_http_client", lambda **_kw: _FakeAsyncClient())

        async def _collect_stream() -> str:
            chunks: list[str] = []
            async for ev in binding._anthropic_stream([{"role": "user", "content": "17*23"}], None):  # noqa: SLF001
                if ev.get("type") == "delta":
                    chunks.append(str(ev.get("delta") or ""))
            return "".join(chunks)

        streamed = asyncio.run(_collect_stream())
        assert streamed == "391"
        assert len(sent_stream_payloads) == 2
        assert sent_stream_payloads[0]["thinking"]["type"] == "enabled"
        assert sent_stream_payloads[1]["thinking"] == {"type": "adaptive"}
        assert sent_stream_payloads[1].get("output_config") == {"effort": "medium"}
    finally:
        reset_learned_policies()


def test_gemini_native_protocol_probe_preview_forwards_extra_and_opencode_headers(
    monkeypatch: Any,
) -> None:
    """OC-BUG-08: _native_protocol_probe_preview for Gemini must forward extra_headers
    and auto-injected x-opencode-session via _gemini_probe_headers."""
    seen_headers: list[dict[str, str]] = []

    class _FakeResp:
        status_code = 200
        text = "{}"

        def json(self) -> dict[str, Any]:
            return {"candidates": [{"content": {"parts": [{"text": "OK"}]}}]}

    class _FakeHttpClient:
        def __enter__(self) -> _FakeHttpClient:
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def post(self, url: str, *, json: dict[str, Any], headers: dict[str, str]) -> _FakeResp:
            _ = (url, json)
            seen_headers.append(dict(headers))
            return _FakeResp()

    cfg = ProviderConfig(
        name="oc-gemini",
        baseUrl="https://opencode.ai/inference/go/google/v1beta",
        apiKeyRef="trainer.test",
        model="gemini-4-argon",
        protocol="gemini_generate_content",
        requestDefaults={"extra_headers": {"x-custom-trace": "trace-1"}},
    )
    svc = ProviderService(cfg, api_key="sk-test-key")
    monkeypatch.setattr(svc, "_direct_http_client", lambda *_a, **_kw: _FakeHttpClient())
    preview = svc._native_protocol_probe_preview(  # noqa: SLF001
        protocol="gemini_generate_content",
        provider=cfg,
        api_key="sk-test-key",
        prompt="Reply OK",
    )
    assert preview == "OK"
    assert len(seen_headers) == 1
    assert seen_headers[0].get("x-custom-trace") == "trace-1"
    assert seen_headers[0].get("x-opencode-session")


def test_library_read_file_resolves_canonical_pdf_markdown_path(tmp_path: Any) -> None:
    """OC-BUG-10: library_read(action='search') returns canonical_markdown_path
    ('Trainer Library/.trainer-resources/markdown/<id>.md') for uploaded PDFs.
    Passing that exact path to library_read(action='read_file') must read the
    extracted markdown cleanly instead of failing with 'Sandbox path does not exist'."""
    import asyncio
    import base64

    import fitz
    from fastapi.testclient import TestClient

    from app.core.config import AppSettings
    from app.llm.tool_handlers.organization_and_sandbox import _handle_read_sandbox_file
    from app.llm.tool_handlers.registry_core import ToolContext
    from app.llm.tool_handlers.search_and_research import _handle_search_resources
    from app.main import create_app

    lib_dir = tmp_path / "lib"
    lib_dir.mkdir()
    app = create_app(
        AppSettings(
            app_name="oc-bug-10-test",
            host="127.0.0.1",
            port=8765,
            data_dir=lib_dir,
            database_name="t.db",
            default_session_stage="intake",
            summary_message_limit=6,
        )
    )
    runtime = app.state.runtime
    ws = "ws-oc-bug-10"
    doc = fitz.open()
    page = doc.new_page()
    page.insert_textbox(
        fitz.Rect(50, 72, 545, 780),
        "Line 1: Raft Consensus\nLine 2: Marker RAFT_TERM_SAFETY_991\nLine 3: End",
        fontsize=12,
    )
    pdf_bytes = doc.tobytes()
    doc.close()

    with TestClient(app) as client:
        up = client.post(
            "/v1/library/resources/upload",
            json={
                "workspace_id": ws,
                "kind": "pdf",
                "name": "raft.pdf",
                "source": str(tmp_path / "raft.pdf"),
                "content": base64.b64encode(pdf_bytes).decode("ascii"),
                "content_encoding": "base64",
            },
        ).json()
        res_id = up["id"]
        client.post("/v1/library/resources/action", json={"op": "index", "workspace_id": ws, "resource_id": res_id})

        ctx = ToolContext(runtime=runtime, workspace_id=ws, session_id="s-1")
        search_out = asyncio.run(_handle_search_resources(ctx, {"query": "RAFT_TERM_SAFETY_991", "limit": 5}))
        hits = search_out.get("hits") or []
        assert hits, f"Expected search hit for uploaded PDF, got {search_out}"
        hit_path = str(hits[0].get("path") or "")
        assert ".trainer-resources/markdown/" in hit_path

        read_full = asyncio.run(_handle_read_sandbox_file(ctx, {"path": hit_path}))
        assert read_full.get("ok") is True, f"Full read failed: {read_full}"
        assert "RAFT_TERM_SAFETY_991" in str(read_full.get("content") or "")

        read_slice = asyncio.run(
            _handle_read_sandbox_file(ctx, {"path": hit_path, "start_line": 1, "end_line": 60})
        )
        assert read_slice.get("ok") is True, f"Line-sliced read failed: {read_slice}"
        assert "RAFT_TERM_SAFETY_991" in str(read_slice.get("content") or "")

        # Traversal outside sandbox must remain strictly rejected.
        traversal = asyncio.run(_handle_read_sandbox_file(ctx, {"path": "../../etc/passwd"}))
        assert traversal.get("ok") is False
