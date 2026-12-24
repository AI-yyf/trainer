"""Regression tests for standalone metadata preservation and P1 backend fixes."""

from __future__ import annotations

import asyncio
import json
import os
import warnings
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.api.admission import browse_only_rejection
from app.core.config import Settings
from app.core.model_domains.resources_and_training import TrainingCardCandidateSnapshot
from app.features.learning.training.specs import TaskSpec
from app.features.library.sandbox.service import SandboxService
from app.features.verify.models import CheckCommand, CheckResult, CheckStatus, EvaluationRequest
from app.features.verify.pipeline import EvaluationPipeline
from app.llm.provider.streaming import _await_provider_stream_with_cancellation
from app.main import create_app
from app.standalone import StandaloneOptions, _provider_config, parse_args
from app.standalone_provider import extract_standalone_provider_extras


def test_standalone_preserves_provider_metadata_and_merges_headers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    browser_dir = tmp_path / ".trainer" / "browser"
    browser_dir.mkdir(parents=True)
    provider_file = browser_dir / "provider.json"
    provider_file.write_text(
        json.dumps(
            {
                "baseUrl": "https://gateway.example/v1",
                "model": "demo-reasoner",
                "protocol": "openai_chat_completions_compatible",
                "apiKey": "sk-test-123",
                "ignoreSystemProxy": True,
                "capabilities": {"chat": True, "vision": True, "tools": True, "streaming": True, "thinking": True},
                "requestDefaults": {"reasoning_effort": "xhigh", "extra_headers": {"X-From-File": "1"}},
                "thinkingConfig": {"mode": "enabled", "reasoningEffort": "low"},
                "contextWindowTokens": 200000,
                "maxOutputTokens": 16384,
            }
        ),
        encoding="utf-8",
    )
    os.chmod(provider_file, 0o600)

    options = parse_args(["--provider-extra-headers", '{"X-From-Cli": "2"}'])
    cfg = _provider_config(options)
    assert cfg is not None
    assert cfg.capabilities.vision is True
    assert cfg.capabilities.thinking is True
    assert cfg.capabilities.tools is True
    assert cfg.context_window_tokens == 200000
    assert cfg.max_output_tokens == 16384
    # Explicit requestDefaults.reasoning_effort must not be overwritten by thinkingConfig.
    assert cfg.request_defaults["reasoning_effort"] == "xhigh"
    assert cfg.request_defaults["extra_headers"] == {"X-From-File": "1", "X-From-Cli": "2"}


def test_standalone_provider_extras_rejects_bad_types() -> None:
    with pytest.raises(ValueError, match="capabilities"):
        extract_standalone_provider_extras({"capabilities": ["vision"]})
    with pytest.raises(ValueError, match="contextWindowTokens"):
        extract_standalone_provider_extras({"contextWindowTokens": True})
    direct = _provider_config(
        StandaloneOptions(
            root=Path("/tmp/study"),
            name="Trainer",
            provider_base_url="https://gateway.example/v1",
            provider_model="demo",
            api_key="sk-x",
            provider_extras={"capabilities": {"vision": True}},
        )
    )
    assert direct is not None and direct.capabilities.vision is True


@pytest.mark.asyncio
async def test_admission_resolves_workspace_from_session_id() -> None:
    class _FakeRuntime:
        def get_workspace_admission_mode(self, workspace_id: str) -> str | None:
            return "browse" if workspace_id == "ws-browse" else None

        def get_session(self, session_id: str) -> Any:
            return SimpleNamespace(workspace_id="ws-browse") if session_id == "sess-1" else None

    fake_app = SimpleNamespace(state=SimpleNamespace(runtime=_FakeRuntime()))
    body = json.dumps({"session_id": "sess-1", "intent": "plan"}).encode("utf-8")

    async def _receive() -> dict[str, Any]:
        return {"type": "http.request", "body": body, "more_body": False}

    from starlette.requests import Request

    scope = {
        "type": "http",
        "method": "POST",
        "path": "/session/message",
        "raw_path": b"/session/message",
        "query_string": b"",
        "headers": [(b"content-type", b"application/json")],
        "app": fake_app,
    }
    req = Request(cast(Any, scope), cast(Any, _receive))
    resp = await browse_only_rejection(req)
    assert resp is not None
    assert resp.status_code == 409


def test_validate_workspace_sandbox_root_rejects_system_home_and_data_dirs(tmp_path: Path) -> None:
    data_root = tmp_path / "trainer-data"
    data_root.mkdir()
    service = SandboxService(data_root=data_root)
    home_dir = Path.home().expanduser().resolve(strict=False)

    with pytest.raises(ValueError, match="filesystem root"):
        service.validate_workspace_sandbox_root("ws-no-project", Path("/"))
    with pytest.raises(ValueError, match="home directory"):
        service.validate_workspace_sandbox_root("ws-no-project", home_dir)
    with pytest.raises(ValueError, match="home directory"):
        service.validate_workspace_sandbox_root("ws-no-project", home_dir.parent)
    with pytest.raises(ValueError, match="data directory"):
        service.validate_workspace_sandbox_root("ws-no-project", data_root)
    with pytest.raises(ValueError, match="data directory"):
        service.validate_workspace_sandbox_root("ws-no-project", data_root.parent)
    with pytest.raises(ValueError, match="internal Trainer data storage"):
        service.validate_workspace_sandbox_root("ws-no-project", data_root / "sqlite")

    allowed_sandbox = data_root / "sandboxes" / "ws-no-project"
    allowed_project = data_root / "projects" / "demo"
    sibling = tmp_path / "outside-sandbox"
    assert service.validate_workspace_sandbox_root("ws-no-project", allowed_sandbox) == allowed_sandbox.resolve(strict=False)
    assert service.validate_workspace_sandbox_root("ws-no-project", allowed_project) == allowed_project.resolve(strict=False)
    assert service.validate_workspace_sandbox_root("ws-no-project", sibling) == sibling.resolve(strict=False)


