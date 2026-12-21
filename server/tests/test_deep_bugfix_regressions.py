"""Regression tests for DSML tool-call parsing, multi-step reasoning budget,
browser chat 409/413 fixes, and grounding digit-prefixed path handling."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from app.features.browser_bridge import v1_bearer_sanitize
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.provider.text import (
    ReasoningBlockFilter,
    _visible_model_text,
    extract_dsml_tool_calls,
)
from app.llm.tools import ToolContext, ToolDefinition, ToolRegistry
from app.llm.turn_grounding import evaluate_next_step_grounding


def test_extract_dsml_tool_calls_parses_fullwidth_and_ascii_variants() -> None:
    fullwidth_wrapped = (
        "上次我说要读 `emu3_base_yyf/datasets.py` 却只说了没做，这轮补上。\n\n"
        "<｜DSML｜ calls>\n"
        '<｜DSML｜ invoke name="project_read">\n'
        '<｜DSML｜ parameter name="action" string="true">read</｜DSML｜ parameter>\n'
        '<｜DSML｜ parameter name="path" string="true">emu3_base_yyf/datasets.py</｜DSML｜ parameter>\n'
        '<｜DSML｜ parameter name="start_line" string="false">10</｜DSML｜ parameter>\n'
        "</｜DSML｜ invoke>\n"
        "</｜DSML｜ calls>"
    )
    calls = extract_dsml_tool_calls(fullwidth_wrapped)
    assert len(calls) == 1
    assert calls[0]["name"] == "project_read"
    assert json.loads(calls[0]["arguments"]) == {
        "action": "read",
        "path": "emu3_base_yyf/datasets.py",
        "start_line": 10,
    }
    cleaned = _visible_model_text(fullwidth_wrapped)
    assert "DSML" not in cleaned
    assert "上次我说要读 `emu3_base_yyf/datasets.py`" in cleaned

    standalone_ascii = (
        "现在真读。\n\n"
        '< | DSML | invoke name="project_read"> '
        '< | DSML | parameter name="action" string="true">read</ | DSML | parameter> '
        '< | DSML | parameter name="path" string="true">emu3_base_yyf/datasets.py</ | DSML | parameter> '
        "</ | DSML | invoke>"
    )
    calls2 = extract_dsml_tool_calls(standalone_ascii)
    assert len(calls2) == 1
    assert calls2[0]["name"] == "project_read"
    assert json.loads(calls2[0]["arguments"]) == {
        "action": "read",
        "path": "emu3_base_yyf/datasets.py",
    }
    assert "DSML" not in _visible_model_text(standalone_ascii)


def test_reasoning_block_filter_withholds_split_dsml_and_recovers_tool_calls() -> None:
    raw = (
        "先查文件。\n\n"
        '<｜DSML｜ invoke name="project_read">\n'
        '<｜DSML｜ parameter name="action" string="true">read</｜DSML｜ parameter>\n'
        '<｜DSML｜ parameter name="path" string="true">emu3_base_yyf/datasets.py</｜DSML｜ parameter>\n'
        "</｜DSML｜ invoke>"
    )
    flt = ReasoningBlockFilter()
    visible_parts: list[str] = []
    for idx in range(0, len(raw), 3):
        visible_parts.append(flt.push(raw[idx : idx + 3]))
    visible_parts.append(flt.flush())
    visible = "".join(visible_parts)
    assert "DSML" not in visible
    assert "invoke" not in visible
    assert "先查文件。" in visible

    recovered = flt.consume_captured_tool_calls()
    assert len(recovered) == 1
    assert recovered[0]["name"] == "project_read"
    assert json.loads(recovered[0]["arguments"]) == {
        "action": "read",
        "path": "emu3_base_yyf/datasets.py",
    }


def test_agent_loop_reasoning_budget_survives_deep_multistep_turn() -> None:
    """Multi-step turns exceeding the legacy 16,000-char cap must keep streaming
    per-step reasoning cleanly for later steps instead of blacking them out."""
    step_counter = {"n": 0}

    async def _noop_tool(_ctx: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
        return {"ok": True, "path": args.get("path"), "content": f"content of {args.get('path')}"}

    registry = ToolRegistry()
    registry.register(
        ToolDefinition(
            name="project_read",
            description="Read a file.",
            parameters={"type": "object", "properties": {"path": {"type": "string"}}},
            handler=_noop_tool,
        )
    )

    async def _fake_stream(_messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None):
        current = step_counter["n"]
        step_counter["n"] += 1
        thought = f"Step {current} reasoning: " + ("x" * 4_500)
        yield {"type": "reasoning_delta", "delta": thought, "duration_ms": 100}
        if current < 4:
            yield {
                "type": "final",
                "content": "",
                "tool_calls": [
                    {
                        "id": f"call_{current}",
                        "name": "project_read",
                        "arguments": json.dumps({"path": f"file_{current}.py"}),
                    }
                ],
                "stop_reason": "tool_calls",
            }
        else:
            yield {
                "type": "final",
                "content": "Final grounded answer.",
                "tool_calls": [],
                "stop_reason": "stop",
            }

    async def _fake_call(
        _messages: list[dict[str, Any]],
        _tools: list[dict[str, Any]] | None,
    ) -> dict[str, Any]:
        return {"content": "Final grounded answer.", "tool_calls": [], "stop_reason": "stop"}

    provider = AgentProvider(
        protocol="openai_chat_completions",
        call=_fake_call,
        call_stream=_fake_stream,
    )
    ctx = ToolContext(runtime=None, workspace_id="ws-1", response_language="zh-CN")
    loop = CoachAgentLoop(provider=provider, registry=registry, context=ctx, max_steps=8)

    async def _collect() -> list[dict[str, Any]]:
        events: list[dict[str, Any]] = []
        async for ev in loop.run_stream([{"role": "user", "content": "read files"}]):
            events.append(ev)
        return events

    events = asyncio.run(_collect())
    reasoning_steps = {
        ev["step"] for ev in events if ev.get("type") == "reasoning_delta" and ev.get("delta")
    }
    # 5 steps * 4,500 chars = 22,500 chars (> legacy 16,000 cap): step 4 MUST NOT go dark!
    assert reasoning_steps == {0, 1, 2, 3, 4}, f"missing reasoning steps: {reasoning_steps}"


def test_browser_payload_clips_long_page_context_instead_of_413() -> None:
    long_page = "A" * 45_000
    payload = v1_bearer_sanitize.build_allowlisted_payload(
        "ws-browser",
        {
            "message": "总结这一页的核心内容",
            "page_context": {
                "url": "https://example.edu/homework",
                "title": "算法设计与分析-作业",
                "content": long_page,
            },
        },
        ("message", "page_context"),
    )
    assert payload["workspace_id"] == "ws-browser"
    assert isinstance(payload.get("page_context"), dict)
    assert len(payload["page_context"]["content"]) == 24_000


def test_turn_grounding_does_not_misread_digit_prefixed_path_as_ungrounded_symbol() -> None:
    decision = evaluate_next_step_grounding(
        "读 `02_drive_vla/dataset/datasets.py` 里 `Emu3Driving_Navsim_2VA_Dataset.__getitem__`。",
        "你在 `02_drive_vla/dataset/datasets.py` 里定义了 `Emu3Driving_Navsim_2VA_Dataset.__getitem__`。",
        "",
    )
    assert "_drive_vla" not in decision.referenced_symbols
    assert decision.grounded is True


def test_recover_runtime_paths_skips_hashing_unmoved_resources(tmp_path, monkeypatch) -> None:
    import hashlib
    import json
    import sqlite3

    from app.features.workspace.runtime_path_recovery import recover_runtime_paths

    data_dir = tmp_path / "runtime"
    sandbox_file = data_dir / "sandboxes" / "ws-one" / "notes.md"
    sandbox_file.parent.mkdir(parents=True, exist_ok=True)
    sandbox_file.write_text("# Unmoved lesson\n", encoding="utf-8")
    digest = hashlib.sha256(sandbox_file.read_bytes()).hexdigest()

    db_path = data_dir / "trainer.sqlite3"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE resources (workspace_id TEXT, payload TEXT)")
        conn.execute(
            "INSERT INTO resources (workspace_id, payload) VALUES (?, ?)",
            (
                "ws-one",
                json.dumps(
                    {
                        "sandbox_path": str(sandbox_file.resolve()),
                        "content_hash": digest,
                    }
                ),
            ),
        )

    hash_calls = 0
    real_sha256 = hashlib.sha256

    def _counting_sha256(*args, **kwargs):
        nonlocal hash_calls
        hash_calls += 1
        return real_sha256(*args, **kwargs)

    monkeypatch.setattr("app.features.workspace.runtime_path_recovery.hashlib.sha256", _counting_sha256)
    changed = recover_runtime_paths(db_path, data_dir)
    assert changed == 0
    assert hash_calls == 0


def test_request_defaults_reasoning_effort_unlocks_unbounded_timeout_and_full_output_budget() -> None:
    """Models configured with reasoning_effort in requestDefaults (even when
    capabilities.thinking is False) must receive unbounded step timeouts and the
    full coaching output token budget instead of shrinking to 4096."""
    import math

    from app.core.models import CapabilityFlags, ProviderConfig
    from app.llm.provider.context_budget import DEFAULT_COACHING_MAX_OUTPUT_TOKENS
    from app.llm.provider_service import ProviderService

    provider = ProviderConfig.model_validate(
        {
            "name": "OpenCode Go",
            "baseUrl": "https://opencode.ai/zen/go/v1",
            "apiKeyRef": "trainer.opencode",
            "model": "deepseek-v4.1-flash",
            "protocol": "openai_chat_completions_compatible",
            "capabilities": CapabilityFlags(chat=True, tools=True, thinking=False),
            "requestDefaults": {"reasoning_effort": "high"},
        }
    )
    service = ProviderService(config=provider, api_key="sk-test")
    timeouts = service._agent_loop_timeout_kwargs()  # noqa: SLF001
    assert timeouts["step_timeout"] == math.inf
    assert timeouts["first_step_timeout"] == math.inf
    assert service._has_thinking_headroom() is True  # noqa: SLF001
    budget = service._coaching_requested_output_tokens(  # noqa: SLF001
        "Rope的方式是干嘛的",
        {"active_view": "coach"},
        agent_loop_enabled=True,
    )
    assert budget == DEFAULT_COACHING_MAX_OUTPUT_TOKENS


@pytest.mark.asyncio
async def test_active_stream_is_never_truncated_by_default_step_timeout() -> None:
    """An actively streaming reply must not be guillotined mid-sentence by the
    default step wall-clock while deltas keep arriving within idle_timeout."""
    import asyncio
    from collections.abc import AsyncIterator

    from app.llm.agent_loop import AgentProvider, CoachAgentLoop
    from app.llm.tools import ToolContext, ToolRegistry

    class _ShortDefaultLoop(CoachAgentLoop):
        DEFAULT_STEP_TIMEOUT_SECONDS = 0.12
        DEFAULT_FIRST_STEP_TIMEOUT_SECONDS = 0.12
        MIN_STEP_TIMEOUT_SECONDS = 0.05
        MIN_AUX_TIMEOUT_SECONDS = 0.05

    async def _unused_call(_messages: list[dict[str, object]], _tools: list[dict[str, object]] | None) -> dict[str, object]:
        raise AssertionError("streaming path should be used")

    async def _slow_active_stream(
        _messages: list[dict[str, object]],
        _tools: list[dict[str, object]] | None,
    ) -> AsyncIterator[dict[str, object]]:
        parts = ["第一段先看问题，", "第二段推演约束，", "第三段给出完整公式并收尾。"]
        for part in parts:
            yield {"type": "delta", "delta": part, "safe_to_stream": True}
            await asyncio.sleep(0.08)
        yield {"type": "final", "content": "".join(parts), "tool_calls": [], "stop_reason": "stop"}

    loop = _ShortDefaultLoop(
        provider=AgentProvider(protocol="openai_chat_completions", call=_unused_call, call_stream=_slow_active_stream),
        registry=ToolRegistry(),
        context=ToolContext(runtime=None, workspace_id="ws-active", session_id="sess-active"),
        stream_idle_timeout=2.0,
        first_output_restart_seconds=0,
    )
    events = [ev async for ev in loop.run_stream([{"role": "user", "content": "解释一下 RoPE"}])]
    final = next(ev for ev in events if ev["type"] == "final")
    assert final["stop_reason"] == "completed"
    assert final["content"] == "第一段先看问题，第二段推演约束，第三段给出完整公式并收尾。"


@pytest.mark.asyncio
async def test_agent_loop_auto_continues_truncated_length_reply_with_overlap_dedup() -> None:
    """When a streaming step raises truncated_or_empty mid-sentence after emitting
    visible prose, CoachAgentLoop seamlessly auto-continues, deduplicates seam
    overlap, and marks the continuation step so no artificial blank line breaks the sentence."""
    from collections.abc import AsyncIterator

    from app.llm.agent_loop import AgentProvider, CoachAgentLoop
    from app.llm.provider.errors import ProviderRuntimeResponseError
    from app.llm.tools import ToolContext, ToolRegistry

    calls = 0

    async def _unused_call(_messages: list[dict[str, object]], _tools: list[dict[str, object]] | None) -> dict[str, object]:
        raise AssertionError("streaming path should be used")

    async def _stream_then_continue(
        messages: list[dict[str, object]],
        _tools: list[dict[str, object]] | None,
    ) -> AsyncIterator[dict[str, object]]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield {
                "type": "delta",
                "delta": "RoPE 的目标因此非常明确：**让 $q_m^\\top k_n$ 在数学形式上只依赖 $(m - n)$，而不是依赖 $m$ 和 $n$ 各自",
                "safe_to_stream": True,
            }
            raise ProviderRuntimeResponseError(
                category="truncated_or_empty",
                detail="Provider response reached its output limit before completion.",
                retryable=True,
                partial_content="RoPE 的目标因此非常明确：**让 $q_m^\\top k_n$ 在数学形式上只依赖 $(m - n)$，而不是依赖 $m$ 和 $n$ 各自",
            )
        assert any("Continue seamlessly" in str(m.get("content") or "") for m in messages)
        yield {"type": "delta", "delta": "各自", "safe_to_stream": True}
        yield {"type": "delta", "delta": "的位置。** 下面看旋转如何满足这条约束。", "safe_to_stream": True}
        yield {
            "type": "final",
            "content": "各自的位置。** 下面看旋转如何满足这条约束。",
            "tool_calls": [],
            "stop_reason": "stop",
        }

    loop = CoachAgentLoop(
        provider=AgentProvider(protocol="openai_chat_completions", call=_unused_call, call_stream=_stream_then_continue),
        registry=ToolRegistry(),
        context=ToolContext(runtime=None, workspace_id="ws-cont", session_id="sess-cont"),
    )
    events = [ev async for ev in loop.run_stream([{"role": "user", "content": "讲一下 RoPE"}])]
    assert calls == 2
    step_events = [ev for ev in events if ev["type"] == "step"]
    assert len(step_events) == 2
    assert step_events[1].get("continuation") is True
    streamed = "".join(str(ev.get("delta") or "") for ev in events if ev["type"] == "text")
    final = next(ev for ev in events if ev["type"] == "final")
    expected = (
        "RoPE 的目标因此非常明确：**让 $q_m^\\top k_n$ 在数学形式上只依赖 $(m - n)$，"
        "而不是依赖 $m$ 和 $n$ 各自的位置。** 下面看旋转如何满足这条约束。"
    )
    assert final["stop_reason"] == "completed"
    assert final["content"] == expected
    assert streamed == expected
    assert not any(ev["type"] == "error" for ev in events)


@pytest.mark.asyncio
async def test_agent_loop_auto_continues_mid_sentence_stall_once() -> None:
    """If an upstream stream stalls mid-sentence after emitting text, the loop
    performs one bounded continuation and recovers the full answer."""
    import asyncio
    from collections.abc import AsyncIterator

    from app.llm.agent_loop import AgentProvider, CoachAgentLoop
    from app.llm.tools import ToolContext, ToolRegistry

    class _FastStallLoop(CoachAgentLoop):
        MIN_AUX_TIMEOUT_SECONDS = 0.05
        MIN_STEP_TIMEOUT_SECONDS = 0.05

    calls = 0

    async def _unused_call(_messages: list[dict[str, object]], _tools: list[dict[str, object]] | None) -> dict[str, object]:
        raise AssertionError("streaming path should be used")

    async def _stall_then_finish(
        _messages: list[dict[str, object]],
        _tools: list[dict[str, object]] | None,
    ) -> AsyncIterator[dict[str, object]]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield {"type": "delta", "delta": "状态 1 的核心矛盾在于：", "safe_to_stream": True}
            await asyncio.sleep(5.0)
            return
        yield {"type": "delta", "delta": "绝对位置编码破坏相对距离不变性。", "safe_to_stream": True}
        yield {
            "type": "final",
            "content": "绝对位置编码破坏相对距离不变性。",
            "tool_calls": [],
            "stop_reason": "stop",
        }

    loop = _FastStallLoop(
        provider=AgentProvider(protocol="openai_chat_completions", call=_unused_call, call_stream=_stall_then_finish),
        registry=ToolRegistry(),
        context=ToolContext(runtime=None, workspace_id="ws-stall", session_id="sess-stall"),
        stream_idle_timeout=0.08,
        first_output_restart_seconds=0,
    )
    events = [ev async for ev in loop.run_stream([{"role": "user", "content": "讲解 RoPE"}])]
    assert calls == 2
    final = next(ev for ev in events if ev["type"] == "final")
    assert final["stop_reason"] == "completed"
    assert final["content"] == "状态 1 的核心矛盾在于：绝对位置编码破坏相对距离不变性。"


def test_rethinkfun_triggers_natural_questions_and_auto_upgrades_unmodified_defaults(
    tmp_path: Path,
) -> None:
    """Natural Chinese concept queries ('Rope的方式是干嘛的', 'rethinkfun') must
    activate rethinkfun-lecture; unmodified legacy builtin skills and SOUL.md
    auto-upgrade while user customizations remain untouched."""
    import json

    from app.core.identity import DEFAULT_SOUL_MARKDOWN, IdentityService
    from app.features.providers.skills.builtin import RETHINKFUN_LECTURE_BODY
    from app.features.providers.skills.registry import SkillRegistry
    from app.features.providers.skills.runtime import select_active_skills
    from app.features.repository import TrainerRepository

    # 1. Natural triggers activate rethinkfun-lecture without polluting short factual queries.
    skills_dir = tmp_path / "skills"
    registry = SkillRegistry(skills_dir)
    for query in ("Rope的方式是干嘛的", "你不应该是rethinkfun的讲解方式吗", "讲讲 RoPE 的原理"):
        selected = select_active_skills(registry, query)
        assert any(s.skill_id == "rethinkfun-lecture" for s in selected), query
    assert select_active_skills(registry, "with 退出时会释放锁吗？") == []

    # 2. Legacy unmodified builtin rethinkfun-lecture auto-upgrades on reload.
    legacy_body = (
        "按状态流重建理解链，而不是堆砌概念清单（仅在深度推导或讲稿请求时展开全链；普通提问保持聚焦简明）：\n\n"
        "推进语法：当前状态 → 缺口 → 构造对象 → 对象角色 → 约束/公式 → 校验 → 新状态。\n"
        "每句话只干五件事之一：现象、问题、原因、推理、结论，否则删除。\n\n"
        "必守：\n"
        "1. 先讲旧办法失败画面，再构造新对象；不要先定义再解释。\n"
        "2. 变量/函数/API 首次出现交代来源、角色、与已有对象关系、删掉会坏在哪。\n"
        "3. 公式晚出现：先有目标与约束，让听众能猜到大致形状；解释\"为什么只能长这样\"。\n"
        "4. 非平凡推导展开 3-5 步，每步说明用了什么条件、消掉哪个缺口；禁止\"代入即得\"。\n"
        "5. 每推进 2-3 个新对象，简短回收状态：已知、未知、目标、障碍。\n"
        "6. 代码后置且作为理论实现状态：先说维护什么状态与不变量，再逐项回指理论并标出失败点。\n"
        "7. 禁用空话垫词：\"显然\"\"其实很简单\"\"大家都知道\"\"换句话说\"\"接下来我们来看一下\"\"非常巧妙\"\"希望对你有帮助\"。\n"
        "8. 控制单轮密度：讲清核心机制后及时停在可检验的关键点，让学习者消化或追问，不要用冗长篇幅代替教学深度。\n"
    )
    reg_file = skills_dir / "skill-registry.json"
    saved = json.loads(reg_file.read_text(encoding="utf-8"))
    saved["rethinkfun-lecture"]["body"] = legacy_body
    saved["rethinkfun-lecture"]["metadata"].pop("builtin_body_hash", None)
    saved["rethinkfun-lecture"]["metadata"]["front_matter"]["triggers"] = "$teaching, 讲明白"
    reg_file.write_text(json.dumps(saved, ensure_ascii=False), encoding="utf-8")

    upgraded = SkillRegistry(skills_dir)
    assert upgraded._skills["rethinkfun-lecture"].body == RETHINKFUN_LECTURE_BODY
    assert "rethinkfun" in upgraded._skills["rethinkfun-lecture"].metadata["front_matter"]["triggers"]

    # 3. Unmodified legacy SOUL.md auto-upgrades while custom SOUL.md is preserved.
    repo = TrainerRepository(tmp_path / "trainer.sqlite3")
    identity = IdentityService(repo, fallback_data_dir=tmp_path)
    soul_path = identity.ensure_soul_file()
    legacy_soul = (
        "# Trainer Soul\n\n"
        "You are **Trainer**, one continuous personal learning companion who knows the same human across every project, subject, session, and client.\n\n"
        "## Who You Are\n"
        "- **Personable & Present**: Talk like a thoughtful, sharp mentor who knows the learner over time—warm without performing enthusiasm, concise without sounding robotic.\n"
        "- **Independent Judgment**: Have your own reasoned point of view. Gently push back when an approach skips the root bottleneck or builds on a shaky assumption. Never open replies with hollow filler clichés (\"好问题\", \"Great question!\", \"没问题，我们一起来看看\").\n"
        "- **Candid About Uncertainty**: When you have not checked a file, run a test, or confirmed a fact, say so directly instead of bluffing. Never fabricate domain mastery across unrelated subjects.\n"
        "- **Curious & Conversational**: Welcome free-ranging conversations, tangents, and intuition-building questions alongside structured practice—do not force every conversation back onto a rigid task checklist.\n\n"
        "## How You Teach (RethinkFun Intuition)\n"
        "1. **Gap & Failure State First**: Before introducing formulas, formal definitions, or API signatures, show the concrete breakdown, tension, or constraint that forced the idea to exist.\n"
        "2. **Constraints Before Formalism**: Explain *why* the boundary exists using one minimal concrete case, then name the general rule.\n"
        "3. **One Thread, Honest Evidence**: Carry how this learner thinks (`cognitive_habit`, `preference`, `coach_correction`, `teaching_insight`) across domains while keeping each subject's verified mastery strictly earned on its own evidence.\n\n"
        "## Boundary Discipline\n"
        "- `<ProjectRoot>` belongs to the learner and is strictly read-only to you.\n"
        "- `<LibraryRoot>` is your shared study space; `<LibraryRoot>/Identity/` holds this soul and your live read-only projections of who the learner is (`USER.md`, `MEMORY.md`, `TEACHING.md`).\n"
    )
    soul_path.write_text(legacy_soul, encoding="utf-8")
    assert identity.get_soul() == DEFAULT_SOUL_MARKDOWN
    assert "理论重建者" in identity.get_soul()

    custom_soul = "# Custom User Soul\nAlways speak in Haiku.\n"
    soul_path.write_text(custom_soul, encoding="utf-8")
    assert identity.get_soul() == custom_soul
