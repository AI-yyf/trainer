"""Regression tests for Phase 1 maturity upgrades (UX/LSP, Prompt/LLM, Pedagogy, Verify, Memory, Win/Keychain)."""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.core.models import (
    CurrentFilePayload,
    ProviderConfig,
    TrainingCardCandidateSnapshot,
    TurnRequest,
    UserProfile,
)
from app.features.learning.memory.service import MemoryService
from app.features.learning.pedagogy.service import PedagogyService
from app.features.learning.training.specs import TaskSpec
from app.features.providers.skills.guidance import build_skill_guidance_block
from app.features.providers.skills.selection import SelectedSkill
from app.features.repository import TrainerRepository
from app.features.verify.models import EvaluationRequest
from app.features.verify.project_sandbox import _copy_project_to_sandbox_with_reason
from app.features.verify.verifiers import CodeToolchainPlanner
from app.llm.agent_binding_codecs import (
    _format_openai_messages,
    _parse_gemini_response,
    _parse_openai_chat_response,
)
from app.llm.agent_loop_helpers import _tool_results_signature
from app.llm.prompt_domains.scenario_and_context_blocks import build_coaching_messages
from app.llm.provider.thinking import apply_thinking_policy
from app.llm.tool_handlers.registry_core import ToolRegistry
from app.llm.tool_primitives import build_orthogonal_primitive_tools
from app.platform.db import extract_bilingual_query_terms
from app.platform.win_job_object import WindowsProcessJobObject
from app.standalone import parse_args


def test_prompt_deduplicates_current_file_renders_lsp_and_uses_lean_readonly_schema() -> None:
    current_file = {
        "path": "src/calc.py",
        "language_id": "python",
        "content": "def compute_total(xs):\n    return sum(xs)\n",
        "document_symbols": ["Function compute_total [L1-2]"],
        "symbol_definitions": ["src/calc.py:1:5"],
    }
    messages = build_coaching_messages(
        UserProfile(long_term_goal="Master Python"),
        "Please explain this file",
        current_file=current_file,
        response_language="en-US",
    )
    user_body = messages[-1]["content"]
    assert user_body.count("def compute_total(xs):") == 1
    assert "Document symbols (LSP):" in user_body
    assert "Function compute_total [L1-2]" in user_body
    assert "Cursor symbol definitions (LSP): src/calc.py:1:5" in user_body

    registry = ToolRegistry()
    for tool in build_orthogonal_primitive_tools():
        registry.register(tool)
    lean = registry.as_protocol_schemas(
        "openai_chat_completions",
        allowed_tool_names={"project_read", "library_read"},
        stabilize_orthogonal_schema=True,
    )
    assert len(lean) == 2
    closed_book = registry.as_protocol_schemas(
        "openai_chat_completions",
        allowed_tool_names={"project_read", "learning_inspect"},
        stabilize_orthogonal_schema=True,
        closed_book_assessment=True,
    )
    assert len(closed_book) == 2


def test_multi_model_compat_control_role_gemini_parallel_ids_thinking_and_dsml() -> None:
    formatted = _format_openai_messages(
        [
            {"role": "system", "content": "sys"},
            {"role": "user", "content": "hi"},
            {"role": "control", "content": "<system-reminder>stay focused</system-reminder>"},
        ],
        strict_single_system=True,
    )
    assert [m["role"] for m in formatted] == ["system", "user", "user"]

    gemini_parsed = _parse_gemini_response(
        {
            "candidates": [
                {
                    "finishReason": "STOP",
                    "content": {
                        "parts": [
                            {"functionCall": {"name": "project_read", "args": {"path": "a.py"}}},
                            {"functionCall": {"name": "project_read", "args": {"path": "b.py"}}},
                        ]
                    },
                }
            ]
        }
    )
    ids = [tc["id"] for tc in gemini_parsed["tool_calls"]]
    assert len(set(ids)) == 2 and ids[0] == "project_read"

    payload = apply_thinking_policy({"model": "x", "reasoning_effort": "high"}, "enabled")
    assert "reasoning_effort" not in payload
    assert payload["extra_body"]["thinking"]["type"] == "enabled"

    dsml_text = (
        '<｜DSML｜function_calls><｜DSML｜invoke name="project_read">'
        '<｜DSML｜parameter name="path" string="true">a.py</｜DSML｜parameter>'
        "</｜DSML｜invoke></｜DSML｜function_calls>"
    )
    fake_response = SimpleNamespace(
        choices=[
            SimpleNamespace(
                message=SimpleNamespace(content=dsml_text, tool_calls=[]),
                finish_reason="stop",
            )
        ],
        usage=None,
    )
    parsed_dsml = _parse_openai_chat_response(fake_response, extract_inline_think=False)
    assert len(parsed_dsml["tool_calls"]) == 1
    assert parsed_dsml["tool_calls"][0]["name"] == "project_read"

    sig_a = _tool_results_signature(
        [{"name": "library_read", "result": {"items": []}}],
        [{"name": "library_read", "arguments": {"query": "alpha"}}],
    )
    sig_b = _tool_results_signature(
        [{"name": "library_read", "result": {"items": []}}],
        [{"name": "library_read", "arguments": {"query": "beta"}}],
    )
    assert sig_a != sig_b


