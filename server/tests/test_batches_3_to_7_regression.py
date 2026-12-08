"""Regression tests covering Batch 3-5 backend pedagogy, prompt KV-cache, steering, and resource/concurrency fixes."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

from app.core.models import TrainingCardCandidateSnapshot, UserProfile
from app.llm.agent_binding_codecs import _format_anthropic_payload
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.harness import structured_compaction_summary
from app.llm.prompt_domains.scenario_and_context_blocks import build_coaching_messages
from app.llm.tools import ToolContext, ToolDefinition, ToolRegistry
from app.resources.canonical import read_bounded_local_bytes
from app.skills.registry import SkillRegistry
from tests.client_fixtures import build_client
from tests.client_fixtures import runtime_of as _runtime


class _SteerRuntime:
    """Minimal steering runtime stub matching CoachAgentLoop's steering hooks."""

    def __init__(self) -> None:
        self.queued: list[str] = []
        self.recorded: list[tuple[list[str], bool]] = []
        self.unread: list[str] = []
        self.steerable_history: list[bool] = []

    def drain_steer_messages(self, session_id: str) -> list[str]:
        drained, self.queued = self.queued, []
        return drained

    def record_steered_messages(self, session_id: str, texts: list[str], *, consumed: bool) -> None:
        self.recorded.append((list(texts), consumed))

    def set_steerable(self, session_id: str, steerable: bool) -> None:
        self.steerable_history.append(steerable)

    def mark_steered_unread(self, session_id: str, texts: list[str]) -> None:
        self.unread.extend(texts)


def test_fsrs_schedule_records_hard_on_hint_and_guided_passes(tmp_path: Path) -> None:
    with build_client(tmp_path / "fsrs", configure_provider=False) as client:
        runtime = _runtime(client)
        ws = "ws-fsrs-assisted"
        start = client.post("/session/start", json={"workspace_id": ws, "workspace_name": ws})
        assert start.status_code == 200, start.text

        card = TrainingCardCandidateSnapshot(
            card_id="card-fsrs-1",
            title="Implement binary search",
            focus_area="binary_search",
            target_skill="binary_search",
            review_state="saved",
            status="active",
        )
        runtime.memory_service.upsert_card(ws, card)
        runtime.memory_service.update_workspace_state(ws, selected_card_id="card-fsrs-1")

        hint_res = runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            ws,
            training_card_id="card-fsrs-1",
            passed=True,
            assistance_level="hint",
        )
        assert hint_res is not None
        assert hint_res["rating"] == "hard"
        assert hint_res["independent_mastery_recorded"] is False

        guided_res = runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            ws,
            training_card_id="card-fsrs-1",
            passed=True,
            assistance_level="guided",
        )
        assert guided_res is not None
        assert guided_res["rating"] == "hard"
        assert guided_res["independent_mastery_recorded"] is False

        # Demonstrated / unknown passes keep interval unchanged (rating=None)
        demo_res = runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            ws,
            training_card_id="card-fsrs-1",
            passed=True,
            assistance_level="demonstrated",
        )
        assert demo_res is not None and demo_res["rating"] is None
        unknown_res = runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            ws,
            training_card_id="card-fsrs-1",
            passed=True,
            assistance_level="unknown",
        )
        assert unknown_res is not None and unknown_res["rating"] is None


def test_practice_return_route_honors_monotonic_assistance_anti_downgrade(tmp_path: Path) -> None:
    with build_client(tmp_path / "return", configure_provider=False) as client:
        runtime = _runtime(client)
        ws = "ws-mono-return"
        start = client.post("/session/start", json={"workspace_id": ws, "workspace_name": ws})
        assert start.status_code == 200, start.text

        card = TrainingCardCandidateSnapshot(
            card_id="card-ret-1",
            card_type="practice",
            title="Write safe parser",
            focus_area="parsing",
            target_skill="parsing",
            review_state="saved",
            status="active",
        )
        runtime.memory_service.upsert_card(ws, card)
        runtime.memory_service.update_workspace_state(ws, selected_card_id="card-ret-1")

        store = runtime.attempt_store
        assert store is not None
        attempt = store.start_attempt(
            workspace_id=ws,
            card_id="card-ret-1",
            assistance_level="hint",
        )
        attempt_id = str(attempt["attempt_id"])

        response = client.post(
            "/training/practice-return",
            json={
                "workspace_id": ws,
                "card_id": "card-ret-1",
                "passed": True,
                "summary": "Returned passing code after earlier hint",
                "evidence_source": "learner_return",
                "assistance_level": "independent",
            },
        )
        assert response.status_code == 200, response.text
        reloaded = store.get_attempt(attempt_id, workspace_id=ws)
        assert reloaded is not None
        assert reloaded["assistance_level"] == "hint"


def test_prompt_kv_prefix_stays_invariant_across_per_turn_answer_mode_and_anthropic_blocks() -> None:
    profile = UserProfile(answer_policy="guided")
    default_msgs = build_coaching_messages(profile, "Explain Dijkstra", answer_mode=None)
    direct_msgs = build_coaching_messages(profile, "Explain Dijkstra", answer_mode="direct")

    sys_default = str(default_msgs[0]["content"])
    sys_direct = str(direct_msgs[0]["content"])
    user_default = str(default_msgs[-1]["content"])
    user_direct = str(direct_msgs[-1]["content"])
    marker = "\n\n## Learner Profile"
    assert marker in sys_default
    assert sys_default == sys_direct
    assert "## Turn Answer Mode Override" not in sys_direct
    assert "## Turn Answer Mode Override" not in user_default
    assert "## Turn Answer Mode Override" in user_direct

    anthropic_coaching = _format_anthropic_payload(
        [{"role": "system", "content": sys_direct}, {"role": "user", "content": "Explain Dijkstra"}],
        None,
        model="claude-3-7-sonnet",
    )
    coaching_system = anthropic_coaching["system"]
    assert isinstance(coaching_system, list)
    assert len(coaching_system) == 2
    assert coaching_system[0]["cache_control"] == {"type": "ephemeral"}
    assert coaching_system[1]["text"].startswith("## Learner Profile")

    anthropic_generic = _format_anthropic_payload(
        [{"role": "system", "content": "Short generic system prompt"}, {"role": "user", "content": "hi"}],
        None,
        model="claude-3-7-sonnet",
    )
    generic_system = anthropic_generic["system"]
    assert isinstance(generic_system, list) and len(generic_system) == 1


