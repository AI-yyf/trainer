"""Regression tests for real bugs uncovered during live MiniMax & VS Code debugging."""
from __future__ import annotations

import asyncio
import os
from pathlib import Path
from unittest.mock import patch

import httpx

from app.features.browser_bridge.service import BrowserBridgeService
from app.features.learning.plan.planner_localize import PlannerLocalize
from app.features.verify.command_runner import SubprocessCommandRunner
from app.features.verify.models import CheckCommand, CheckStatus, EvaluationRequest, TaskSpec
from app.features.verify.pipeline import EvaluationPipeline
from app.features.verify.rubric_agent import tolerant_json_text
from app.features.verify.runner_process import BoundedRunResult
from app.main import create_app


def test_relative_file_path_mirrors_full_project_and_finds_sibling_pytest(tmp_path: Path) -> None:
    project = tmp_path / "proj"
    project.mkdir()
    (project / "calculator.py").write_text(
        "def add(a: int, b: int) -> int:\n    return a + b\n",
        encoding="utf-8",
    )
    (project / "test_calculator.py").write_text(
        "from calculator import add\n\ndef test_add() -> None:\n    assert add(2, 3) == 5\n",
        encoding="utf-8",
    )
    seen_targets: list[list[str]] = []

    class _FakeRunner:
        def run(self, command: CheckCommand):
            from app.features.verify.models import CheckResult

            seen_targets.append(list(command.argv))
            return CheckResult(name=command.name, status=CheckStatus.PASSED, command=command.argv, summary="ok")

    pipeline = EvaluationPipeline(runner=_FakeRunner())
    report = pipeline.evaluate(
        EvaluationRequest(
            spec=TaskSpec(id="t1", title="Add helper", objective="Implement add"),
            target_path="calculator.py",
            code=(project / "calculator.py").read_text(encoding="utf-8"),
            project_root=str(project),
        )
    )
    assert any(c.name == "pytest" and c.status == CheckStatus.PASSED for c in report.checks)
    pytest_cmds = [argv for argv in seen_targets if "pytest" in " ".join(argv)]
    assert pytest_cmds and any("test_calculator.py" in arg for arg in pytest_cmds[0])


def test_pyright_offline_nodeenv_failure_classifies_as_skipped() -> None:
    runner = SubprocessCommandRunner()
    fake_bounded = BoundedRunResult(
        exit_code=1,
        stdout="",
        stderr="RuntimeError: nodeenv failed; for more reliable node.js binaries try `pip install pyright[nodejs]`",
        timed_out=False,
        output_overflow=False,
        kernel_sandbox_enforced=True,
        sandbox_backend="macos_seatbelt",
    )
    with patch.object(runner, "_resolve_executable", return_value="/usr/bin/pyright"), patch(
        "app.features.verify.command_runner.run_bounded_sandboxed_command",
        return_value=fake_bounded,
    ):
        res = runner.run(CheckCommand(name="pyright", argv=["pyright", "a.py"], cwd="/tmp"))
    assert res.status == CheckStatus.SKIPPED


def test_binding_secret_allows_stale_credential_repair_and_blocks_origin_spoof(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "host-secret-token")
    app = create_app()
    origin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

    async def _run() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://127.0.0.1:8765",
        ) as client:
            start = await client.post(
                "/v1/coach/sessions/action",
                headers={"X-Trainer-Token": "host-secret-token"},
                json={"op": "start", "workspace_id": "ws-bind", "workspace_name": "Bind Study"},
            )
            assert start.status_code == 200
            reg = await client.post(
                "/v1/browser-bridge/action",
                headers={"X-Trainer-Token": "host-secret-token"},
                json={"op": "pair_code", "code": "654321", "workspace_id": "ws-bind", "workspace_name": "Bind Study"},
            )
            assert reg.status_code == 200
            pair = await client.post(
                "/v1/browser-bridge/pair",
                headers={"Origin": origin},
                json={"op": "pair", "code": "654321"},
            )
            assert pair.status_code == 200
            body = pair.json()
            binding_secret = str(body.get("binding_secret") or "")
            assert binding_secret.startswith("trbs_")

            # Spoofed Origin WITHOUT binding secret or valid Bearer stays 403!
            spoof = await client.post("/v1/browser-bridge/pair", headers={"Origin": origin}, json={"op": "auto_pair"})
            assert spoof.status_code == 403

            # Legitimate paired extension with stale Bearer + valid X-Trainer-Binding-Secret recovers!
            stale_cred = "trcb_" + "stale_invalid"
            recover = await client.post(
                "/v1/browser-bridge/pair",
                headers={
                    "Origin": origin,
                    "Authorization": f"Bearer {stale_cred}",
                    "X-Trainer-Binding-Secret": binding_secret,
                },
                json={"op": "auto_pair"},
            )
            assert recover.status_code == 200
            assert str(recover.json().get("credential") or "").startswith("trcb_")

            # Revoking pairing invalidates binding secret too!
            revoke = await client.delete(
                "/v1/browser-bridge/pair",
                headers={"X-Trainer-Token": "host-secret-token"},
            )
            assert revoke.status_code == 200
            after_revoke = await client.post(
                "/v1/browser-bridge/pair",
                headers={"Origin": origin, "X-Trainer-Binding-Secret": binding_secret},
                json={"op": "auto_pair"},
            )
            assert after_revoke.status_code == 403

    asyncio.run(_run())
    # Confirm raw binding_secret is never stored in plaintext on disk.
    raw_disk = (tmp_path / "data" / "browser_bridge.json").read_text(encoding="utf-8")
    assert "trbs_" not in raw_disk


