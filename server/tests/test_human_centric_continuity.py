"""Integration behavioral contract tests for human-centric continuity across workspaces and clients."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.identity import DEFAULT_SOUL_MARKDOWN
from app.core.models import TrainerRoot, UserProfile
from app.llm.prompts import build_coaching_messages
from app.llm.provider_service import ProviderService
from app.llm.tools import ToolContext, build_default_tool_registry
from tests.client_fixtures import build_client
from tests.client_fixtures import runtime_of as _runtime


def _register_default_library_root(client: TestClient, library_root: Path) -> None:
    library_root.mkdir(parents=True, exist_ok=True)
    runtime = _runtime(client)
    runtime.repository.register_trainer_root(
        TrainerRoot(
            rootId="root-human-continuity",
            rootPath=str(library_root),
            displayName="Trainer Library",
        )
    )


def _pair_browser_client(client: TestClient, workspace_id: str, session_id: str) -> dict[str, str]:
    code = "246810"
    reg = client.post(
        "/v1/browser-bridge/action",
        json={"op": "pair_code", "code": code,
            "expires_in": 600,
            "workspace_id": workspace_id,
            "session_id": session_id,},
    )
    assert reg.status_code == 200, reg.text
    paired = client.post("/v1/browser-bridge/pair", json={"op": "pair", "code": code})
    assert paired.status_code == 200, paired.text
    credential = paired.json()["credential"]
    return {"Authorization": f"Bearer {credential}"}


def test_relationship_maturity_decouples_from_fresh_topic_and_keeps_prefix_stable(
    tmp_path: Path,
) -> None:
    captured_calls: list[dict[str, Any]] = []

    def _capture_coaching_reply(self: ProviderService, *args: Any, **kwargs: Any) -> str:
        del self
        raw_profile = args[0] if len(args) > 0 else kwargs.get("profile")
        profile = raw_profile if isinstance(raw_profile, UserProfile) else UserProfile()
        message = str((args[1] if len(args) > 1 else kwargs.get("message")) or "")
        current_file = args[2] if len(args) > 2 else kwargs.get("current_file")
        response_language = args[3] if len(args) > 3 else kwargs.get("response_language")
        answer_mode = args[4] if len(args) > 4 else kwargs.get("answer_mode")
        coach_context = args[5] if len(args) > 5 else kwargs.get("coach_context")
        history = args[6] if len(args) > 6 else kwargs.get("history")
        messages = build_coaching_messages(
            profile,
            message,
            current_file=current_file,
            response_language=response_language,
            answer_mode=answer_mode,
            history=history,
            coach_context=coach_context,
        )
        captured_calls.append({"messages": messages, "coach_context": coach_context})
        return "Scaled dot-product attention divides by sqrt(d_k) so softmax logits stay in a non-saturated variance range."

    with build_client(tmp_path) as client:
        _register_default_library_root(client, tmp_path / "TrainerLibrary")

        ws_python = "ws-python-project"
        start_a = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": ws_python,
                "workspace_name": "python-lab",
                "profile": {
                    "name": "Mei",
                    "background": "Backend Python engineer",
                    "long_term_goals": ["Build Transformer inference kernels"],
                    "weekly_hours": 6,
                    "teaching_style": "socratic",
                    "answer_policy": "guided",
                },},
        )
        assert start_a.status_code == 200, start_a.text
        sess_a = start_a.json()["session_id"]

        profile_res = client.post(
            "/v1/learning/user/action",
            json={"op": "profile_put", "workspaceId": ws_python,
                "sessionId": sess_a,
                "name": "Mei",
                "background": "Backend Python engineer",
                "longTermGoals": ["Build Transformer inference kernels"],
                "learnerInstructions": "Never force study plans during causal Q&A.",
                "customSkills": [
                    {
                        "id": "skill-causal",
                        "trigger": "$causal",
                        "title": "Causal Trace",
                        "detail": "Show concrete state transitions before generalizations.",
                    }
                ],},
        )
        assert profile_res.status_code == 200, profile_res.text

        for title, content in (
            ("Counterexample first", "Prefer seeing one minimal failing case before rules."),
            ("先讲设计动机", "理解架构前先讲清楚旧方案的失效缺口，再推导数学细节。"),
            ("No filler closings", "Do not append scripted drills to casual conceptual answers."),
        ):
            mem = client.post(
                "/v1/learning/user/action",
                json={"op": "memory_create", "kind": "cognitive_habit",
                    "scope": "global",
                    "title": title,
                    "content": content,
                    "provenance": "explicit_user",
                    "confidence": 0.9,
                    "sourceWorkspaceId": ws_python,
                    "sourceSessionId": sess_a,},
            )
            assert mem.status_code == 200, mem.text

        # Brand-new project B in a completely different domain (Transformer / English).
        ws_transformer = "ws-transformer-lab"
        start_b = client.post(
            "/v1/coach/sessions/action",
            json={"op": "start", "workspace_id": ws_transformer,
                "workspace_name": "transformer-lab",},
        )
        assert start_b.status_code == 200, start_b.text
        snap_b = start_b.json()
        sess_b = snap_b["session_id"]

        maturity = snap_b["userRelationshipMaturity"]
        assert maturity["tier"] in {"familiar", "long_term"}
        assert maturity["activeMemoryCount"] >= 3
        assert maturity["hasExplicitProfile"] is True

        with patch.object(ProviderService, "coaching_reply", autospec=True, side_effect=_capture_coaching_reply):
            turn_1 = client.post(
                "/v1/coach/messages",
                json={"mode": "message", "session_id": sess_b,
                    "workspace_id": ws_transformer,
                    "message": "为什么 Scaled Dot-Product Attention 要除以 sqrt(d_k)？",},
            )
            assert turn_1.status_code == 200, turn_1.text
            assert "Scaled dot-product attention divides by sqrt(d_k)" in turn_1.json()["reply"]["content"]
            runtime_b = _runtime(client).get_session(sess_b)
            assert runtime_b is not None
            assert captured_calls[0]["coach_context"].get("scenario") != "intake"

            turn_2 = client.post(
                "/v1/coach/messages",
                json={"mode": "message", "session_id": sess_b,
                    "workspace_id": ws_transformer,
                    "message": "那 d_k 很大时 softmax 梯度为什么会接近零？",},
            )
            assert turn_2.status_code == 200, turn_2.text

    assert len(captured_calls) == 2
    sys_1 = captured_calls[0]["messages"][0]["content"]
    sys_2 = captured_calls[1]["messages"][0]["content"]
    assert sys_1 == sys_2
    assert DEFAULT_SOUL_MARKDOWN.strip().splitlines()[0] in sys_1
    assert "Mei" in sys_1
    assert "Never force study plans during causal Q&A." in sys_1
    assert "Counterexample first" in sys_1
    assert "## Relationship Maturity" in sys_1
    assert "- Stage: familiar" in sys_1
    custom_skills = captured_calls[0]["coach_context"].get("custom_skills") or []
    assert any(skill.get("trigger") == "$causal" for skill in custom_skills)
    assert "Scaled Dot-Product Attention" in captured_calls[0]["messages"][-1]["content"]
    assert "softmax" in captured_calls[1]["messages"][-1]["content"]


def test_cross_domain_mastery_reports_insufficient_evidence_honestly(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        _register_default_library_root(client, tmp_path / "TrainerLibrary")
        runtime = _runtime(client)

        ws_py = "ws-py-mastery"
        ws_rust = "ws-rust-new"
        assert client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws_py, "workspace_name": "py-lab"}).status_code == 200
        start_rust = client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws_rust, "workspace_name": "rust-new"})
        assert start_rust.status_code == 200, start_rust.text
        sess_rust = start_rust.json()["session_id"]

        # Seed verified mastery ONLY in Python.
        runtime.memory_service.record_learning_outcome(
            workspace_id=ws_py,
            concepts=["python-async-generators"],
            outcome="passed",
            summary="Verified async generator cleanup lab with 3 passing checks.",
            verified_by_evaluator=True,
            verified_result="passed",
            assistance_level="independent",
        )
        runtime.memory_service.update_workspace_state(
            ws_py,
            training_skill_projection={
                "workspace_id": ws_py,
                "subject_family": "python",
                "dimensions": {
                    "python-async-generators": {
                        "status": "verified",
                        "score": 0.92,
                        "confidence": 0.9,
                    }
                },
            },
        )

        assert runtime.learner_state_service is not None
        truth_py = runtime.learner_state_service.snapshot(ws_py)
        truth_rust = runtime.learner_state_service.snapshot(ws_rust)

        assert truth_py.mastery.confidence == "known"
        assert truth_py.evidence.confidence == "known"
        assert truth_rust.mastery.confidence == "insufficient_evidence"
        assert truth_rust.evidence.confidence == "insufficient_evidence"
        assert truth_rust.mastery.value.get("dimensions") == {}

        cap = client.get("/v1/learning/user?section=capability")
        assert cap.status_code == 200, cap.text
        assert "rust" not in str(cap.json().get("capabilityProfile", {})).lower()

        registry = build_default_tool_registry()
        tool_result = asyncio.run(
            registry.invoke(
                ToolContext(runtime=runtime, workspace_id=ws_rust, session_id=sess_rust),
                "learning_inspect",
                {"action": "truth"},
            )
        )
        assert tool_result["ok"] is True
        assert tool_result["learner_mastery"]["confidence"] == "not enough verified evidence yet"
        assert tool_result["learner_evidence"]["confidence"] == "not enough verified evidence yet"


def test_host_user_and_browser_chat_parity_across_zero_ws_browse_and_ignored_admission(
    tmp_path: Path,
) -> None:
    with build_client(tmp_path) as client:
        _register_default_library_root(client, tmp_path / "TrainerLibrary")

        # 1. Zero-workspace: full /user/* CRUD works before any /session/start.
        prof_put = client.post(
            "/v1/learning/user/action",
            json={"op": "profile_patch", "name": "Sora",
                "background": "Compiler engineer",
                "longTermGoals": ["Learn ML systems"],
                "responseLanguage": "zh-CN",},
        )
        assert prof_put.status_code == 200, prof_put.text
        assert prof_put.json()["profile"]["name"] == "Sora"

        skill_add = client.post(
            "/v1/learning/user/action",
            json={"op": "skills_create", "trigger": "$ghost", "title": "Ghost Skill", "detail": "Temporary custom skill"},
        )
        assert skill_add.status_code == 200, skill_add.text
        ghost_id = skill_add.json()["skill"]["id"]
        assert client.get("/v1/learning/user?section=skills").json()["skills"][0]["trigger"] == "$ghost"

        skill_del = client.post("/v1/learning/user/action", json={"op": "skills_delete", "skill_id": ghost_id})
        assert skill_del.status_code == 200, skill_del.text
        assert client.get("/v1/learning/user?section=skills").json()["skills"] == []

        soul_res = client.post("/v1/learning/user/action", json={"op": "soul_put", "content": "# Sora Coach Soul\n\nStay crisp and grounded.\n"})
        assert soul_res.status_code == 200, soul_res.text
        id_files = client.get("/v1/learning/user?section=identity_files")
        assert id_files.status_code == 200, id_files.text
        assert "Stay crisp and grounded." in id_files.json()["soul"]["content"]

        # 2. Create workspace & pair Chrome Side Panel bearer client.
        ws_id = "ws-parity"
        start = client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws_id, "workspace_name": "parity-lab"})
        assert start.status_code == 200, start.text
        session_id = start.json()["session_id"]
        browser_headers = _pair_browser_client(client, ws_id, session_id)

        # Ensure deleted skill does not resurrect after workspace starts.
        assert client.get("/v1/learning/user?section=skills").json()["skills"] == []

        # 3. Admission modes browse & ignored allow /user/* and /browser/chat/user/*, while blocking /plan/generate.
        for mode in ("browse", "ignored"):
            adm_headers = {"x-trainer-admission-mode": mode}
            host_mem = client.post(
                "/v1/learning/user/action",
                headers=adm_headers,
                json={"op": "memory_create", "kind": "preference",
                    "title": f"Mode {mode}",
                    "content": f"Allowed under {mode} admission mode.",
                    "sourceWorkspaceId": ws_id,},
            )
            assert host_mem.status_code == 200, host_mem.text

            plan_blocked = client.post(
                "/v1/learning/plan/action",
                headers=adm_headers,
                json={"op": "generate", "workspace_id": ws_id, "goal": "blocked under read-only mode"},
            )
            assert plan_blocked.status_code == 409, plan_blocked.text

            browser_profile = client.post(
                "/v1/learning/user/action",
                headers={**browser_headers, **adm_headers},
                json={"op": "profile_put", "learnerInstructions": f"Updated in sidepanel under {mode}"},
            )
            assert browser_profile.status_code == 200, browser_profile.text

        # 4. Chrome Side Panel memory CRUD + confirm + delete reflects in Host GET /user/memory.
        created = client.post(
            "/v1/learning/user/action",
            headers=browser_headers,
            json={
                "op": "memory_create",
                "kind": "teaching_insight",
                "title": "Sidepanel contrast note",
                "content": "Learns invariance faster when shown a broken baseline first.",
            },
        )
        assert created.status_code == 200, created.text
        mem_id = created.json()["item"]["id"]

        confirmed = client.post(
            "/v1/learning/user/action",
            headers=browser_headers,
            json={"op": "memory_confirm", "memory_id": mem_id, "confidence": 0.96, "evidenceSummary": "Observed across sidepanel session"},
        )
        assert confirmed.status_code == 200, confirmed.text
        assert confirmed.json()["item"]["confidence"] >= 0.95

        host_search = client.get("/v1/learning/user", params={"section": "memory", "q": "broken baseline first"})
        assert host_search.status_code == 200, host_search.text
        assert any(item["id"] == mem_id for item in host_search.json()["items"])

        deleted = client.post(
            "/v1/learning/user/action",
            headers=browser_headers,
            json={"op": "memory_delete", "memory_id": mem_id, "reason": "retired during test"},
        )
        assert deleted.status_code == 200, deleted.text
        after_delete = client.get("/v1/learning/user", params={"section": "memory", "q": "broken baseline first"})
        assert after_delete.json()["items"] == []

        browser_files = client.get("/v1/learning/user?section=identity_files", headers=browser_headers)
        assert browser_files.status_code == 200, browser_files.text
        assert "Sidepanel contrast note" not in browser_files.json()["teaching"]["content"]


def test_learning_tools_remember_recall_and_unified_library_resource_search(tmp_path: Path) -> None:
    with build_client(tmp_path) as client:
        _register_default_library_root(client, tmp_path / "TrainerLibrary")
        runtime = _runtime(client)

        ws_a = "ws-res-alpha"
        ws_b = "ws-res-beta"
        assert client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws_a, "workspace_name": "alpha"}).status_code == 200
        assert client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws_b, "workspace_name": "beta"}).status_code == 200

        # 1. Agent tools remember + recall personal memory across projects.
        registry = build_default_tool_registry()
        saved = asyncio.run(
            registry.invoke(
                ToolContext(
                    runtime=runtime,
                    workspace_id=ws_a,
                    session_id="s-tool-a",
                    extra={
                        "learner_message": "Please always trace tensor shapes before gradients."
                    },
                ),
                "learning_action",
                {
                    "action": "remember_personal_memory",
                    "kind": "cognitive_habit",
                    "title": "Trace shapes first",
                    "content": "Always trace tensor shapes before computing gradients.",
                    "evidence_summary": "Requested directly by learner.",
                    "learner_quote": "always trace tensor shapes before gradients",
                },
            )
        )
        assert saved["ok"] is True, saved
        assert saved["provenance"] == "explicit_user"

        recalled = asyncio.run(
            registry.invoke(
                ToolContext(runtime=runtime, workspace_id=ws_b, session_id="s-tool-b"),
                "learning_inspect",
                {"action": "personal_memory", "query": "tensor shapes", "limit": 5},
            )
        )
        assert recalled["ok"] is True, recalled
        assert recalled["count"] >= 1
        assert any("Always trace tensor shapes" in item["content"] for item in recalled["items"])

        # 2. Unified owner-level resource search across projects vs workspace_only=True filter.
        up_a = client.post(
            "/v1/library/resources/upload",
            json={
                "workspace_id": ws_a,
                "kind": "markdown",
                "name": "attention-notes.md",
                "source": "inline",
                "content": "# Attention Notes\n\nUnified CrossProjectBeacon token in alpha project.\n",
                "content_encoding": "utf-8",
            },
        )
        assert up_a.status_code == 200, up_a.text
        up_b = client.post(
            "/v1/library/resources/upload",
            json={
                "workspace_id": ws_b,
                "kind": "markdown",
                "name": "flash-notes.md",
                "source": "inline",
                "content": "# Flash Attention\n\nUnified CrossProjectBeacon token in beta project.\n",
                "content_encoding": "utf-8",
            },
        )
        assert up_b.status_code == 200, up_b.text

        for ws_id, res_id in ((ws_a, up_a.json()["id"]), (ws_b, up_b.json()["id"])):
            idx = client.post("/v1/library/resources/action", json={"op": "index", "workspace_id": ws_id, "resource_id": res_id})
            assert idx.status_code == 200, idx.text

        unified = client.post(
            "/v1/library/search",
            json={
                "workspace_id": ws_a,
                "query": "CrossProjectBeacon",
                "workspace_only": False,
                "top_k": 10,
            },
        )
        assert unified.status_code == 200, unified.text
        unified_titles = {item["title"] for item in unified.json().get("hits", [])}
        assert {"attention-notes.md", "flash-notes.md"} <= unified_titles

        scoped = client.post(
            "/v1/library/search",
            json={
                "workspace_id": ws_a,
                "query": "CrossProjectBeacon",
                "workspace_only": True,
                "top_k": 10,
            },
        )
        assert scoped.status_code == 200, scoped.text
        scoped_titles = {item["title"] for item in scoped.json().get("hits", [])}
        assert "attention-notes.md" in scoped_titles
        assert "flash-notes.md" not in scoped_titles
