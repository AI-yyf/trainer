"""Any model works out of the box: a provider's or a model's *name* changes nothing.

What Trainer puts on the wire for a turn is the same for a reasoning model, a
non-reasoning one, or a gateway whose name mentions a vendor: no ``thinking``
field, no reasoning budget of Trainer's own, no effort level — unless the
learner declared one. One generous output cap applies to every model alike,
and a provider that refuses it is asked once more without it.

A reply is never replayed on a guess. One that comes back cut off is delivered
as it is; one that comes back with nothing visible is asked for again only when
the retry would really get more room — and when it would not, the learner is
told the reply fell short, not that the connection failed.

Regular expressions do remain in the runtime, and these tests pin what they
read: a *provider's answer* (a rejection message, response headers) or marker
syntax in a reply — never a model's name.
"""

from __future__ import annotations

import inspect
from collections.abc import Mapping
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.models import ProviderConfig, ProviderTestResponse, UserProfile
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.provider import text as provider_text
from app.llm.provider.context_budget import DEFAULT_COACHING_MAX_OUTPUT_TOKENS
from app.llm.provider.thinking import (
    reset_learned_policies,
    resolve_thinking_policy,
    thinking_rejection_policy,
)
from app.llm.provider_service import ProviderService, _should_fingerprint_gateway

# Reasoning-first models, plain models, and names that mention a vendor or a
# gateway — in the model, the provider, or both.
MODEL_IDENTITIES = [
    ("MiniMax-M3", "MiniMax relay", "https://minimax-relay.example/v1"),
    ("MiniMax-M2.7", "New API", "https://gateway.example/v1"),
    ("deepseek-reasoner", "DeepSeek", "https://api.deepseek.example/v1"),
    ("deepseek-r1-0528", "One-API", "https://one-api.example/v1"),
    ("glm-4.5-z", "Zhipu", "https://open.bigmodel.example/api/v4"),
    ("qwq-32b", "Alibaba", "https://dashscope.example/v1"),
    ("o3-mini", "OpenAI", "https://api.openai.example/v1"),
    ("kimi-k2", "Moonshot", "https://api.moonshot.example/v1"),
    ("qwen3-235b-thinking", "Qwen", "https://qwen.example/v1"),
    ("gpt-4.1-mini", "OpenAI", "https://api.openai.example/v1"),
    ("claude-sonnet-4-5", "Anthropic", "https://api.anthropic.example/v1"),
    ("some-plain-model", "plain", "https://plain.example/v1"),
]

# Nothing of Trainer's own making may switch a model's reasoning on, off, or
# down to a budget.
REASONING_INTERVENTION_FIELDS = {
    "thinking",
    "reasoning_effort",
    "reasoningEffort",
    "reasoning",
    "enable_thinking",
    "thinkingBudget",
    "thinking_budget",
    "budget_tokens",
    "budgetTokens",
}

QUESTION = "这篇论文的主张是什么？"


