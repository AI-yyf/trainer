from __future__ import annotations

from types import SimpleNamespace

from app.llm.provider.connectivity_and_probes import create_chat_completion_negotiated_sync
from app.llm.provider.param_repair import (
    MAX_COMPLETION_TOKENS_UNSUPPORTED,
    apply_learned_output_cap,
    classify_parameter_rejection,
    learned_output_cap,
    remember_output_cap,
)
from app.llm.provider.thinking import reset_learned_policies


class _HttpErr(Exception):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code


def test_classify_output_cap_clamp_and_context_remainder() -> None:
    repaired, repairs, cap = classify_parameter_rejection(
        _HttpErr(400, "max_tokens: maximum allowed is 8192"),
        {"model": "x", "max_tokens": 16384},
    )
    assert repairs == ()
    assert cap == 8192
    assert repaired is not None and repaired["max_tokens"] == 8192

    rem_repaired, _, rem_cap = classify_parameter_rejection(
        _HttpErr(400, "This model's maximum context length is 16384 tokens. However, you requested 18000 tokens (12000 in the messages, 6000 in the completion)."),
        {"model": "x", "max_tokens": 6000},
    )
    assert rem_cap == 16384 - 12000 - 256
    assert rem_repaired is not None and rem_repaired["max_tokens"] == 4128


def test_classify_rename_both_ways_and_strip_params_and_temp_range() -> None:
    r1, repairs1, _ = classify_parameter_rejection(
        _HttpErr(400, "Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens' instead."),
        {"model": "x", "max_tokens": 4096},
    )
    assert r1 == {"model": "x", "max_completion_tokens": 4096}
    assert "max_tokens" in repairs1

    r2, repairs2, _ = classify_parameter_rejection(
        _HttpErr(400, "Unknown parameter: 'max_completion_tokens'"),
        {"model": "x", "max_completion_tokens": 4096},
    )
    assert r2 == {"model": "x", "max_tokens": 4096}
    assert MAX_COMPLETION_TOKENS_UNSUPPORTED in repairs2

    r3, repairs3, _ = classify_parameter_rejection(
        _HttpErr(422, "Unexpected parameter: stream_options and reasoning_effort"),
        {"model": "x", "stream_options": {"include_usage": True}, "reasoning_effort": "high", "extra_body": {"reasoning_effort": "high", "keep": 1}},
    )
    assert repairs3 == ("stream_options", "reasoning_effort")
    assert r3 == {"model": "x", "extra_body": {"keep": 1}}

    r4, _, cap4 = classify_parameter_rejection(
        _HttpErr(400, "Invalid temperature: must be between 0.01 and 1.0"),
        {"model": "x", "temperature": 0.0},
    )
    assert cap4 is None
    assert r4 == {"model": "x", "temperature": 0.01}


def test_learned_output_cap_reuse_and_reset() -> None:
    reset_learned_policies()
    provider = SimpleNamespace(base_url="https://api.example/v1", model="demo", protocol="openai_chat_completions_compatible")
    remember_output_cap(provider, 8192)
    assert learned_output_cap(provider) == 8192
    assert apply_learned_output_cap({"max_tokens": 16384}, provider) == {"max_tokens": 8192}
    remember_output_cap(provider, 4096)
    assert learned_output_cap(provider) == 4096
    reset_learned_policies()
    assert learned_output_cap(provider) is None


def test_negotiation_caps_parameter_repairs_at_two_per_request() -> None:
    reset_learned_policies()
    attempts = 0
    errors = [
        _HttpErr(400, "Unknown parameter: 'stream_options'"),
        _HttpErr(400, "Unknown parameter: 'top_p'"),
        _HttpErr(400, "Unknown parameter: 'top_k'"),
    ]

    def create(**_kwargs: object) -> None:
        nonlocal attempts
        err = errors[min(attempts, len(errors) - 1)]
        attempts += 1
        raise err

    svc = SimpleNamespace(
        _thinking_scope=lambda _p: SimpleNamespace(base_url="https://gw/v1", model="m", protocol="openai_chat_completions_compatible"),
        _retry_payload_for_thinking=lambda *_a: None,
    )
    client = SimpleNamespace(chat=SimpleNamespace(completions=SimpleNamespace(create=create)))
    try:
        try:
            create_chat_completion_negotiated_sync(
                svc,
                client,
                {"model": "m", "stream_options": {"include_usage": True}, "top_p": 0.9, "top_k": 20},
            )
        except _HttpErr:
            pass
        # 1 initial + 2 parameter repairs = 3 calls total.
        assert attempts == 3
    finally:
        reset_learned_policies()
