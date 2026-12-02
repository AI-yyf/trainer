"""M2 regression tests: canonical 5-state assistance_level, anti-downgrade,
strict mastery separation, cross-attempt failure masking, cognitive_stage,
chat-demonstrated attribution, local/remote attest parity, and non-code rubric evidence.
"""

from __future__ import annotations

from pathlib import Path

from app.core.models import (
    EvaluateCurrentFileRequest,
    EvaluationCheck,
    EvaluationReport,
    TrainingCardCandidateSnapshot,
)
from app.training.assistance import (
    CANONICAL_ASSISTANCE_LEVELS,
    fsrs_rating_for_outcome,
    is_assisted_level,
    is_independent_mastery_eligible,
    merge_assistance_level,
    normalize_assistance_level,
)
from app.training.attempt_store import AttemptStore
from app.training.skill_projection import project_skills
from tests.client_fixtures import build_client
from tests.client_fixtures import runtime_of as _runtime


def test_canonical_assistance_normalization_and_monotonic_anti_downgrade(tmp_path: Path) -> None:
    assert set(CANONICAL_ASSISTANCE_LEVELS) == {
        "independent",
        "hint",
        "guided",
        "demonstrated",
        "unknown",
    }
    assert normalize_assistance_level("none") == "independent"
    assert normalize_assistance_level("hint_level_3") == "hint"
    assert normalize_assistance_level("assisted") == "guided"
    assert normalize_assistance_level("direct_answer") == "demonstrated"
    assert normalize_assistance_level("totally_bogus_tier") == "unknown"
    assert normalize_assistance_level(None) == "unknown"

    # Monotonicity rules: unknown never silently becomes independent; higher rank wins;
    # unlisted strings normalize to unknown and never clobber an existing rank.
    assert merge_assistance_level("unknown", "independent") == "unknown"
    assert merge_assistance_level("unknown", "hint") == "hint"
    assert merge_assistance_level("independent", "hint") == "hint"
    assert merge_assistance_level("hint", "guided") == "guided"
    assert merge_assistance_level("guided", "demonstrated") == "demonstrated"
    assert merge_assistance_level("demonstrated", "independent") == "demonstrated"
    assert merge_assistance_level("hint", "bogus_unlisted") == "hint"

    assert is_independent_mastery_eligible("independent") is True
    assert is_independent_mastery_eligible("hint") is False
    assert is_independent_mastery_eligible("guided") is False
    assert is_independent_mastery_eligible("demonstrated") is False
    assert is_independent_mastery_eligible("unknown") is False
    assert is_assisted_level("demonstrated") is True
    assert fsrs_rating_for_outcome(True, "independent") == "good"
    assert fsrs_rating_for_outcome(True, "demonstrated") == "hard"
    assert fsrs_rating_for_outcome(False, "independent") == "again"

    store = AttemptStore(tmp_path / "m2_attempts.db")
    att = store.start_attempt(workspace_id="ws-mono", card_id="card-1", assistance_level="hint_level_2")
    assert att["assistance_level"] == "hint"
    # Attempting to pass an unlisted bogus string or "none" must NEVER downgrade "hint".
    after_bogus = store.update_attempt(att["attempt_id"], assistance_level="not_a_real_level")
    assert after_bogus is not None and after_bogus["assistance_level"] == "hint"
    after_none = store.update_attempt(att["attempt_id"], assistance_level="none")
    assert after_none is not None and after_none["assistance_level"] == "hint"
    after_demo = store.update_attempt(att["attempt_id"], assistance_level="direct_answer")
    assert after_demo is not None and after_demo["assistance_level"] == "demonstrated"


