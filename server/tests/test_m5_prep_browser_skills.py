"""M5 regression tests: autonomous lesson prep, Resources provenance separation,
browser<->VS Code sync & SSE, and unified Skill security/custom_skills gates.
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.coach_support_domains.context_and_resolution import build_coach_context
from app.api.router_domains.context import RouterDomainContext, build_coach_support_deps
from app.api.router_support import _normalize_resource_turn_request, _resolve_agent_loop_enabled
from app.api.routes.research import build_research_router
from app.api.runtime import TrainerRuntime
from app.core.models import (
    CapabilityFlags,
    LibraryAssetUpsertRequest,
    ProviderConfig,
    ResourceRecord,
    TurnRequest,
    UserProfile,
)
from app.core.settings import AppSettings
from app.llm.provider_service import ProviderService
from app.llm.tool_handlers.workspace_memory_and_plan import _handle_invoke_skill
from app.llm.tools import ToolContext
from app.main import create_app
from app.research.briefing import ProviderRoleBriefing
from app.research.service import ResearchOrchestratorService
from app.resources.asset_library import AssetLibraryService
from app.resources.service_support import classify_resource_provenance
from app.skills.registry import SkillRegistry
from app.skills.runtime import select_active_skills
from tests.client_fixtures import build_client
from tests.test_browser_chat import _pair_browser, seed_verified_capabilities


def _runtime(client: TestClient) -> TrainerRuntime:
    app = client.app
    assert isinstance(app, FastAPI)
    return app.state.runtime


def test_lesson_prep_keeps_agent_tools_and_dynamically_binds_provider() -> None:
    req = TurnRequest.model_validate(
        {
            "workspace_id": "ws-prep",
            "session_id": "s-prep",
            "message": "请帮我围绕 Transformer 注意力机制备课",
            "intent": "resources",
            "active_view": "resources",
        }
    )
    normalized = _normalize_resource_turn_request(req)
    assert normalized.intent == "coach"
    assert normalized.use_agent_loop is True

    service = ProviderService(
        config=ProviderConfig(
            name="test",
            baseUrl="https://example.invalid/v1",
            apiKeyRef="ref",
            model="m1",
            capabilities=CapabilityFlags(tools=True, chat=True, streaming=True),
        ),
        api_key="sk-prep-test",
    )
    assert _resolve_agent_loop_enabled(normalized, service) is True

    # Dynamic ProviderRoleBriefing attachment after startup when key becomes usable
    research_svc = ResearchOrchestratorService()
    lazy_provider = ProviderService(
        config=ProviderConfig(
            name="lazy",
            baseUrl="https://example.invalid/v1",
            apiKeyRef="ref",
            model="m1",
        ),
        api_key="",
    )
    router = build_research_router(research_svc, lazy_provider)
    assert getattr(research_svc, "_role_briefing", None) is None

    lazy_provider._api_key = "sk-added-later"
    app = FastAPI()
    app.include_router(router)
    with TestClient(app) as rc:
        proj = rc.post("/research/create", json={"title": "Attention Study"}).json()["project"]
        adv = rc.post(f"/research/{proj['id']}/advance", json={})
        assert adv.status_code == 200
    assert isinstance(getattr(research_svc, "_role_briefing", None), ProviderRoleBriefing)


def test_prepared_brief_feeds_coach_context_and_resource_provenance(
    tmp_path: Path,
) -> None:
    src = ResourceRecord(
        id="res-1",
        name="Attention Is All You Need.pdf",
        kind="pdf",
        source="Attention Is All You Need.pdf",
    )
    assert classify_resource_provenance(src) == "original_source"
    assert classify_resource_provenance({"asset_type": "research_brief", "title": "Brief"}) == "trainer_brief"
    assert classify_resource_provenance({"asset_type": "learner_note", "title": "My Notes"}) == "learner_note"

    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        ws_id = "ws-brief-flow"
        started = client.post("/session/start", json={"workspace_id": ws_id, "workspace_name": "Paper"})
        assert started.status_code == 200

        brief_asset = AssetLibraryService(runtime.repository).upsert(
            LibraryAssetUpsertRequest(
                assetType="research_brief",
                scope="library",
                title="Attention Variance Brief",
                canonicalSource="brief://attention-variance",
                approved=True,
                payload={
                    "researchGoal": "Explain why QK^T scales by sqrt(d_k)",
                    "concepts": ["Scaled Dot-Product Attention", "Variance Stabilization"],
                    "teachingOrder": ["Intuition", "Variance derivation", "Softmax saturation"],
                },
            )
        )
        assert brief_asset.id

        domain = RouterDomainContext(runtime)
        deps = build_coach_support_deps(domain)
        state = runtime.ensure_session(None, workspace_id=ws_id)
        state.snapshot.memory = runtime.memory_service.snapshot(ws_id)
        ctx = build_coach_context(
            deps,
            snapshot=state.snapshot,
            message="按刚才的备课讲稿继续讲",
            current_file=None,
            response_language="zh",
            active_view="coach",
        )
        prepared = ctx.get("prepared_briefs")
        assert isinstance(prepared, list) and prepared
        assert prepared[0]["title"] == "Attention Variance Brief"
        assert prepared[0]["provenance"] == "trainer_brief"

        from app.llm.prompts import build_coaching_messages

        messages = build_coaching_messages(
            UserProfile(target_project="Paper"),
            "按刚才的备课讲稿继续讲",
            response_language="zh",
            coach_context=ctx,
        )
        assert "## Prepared Lesson Briefs" in messages[-1]["content"]
        assert "Attention Variance Brief" in messages[-1]["content"]
        assert "Attention Variance Brief" not in messages[0]["content"]


def test_browser_auto_pair_follows_host_focus_and_chat_events_stream(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    host_token = "host-token-m5"
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", host_token)
    ext_origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    app = create_app(
        AppSettings(
            app_name="M5 Browser Test",
            host="127.0.0.1",
            port=8765,
            data_dir=tmp_path,
            database_name="m5-browser.db",
            default_session_stage="intake",
            summary_message_limit=6,
            enable_network_fetch=False,
        )
    )

    async def _exercise() -> None:
        transport = httpx.ASGITransport(app=app, client=("127.0.0.1", 51234))
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://127.0.0.1:8765",
            timeout=None,
        ) as client:
            # Create Workspace A first, then Workspace B (so latest_session is ws-b)
            await client.post(
                "/session/start",
                headers={"x-trainer-token": host_token},
                json={"workspace_id": "ws-a", "workspace_name": "Alpha"},
            )
            await client.post(
                "/session/start",
                headers={"x-trainer-token": host_token},
                json={"workspace_id": "ws-b", "workspace_name": "Beta"},
            )

            # Promote extension origin by pairing once on ws-b
            pair_code = await client.post(
                "/browser/pair-code",
                headers={"x-trainer-token": host_token},
                json={"workspace_id": "ws-b", "code": "654321"},
            )
            assert pair_code.status_code == 200
            paired = await client.post(
                "/browser/pair",
                headers={"Origin": ext_origin},
                json={"code": "654321"},
            )
            assert paired.status_code == 200

            # Host switches window focus to Alpha (ws-a)
            focus = await client.post(
                "/browser/host-focus",
                headers={"x-trainer-token": host_token},
                json={"workspace_id": "ws-a"},
            )
            assert focus.status_code == 200

            cand = await client.get("/browser/auto-pair/candidates", headers={"Origin": ext_origin})
            assert cand.status_code == 200
            assert cand.json()["workspace_id"] == "ws-a"
            cand_post = await client.post("/browser/auto-pair/candidates", headers={"Origin": ext_origin}, json={})
            assert cand_post.status_code == 200
            assert cand_post.json()["workspace_id"] == "ws-a"

            auto = await client.post("/browser/auto-pair", headers={"Origin": ext_origin}, json={})
            assert auto.status_code == 200
            assert auto.json()["workspace_id"] == "ws-a"
            token_a = auto.json()["credential"]

            # Unauthenticated SSE rejected with 401
            unauth = await client.get("/browser/chat/events/stream", params={"once": "true"})
            assert unauth.status_code == 401

            # Authenticated SSE snapshot succeeds for ws-a
            snap_sse = await client.get(
                "/browser/chat/events/stream",
                headers={"Authorization": f"Bearer {token_a}"},
                params={"once": "true"},
            )
            assert snap_sse.status_code == 200
            assert "ws-a" in snap_sse.text

            async def _trigger() -> None:
                await asyncio.sleep(0.05)
                app.state.runtime.browser_bridge.notify_coach_turn("ws-b", session_id="sb")
                app.state.runtime.browser_bridge.notify_coach_turn("ws-a", session_id="sa")

            producer = asyncio.create_task(_trigger())
            async with client.stream(
                "GET",
                "/browser/chat/events/stream",
                headers={"Authorization": f"Bearer {token_a}"},
                params={"max_events": 1},
            ) as resp:
                assert resp.status_code == 200
                payload_text = (
                    await asyncio.wait_for(resp.aread(), timeout=10.0)
                ).decode("utf-8")
            await producer
            assert "coach_turn" in payload_text
            assert "ws-a" in payload_text
            assert "ws-b" not in payload_text

    asyncio.run(_exercise())


def test_browser_chat_defaults_agent_loop_enabled(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    workspace_id = "ws-browser-agent-default"
    with build_client(tmp_path) as client:
        runtime = _runtime(client)
        cfg = ProviderConfig(
            name="agent-prov",
            baseUrl="https://example.invalid/v1",
            apiKeyRef="ref",
            model="m1",
            capabilities=CapabilityFlags(tools=True, chat=True, streaming=True),
        )
        runtime.provider_config = cfg
        runtime.provider_api_key = "sk-browser"
        runtime.provider_service = ProviderService(config=cfg, api_key="sk-browser")
        runtime.provider_service_cache.clear()
        seed_verified_capabilities(runtime, cfg, "sk-browser", tools=True)

        cred = _pair_browser(client, workspace_id, code="246810")
        headers = {"Authorization": f"Bearer {cred}"}
        sess_id = client.get("/browser/chat/bootstrap", headers=headers).json()["session_id"]

        seen_agentic: list[str] = []

        async def _fake_agentic(self, profile, message, *args, **kwargs):
            del self, profile, args, kwargs
            seen_agentic.append(message)
            return {
                "content": "Agentic browser reply",
                "stop_reason": "completed",
                "steps": [],
                "tool_events": [],
            }

        monkeypatch.setattr(ProviderService, "coaching_reply_agentic", _fake_agentic)
        res = client.post(
            "/browser/chat/message",
            headers=headers,
            json={"session_id": sess_id, "message": "讲讲Attention机制"},
        )
        assert res.status_code == 200
        assert len(seen_agentic) == 1


def test_invoke_skill_enforces_gates_and_merges_custom_skills(tmp_path: Path) -> None:
    reg = SkillRegistry(tmp_path / "skills")
    ws_id = "ws-skills"

    # 1. Disabled skill must be rejected by invoke_skill
    reg.register(
        skill_id="disabled-skill",
        kind="tutor",
        name="disabled-skill",
        description="Disabled helper",
        workspace_id=ws_id,
    )
    # 2. Unreviewed action skill must be rejected by invoke_skill
    unrev = reg.register(
        skill_id="unreviewed-action",
        kind="action",
        name="unreviewed-action",
        description="Needs approval",
        workspace_id=ws_id,
    )
    unrev.active = True
    # 3. Review-stale external SKILL.md must be rejected by invoke_skill
    ext_dir = tmp_path / "ext-skill"
    ext_dir.mkdir()
    skill_md = ext_dir / "SKILL.md"
    skill_md.write_text(
        "---\nname: ext-skill\ndescription: Ext\n---\nOriginal body\n",
        encoding="utf-8",
    )
    stale_rec = reg.register_from_skill_md(skill_md, kind="tutor", workspace_id=ws_id)
    reg.mark_reviewed(stale_rec.skill_id, workspace_id=ws_id)
    reg.activate(stale_rec.skill_id, workspace_id=ws_id)
    skill_md.write_text(
        "---\nname: ext-skill\ndescription: Ext\n---\nTampered body\n",
        encoding="utf-8",
    )

    class _FakeRuntime:
        def __init__(self, registry: SkillRegistry) -> None:
            self.skill_registry = registry

    ctx = ToolContext(runtime=_FakeRuntime(reg), workspace_id=ws_id, session_id="s1")

    assert (
        asyncio.run(_handle_invoke_skill(ctx, {"skill_id": "disabled-skill"}))["error"]
        == "skill_disabled"
    )
    assert (
        asyncio.run(_handle_invoke_skill(ctx, {"skill_id": unrev.skill_id}))["error"]
        == "skill_unreviewed"
    )
    assert (
        asyncio.run(_handle_invoke_skill(ctx, {"skill_id": stale_rec.skill_id}))["error"]
        == "skill_review_stale"
    )

    # 4. Enabled custom_skills in CoachDefaults enter select_active_skills
    selected = select_active_skills(
        reg,
        "请用 $socratic 风格引导我思考这个问题",
        workspace_id=ws_id,
        custom_skills=[
            {
                "id": "socratic",
                "name": "Socratic Helper",
                "description": "Ask one focused question",
                "prompt": "Guide with one crisp conceptual question.",
                "triggers": ["$socratic", "引导"],
                "enabled": True,
            },
            {
                "id": "turned-off",
                "name": "Turned Off",
                "description": "Disabled",
                "prompt": "Should not match",
                "triggers": ["引导"],
                "enabled": False,
            },
        ],
    )
    ids = [s.skill_id for s in selected]
    assert "socratic" in ids
    assert "turned-off" not in ids
    custom = next(s for s in selected if s.skill_id == "socratic")
    assert custom.kind == "custom"
    assert custom.permissions == []
