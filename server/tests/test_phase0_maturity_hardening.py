"""Phase 0 maturity hardening regressions (P0-3, P0-4, P0-5, P0-6, P0-7)."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from app.features.learning.memory.models import MasteryRecord, utc_now
from app.features.learning.memory.proactive_review_concepts import (
    mark_pending_verification_concepts_verified,
)
from app.features.learning.memory.review_scheduler import ReviewScheduler
from app.features.learning.memory.service import MemoryService
from app.features.repository import TrainerRepository
from app.features.verify.models import CheckResult, CheckStatus, EvaluationReport, SemanticReview
from app.features.verify.runner_process import _wrap_readonly_project_sandbox_with_backend
from app.llm.agent_binding import ProviderAgentBinding
from app.llm.agent_binding_retry import (
    is_transient_provider_error,
    run_with_transient_retry,
    stream_with_transient_retry,
)
from app.llm.provider.errors import ProviderRuntimeResponseError
from app.llm.tool_handlers.practice_verification import _handle_verify_practice_current_file
from app.llm.tool_handlers.registry_core import ToolContext
from app.platform.db import backup_sqlite_database
from app.platform.http_safe import HttpValidationError, validate_public_url_components


def test_http_safe_rejects_whitespace_and_crlf_injection() -> None:
    for bad in (
        "https://example.com/a b",
        "https://example.com/a\r\nX-Injected: 1",
        "https://example.com/a\tb",
        "https://example.com/\x00foo",
    ):
        with pytest.raises(HttpValidationError):
            validate_public_url_components(bad)


def test_project_verify_sandbox_blocks_network_and_sensitive_dirs(tmp_path: Path) -> None:
    proj = tmp_path / "proj"
    proj.mkdir()
    wrapped, backend = _wrap_readonly_project_sandbox_with_backend(
        ["python3", "-c", "print(1)"],
        cwd=str(tmp_path),
        project_root=str(proj),
    )
    if backend == "macos_seatbelt":
        profile = wrapped[2]
        assert "(deny network*)" in profile
        assert ".trainer" in profile
        assert ".ssh" in profile
    elif backend == "linux_bwrap":
        assert "--unshare-net" in wrapped


def test_backup_sqlite_database_creates_rolling_backup(tmp_path: Path) -> None:
    db_path = tmp_path / "trainer.sqlite3"
    repo = TrainerRepository(db_path)
    assert repo.database_path == db_path
    created = [backup_sqlite_database(db_path, reason="upgrade", keep=2) for _ in range(4)]
    assert all(p is not None for p in created)
    backups = list((tmp_path / ".sqlite-backups").glob("trainer-upgrade-*.sqlite3.gz"))
    assert len(backups) == 2


def test_review_queue_done_runs_real_fsrs_instead_of_fixed_one_day(tmp_path: Path) -> None:
    memory = MemoryService(TrainerRepository(tmp_path / "fsrs-done.db"))
    ws_id = "ws-fsrs-done"
    structured = memory._structured_for(ws_id)
    now = utc_now()
    structured._mastery["binary_search"] = MasteryRecord(
        concept="binary_search",
        score=0.5,
        confidence=0.5,
        updated_at=now - timedelta(days=2),
        next_review_at=now - timedelta(hours=1),
        due_date=now - timedelta(hours=1),
        review_source="fsrs",
        fsrs_stability=2.0,
        fsrs_difficulty=5.0,
        fsrs_reps=2,
        fsrs_lapses=0,
        fsrs_state="review",
        fsrs_last_review_at=now - timedelta(days=2),
    )
    memory._persist_structured(ws_id)

    # Unverified self-claim "done" must NOT forge FSRS stability/difficulty/reps.
    unverified_actions = memory.apply_review_queue_action(ws_id, "binary_search", "done")
    assert len(unverified_actions) == 1
    deferred = memory._structured_for(ws_id)._mastery["binary_search"]
    assert deferred.fsrs_reps == 2
    assert deferred.fsrs_stability == 2.0

    # Verified recall "done" advances py-fsrs stability, reps, and interval > 1 day.
    actions = memory.apply_review_queue_action(
        ws_id, "binary_search", "done", verified_recall=True, rating="good"
    )
    assert len(actions) == 1
    updated = memory._structured_for(ws_id)._mastery["binary_search"]
    assert updated.fsrs_reps == 3
    assert updated.fsrs_stability > 2.0
    assert updated.review_source == "fsrs"
    assert updated.next_review_at is not None
    assert (updated.next_review_at - now) > timedelta(days=1, hours=12)


def test_pending_concepts_never_claim_fsrs_recall_and_can_be_marked_verified(tmp_path: Path) -> None:
    memory = MemoryService(TrainerRepository(tmp_path / "pending-verify.db"))
    ws_id = "ws-pending"
    due = utc_now() + timedelta(hours=2)
    memory._structured_for(ws_id).update_workspace(
        pending_verification_concepts={
            "idempotency key": {
                "concept": "Idempotency Key",
                "concept_key": "idempotency key",
                "domain_kind": "coding",
                "assistance_level": "demonstrated",
                "independent_verified": False,
                "demonstrated_view_count": 2,
                "task_hint": "Implement idempotency without peeking.",
                "next_review_at": due.isoformat(),
            }
        }
    )
    memory._persist_structured(ws_id)

    scheduler = ReviewScheduler()
    items = scheduler.derive_due_reviews(
        plan=None,
        lane_snapshot=memory._structured_for(ws_id).snapshot(),
        weakness_records=[],
    )
    matched = [i for i in items if i.concept == "Idempotency Key"]
    assert len(matched) == 1
    assert matched[0].evidence_basis == "no_recall_evidence"
    assert matched[0].source == "reflection"

    cleared = mark_pending_verification_concepts_verified(memory, ws_id, ["Idempotency Key"])
    assert cleared == ["idempotency key"]
    items_after = scheduler.derive_due_reviews(
        plan=None,
        lane_snapshot=memory._structured_for(ws_id).snapshot(),
        weakness_records=[],
    )
    assert all(i.concept != "Idempotency Key" for i in items_after)


@pytest.mark.asyncio
async def test_practice_tool_does_not_mark_skipped_checks_as_evaluator_verified(tmp_path: Path) -> None:
    proj = tmp_path / "repo"
    proj.mkdir()
    target = proj / "solution.py"
    target.write_text("def add(a, b):\n    return a + b\n", encoding="utf-8")

    captured: dict[str, object] = {}

    class _FakeMemory:
        def record_training_practice_evaluation_result(self, **kwargs: object) -> dict[str, object]:
            captured.update(kwargs)
            return {"ok": True}

        def schedule_live_training_card_fsrs_after_verify(self, **kwargs: object) -> None:
            captured["fsrs_called"] = True

    class _FakePipeline:
        def evaluate(self, _req: object) -> EvaluationReport:
            return EvaluationReport(
                target=str(target),
                overall_status=CheckStatus.PASSED,
                checks=[
                    CheckResult(name="ruff", status=CheckStatus.PASSED, summary="ok"),
                    CheckResult(name="hypothesis", status=CheckStatus.SKIPPED, summary="skipped"),
                ],
                semantic_review=SemanticReview(status=CheckStatus.PASSED, summary="ok"),
            )

    runtime = SimpleNamespace(
        memory_service=_FakeMemory(),
        evaluator_service=SimpleNamespace(pipeline=_FakePipeline()),
        resolve_workspace_path=lambda _ws: str(proj),
        resolve_library_carrier_root=lambda _ws: None,
    )
    ctx = ToolContext(
        workspace_id="ws-p05",
        runtime=runtime,
        extra={
            "current_file": {
                "path": "solution.py",
                "language_id": "python",
                "content": target.read_text(encoding="utf-8"),
                "diagnostics": [],
                "training_card_id": "card-1",
                "training_card_title": "Add function",
            }
        },
    )
    await _handle_verify_practice_current_file(ctx, {"path": "solution.py"})
    assert captured["verified_by_evaluator"] is False


@pytest.mark.asyncio
async def test_transient_retry_recovers_from_429_and_openai_premature_eof_raises() -> None:
    calls = {"n": 0}
    err_429 = ProviderRuntimeResponseError(
        category="rate_limit", detail="429", retryable=True, status_code=429
    )
    assert is_transient_provider_error(err_429) is True

    async def _flaky() -> str:
        calls["n"] += 1
        if calls["n"] < 3:
            raise err_429
        return "ok"

    assert await run_with_transient_retry(_flaky, max_attempts=3, sleep=AsyncMock()) == "ok"
    assert calls["n"] == 3

    stream_attempts = {"n": 0}

    async def _flaky_stream():
        stream_attempts["n"] += 1
        if stream_attempts["n"] == 1:
            raise err_429
        yield {"type": "delta", "delta": "hi"}
        yield {"type": "final", "content": "hi"}

    events = [
        ev async for ev in stream_with_transient_retry(_flaky_stream, max_attempts=3, sleep=AsyncMock())
    ]
    assert len(events) == 2 and stream_attempts["n"] == 2

    # OpenAI chat stream ending mid-sentence with finish_reason=None must raise premature EOF.
    service = SimpleNamespace(
        _api_key="sk-test",
        _config=SimpleNamespace(
            name="openai",
            base_url="https://api.openai.com/v1",
            model="gpt-4o-mini",
            capabilities=SimpleNamespace(vision=False, chat=True),
        ),
        _apply_request_defaults=lambda payload: payload,
        _resolve_model=lambda: "gpt-4o-mini",
        _model_candidates=lambda m: [m],
        _is_model_not_supported_error=lambda _e: False,
    )

    async def _truncated_chunks():
        chunk, delta, choice = MagicMock(), MagicMock(), MagicMock()
        delta.content, delta.tool_calls = "Halfway through", []
        choice.delta, choice.finish_reason = delta, None
        chunk.choices = [choice]
        yield chunk

    mock_client = MagicMock()
    mock_client.chat.completions.create = AsyncMock(return_value=_truncated_chunks())
    service._get_client = MagicMock(return_value=mock_client)
    binding = ProviderAgentBinding(provider_service=service, protocol="openai_chat_completions")
    provider = binding.build_agent_provider()
    assert provider.call_stream is not None
    with pytest.raises(ProviderRuntimeResponseError) as exc_info:
        async for _ in provider.call_stream([{"role": "user", "content": "hi"}], None):
            pass
    assert exc_info.value.provider_error_category == "truncated_or_empty"