def test_parallel_read_only_batch_midstream_steer_cancels_sibling_and_keeps_valid_sequence() -> None:
    async def _run() -> None:
        steer_rt = _SteerRuntime()
        cancelled_seen = asyncio.Event()
        second_started = asyncio.Event()
        release_second = asyncio.Event()

        async def _project_read(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
            target = str(args.get("target") or "")
            if target == "fast.py":
                await second_started.wait()
                steer_rt.queued.append("Stop reading slow.py and explain the bug directly.")
                return {"ok": True, "file": "fast.py"}
            second_started.set()
            try:
                await release_second.wait()
            except asyncio.CancelledError:
                cancelled_seen.set()
                raise
            return {"ok": True, "file": "slow.py"}

        registry = ToolRegistry()
        registry.register(
            ToolDefinition(
                name="project_read",
                description="Read a project file.",
                parameters={
                    "type": "object",
                    "properties": {"target": {"type": "string"}},
                    "required": ["target"],
                },
                handler=_project_read,
            )
        )

        sent_requests: list[list[dict[str, Any]]] = []
        turn_index = 0

        async def _call(
            messages: list[dict[str, Any]], tools: list[dict[str, Any]] | None
        ) -> dict[str, Any]:
            nonlocal turn_index
            sent_requests.append([dict(item) for item in messages])
            turn_index += 1
            if turn_index == 1:
                return {
                    "content": "",
                    "tool_calls": [
                        {"id": "c_fast", "name": "project_read", "arguments": {"target": "fast.py"}},
                        {"id": "c_slow", "name": "project_read", "arguments": {"target": "slow.py"}},
                    ],
                }
            return {"content": "Answered the steering message.", "tool_calls": []}

        loop = CoachAgentLoop(
            provider=AgentProvider(protocol="openai_chat_completions", call=_call, call_stream=None),
            registry=registry,
            context=ToolContext(
                runtime=steer_rt,
                workspace_id="ws-steer",
                session_id="sess-steer",
            ),
        )
        result = await loop.run([{"role": "user", "content": "Inspect both files"}])
        assert cancelled_seen.is_set()
        assert result.stop_reason == "completed"
        assert len(result.steps) == 2
        assert len(result.steps[0].tool_results) == 2
        assert result.steps[0].tool_results[0]["id"] == "c_fast"
        assert result.steps[0].tool_results[1]["id"] == "c_slow"
        assert result.steps[0].tool_results[1]["result"]["skipped"] is True

        second_messages = sent_requests[1]
        roles = [str(m.get("role") or "") for m in second_messages]
        assert roles == ["user", "assistant", "tool", "tool", "user"]
        assert second_messages[2]["tool_call_id"] == "c_fast"
        assert second_messages[3]["tool_call_id"] == "c_slow"
        assert json.loads(str(second_messages[3]["content"]))["skipped"] is True
        assert "Stop reading slow.py" in str(second_messages[4]["content"])

    asyncio.run(_run())


def test_structured_compaction_summary_preserves_trailing_failures_past_sixteen_tools() -> None:
    messages: list[dict[str, Any]] = [{"role": "user", "content": "Fix failing test"}]
    for idx in range(20):
        tool_name = "project_verify" if idx == 19 else "project_read"
        call_id = f"call-{idx}"
        messages.append(
            {
                "role": "assistant",
                "content": "",
                "tool_calls": [
                    {
                        "id": call_id,
                        "type": "function",
                        "function": {"name": tool_name, "arguments": "{}"},
                    }
                ],
            }
        )
        payload = (
            {"ok": False, "error": "boom_19"}
            if idx == 18
            else {"ok": True, "path": f"file_{idx}.py"}
        )
        messages.append(
            {
                "role": "tool",
                "tool_call_id": call_id,
                "name": tool_name,
                "content": json.dumps(payload),
            }
        )

    summary = structured_compaction_summary(messages)
    assert "boom_19" in summary
    assert "project_verify" in summary


def test_bounded_local_resource_read_and_skill_registry_atomic_persist(tmp_path: Path) -> None:
    oversized = tmp_path / "large.txt"
    oversized.write_bytes(b"a" * 128)
    try:
        read_bounded_local_bytes(oversized, max_bytes=32)
        raise AssertionError("Expected OSError for oversized local resource")
    except OSError as exc:
        assert "exceeds the 32-byte limit" in str(exc)

    skill_dir = tmp_path / "skills"
    registry = SkillRegistry(skill_dir)
    record = registry.register(
        skill_id="custom-algo",
        kind="knowledge",
        name="Custom Algorithm",
        description="Checks clean atomic persistence.",
    )
    assert record.skill_id == "custom-algo"
    assert (skill_dir / "skill-registry.json").is_file()
    leftover_tmps = list(skill_dir.glob("*.tmp"))
    assert leftover_tmps == []
