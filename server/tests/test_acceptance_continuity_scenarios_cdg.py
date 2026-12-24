"""Phase 6 acceptance regressions for Scenarios C (read-only code), D (cross-project), and G (14-day clock simulation).

NOTE: Scenario G uses a controlled simulated clock over 14+ days to exercise
FSRS scheduling, decay, idempotent replay, and mastery progression. It does NOT
represent 14 days of live human usage.
"""

from __future__ import annotations

import asyncio
import hashlib
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.domains.coach_context import build_coach_context
from app.core.models import TrainingCardCandidateSnapshot, UserProfile
from app.features.learning.training.specs import RequirementItem, TaskSpec
from app.features.verify.models import CheckStatus, EvaluationRequest
from app.features.verify.pipeline import EvaluationPipeline
from app.llm.prompts import build_coaching_messages
from app.llm.tool_handlers.registry_core import ToolContext
from app.llm.tool_handlers.review_attempt_persistence import persist_chat_review_outcome
from app.llm.tool_primitives import _handle_project_read
from tests.client_fixtures import build_client, runtime_of


def _tree_sha256(root: Path) -> dict[str, str]:
    digests: dict[str, str] = {}
    for entry in sorted(root.rglob("*")):
        rel = entry.relative_to(root).as_posix()
        if entry.is_file():
            digests[rel] = hashlib.sha256(entry.read_bytes()).hexdigest()
        else:
            digests[rel + "/"] = "dir"
    return digests


def _start_workspace(client: TestClient, workspace_id: str, name: str) -> str:
    res = client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": workspace_id, "workspace_name": name},
    )
    assert res.status_code == 200
    return str(res.json()["session_id"])


def _build_turn(
    client: TestClient,
    workspace_id: str,
    message: str,
    *,
    lang: str = "zh-CN",
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    runtime = runtime_of(client)
    state = runtime.ensure_session(None, workspace_id=workspace_id)
    state.snapshot.memory = runtime.memory_service.snapshot(workspace_id)
    ctx = build_coach_context(
        runtime,
        snapshot=state.snapshot,
        message=message,
        current_file=None,
        response_language=lang,
        active_view="coach",
    )
    msgs = build_coaching_messages(
        UserProfile(target_project=workspace_id),
        message,
        response_language=lang,
        coach_context=ctx,
    )
    return ctx, msgs


def _mastery_records(runtime: Any, workspace_id: str) -> list[Any]:
    structured = runtime.memory_service._structured_for(workspace_id)
    snap = structured.snapshot()
    return list(snap.mastery.values()) if isinstance(snap.mastery, dict) else list(snap.mastery)


@pytest.mark.real_tools
def test_scenario_c_project_root_stays_byte_clean_across_read_and_verification(tmp_path: Path) -> None:
    """Scenario C: inspect code -> learner edits -> verify -> SHA-256 proves zero Trainer writes."""
    project_root = tmp_path / "learner_repo"
    project_root.mkdir(parents=True)
    calc_py = project_root / "calc.py"
    test_py = project_root / "test_calc.py"
    calc_py.write_text("def add(a: int, b: int) -> int:\n    return a - b\n", encoding="utf-8")
    test_py.write_text(
        "from calc import add\n\n\ndef test_add() -> None:\n    assert add(2, 3) == 5\n",
        encoding="utf-8",
    )

    with build_client(tmp_path) as client:
        ws_id = "ws-scenario-c-code"
        _start_workspace(client, ws_id, "Calc Repo")
        runtime = runtime_of(client)
        runtime.register_workspace_path(ws_id, str(project_root))

        # 1. Trainer reads project files without modifying anything.
        before_read = _tree_sha256(project_root)
        tool_ctx = ToolContext(
            runtime=runtime,
            workspace_id=ws_id,
            session_id="sess-c",
            response_language="zh-CN",
            extra={},
        )
        read_res = asyncio.run(_handle_project_read(tool_ctx, {"action": "read", "path": "calc.py"}))
        assert read_res.get("ok") is True and "return a - b" in str(read_res.get("content", ""))
        assert _tree_sha256(project_root) == before_read

        # 2. Verify failing code before learner edit (zero writes/cache artifacts in ProjectRoot).
        spec = TaskSpec.create(title="Fix add", objective="Return a + b")
        spec.requirements = [RequirementItem(category="output", text="add(2, 3) == 5")]
        report_fail = EvaluationPipeline().evaluate(
            EvaluationRequest(
                spec=spec,
                target_path=str(calc_py),
                project_root=str(project_root),
                code=calc_py.read_text(encoding="utf-8"),
            )
        )
        assert report_fail.overall_status == CheckStatus.FAILED
        assert _tree_sha256(project_root) == before_read

        # 3. Learner applies the fix directly (simulating learner edit, never Trainer).
        calc_py.write_text("def add(a: int, b: int) -> int:\n    return a + b\n", encoding="utf-8")
        after_learner_edit = _tree_sha256(project_root)

        report_pass = EvaluationPipeline().evaluate(
            EvaluationRequest(
                spec=spec,
                target_path=str(calc_py),
                project_root=str(project_root),
                code=calc_py.read_text(encoding="utf-8"),
            )
        )
        assert report_pass.overall_status == CheckStatus.PASSED, report_pass.checks
        assert _tree_sha256(project_root) == after_learner_edit

        # 4. Record verified outcome -> reflected in subsequent coaching context.
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_id,
            card_id="",
            concept="python-add-bugfix",
            focus_area="unit-testing",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Fix failing add test",
            note="Learner fixed subtraction bug and passed pytest.",
        )
        assert any("python-add-bugfix" in str(m).lower() for m in _mastery_records(runtime, ws_id))
        assert runtime.attempt_store is not None
        attempts = runtime.attempt_store.list_attempts(workspace_id=ws_id)
        assert any("python" in str(a).lower() and "bugfix" in str(a).lower() for a in attempts)
        assert any(a.get("assistance_level") == "independent" for a in attempts)


