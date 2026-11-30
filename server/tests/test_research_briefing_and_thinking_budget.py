"""Regression tests for research briefing loop isolation, dynamic workspace
provider resolution, cross-loop client safety, and thinking output budgets.
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes.research import build_research_router
from app.api.training_skill_evidence import (
    _card_capability_dimension,
    record_executed_training_evidence,
)
from app.core.models import (
    CapabilityFlags,
    EvaluateCurrentFileRequest,
    EvaluationCheck,
    EvaluationReport,
    ProviderConfig,
    TrainingCardCandidateSnapshot,
)
from app.llm.provider_service import ProviderService
from app.research.briefing import ProviderRoleBriefing
from app.research.models import AgentRole
from app.research.service import ResearchOrchestratorService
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


def test_provider_role_briefing_isolates_shared_provider_client_in_worker_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shared_service = ProviderService(config=_make_thinking_config(), api_key="sk-test")
    closed_clients: list[int] = []
    seen_max_tokens: list[int | None] = []

    class FakeHttpClient:
        def __init__(self, marker: int) -> None:
            self.marker = marker

        async def aclose(self) -> None:
            closed_clients.append(self.marker)

    def fake_get_client(self: ProviderService) -> FakeHttpClient:
        if self._client is None:
            self._client = FakeHttpClient(1 if self is shared_service else 2)
        return self._client

    async def fake_chat_completion(
        self: ProviderService,
        messages: list[dict[str, str]],
        model: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
    ) -> str:
        seen_max_tokens.append(max_tokens)
        self._get_client()
        return "Grounded research briefing from isolated ephemeral client."

    monkeypatch.setattr(ProviderService, "_get_client", fake_get_client)
    monkeypatch.setattr(ProviderService, "chat_completion", fake_chat_completion)

    async def run_check() -> tuple[str | None, bool, FakeHttpClient]:
        main_client = shared_service._get_client()
        briefing = ProviderRoleBriefing(shared_service)
        result = await asyncio.to_thread(
            briefing.brief,
            role=AgentRole.RESEARCHER,
            theme_title="Attention Scaling",
            theme_description="Variance stabilization",
            findings=["Var(q.k) = d_k"],
            language="en-US",
        )
        assert shared_service._get_client() is main_client
        return result, 1 not in closed_clients and 2 in closed_clients, main_client

    brief_text, main_untouched_and_ephemeral_closed, _main_client = asyncio.run(run_check())
    assert brief_text == "Grounded research briefing from isolated ephemeral client."
    assert main_untouched_and_ephemeral_closed is True
    assert seen_max_tokens == [8192]


def test_research_router_resolves_workspace_scoped_provider_dynamically(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    brief_calls: list[str] = []

    async def fake_chat_completion(
        self: ProviderService,
        messages: list[dict[str, str]],
        model: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
    ) -> str:
        brief_calls.append(self._api_key or "")
        return "Dynamic workspace provider briefing."

    monkeypatch.setattr(ProviderService, "chat_completion", fake_chat_completion)

    with build_client(tmp_path) as client:
        app = client.app
        assert isinstance(app, FastAPI)
        runtime = app.state.runtime
        assert getattr(runtime.research_service, "_role_briefing", None) is None

        runtime.remember_workspace_provider(
            "ws-dynamic-research",
            _make_thinking_config(),
            "sk-workspace-dynamic",
        )

        proj = client.post("/research/create", json={"title": "Dynamic Prep"}).json()["project"]
        theme = client.post(
            f"/research/{proj['id']}/theme",
            json={"title": "Variance Scaling", "description": "Stability check"},
        ).json()["theme"]
        assert client.post(f"/research/{proj['id']}/theme/{theme['id']}/activate").status_code == 200
        assert (
            client.post(
                f"/research/{proj['id']}/theme/{theme['id']}/thread",
                json={"angle": "Dot-product variance"},
            ).status_code
            == 200
        )
        res = client.post(
            f"/research/{proj['id']}/advance",
            json={"theme_id": theme["id"]},
        )
        assert res.status_code == 200
        assert brief_calls == ["sk-workspace-dynamic"]


def test_build_research_router_with_custom_provider_resolver() -> None:
    svc = ResearchOrchestratorService()
    late_provider = ProviderService(config=_make_thinking_config(), api_key="")
    router = build_research_router(
        svc,
        late_provider,
        provider_resolver=lambda: late_provider if late_provider.has_usable_credential() else None,
    )
    app = FastAPI()
    app.include_router(router)
    late_provider._api_key = "sk-hot-swapped"
    with TestClient(app) as tc:
        proj = tc.post("/research/create", json={"title": "Resolver Test"}).json()["project"]
        adv = tc.post(f"/research/{proj['id']}/advance", json={})
        assert adv.status_code == 200
    assert isinstance(getattr(svc, "_role_briefing", None), ProviderRoleBriefing)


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

