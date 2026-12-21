"""Regression tests for thinking output budgets, cross-loop client safety,
and executed practice capability dimension evidence.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI

from app.core.models import (
    CapabilityFlags,
    EvaluateCurrentFileRequest,
    EvaluationCheck,
    EvaluationReport,
    ProviderConfig,
    TrainingCardCandidateSnapshot,
)
from app.features.learning.training.skill_evidence import (
    _card_capability_dimension,
    record_executed_training_evidence,
)
from app.llm.provider_service import ProviderService
from tests.client_fixtures import build_client


def _make_thinking_config(
    model: str = "MiniMax-M2.7-highspeed",
    *,
    max_output_tokens: int | None = None,
) -> ProviderConfig:
    return ProviderConfig(
        name="thinking-provider",
        protocol="openai_chat_completions_compatible",
        baseUrl="https://example.invalid/v1",
        apiKeyRef="ref",
        model=model,
        maxOutputTokens=max_output_tokens,
        capabilities=CapabilityFlags(
            chat=True,
            streaming=True,
            tools=True,
            thinking=True,
        ),
    )


def test_desired_output_token_budget_grants_headroom_for_thinking_models() -> None:
    thinking_svc = ProviderService(config=_make_thinking_config(), api_key="sk-test")
    assert thinking_svc._desired_output_token_budget(prefer_configured_output=True) >= 8192
    assert thinking_svc._desired_output_token_budget(prefer_configured_output=False) >= 8192

    capped_svc = ProviderService(
        config=_make_thinking_config(max_output_tokens=2048),
        api_key="sk-test",
    )
    assert capped_svc._desired_output_token_budget(prefer_configured_output=True) == 2048

    plain_cfg = ProviderConfig(
        name="plain-provider",
        protocol="openai_chat_completions_compatible",
        baseUrl="https://example.invalid/v1",
        apiKeyRef="ref",
        model="gpt-4.1-mini",
        capabilities=CapabilityFlags(chat=True, streaming=True, thinking=False),
    )
    plain_svc = ProviderService(config=plain_cfg, api_key="sk-test")
    # A generous visible-answer default replaced the old 1024 cap: normal
    # teaching replies are never truncated by the runtime itself.
    assert plain_svc._desired_output_token_budget(prefer_configured_output=True) == 16384


def test_chat_completion_scales_small_max_tokens_for_thinking_models(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc = ProviderService(config=_make_thinking_config(), api_key="sk-test")
    seen_max_tokens: list[int | None] = []

    monkeypatch.setattr(svc, "_get_client", lambda: object())

    async def fake_create_chat_completion(
        *,
        client: Any,
        model: str,
        messages: list[dict[str, Any]],
        temperature: float = 0.7,
        max_tokens: int | None = None,
    ) -> tuple[Any, dict[str, Any]]:
        seen_max_tokens.append(max_tokens)
        return (
            SimpleNamespace(
                choices=[
                    SimpleNamespace(
                        message=SimpleNamespace(content="Scaled briefing output."),
                        finish_reason="stop",
                    )
                ]
            ),
            {},
        )

    monkeypatch.setattr(svc, "_create_chat_completion", fake_create_chat_completion)

    reply = asyncio.run(
        svc.chat_completion(
            [{"role": "user", "content": "Briefly explain loop invariants."}],
            temperature=0.4,
            max_tokens=400,
        )
    )
    assert reply == "Scaled briefing output."
    assert seen_max_tokens == [8192]


def test_provider_service_recreates_client_across_different_event_loops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    svc = ProviderService(config=_make_thinking_config(), api_key="sk-test")
    created_clients: list[object] = []

    class DummyAsyncOpenAI:
        def __init__(self, **kwargs: Any) -> None:
            self.kwargs = kwargs
            created_clients.append(self)

    monkeypatch.setattr(svc, "_get_async_openai_class", lambda: DummyAsyncOpenAI)

    async def grab_client() -> object:
        return svc._get_client()

    first = asyncio.run(grab_client())
    second = asyncio.run(grab_client())
    assert first is not second
    assert len(created_clients) == 2


def test_card_capability_dimension_and_executed_practice_evidence(tmp_path: Path) -> None:
    theory_practice_card = TrainingCardCandidateSnapshot(
        card_id="card-theory-practice",
        title="PPO Clipped Surrogate Implementation",
        focus_area="ppo_clip",
        target_skill="ppo_clip",
        card_type="practice",
        learning_family="theory",
        files_to_touch=[],
        expected_symbols=[],
        review_state="saved",
        status="active",
    )
    flash_theory_card = TrainingCardCandidateSnapshot(
        card_id="card-flash-theory",
        title="PPO Clip Ratio Intuition",
        focus_area="ppo_clip",
        target_skill="ppo_clip",
        card_type="flash",
        learning_family="theory",
        files_to_touch=[],
        expected_symbols=[],
        review_state="saved",
        status="active",
    )
    debug_card = TrainingCardCandidateSnapshot(
        card_id="card-debug",
        title="Diagnose NaN Policy Loss",
        focus_area="ppo_clip",
        target_skill="ppo_clip",
        card_type="practice",
        learning_family="theory",
        learning_subtype="debugging",
        review_state="saved",
        status="active",
    )
    transfer_card = TrainingCardCandidateSnapshot(
        card_id="card-transfer",
        title="Apply Clip Objective to GRPO",
        focus_area="ppo_clip",
        target_skill="ppo_clip",
        card_type="practice",
        learning_family="theory",
        learning_subtype="transfer",
        review_state="saved",
        status="active",
    )

    assert _card_capability_dimension(theory_practice_card, executed_code=False) == "comprehension"
    assert _card_capability_dimension(theory_practice_card, executed_code=True) == "implementation"
    assert _card_capability_dimension(flash_theory_card, executed_code=True) == "comprehension"
    assert _card_capability_dimension(debug_card, executed_code=True) == "debugging"
    assert _card_capability_dimension(transfer_card, executed_code=True) == "transfer"

    with build_client(tmp_path) as client:
        app = client.app
        assert isinstance(app, FastAPI)
        runtime = app.state.runtime
        ws = "ws-executed-practice-dim"
        runtime.memory_service.upsert_card(ws, theory_practice_card)
        runtime.memory_service.update_workspace_state(ws, selected_card_id="card-theory-practice")
        request = EvaluateCurrentFileRequest(
            workspace_id=ws,
            training_card_id="card-theory-practice",
            file_path="ppo_clip.py",
            language_id="python",
            content="def clipped_loss(r, a, eps=0.2):\n    return min(r * a, max(min(r, 1 + eps), 1 - eps) * a)\n",
        )
        report = EvaluationReport(
            passed=True,
            summary="Dynamic checks passed",
            next_step="Done",
            dynamic_checks=[
                EvaluationCheck(id="ev-dyn-1", label="pytest", status="passed", detail="1 passed")
            ],
        )

        record_executed_training_evidence(
            runtime,
            workspace_id=ws,
            request=request,
            report=report,
            returned_card=False,
        )
        projection = (
            (runtime.memory_service.snapshot(ws).workspace or {})
            .get("training_skill_projection", {})
            .get("dimensions", {})
        )
        assert projection["implementation"]["state"] == "independent"
        assert projection["implementation"]["independent_attempt_count"] == 1

        record_executed_training_evidence(
            runtime,
            workspace_id=ws,
            request=request,
            report=report,
            returned_card=True,
        )
        projection_after_return = (
            (runtime.memory_service.snapshot(ws).workspace or {})
            .get("training_skill_projection", {})
            .get("dimensions", {})
        )
        assert projection_after_return["transfer"]["state"] == "independent"
        assert projection_after_return["transfer"]["independent_attempt_count"] == 1