def test_pipeline_runs_cmake_sequentially_and_skips_build_on_configure_failure(tmp_path: Path) -> None:
    target = tmp_path / "main.cpp"
    target.write_text("int main() { return 0; }\n", encoding="utf-8")
    seen: list[str] = []

    class _RecordingRunner:
        def run(self, command: CheckCommand) -> CheckResult:
            seen.append(command.name)
            status = CheckStatus.FAILED if command.name == "cmake-configure" else CheckStatus.PASSED
            return CheckResult(name=command.name, status=status, command=command.argv, summary=command.name)

    pipeline = EvaluationPipeline(runner=cast(Any, _RecordingRunner()))
    cmake_cmds = (
        CheckCommand(name="cmake-configure", argv=["cmake", "-S", str(tmp_path), "-B", str(tmp_path / "build")]),
        CheckCommand(name="cmake-build", argv=["cmake", "--build", str(tmp_path / "build")]),
    )
    with patch.object(pipeline, "plan_commands", return_value=cmake_cmds):
        report = pipeline.evaluate(
            EvaluationRequest(
                spec=TaskSpec(id="t1", title="CMake", objective="Build"),
                target_path=str(target),
                code=target.read_text(encoding="utf-8"),
            )
        )
    assert seen == ["cmake-configure"]
    build_check = next(c for c in report.checks if c.name == "cmake-build")
    assert build_check.status == CheckStatus.SKIPPED


@pytest.mark.asyncio
async def test_await_provider_stream_closes_coroutine_when_already_cancelled() -> None:
    cancel_event = asyncio.Event()
    cancel_event.set()
    entered = False

    async def _never_started() -> str:
        nonlocal entered
        entered = True
        return "ok"

    coro = _never_started()
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        with pytest.raises(asyncio.CancelledError):
            await _await_provider_stream_with_cancellation(coro, cancel_event)
    assert entered is False
    assert not [w for w in caught if "was never awaited" in str(w.message)]


def test_fsrs_respects_explicit_again_and_skips_double_advance_without_snapshot(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "data"))
    memory = app.state.runtime.memory_service
    ws = "ws-fsrs"
    card_id = "card-again-1"
    memory.upsert_card(
        ws,
        TrainingCardCandidateSnapshot(
            card_id=card_id,
            card_type="flash",
            title="Recall card",
            status="active",
            review_state="saved",
            target_skill="indexing",
        ),
    )
    first = memory.schedule_live_training_card_fsrs_after_verify(
        ws,
        training_card_id=card_id,
        passed=True,
        require_live=False,
        rating="again",
        assistance_level="guided",
    )
    assert first is not None
    assert first["rating"] == "again"
    assert first["independent_mastery_recorded"] is False

    second = memory.schedule_live_training_card_fsrs_after_verify(
        ws,
        training_card_id=card_id,
        passed=True,
        require_live=False,
        rating="again",
        assistance_level="independent",
    )
    assert second is not None
    assert second["rating"] == "again"
    assert second["independent_mastery_recorded"] is False

    # Simulate legacy payload lacking pre_review_snapshot.
    structured = memory._structured_for(ws)
    states = dict(structured._workspace["latest_training_fsrs_states"])
    legacy = {k: v for k, v in states[card_id].items() if k != "pre_review_snapshot"}
    legacy["stability"] = 4.25
    legacy["reps"] = 3
    states[card_id] = legacy
    structured.update_workspace(latest_training_fsrs_states=states)

    replaced = memory.schedule_training_card_recall(
        ws,
        training_card_id=card_id,
        passed=True,
        rating="good",
        replace_last_review=True,
    )
    assert replaced is not None
    assert replaced["skipped_double_advance"] is True
    assert replaced["stability"] == 4.25
    assert replaced["reps"] == 3
    after = structured._workspace["latest_training_fsrs_states"][card_id]
    assert after["stability"] == 4.25
    assert after["reps"] == 3


def test_continue_in_vs_code_clears_stale_answer_on_needs_primer_card(tmp_path: Path) -> None:
    app = create_app(Settings(data_dir=tmp_path / "data"))
    runtime = app.state.runtime
    ws = "ws-reopen-primer"
    card_id = "flash-primer-1"
    runtime.memory_service.upsert_card(
        ws,
        TrainingCardCandidateSnapshot(
            card_id=card_id,
            card_type="flash",
            title="Primer card",
            status="needs_primer",
            review_state="saved",
            learner_answer="stale wrong answer",
            learner_selected_option_indices=[2],
        ),
    )
    client = TestClient(app)
    resp = client.post(
        "/v1/learning/training/cards",
        json={"op": "card_status", "workspace_id": ws, "card_id": card_id, "new_status": "active", "reason": "continue_in_vs_code"},
    )
    assert resp.status_code == 200, resp.text
    reopened = runtime.memory_service.get_card(ws, card_id)
    assert reopened is not None
    assert reopened.status == "active"
    assert reopened.learner_answer == ""
    assert reopened.learner_selected_option_indices == []