def test_turn_stream_invalid_answer_mode_returns_422_not_500(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("TRAINER_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("TRAINER_SIDECAR_TOKEN", "")
    app = create_app()

    async def _run() -> None:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://localhost",
        ) as client:
            start = await client.post("/v1/coach/sessions/action", json={"op": "start", "workspace_id": "ws1", "workspace_name": "W"})
            sid = start.json()["session_id"]
            resp = await client.post(
                "/v1/coach/messages/stream",
                headers={"accept": "text/event-stream"},
                json={"mode": "turn", "session_id": sid, "workspace_id": "ws1", "message": "hi", "answer_mode": "closed_book"},
            )
            assert resp.status_code == 422

    asyncio.run(_run())


def test_tolerant_json_text_strips_think_block_before_brace_scan() -> None:
    raw = '<think>Consider {invalid: true} internally</think>\n{"passed": true, "score": 0.9}'
    assert tolerant_json_text(raw) == '{"passed": true, "score": 0.9}'


def test_localize_plan_title_does_not_leak_english_move_wrapper() -> None:
    mixin = PlannerLocalize()
    title = mixin._localize_plan_title(
        "Trainer plan for 掌握 Transformer 注意力机制",
        "Move '掌握 Transformer 注意力机制' forward through thin implementation slices, repeated checks, and staged integration.",
    )
    assert title == "训练计划：掌握 Transformer 注意力机制"
    assert "Move" not in title


def test_browser_bridge_binding_secret_hash_persists_across_reloads(tmp_path: Path) -> None:
    origin = "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    svc1 = BrowserBridgeService(tmp_path)
    svc1.register_pair_code(code="123456", workspace_id="ws1", workspace_name="WS1")
    svc1.exchange_pair_code("123456", origin=origin)
    secret = svc1.issue_extension_binding_secret(origin)
    assert secret.startswith("trbs_")
    svc2 = BrowserBridgeService(tmp_path)
    assert svc2.verify_extension_binding_secret(origin, secret) is True
    assert svc2.verify_extension_binding_secret(origin, "trbs_wrong") is False


def test_closed_interval_math_notation_does_not_demand_literal_python_list() -> None:
    from app.features.verify.artifact_signals import _criterion_code_signals

    signals = _criterion_code_signals(
        "使用 `clipped_ratio` 将每个 `ratio` 裁剪到 `[1-clip_eps, 1+clip_eps]`。",
        ["clipped_ratio", "ratio", "clip_eps"],
    )
    assert "clipped_ratio" in signals
    assert "ratio" in signals
    assert "clip_eps" in signals
    assert "[1-clip_eps, 1+clip_eps]" not in signals


def test_frozen_sidecar_python_plan_prefers_standalone_cli_tools_when_no_venv(
    tmp_path: Path,
    monkeypatch,
) -> None:
    from app.features.verify.models import EvaluationRequest
    from app.features.verify.verifiers import CodeToolchainPlanner

    project = tmp_path / "proj"
    sandbox = tmp_path / "sandbox"
    bin_dir = tmp_path / "fakebin"
    project.mkdir()
    sandbox.mkdir()
    bin_dir.mkdir()
    ext = ".cmd" if os.name == "nt" else ""
    for tool in ("ruff", "pyright", "pytest", "python3"):
        p = bin_dir / f"{tool}{ext}"
        p.write_text("@echo off\r\nexit /b 0\r\n" if os.name == "nt" else "#!/bin/sh\nexit 0\n", encoding="utf-8")
        p.chmod(0o755)
    target = project / "calc.py"
    target.write_text("x = 1\n", encoding="utf-8")

    monkeypatch.setattr("app.features.verify.toolchain_plans_web.sys.frozen", True, raising=False)
    monkeypatch.setenv("PATH", str(bin_dir))
    commands = CodeToolchainPlanner().plan(
        EvaluationRequest(
            spec=TaskSpec(id="t-frozen-cli", title="Frozen CLI", objective="Verify"),
            workspace=str(sandbox),
            project_root=str(project),
            target_path=str(target),
        )
    )
    by_name = {c.name: c.argv for c in commands}
    assert Path(by_name["ruff"][0]).resolve() == (bin_dir / f"ruff{ext}").resolve()
    assert Path(by_name["pyright"][0]).resolve() == (bin_dir / f"pyright{ext}").resolve()
    assert Path(by_name["pytest"][0]).resolve() == (bin_dir / f"pytest{ext}").resolve()


def test_redact_provider_error_preserves_http_status_across_wrapped_exceptions() -> None:
    from app.llm.provider.redaction import redact_provider_error

    class FakeRateLimit(Exception):
        status_code = 429

    try:
        try:
            raise FakeRateLimit("Token Plan usage limit reached")
        except FakeRateLimit as inner:
            raise RuntimeError("Provider request failed (HTTP 429).") from inner
    except RuntimeError as mid:
        outer = ValueError("Card stream failed")
        outer.__cause__ = mid
        assert redact_provider_error(outer) == "Provider request failed (HTTP 429)."


def test_transient_retry_retries_503_once_and_fails_fast_on_hard_quota_429() -> None:
    from app.llm.agent_binding_retry import (
        is_transient_provider_error,
        run_sync_with_transient_retry,
    )

    class Fake503(Exception):
        status_code = 503

    class FakeQuota429(Exception):
        status_code = 429

    calls = {"n": 0}

    def flaky() -> str:
        calls["n"] += 1
        if calls["n"] == 1:
            raise Fake503("upstream temporarily unavailable")
        return "ok"

    assert run_sync_with_transient_retry(flaky, max_attempts=2, sleep=lambda _s: None) == "ok"
    assert calls["n"] == 2

    quota_err = FakeQuota429("Token Plan usage limit reached: Upgrade your Token Plan (2056)")
    assert is_transient_provider_error(quota_err) is False