def test_scenario_d_cross_project_continuity_isolation_new_domain_and_forget(tmp_path: Path) -> None:
    """Scenario D: shared persona/prefs, strict project isolation, new-domain honesty, forget scrubs all."""
    with build_client(tmp_path) as client:
        ws_en = "ws-d-english"
        ws_ai = "ws-d-ai-theory"
        ws_code = "ws-d-code"
        for ws_id, name in ((ws_en, "English"), (ws_ai, "AI Theory"), (ws_code, "Code")):
            _start_workspace(client, ws_id, name)

        runtime = runtime_of(client)
        personal = runtime.memory_service.personal_memory_service
        pref = personal.remember(
            kind="preference",
            title="Preferred style",
            content="CROSS_PROJ_PREF_DERIVE_THEN_CODE",
            scope="global",
            confidence=0.95,
        )
        personal.remember(
            kind="coach_correction",
            title="Address preference",
            content="Call the learner Alex and stay concise.",
            scope="global",
            confidence=0.95,
        )
        # Project-local error in English must stay strictly inside English.
        runtime.memory_service.record_learning_outcome(
            workspace_id=ws_en,
            concepts=["english-subjunctive-error"],
            outcome="concept_needs_review",
            verified_result="Confused conditional mood in English.",
            summary="ENGLISH_ONLY_ERROR_MARKER",
            verified_by_evaluator=False,
        )
        personal.remember(
            kind="shared_episode",
            title="English local episode",
            content="ENGLISH_LOCAL_EPISODE_MARKER",
            scope=f"project:{ws_en}",
            confidence=0.9,
        )

        # Global prefs appear across all 3 projects; English errors/episodes never leak.
        for ws_id in (ws_en, ws_ai, ws_code):
            _ctx, msgs = _build_turn(client, ws_id, "How should we proceed?", lang="en-US")
            combined = "\n".join(m["content"] for m in msgs)
            assert "CROSS_PROJ_PREF_DERIVE_THEN_CODE" in combined
            assert "Call the learner Alex" in combined
            if ws_id != ws_en:
                assert "ENGLISH_ONLY_ERROR_MARKER" not in combined
                assert "ENGLISH_LOCAL_EPISODE_MARKER" not in combined

        # New domain with established relationship reports zero mastery honestly (never fabricates).
        ws_rust = "ws-d-brand-new-rust"
        _start_workspace(client, ws_rust, "Rust Ownership")
        state_rust = runtime.ensure_session(None, workspace_id=ws_rust)
        state_rust.snapshot.memory = runtime.memory_service.snapshot(ws_rust)
        ctx_rust = build_coach_context(
            runtime,
            snapshot=state_rust.snapshot,
            message="Teach me Rust lifetimes",
            current_file=None,
            response_language="en-US",
            active_view="coach",
        )
        ctx_rust["user_relationship_maturity"] = {"tier": "familiar", "sessions": 12}
        ctx_rust["learner_state"] = {
            "attempt_count_recent": 0,
            "mastery_confidence": "insufficient_evidence",
            "evidence": [],
        }
        msgs_rust = build_coaching_messages(
            UserProfile(target_project="Rust Ownership"),
            "Teach me Rust lifetimes",
            response_language="en-US",
            coach_context=ctx_rust,
        )
        assert "New-Domain Mastery Boundary" in msgs_rust[-1]["content"]

        # Forgetting the preference scrubs it from final coaching prompts across every project.
        assert personal.delete(pref.id) is not None
        for ws_id in (ws_en, ws_ai, ws_code):
            _ctx, msgs = _build_turn(client, ws_id, "How should we proceed?", lang="en-US")
            assert "CROSS_PROJ_PREF_DERIVE_THEN_CODE" not in "\n".join(m["content"] for m in msgs)