class ProviderRefusal(Exception):
    """An SDK-shaped error: a status and a message from the provider."""

    def __init__(self, status_code: int, message: str, param: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.param = param


def _provider(model: str, name: str, base_url: str, **overrides: Any) -> ProviderConfig:
    fields: dict[str, Any] = {
        "name": name,
        "baseUrl": base_url,
        "apiKeyRef": "trainer.out-of-the-box",
        "model": model,
        "protocol": "openai_chat_completions_compatible",
    }
    fields.update(overrides)
    return ProviderConfig(**fields)


def _profile() -> UserProfile:
    return UserProfile(
        long_term_goal="学会读薄薄的一篇论文",
        weekly_hours=4,
        teaching_style="guided",
        answer_policy="guided",
    )


def _interventions(payload: Mapping[str, Any]) -> set[str]:
    """Reasoning intervention fields at the top level and inside ``extra_body``."""
    found = set(payload) & REASONING_INTERVENTION_FIELDS
    extra_body = payload.get("extra_body")
    if isinstance(extra_body, dict):
        found |= set(extra_body) & REASONING_INTERVENTION_FIELDS
    return found


def _wire_kwargs(provider: ProviderConfig) -> dict[str, Any]:
    """What a turn hands the OpenAI client, before any request goes out."""
    service = ProviderService(config=provider, api_key="sk-test")
    return service._apply_request_defaults(
        {"model": provider.model, "messages": [{"role": "user", "content": "讲讲这一段"}]},
        provider,
    )


def _chat_response(content: str | None, finish_reason: str) -> MagicMock:
    choice = MagicMock()
    choice.message.content = content
    choice.finish_reason = finish_reason
    response = MagicMock()
    response.choices = [choice]
    return response


def _client_with(responses: list[MagicMock]) -> tuple[AsyncMock, AsyncMock]:
    """A client that answers with each response in turn, repeating the last one."""
    queue = list(responses)

    async def create(**_kwargs: Any) -> MagicMock:
        return queue.pop(0) if len(queue) > 1 else queue[0]

    mocked = AsyncMock(side_effect=create)
    create = mocked
    client = AsyncMock()
    client.chat.completions.create = create
    return client, create


# ------------------------------------------------------------------- the wire


def test_a_turn_carries_no_thinking_intervention_whatever_the_model_is_called() -> None:
    shapes = set()
    for model, name, base_url in MODEL_IDENTITIES:
        wire = _wire_kwargs(_provider(model, name, base_url))
        assert _interventions(wire) == set(), (model, name, sorted(_interventions(wire)))
        shapes.add(frozenset(wire))
    # One shape for every model: the message, and nothing else added.
    assert shapes == {frozenset({"model", "messages"})}


def test_an_unrelated_default_does_not_sneak_thinking_in() -> None:
    # A profile that sets a temperature is not a licence to switch thinking off.
    for model, name, base_url in MODEL_IDENTITIES[:4]:
        wire = _wire_kwargs(_provider(model, name, base_url, requestDefaults={"temperature": 0.3}))
        assert wire["temperature"] == 0.3
        assert _interventions(wire) == set(), (model, wire)


def test_an_explicit_choice_reaches_every_model_equally() -> None:
    # The learner's own declaration is honoured the same way for every model.
    for model, name, base_url in MODEL_IDENTITIES:
        declared = _provider(model, name, base_url, requestDefaults={"thinking": {"type": "disabled"}})
        assert _wire_kwargs(declared)["extra_body"]["thinking"] == {"type": "disabled"}, model


@pytest.mark.asyncio
async def test_the_wire_of_a_real_turn_is_the_same_for_every_model_name() -> None:
    """Through the binding the coach actually uses, with the client captured."""
    shapes = set()
    for model, name, base_url in MODEL_IDENTITIES:
        service = ProviderService(config=_provider(model, name, base_url), api_key="sk-test")
        binding = ProviderAgentBinding(provider_service=service)
        client, create = _client_with([_chat_response("visible", "stop")])
        with patch.object(service, "_get_client", return_value=client):
            result = await binding.build_agent_provider().call(
                [{"role": "user", "content": "hello"}],
                [{"type": "function", "name": "probe", "parameters": {"type": "object"}}],
            )
        assert result["content"] == "visible"
        first_call = create.await_args
        assert first_call is not None and first_call.kwargs
        kwargs = first_call.kwargs
        assert _interventions(kwargs) == set(), (model, sorted(_interventions(kwargs)))
        # One generous output cap for every model alike, never a vendor's budget.
        assert kwargs["max_tokens"] == DEFAULT_COACHING_MAX_OUTPUT_TOKENS, (model, kwargs["max_tokens"])
        shapes.add(frozenset(kwargs))
    assert len(shapes) == 1, shapes


def test_a_binding_built_without_a_budget_gets_the_generous_cap() -> None:
    # Nowhere does a forgotten argument bring back a small cap of the binding's own.
    service = ProviderService(config=_provider("m", "p", "https://p.example/v1"), api_key="sk-test")
    assert ProviderAgentBinding(provider_service=service)._max_tokens == DEFAULT_COACHING_MAX_OUTPUT_TOKENS


@pytest.mark.asyncio
async def test_a_provider_that_refuses_the_cap_is_asked_once_more_without_it() -> None:
    """The cap is not worth a failure: a provider that names it as too large is
    answered once more with no cap at all, and that is remembered for the model."""
    reset_learned_policies()
    provider = _provider("deepseek-chat", "DeepSeek", "https://api.deepseek.example/v1")
    service = ProviderService(config=provider, api_key="sk-test")
    caps: list[int | None] = []

    def create(**kwargs: Any) -> MagicMock:
        caps.append(kwargs.get("max_tokens"))
        if len(caps) == 1:
            raise ProviderRefusal(
                400,
                "Invalid max_tokens value: must be <= 8192 for this model",
                param="max_tokens",
            )
        return _chat_response("ok", "stop")

    client = AsyncMock()
    client.chat.completions.create = AsyncMock(side_effect=create)
    with patch.object(service, "_get_client", return_value=client):
        reply = await service.coaching_reply(_profile(), QUESTION)
    try:
        assert reply == "ok"
        assert caps == [DEFAULT_COACHING_MAX_OUTPUT_TOKENS, None]
        assert service.consume_last_reply_failure() is None
        # Learned: the next turn starts without the cap instead of paying again.
        following = service._apply_request_defaults({"model": provider.model, "messages": []}, provider)
        assert "max_tokens" not in following
    finally:
        reset_learned_policies()


# ------------------------------------------------------- truncated replies


def _caps(create: AsyncMock) -> list[int | None]:
    """The output cap asked for on each request the client saw."""
    return [call.kwargs["max_tokens"] for call in create.await_args_list if call.kwargs]


async def _plain_turn(service: ProviderService, responses: list[MagicMock]) -> tuple[str, list[int | None]]:
    client, create = _client_with(responses)
    with patch.object(service, "_get_client", return_value=client):
        reply = await service.coaching_reply(_profile(), QUESTION, response_language="zh-CN")
    return reply, _caps(create)


@pytest.mark.asyncio
async def test_a_reply_that_ran_out_of_output_gets_one_more_request() -> None:
    """Whatever the model is called: at most one more request, never a loop,
    and a complete second answer is the one delivered."""
    cut = _chat_response("半句话就", "length")
    whole = _chat_response("完整回答", "stop")
    for model, name, base_url in MODEL_IDENTITIES[:5]:
        service = ProviderService(config=_provider(model, name, base_url), api_key="sk-test")
        reply, caps = await _plain_turn(service, [cut, whole, whole])
        assert (reply, caps) == ("完整回答", [DEFAULT_COACHING_MAX_OUTPUT_TOKENS, DEFAULT_COACHING_MAX_OUTPUT_TOKENS]), (model, reply, caps)
        assert service.consume_last_reply_failure() is None


@pytest.mark.asyncio
async def test_a_reply_that_stays_cut_off_is_an_incomplete_turn_not_a_half_answer() -> None:
    for model, name, base_url in MODEL_IDENTITIES[:5]:
        service = ProviderService(config=_provider(model, name, base_url), api_key="sk-test")
        reply, caps = await _plain_turn(service, [_chat_response("半句话就", "length")])
        assert len(caps) == 2, (model, caps)
        failure = service.consume_last_reply_failure()
        assert failure is not None, model
        assert failure["error_category"] == "truncated_or_empty", (model, failure)
        # Never passed off as a finished reply.
        assert "半句话就" not in reply, (model, reply)


@pytest.mark.asyncio
async def test_nothing_visible_gets_the_same_one_more_request() -> None:
    service = ProviderService(
        config=_provider("deepseek-reasoner", "DeepSeek", "https://api.deepseek.example/v1"), api_key="sk-test",
    )
    reply, caps = await _plain_turn(
        service, [_chat_response(None, "length"), _chat_response("recovered answer", "stop")]
    )
    assert (reply, caps) == ("recovered answer", [DEFAULT_COACHING_MAX_OUTPUT_TOKENS, DEFAULT_COACHING_MAX_OUTPUT_TOKENS])
    assert service.consume_last_reply_failure() is None


@pytest.mark.asyncio
async def test_nothing_visible_twice_is_reported_honestly() -> None:
    for model, name, base_url in MODEL_IDENTITIES[:5]:
        service = ProviderService(config=_provider(model, name, base_url), api_key="sk-test")
        reply, caps = await _plain_turn(service, [_chat_response(None, "length")])
        assert len(caps) == 2, (model, caps)
        failure = service.consume_last_reply_failure()
        assert failure is not None, model
        assert failure["error_category"] == "truncated_or_empty", (model, failure)
        # The model ran out of output; the connection is fine and is not blamed.
        assert "模型这次没有给出完整的可见回复" in reply, (model, reply)
        assert "提高模型的输出上限" in reply, (model, reply)
        assert "连接不可用" not in reply and "API 密钥" not in reply, (model, reply)


@pytest.mark.asyncio
async def test_a_cap_the_learner_set_is_honoured_by_the_retry_too() -> None:
    service = ProviderService(
        config=_provider(
            "deepseek-reasoner",
            "DeepSeek",
            "https://api.deepseek.example/v1",
            requestDefaults={"maxOutputTokens": 2048},
        ),
        api_key="sk-test",
    )
    _, caps = await _plain_turn(service, [_chat_response(None, "length"), _chat_response("ok", "stop")])
    assert caps == [2048, 2048]


@pytest.mark.asyncio
async def test_where_more_room_exists_the_retry_asks_for_it() -> None:
    service = ProviderService(
        config=_provider("some-model", "plain", "https://plain.example/v1"), api_key="sk-test",
    )
    # A lecture turn starts on a smaller budget than the full coaching default.
    with patch.object(service, "_coaching_requested_output_tokens", return_value=4096):
        reply, caps = await _plain_turn(service, [_chat_response(None, "length"), _chat_response("ok", "stop")])
    assert reply == "ok"
    assert caps[0] == 4096
    assert caps[1] is not None and caps[1] > 4096, caps


def test_a_reply_that_fell_short_is_not_described_as_a_connection_fault() -> None:
    service = ProviderService(api_key="sk-test")
    short = service.provider_failure_reply(
        "truncated_or_empty", "Provider response reached its output limit before completion.", "zh-CN"
    )
    assert "模型这次没有给出完整的可见回复" in short
    assert "连接不可用" not in short
    english = service.provider_failure_reply("truncated_or_empty", None, "en-US")
    assert "The model answered, but not with a complete visible reply" in english
    assert "blocked on the provider path" not in english
    # A connection that really is unusable keeps saying so.
    refused = service.provider_failure_reply("invalid_key_or_permission", "Error code: 401", "zh-CN")
    assert "当前模型连接不可用" in refused


# ------------------------------------------------------ the remaining regexes


def test_the_thinking_regexes_read_a_rejection_not_a_model_name() -> None:
    # A 400 that names the thinking field and refuses it is classified...
    refusal = ProviderRefusal(400, "Invalid request: thinking.type is not allowed for this model")
    assert thinking_rejection_policy(refusal, attempted="disabled") == "omit"
    # ...and nothing else is: not another parameter, not another status.
    assert thinking_rejection_policy(ProviderRefusal(400, "temperature is not allowed")) is None
    assert thinking_rejection_policy(ProviderRefusal(500, "thinking")) is None
    # A model's or a provider's name alone never selects a policy.
    for model, name, _ in MODEL_IDENTITIES:
        policy = resolve_thinking_policy({"model": model, "messages": []}, _provider(model, name, "x"))
        assert policy == "omit", (model, name)


def test_the_gateway_name_regex_only_adds_a_diagnostic_line() -> None:
    """Naming a provider after a gateway changes one diagnostic, no decision."""
    plain = _provider("some-model", "plain relay", "https://relay.example/v1")
    named = plain.model_copy(update={"name": "New API relay"})
    assert _should_fingerprint_gateway(plain) is False
    assert _should_fingerprint_gateway(named) is True
    fingerprint_line = "Gateway fingerprint: newapi_channel_conn (New API v1)."

    def outcomes(provider: ProviderConfig) -> tuple[dict[str, Any], list[str], int]:
        service = ProviderService(config=provider, api_key="sk-test")
        client = MagicMock()
        client.chat.completions.create = MagicMock(return_value=_chat_response("OK", "stop"))
        fingerprint = MagicMock(return_value=[fingerprint_line])
        with (
            patch.object(service, "_get_sync_openai_class", return_value=MagicMock(return_value=client)),
            patch.object(service, "_gateway_fingerprint_diagnostics", fingerprint),
        ):
            result = service._with_capability_truth(
                ProviderTestResponse(ok=True, detail="chat probe passed"), provider, "sk-test"
            )
        decided = {
            "ok": result.ok,
            "capability_evidence": [item.model_dump() for item in result.capability_evidence],
            "tools_ready": result.tools_ready,
            "tool_probe_status": result.tool_probe_status,
            "streaming_ready": result.streaming_ready,
            "thinking_ready": result.thinking_ready,
        }
        return decided, list(result.diagnostics), fingerprint.call_count

    plain_decided, plain_diagnostics, plain_calls = outcomes(plain)
    named_decided, named_diagnostics, named_calls = outcomes(named)
    # Same verdicts on every capability; only the diagnostic differs.
    assert plain_decided == named_decided
    assert (plain_calls, named_calls) == (0, 1)
    assert [line for line in named_diagnostics if line not in plain_diagnostics] == [fingerprint_line]
    assert [line for line in plain_diagnostics if line not in named_diagnostics] == []


def test_the_remaining_text_regexes_read_markers_in_a_reply_not_its_origin() -> None:
    """Output cleaning recognises marker syntax in the reply itself.

    These cleaners take the reply and nothing else — no provider, no model — so
    they cannot behave differently for one model's name than another's; what
    they look for is a marker a provider actually emitted (a ``<think>`` block,
    a vendor's control tag), which is transport noise rather than prose.
    """
    for cleaner in (
        provider_text._visible_model_text,
        provider_text._strip_provider_control_markers,
        provider_text._strip_reasoning_blocks,
        provider_text._has_hidden_reasoning,
    ):
        parameters = list(inspect.signature(cleaner).parameters)
        assert not {"provider", "model", "config"} & set(parameters), cleaner.__name__

    assert provider_text._visible_model_text("<think>plan</think>\nvisible") == "visible"
    assert provider_text._has_hidden_reasoning("<think>plan</think>\nvisible") is False
    assert provider_text._has_hidden_reasoning("<think>only reasoning</think>") is True
    # A vendor control marker is known by its literal syntax, wherever it appears.
    marked = "]<]minimax[>[<tool_call>{}</tool_call>]<]minimax[>[这里才是回答。"
    cleaned = provider_text._strip_provider_control_markers(marked)
    assert "这里才是回答。" in cleaned
    assert "]<]minimax[>[" not in cleaned


# ------------------------------------------------- a maximum below the cap


@pytest.mark.parametrize(
    "model, limit",
    [
        ("claude-3-5-sonnet-latest", 8192),
        ("claude-3-5-haiku-20241022", 8192),
        ("claude-3-haiku-20240307", 4096),
        ("anthropic/claude-3-opus-20240229", 4096),
        ("claude-3-7-sonnet-latest", 8192),
    ],
)
def test_a_model_whose_maker_refuses_more_than_its_maximum_is_asked_for_no_more(
    model: str, limit: int
) -> None:
    """The generous cap is for every model that can take it. A family whose
    documented maximum is below it is refused outright by its maker (Anthropic
    does not clamp), so every path asks for that maximum instead."""
    provider = _provider(model, "Anthropic", "https://api.anthropic.example/v1", protocol="anthropic_messages")
    service = ProviderService(config=provider, api_key="sk-test")

    assert ProviderAgentBinding(provider_service=service)._max_tokens == limit
    assert ProviderAgentBinding(provider_service=service, max_tokens=32_000)._max_tokens == limit
    assert service._desired_output_token_budget(model=model) == limit
    assert service._effective_output_token_budget([{"role": "user", "content": "hi"}]) == limit
    # No headroom above the maximum: a truncated reply is not asked for again
    # with a larger budget that would be refused, and a probe stays within it.
    assert service._escalated_reply_budget(limit) is None
    assert service._probe_retry_budget(provider, 96) == limit


def test_a_limit_the_learner_set_for_the_model_wins_over_the_table() -> None:
    provider = _provider(
        "claude-3-5-sonnet-latest",
        "Anthropic",
        "https://api.anthropic.example/v1",
        protocol="anthropic_messages",
        max_output_tokens=2000,
    )
    service = ProviderService(config=provider, api_key="sk-test")

    assert service._desired_output_token_budget(model=provider.model) == 2000
    assert service._probe_retry_budget(provider, 96) == 2000


def test_the_table_leaves_every_other_model_the_generous_cap() -> None:
    for model in ("claude-sonnet-4-5", "claude-opus-4-1", "MiniMax-M3", "m"):
        provider = _provider(model, "p", "https://p.example/v1")
        service = ProviderService(config=provider, api_key="sk-test")
        assert service._desired_output_token_budget(model=model) == DEFAULT_COACHING_MAX_OUTPUT_TOKENS, model
        assert ProviderAgentBinding(provider_service=service)._max_tokens == DEFAULT_COACHING_MAX_OUTPUT_TOKENS, model