def test_bilingual_rethinkfun_skill_avoids_chinese_leak_and_internal_id_citation() -> None:
    skill = SelectedSkill(
        skill_id="rethinkfun-lecture",
        name="RethinkFun",
        kind="tutor",
        permissions=[],
        body="中文讲稿正文",
        matched_terms=["explain why"],
    )
    en_block = build_skill_guidance_block([skill], response_language="en-US")
    assert "theory rebuilder" in en_block
    assert "中文讲稿正文" not in en_block
    assert "Cite the skill id" not in en_block


def test_pedagogy_learner_state_and_affect_state_drive_rescue() -> None:
    svc = PedagogyService()
    req = TurnRequest(
        workspace_id="ws-ped",
        message="I am stuck on this type error",
        current_file=CurrentFilePayload(
            path="app.py",
            language_id="python",
            content="x: int = 'bad'\n",
            diagnostics=["E1", "E2", "E3"],
        ),
    )
    state = svc.infer_learner_state(request=req)
    assert state.needs_rescue is True
    assert state.frustration_level > 0.0
    assert state.learner_signal == "blocked"
    decision = svc.decide_teaching(
        request=req,
        learner_state=state,
        affect_state={"urgency": "high"},
    )
    assert decision.mode is not None


def test_flashcard_blocks_one_char_cheat_and_keyword_fallback_does_not_boost_mastery(tmp_path: Path) -> None:
    memory = MemoryService(TrainerRepository(tmp_path / "flash.db"))
    ws_id = "ws-flash"
    memory.upsert_card(
        ws_id,
        TrainingCardCandidateSnapshot(
            card_id="card-1",
            card_type="flash",
            title="Cache invalidation",
            focus_area="caching",
            status="active",
            answer_mode="text",
            expected_answer="Invalidate the cache key whenever the underlying row changes.",
        ),
    )
    cheat_attempt = memory.submit_flashcard_answer(ws_id, "card-1", learner_answer="a")
    assert cheat_attempt.correct is False
    assert cheat_attempt.score == 0.0

    memory.upsert_card(
        ws_id,
        TrainingCardCandidateSnapshot(
            card_id="card-2",
            card_type="flash",
            title="Dependency card",
            focus_area="fastapi-routing",
            status="active",
            answer_mode="text",
            expected_answer="Explain why dependency injection decouples request state.",
            dependency_key="fastapi",
        ),
    )
    kw_attempt = memory.submit_flashcard_answer(ws_id, "card-2", learner_answer="fastapi")
    assert kw_attempt.correct is False
    assert kw_attempt.keyword_fallback is False
    assert memory._structured_for(ws_id)._mastery["fastapi-routing"].score == 0.0
    assert memory._structured_for(ws_id)._dependency_mastery.get("fastapi") is None


def test_provider_config_accepts_judge_model_and_verifiers_handle_unsupported_ts_cmake(
    tmp_path: Path,
) -> None:
    cfg = ProviderConfig.model_validate(
        {
            "name": "openai",
            "baseUrl": "https://api.openai.com/v1",
            "apiKeyRef": "k",
            "model": "gpt-4o-mini",
            "judgeModel": "gpt-4o",
        }
    )
    assert cfg.judge_model == "gpt-4o"

    planner = CodeToolchainPlanner()
    java_file = tmp_path / "Main.java"
    java_file.write_text("class Main {}\n", encoding="utf-8")
    java_cmds = planner.plan(
        EvaluationRequest(
            spec=TaskSpec(id="java-1", title="Java check", objective="Compile Main.java"),
            workspace=str(tmp_path),
            target_path=str(java_file),
            code="class Main {}\n",
        )
    )
    assert java_cmds == ()

    proj = tmp_path / "ts_proj"
    (proj / "node_modules" / "pkg").mkdir(parents=True)
    (proj / "src").mkdir()
    (proj / "src" / "index.ts").write_text("export const x: number = 1;\n", encoding="utf-8")
    sandbox = tmp_path / "sb"
    sandbox.mkdir()
    copied, reason = _copy_project_to_sandbox_with_reason(proj, sandbox)
    assert copied is True and reason is None
    assert (sandbox / "node_modules").is_symlink()


def test_fts5_stopwords_job_object_and_standalone_keychain_loading(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    latin, cjk = extract_bilingual_query_terms("how do I fix the deadlock in asyncio")
    assert "the" not in latin and "in" not in latin
    assert "deadlock" in latin and "asyncio" in latin
    assert cjk == []

    with WindowsProcessJobObject() as job:
        assert isinstance(job.active, bool)

    fake_home = tmp_path / "home"
    browser_dir = fake_home / ".trainer" / "browser"
    browser_dir.mkdir(parents=True)
    cfg_path = browser_dir / "provider.json"
    cfg_path.write_text(
        json.dumps(
            {
                "baseUrl": "https://api.openai.com/v1",
                "model": "gpt-4o-mini",
                "apiKeyStorage": "keychain",
                "apiKeyAccount": "personal",
            }
        ),
        encoding="utf-8",
    )
    cfg_path.chmod(0o600)
    monkeypatch.setattr(Path, "home", lambda: fake_home)
    monkeypatch.delenv("TRAINER_PROVIDER_API_KEY", raising=False)
    with patch("app.standalone_provider_file.load_standalone_api_key", return_value="sk-from-keychain") as loader:
        opts = parse_args([])
    assert opts.api_key == "sk-from-keychain"
    loader.assert_called_once()