def test_cross_attempt_failure_masks_stale_independent_and_projects_cognitive_stage() -> None:
    # Old independent pass followed by newer failure must demote state and cognitive_stage.
    records = [
        {
            "evidence_id": "ev-old-indep",
            "attempt_id": "att-1",
            "result": "passed",
            "trust_level": "controlled_check",
            "assistance_level": "independent",
            "dimension": "implementation",
            "is_current": True,
            "created_at": "2026-11-28T09:00:00+00:00",
        },
        {
            "evidence_id": "ev-new-fail",
            "attempt_id": "att-2",
            "result": "failed",
            "trust_level": "controlled_check",
            "assistance_level": "independent",
            "dimension": "implementation",
            "is_current": True,
            "created_at": "2026-11-28T10:00:00+00:00",
        },
    ]
    proj = project_skills(records)["implementation"]
    assert proj["state"] == "needs_review"
    assert proj["cognitive_stage"] != "independent"

    # Recovery after failure restores independent stage cleanly.
    records.append(
        {
            "evidence_id": "ev-recover-indep",
            "attempt_id": "att-3",
            "result": "passed",
            "trust_level": "controlled_check",
            "assistance_level": "independent",
            "dimension": "implementation",
            "is_current": True,
            "created_at": "2026-11-28T11:00:00+00:00",
        }
    )
    recovered = project_skills(records)["implementation"]
    assert recovered["state"] == "repeat_verified"
    assert recovered["cognitive_stage"] == "verified_or_debugged"

    # Domain-agnostic literature / non-code projection dimensions work identically.
    lit = project_skills(
        [
            {
                "evidence_id": "ev-lit-1",
                "attempt_id": "att-lit-1",
                "result": "passed",
                "trust_level": "controlled_check",
                "assistance_level": "independent",
                "dimension": "expression",
                "is_current": True,
            }
        ],
        dimensions=("comprehension", "expression", "appreciation", "transfer", "delayed_recall"),
        default_dimension="comprehension",
    )
    assert lit["expression"]["state"] == "independent"
    assert lit["expression"]["cognitive_stage"] == "independent"


def test_assisted_pass_severs_mastery_fsrs_weakness_and_global_transfer(tmp_path: Path) -> None:
    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        ws = "ws-assisted-cut"
        runtime.ensure_session("sess-cut", workspace_id=ws)
        card = TrainingCardCandidateSnapshot(
            card_id="card-cut-1",
            title="Fix Off-By-One Window",
            focus_area="sliding_window",
            target_skill="sliding_window",
            review_state="saved",
            status="active",
        )
        runtime.memory_service.upsert_card(ws, card)
        runtime.memory_service.update_workspace_state(ws, selected_card_id="card-cut-1")
        structured = runtime.memory_service.structured_for_workspace(ws)
        structured.record_weakness("sliding_window", "Initial off-by-one bug")
        baseline_mastery = structured._mastery.get("sliding_window")
        baseline_score = baseline_mastery.score if baseline_mastery else 0.0

        # Assisted attempt + /training/verification/attest without verification_artifact (local attest)
        assert runtime.attempt_store is not None
        att = runtime.attempt_store.start_attempt(
            workspace_id=ws, card_id="card-cut-1", assistance_level="demonstrated"
        )
        attest = client.post(
            "/training/verification/attest",
            json={
                "workspace_id": ws,
                "card_id": "card-cut-1",
                "passed": True,
                "summary": "All pytest checks passed after coach demonstrated fix",
                "tests_output": "3 passed",
                "evidence_source": "test_runner",
                "idempotency_key": "m2-assisted-1",
            },
        )
        assert attest.status_code == 200, attest.text
        attest_body = attest.json()["workspace"]
        assert attest_body["engineering_passed"] is True
        assert attest_body["independent_mastery_recorded"] is False
        assert attest_body["assistance_level"] == "demonstrated"

        # Weakness remains unresolved, mastery did NOT jump by +0.12, no FSRS GOOD interval.
        assert "sliding_window" in structured._weaknesses
        after_mastery = structured._mastery.get("sliding_window")
        assert (after_mastery.score if after_mastery else 0.0) <= baseline_score
        fsrs = runtime.memory_service.schedule_live_training_card_fsrs_after_verify(
            ws,
            training_card_id="card-cut-1",
            passed=True,
            assistance_level="demonstrated",
        )
        assert fsrs is not None
        assert fsrs["rating"] is None
        assert fsrs["independent_mastery_recorded"] is False

        # record_learning_outcome under assisted mode also blocks mastery + weakness resolution + global promote.
        runtime.memory_service.record_learning_outcome(
            workspace_id=ws,
            concepts=["sliding_window"],
            outcome="tests_passed",
            summary="Assisted pass",
            verified_result="3 passed",
            verified_by_evaluator=True,
            assistance_level="guided",
        )
        assert "sliding_window" in structured._weaknesses
        assisted_mastery = structured._mastery.get("sliding_window")
        assert (assisted_mastery.score if assisted_mastery else 0.0) <= baseline_score

        # Close assisted practice attempt; a fresh return/independent verification DOES earn genuine mastery.
        runtime.attempt_store.close_attempt(att["attempt_id"], workspace_id=ws)
        from app.api.training_skill_evidence import record_executed_training_evidence

        record_executed_training_evidence(
            runtime,
            workspace_id=ws,
            request=EvaluateCurrentFileRequest(
                workspace_id=ws,
                training_card_id="card-cut-1",
                file_path="window.py",
                language_id="python",
                content="def solve(): return 1\n",
            ),
            report=EvaluationReport(
                passed=True,
                summary="Independent return verified",
                next_step="Done",
                dynamic_checks=[
                    EvaluationCheck(id="ev-chk-1", label="pytest", status="passed", detail="ok")
                ],
            ),
            returned_card=True,
        )
        projection = (
            (runtime.memory_service.snapshot(ws).workspace or {})
            .get("training_skill_projection", {})
            .get("dimensions", {})
        )
        # Prior demonstrated attempt was NOT reused on return context -> transfer is independent!
        assert projection["transfer"]["state"] == "independent"
        assert projection["transfer"]["independent_attempt_count"] == 1

        # Independent outcome now legitimately bumps mastery and resolves weakness.
        runtime.memory_service.record_learning_outcome(
            workspace_id=ws,
            concepts=["sliding_window"],
            outcome="tests_passed",
            summary="Independent verification passed",
            verified_result="All passed independently",
            verified_by_evaluator=True,
            assistance_level="independent",
        )
        assert "sliding_window" not in structured._weaknesses
        assert structured._mastery["sliding_window"].score > baseline_score


