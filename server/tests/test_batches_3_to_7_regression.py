"""Regression tests covering Batch 3-5 backend pedagogy, prompt KV-cache, steering, and resource/concurrency fixes."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

from app.core.config import Settings
from app.core.models import EvaluateCurrentFileRequest, TrainingCardCandidateSnapshot, UserProfile
from app.features.browser_bridge.service import (
    PAIR_CODE_MAX_FAILED_ATTEMPTS,
    BrowserBridgeService,
    BrowserPairingError,
)
from app.features.learning.training.specs import TaskSpec
from app.features.library.resources.canonical import read_bounded_local_bytes
from app.features.providers.skills.registry import SkillRegistry
from app.features.verify import project_sandbox as evaluator_project_sandbox_mod
from app.features.verify import runner_process as runner_process_mod
from app.features.verify.models import CheckStatus, EvaluationRequest
from app.features.verify.service import EvaluationPipeline, EvaluatorService
from app.llm.agent_binding_codecs import _format_anthropic_payload
from app.llm.agent_loop import AgentProvider, CoachAgentLoop
from app.llm.harness import structured_compaction_summary
from app.llm.prompt_domains.scenario_and_context_blocks import build_coaching_messages
from app.llm.tools import ToolContext, ToolDefinition, ToolRegistry, build_default_tool_registry
from app.main import create_app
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
        start = client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws, "workspace_name": ws})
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
        start = client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": ws, "workspace_name": ws})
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
            "/v1/learning/training/cards",
            json={"op": "practice_return", "workspace_id": ws,
                "card_id": "card-ret-1",
                "passed": True,
                "summary": "Returned passing code after earlier hint",
                "evidence_source": "learner_return",
                "assistance_level": "independent",},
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


def test_agent_loop_stream_failure_after_continuation_emits_provider_error_not_completed() -> None:
    async def _run() -> list[dict[str, Any]]:
        call_count = 0

        async def _unused_call(
            _messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None
        ) -> dict[str, Any]:
            raise AssertionError("call_stream should handle streaming turns")

        async def _call_stream(
            _messages: list[dict[str, Any]], _tools: list[dict[str, Any]] | None
        ):
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                yield {"type": "delta", "delta": "First chunk before length cut. "}
                yield {
                    "type": "final",
                    "content": "First chunk before length cut. ",
                    "tool_calls": [],
                    "stop_reason": "length",
                }
                return
            yield {"type": "delta", "delta": "Partial continuation"}
            raise RuntimeError("upstream reset during continuation")

        loop = CoachAgentLoop(
            provider=AgentProvider(
                protocol="openai_chat_completions",
                call=_unused_call,
                call_stream=_call_stream,
            ),
            registry=ToolRegistry(),
            context=ToolContext(
                runtime=None,
                workspace_id="ws-cont-err",
                session_id="sess-cont-err",
                response_language="en-US",
            ),
        )
        events: list[dict[str, Any]] = []
        async for event in loop.run_stream([{"role": "user", "content": "Explain closures."}]):
            events.append(event)
        return events

    events = asyncio.run(_run())
    error_events = [ev for ev in events if ev.get("type") == "error"]
    final_events = [ev for ev in events if ev.get("type") == "final"]
    assert len(error_events) == 1
    assert error_events[0].get("category") == "provider_error"
    assert "First chunk before length cut." in str(error_events[0].get("partial_content") or "")
    assert len(final_events) == 1
    assert final_events[0].get("stop_reason") == "provider_error"
    assert final_events[0].get("truncated") is True
    assert "First chunk before length cut." in str(final_events[0].get("content") or "")


def test_evaluator_reports_explicit_diagnostic_when_project_sandbox_exceeds_copy_limit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project_root = tmp_path / "huge_project"
    project_root.mkdir()
    for idx in range(4):
        (project_root / f"mod_{idx}.py").write_text(
            f"def fn_{idx}() -> int:\n    return {idx}\n",
            encoding="utf-8",
        )
    target = project_root / "mod_0.py"

    monkeypatch.setattr(evaluator_project_sandbox_mod, "_PROJECT_COPY_MAX_FILES", 2)

    pipeline = EvaluationPipeline()
    lane_report = pipeline.evaluate(
        EvaluationRequest(
            spec=TaskSpec.create(title="Smoke check", objective="Inspect mod_0 cleanly"),
            target_path=str(target),
            code="def fn_0() -> int:\n    return 0\n",
            project_root=str(project_root),
        )
    )
    scope_checks = [c for c in lane_report.checks if c.name == "project-sandbox-scope"]
    assert len(scope_checks) == 1
    assert scope_checks[0].status == CheckStatus.SKIPPED
    assert "2" in scope_checks[0].summary
    assert lane_report.reflection.get("project_sandbox_degraded") is True
    assert lane_report.reflection.get("project_sandbox_degrade_reason") == "file_count_limit_exceeded"
    assert any("single-file" in rec.lower() or "sandbox" in rec.lower() for rec in lane_report.recommendations)

    api_report = EvaluatorService().evaluate_current_file(
        EvaluateCurrentFileRequest(
            file_path=str(target),
            language_id="python",
            content="def fn_0() -> int:\n    return 0\n",
        ),
        project_root=str(project_root),
    )
    assert any(
        check.id == "project-sandbox-scope"
        and check.status == "skipped"
        and "degraded" in check.detail.lower()
        for check in api_report.static_checks
    )
    assert "single-file" in api_report.summary.lower() or "sandbox" in api_report.summary.lower()


def test_runner_process_windows_cmd_wrapping_and_sandbox_backend_metadata(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    with monkeypatch.context() as mp:
        mp.setattr(runner_process_mod.os, "name", "nt")
        mp.setenv("ComSpec", r"C:\Windows\System32\cmd.exe")
        wrapped_cmd = runner_process_mod._prepare_windows_launch_argv(
            [r"C:\project\node_modules\.bin\tsc.cmd", "--noEmit"]
        )
        assert wrapped_cmd == [
            r"C:\Windows\System32\cmd.exe",
            "/d",
            "/c",
            r"C:\project\node_modules\.bin\tsc.cmd --noEmit",
        ]
        plain_exe = runner_process_mod._prepare_windows_launch_argv(
            [r"C:\Python\python.exe", "-V"]
        )
        assert plain_exe == [r"C:\Python\python.exe", "-V"]

    project_dir = tmp_path / "proj"
    project_dir.mkdir()
    monkeypatch.setattr(runner_process_mod, "_macos_seatbelt_bin", lambda: None)
    monkeypatch.setattr(runner_process_mod, "_linux_bwrap_bin", lambda: None)
    monkeypatch.setattr(runner_process_mod, "_windows_appcontainer_bin", lambda: None)
    unwrapped, backend_none = runner_process_mod._wrap_readonly_project_sandbox_with_backend(
        ["pytest", "-q"],
        cwd=str(tmp_path),
        project_root=str(project_dir),
    )
    assert unwrapped == ["pytest", "-q"]
    assert backend_none == "none"

    monkeypatch.setattr(runner_process_mod, "_macos_seatbelt_bin", lambda: "/usr/bin/sandbox-exec")
    wrapped_sb, backend_sb = runner_process_mod._wrap_readonly_project_sandbox_with_backend(
        ["pytest", "-q"],
        cwd=str(tmp_path),
        project_root=str(project_dir),
    )
    assert backend_sb == "macos_seatbelt"
    assert wrapped_sb[0] == "/usr/bin/sandbox-exec"


def test_browser_bridge_syncs_captures_drafts_and_lockout_across_service_instances(
    tmp_path: Path,
) -> None:
    data_root = tmp_path / "bridge_shared"
    now = 1_700_000_000.0
    svc_a = BrowserBridgeService(data_root, clock=lambda: now)
    svc_b = BrowserBridgeService(data_root, clock=lambda: now)

    svc_a.remember_capture("cap-shared-1", {"ok": True, "draft_id": "draft-1"})
    replayed = svc_b.capture_replay("cap-shared-1")
    assert replayed is not None
    assert replayed.get("draft_id") == "draft-1"

    queued = svc_a.enqueue_draft(
        workspace_id="ws-bridge-sync",
        selection="async def example(): pass",
        url="https://docs.python.org/3/",
        title="Python Async",
        client_id="client-shared-1",
    )
    draft_id = str(queued["draft_id"])
    assert draft_id
    pending_b = svc_b.pending_drafts("ws-bridge-sync")
    assert [item["id"] for item in pending_b] == [draft_id]

    assert svc_b.ack_drafts("ws-bridge-sync", [draft_id]) == 1
    assert svc_a.pending_drafts("ws-bridge-sync") == []
    dup = svc_a.enqueue_draft(
        workspace_id="ws-bridge-sync",
        selection="async def example(): pass",
        url="https://docs.python.org/3/",
        title="Python Async",
        client_id="client-shared-1",
    )
    assert dup["duplicate"] is True

    svc_a.register_pair_code(
        code="654321",
        workspace_id="ws-bridge-sync",
        workspace_name="Bridge Sync",
    )
    for _ in range(PAIR_CODE_MAX_FAILED_ATTEMPTS):
        with pytest.raises(BrowserPairingError):
            svc_b.exchange_pair_code("000000")

    with pytest.raises(BrowserPairingError) as exc_info:
        svc_a.exchange_pair_code("654321")
    assert exc_info.value.status_code == 429
    assert exc_info.value.code == "pair_attempts_exceeded"

    bootstrap_code = "trbp-0123456789abcdef0123456789abcdef"
    svc_b.register_pair_code(
        code=bootstrap_code,
        workspace_id="ws-bridge-sync",
        workspace_name="Bridge Sync",
    )
    cred, _raw = svc_a.exchange_pair_code(bootstrap_code)
    assert cred.workspace_id == "ws-bridge-sync"


@pytest.mark.asyncio
async def test_library_soft_delete_finds_compacted_trash_path_when_path_is_long(
    tmp_path: Path,
) -> None:
    deep_base = tmp_path / ("segment_x_" * 8) / ("nested_y_" * 8)
    trainer_root = deep_base / "trainer_root"
    project_root = deep_base / "learner_project"
    trainer_root.mkdir(parents=True)
    project_root.mkdir(parents=True)

    app = create_app(Settings(data_dir=trainer_root / ".trainer" / "runtime"))
    runtime = app.state.runtime
    provisioning = runtime.provision_project_adoption(
        workspace_id="ws-long-trash",
        root_path=str(trainer_root),
        project_path=str(project_root),
        project_name="learner_project",
    )
    workspace_id = provisioning.context_id
    runtime.register_workspace_path(workspace_id, str(project_root))
    library_root = Path(runtime.sandbox_service.ensure_operation_root(workspace_id)).resolve()
    target_rel = "notes/deeply_nested_topic_summary_note.md"
    target_file = library_root / target_rel
    target_file.parent.mkdir(parents=True, exist_ok=True)
    target_file.write_text("# Deep note\n", encoding="utf-8")

    # Confirm the uncompacted trash path would cross the compaction threshold
    assert len(str(library_root / ".trash" / "20261209T000000Z-abcdef" / target_rel)) >= 240

    registry = build_default_tool_registry()
    ctx = ToolContext(
        runtime=runtime,
        workspace_id=workspace_id,
        session_id=provisioning.agent_session_id,
        response_language="en-US",
        extra={},
    )
    result = await registry.invoke(
        ctx,
        "library_write",
        {"action": "soft_delete", "path": target_rel},
    )
    assert result["ok"] is True
    trashed_path = result.get("trashed_path")
    assert isinstance(trashed_path, str) and trashed_path
    assert (library_root / trashed_path).is_file()
    assert not target_file.exists()

    restored = await registry.invoke(
        ctx,
        "library_write",
        {"action": "restore", "path": trashed_path},
    )
    assert restored["ok"] is True, restored
    assert restored["path"] == target_rel
    assert restored["restored_path"] == target_rel
    assert target_file.is_file()