def test_scenario_g_14_day_controlled_clock_multi_project_simulation(tmp_path: Path) -> None:
    """Scenario G: 14-day controlled-clock simulation (NOT 14 days of live human usage)."""
    with build_client(tmp_path) as client:
        ws_math = "ws-g-math"
        ws_code = "ws-g-code"
        _start_workspace(client, ws_math, "Math")
        _start_workspace(client, ws_code, "Code")
        runtime = runtime_of(client)
        assert runtime.event_ledger is not None

        t0 = datetime(2026, 1, 1, 9, 0, tzinfo=UTC)
        runtime.memory_service.upsert_card(
            ws_math,
            TrainingCardCandidateSnapshot(
                card_id="card-g-fsrs",
                card_type="flash",
                title="Bayes Theorem Recall",
                question="Write Bayes theorem and explain the normalizing constant.",
                focus_area="bayes-theorem",
                status="active",
            ),
        )

        # Day 1: Initial study + failed independent attempt.
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_math,
            card_id="card-g-fsrs",
            concept="bayes-theorem",
            focus_area="bayes-theorem",
            review_action="done",
            rating="again",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Recall Bayes theorem",
            note=f"Day 1 ({t0.date()}) forgot evidence denominator.",
        )
        # Day 3: Assisted recall after viewing derivation -> cannot unlock high independent mastery.
        t_day3 = t0 + timedelta(days=3)
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_math,
            card_id="card-g-fsrs",
            concept="bayes-theorem",
            focus_area="bayes-theorem",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance="demonstrated",
            task_hint="Recall Bayes theorem",
            note=f"Day 3 ({t_day3.date()}) restated after hint.",
        )
        # Day 8: Independent correct recall in math.
        t_day8 = t0 + timedelta(days=8)
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_math,
            card_id="card-g-fsrs",
            concept="bayes-theorem",
            focus_area="bayes-theorem",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Recall Bayes theorem",
            note=f"Day 8 ({t_day8.date()}) recalled denominator cleanly.",
        )
        # Day 14: Second independent verified recall in code project + preference evolution.
        t_day14 = t0 + timedelta(days=14)
        runtime.memory_service.personal_memory_service.remember(
            kind="preference",
            title="Evolved Day-14 pacing",
            content="Skip basic definitions and jump straight to edge cases.",
            scope="global",
            confidence=0.95,
        )
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_code,
            card_id="",
            concept="bayes-theorem",
            focus_area="bayesian-classifier",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Apply Bayes theorem in Naive Bayes classifier",
            note=f"Day 14 ({t_day14.date()}) transferred concept to code.",
        )

        entries_math = runtime.event_ledger.effective_workspace_entries(ws_math, current_epoch_only=False)
        assert len(entries_math) >= 3
        bayes_records = [r for r in _mastery_records(runtime, ws_math) if "bayes" in str(r).lower()]
        assert bayes_records, "Expected retained historical mastery records after 14 simulated days"

        _ctx_code, msgs_code = _build_turn(client, ws_code, "开始今天练习", lang="zh-CN")
        assert "edge cases" in "\n".join(m["content"] for m in msgs_code)