def test_review_artifact_resolved_does_not_forge_mastery(tmp_path: Path) -> None:
    from app.core.models import ReviewArtifactSnapshot

    with build_client(tmp_path / "sidecar", configure_provider=False) as client:
        runtime = _runtime(client)
        ws = "ws-review-no-forge"
        runtime.ensure_session("sess-r", workspace_id=ws)
        structured = runtime.memory_service.structured_for_workspace(ws)
        artifact = ReviewArtifactSnapshot(
            id="rev-m2-1",
            title="Review pointer bug",
            focus_area="pointer_math",
            summary="Check loop invariant",
            root_cause="off by one",
            guardrail="assert bounds",
            next_self_implementation_rule="re-derive loop bounds",
            recommended_recovery_mode="guided",
        )
        structured._review_artifact = artifact
        baseline = structured._mastery.get("pointer_math")
        assert baseline is None

        runtime.memory_service.apply_review_artifact_action(
            workspace_id=ws,
            review_artifact_id=artifact.id,
            action="resolved",
            note="Read through the notes",
        )
        # Resolving a review note must NOT fabricate +0.08 mastery without independent evidence.
        assert structured._mastery.get("pointer_math") is None


def test_start_attempt_monotonically_merges_assistance_level_on_active_reuse(tmp_path: Path) -> None:
    store = AttemptStore(tmp_path / "m2_reuse.db")
    initial = store.start_attempt(
        workspace_id="ws-reuse",
        card_id="card-reuse-1",
        assistance_level="independent",
    )
    assert initial["assistance_level"] == "independent"

    # Re-opening active attempt with higher assistance upgrades monotonically.
    upgraded = store.start_attempt(
        workspace_id="ws-reuse",
        card_id="card-reuse-1",
        assistance_level="hint",
    )
    assert upgraded["attempt_id"] == initial["attempt_id"]
    assert upgraded["assistance_level"] == "hint"
    reloaded = store.get_attempt(initial["attempt_id"], workspace_id="ws-reuse")
    assert reloaded is not None and reloaded["assistance_level"] == "hint"

    # Upgrading to demonstrated persists on active reuse.
    demonstrated = store.start_attempt(
        workspace_id="ws-reuse",
        card_id="card-reuse-1",
        assistance_level="demonstrated",
    )
    assert demonstrated["attempt_id"] == initial["attempt_id"]
    assert demonstrated["assistance_level"] == "demonstrated"

    # Re-opening with independent or unknown MUST NEVER downgrade demonstrated.
    after_independent = store.start_attempt(
        workspace_id="ws-reuse",
        card_id="card-reuse-1",
        assistance_level="independent",
    )
    assert after_independent["attempt_id"] == initial["attempt_id"]
    assert after_independent["assistance_level"] == "demonstrated"

    after_unknown = store.start_attempt(
        workspace_id="ws-reuse",
        card_id="card-reuse-1",
        assistance_level="unknown",
    )
    assert after_unknown["attempt_id"] == initial["attempt_id"]
    assert after_unknown["assistance_level"] == "demonstrated"


