"""Phase 6 acceptance regressions for Scenarios A (English), B (AI Theory), and F (paired pedagogy matrix)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.domains.coach_context import build_coach_context
from app.core.event_ledger import EVENT_PRACTICE_SUBMISSION_RECORDED, EVENT_REVIEW_SCHEDULED
from app.core.models import TrainingCardCandidateSnapshot, UserProfile
from app.features.learning.pedagogy.convergence_context import attach_productivity_convergence
from app.features.learning.pedagogy.productivity import assess_conversation_productivity
from app.features.verify.models import CheckStatus
from app.features.verify.rubric_review import LocalRubricReviewer, RubricItem, RubricSpec
from app.llm.prompts import build_coaching_messages
from app.llm.tool_handlers.review_attempt_persistence import (
    persist_chat_review_outcome,
    resolve_chat_review_assistance,
)
from tests.client_fixtures import build_client, runtime_of


def _start_workspace(client: TestClient, workspace_id: str, name: str) -> str:
    res = client.post(
        "/v1/coach/sessions/action",
        json={"op": "start", "workspace_id": workspace_id, "workspace_name": name},
    )
    assert res.status_code == 200
    return str(res.json()["session_id"])


def _lecture_history(turns: int = 4) -> list[dict[str, str]]:
    history: list[dict[str, str]] = []
    for idx in range(turns):
        history.append({"role": "user", "content": f"请继续解释第 {idx + 1} 步的原理"})
        history.append({"role": "assistant", "content": f"第 {idx + 1} 步的核心原理是梯度按维度缩放以稳定方差。"})
    return history


def _compose_messages(
    client: TestClient,
    workspace_id: str,
    message: str,
    *,
    lang: str = "zh-CN",
    history: list[dict[str, str]] | None = None,
    answer_mode: str = "",
    active_view: str = "coach",
    closed_book: bool = False,
    revealed_answer: bool = False,
    context_budget: str = "standard",
    has_completed_return: bool = False,
) -> tuple[dict[str, Any], list[dict[str, str]]]:
    runtime = runtime_of(client)
    state = runtime.ensure_session(None, workspace_id=workspace_id)
    state.snapshot.memory = runtime.memory_service.snapshot(workspace_id)
    coach_context = build_coach_context(
        runtime,
        snapshot=state.snapshot,
        message=message,
        current_file=None,
        response_language=lang,
        active_view=active_view,
    )
    coach_context["closed_book_assessment"] = closed_book
    coach_context["assessment_revealed_answer"] = revealed_answer
    coach_context["context_budget_tier"] = context_budget
    if history:
        coach_context["topic_thread_state"] = "continuing"
        coach_context["history_mode"] = "full"
    if answer_mode:
        coach_context["answer_mode"] = answer_mode
        if answer_mode == "direct":
            coach_context["teaching_decision"] = {
                "turn_mode": "direct_answer",
                "direct_answer_override": True,
            }
    attach_productivity_convergence(
        coach_context,
        messages=history or [],
        event_ledger=runtime.event_ledger,
        workspace_id=workspace_id,
        answer_mode=answer_mode,
        has_completed_return=has_completed_return,
    )
    messages = build_coaching_messages(
        UserProfile(target_project="Acceptance Study", answer_policy="guided"),
        message,
        response_language=lang,
        coach_context=coach_context,
        history=history,
    )
    return coach_context, messages


def _mastery_records(runtime: Any, workspace_id: str) -> list[Any]:
    structured = runtime.memory_service._structured_for(workspace_id)
    snap = structured.snapshot()
    return list(snap.mastery.values()) if isinstance(snap.mastery, dict) else list(snap.mastery)


def test_scenario_a_english_reading_recall_weakness_fsrs_and_next_turn_adaptation(tmp_path: Path) -> None:
    """Scenario A: English article -> recall -> rubric -> weakness/FSRS -> delayed recall -> adapted turn."""
    with build_client(tmp_path) as client:
        ws_id = "ws-scenario-a-english"
        _start_workspace(client, ws_id, "English Reading")
        runtime = runtime_of(client)
        assert runtime.sandbox_service is not None

        lib_root = Path(runtime.sandbox_service.ensure_operation_root(ws_id))
        (lib_root / "article.md").write_text(
            "# Mitigation vs Remediation\n"
            "Mitigation reduces the impact of an active incident while remediation removes the root cause.\n",
            encoding="utf-8",
        )
        runtime.memory_service.upsert_card(
            ws_id,
            TrainingCardCandidateSnapshot(
                card_id="card-eng-1",
                card_type="practice",
                title="Distinguish mitigation from remediation",
                question="Explain the difference between mitigation and remediation in incident response.",
                problem_statement="Contrast impact reduction vs root cause removal.",
                focus_area="incident-vocabulary",
                status="active",
            ),
        )

        # Step 1: Erroneous recall fails anchor-backed LocalRubricReviewer.
        reviewer = LocalRubricReviewer()
        spec = RubricSpec(
            items=(
                RubricItem(
                    statement="Mitigation reduces impact",
                    anchor="reduces the impact",
                    criteria=("reduce impact",),
                ),
                RubricItem(
                    statement="Remediation removes root cause",
                    anchor="removes the root cause",
                    criteria=("root cause",),
                ),
            ),
            anchor_text="Mitigation reduces the impact while remediation removes the root cause.",
        )
        wrong_review = reviewer.review(
            spec,
            "Mitigation and remediation mean the exact same thing: restarting the server.",
        )
        assert wrong_review.status == CheckStatus.FAILED

        # Persist failed recall through unified chat review persistence path (no fake mastery).
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_id,
            card_id="",
            concept="mitigation-vs-remediation",
            focus_area="incident-vocabulary",
            review_action="done",
            rating="again",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Explain mitigation vs remediation without peeking.",
            note="Confused mitigation with remediation.",
        )
        snap_after_fail = runtime.memory_service.snapshot(ws_id)
        assert any(
            "mitigation" in item.lower() or "incident-vocabulary" in item.lower()
            for item in snap_after_fail.weaknesses
        ) or any(
            "mitigation" in item.concept.lower() for item in snap_after_fail.due_reviews
        )

        _ctx_fail, msgs_fail = _compose_messages(
            client,
            ws_id,
            "Let's review my incident vocabulary weaknesses from the article.",
            lang="en-US",
            history=[
                {"role": "user", "content": "I read the incident response article."},
                {"role": "assistant", "content": "Let's test mitigation vs remediation next."},
            ],
        )
        joined_fail = "\n".join(m["content"] for m in msgs_fail).lower()
        assert (
            "mitigation" in joined_fail
            or "incident-vocabulary" in joined_fail
            or "confused" in joined_fail
        )

        # Step 2: Delayed independent correct recall passes rubric & records verified mastery.
        good_review = reviewer.review(
            spec,
            "Mitigation reduces the impact of an active incident, while remediation removes the root cause.",
        )
        assert good_review.status == CheckStatus.PASSED
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_id,
            card_id="",
            concept="mitigation-vs-remediation",
            focus_area="incident-vocabulary",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Explain mitigation vs remediation without peeking.",
            note="Accurately distinguished impact reduction vs root cause removal.",
        )
        assert any("mitigation" in str(m).lower() for m in _mastery_records(runtime, ws_id))


def test_scenario_b_ai_theory_convergence_direct_override_and_assistance_honesty(tmp_path: Path) -> None:
    """Scenario B: preference -> convergence -> direct override -> assisted vs independent mastery."""
    with build_client(tmp_path) as client:
        ws_id = "ws-scenario-b-ai"
        _start_workspace(client, ws_id, "Transformer Theory")
        runtime = runtime_of(client)
        runtime.memory_service.personal_memory_service.remember(
            kind="preference",
            title="Principle before code",
            content="Always derive formulas from first principles before showing code.",
            scope="global",
            confidence=0.95,
        )

        # 4 consecutive lecture-only exchanges trigger Tier 3 convergence without touching messages[0].
        ctx_lect, msgs_lect = _compose_messages(
            client, ws_id, "继续讲解 softmax 饱和", lang="zh-CN", history=_lecture_history(4)
        )
        assert "productivity_convergence" in ctx_lect
        assert "教学收敛引导" in msgs_lect[-1]["content"]
        assert "Principle before code" in msgs_lect[-1]["content"]

        # Direct answer override suppresses convergence while keeping byte-0 prefix identical.
        ctx_direct, msgs_direct = _compose_messages(
            client,
            ws_id,
            "直接给我完整推导和答案",
            lang="zh-CN",
            history=_lecture_history(4),
            answer_mode="direct",
        )
        assert "productivity_convergence" not in ctx_direct
        assert "教学收敛引导" not in msgs_direct[-1]["content"]
        assert msgs_direct[0]["content"] == msgs_lect[0]["content"]

        # Assisted recall (revealed_answer=True) must NOT be treated as independent mastery.
        assisted_level = resolve_chat_review_assistance(
            runtime,
            runtime.memory_service,
            ws_id,
            card_id="",
            concept="scaled-dot-product",
            requested_assistance="independent",
            revealed_answer=True,
        )
        assert assisted_level == "demonstrated"
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_id,
            card_id="",
            concept="scaled-dot-product",
            focus_area="attention-math",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance=assisted_level,
            task_hint="Derive Var(Q.K)=d_k.",
            note="Repeated after viewing derivation.",
        )
        assisted_records = [r for r in _mastery_records(runtime, ws_id) if "scaled-dot-product" in str(r).lower()]
        assert not any(getattr(r, "score", 0) >= 0.8 and getattr(r, "confidence", 0) >= 0.7 for r in assisted_records)

        # Subsequent independent verified pass upgrades mastery honestly.
        persist_chat_review_outcome(
            runtime=runtime,
            memory_service=runtime.memory_service,
            workspace_id=ws_id,
            card_id="",
            concept="scaled-dot-product",
            focus_area="attention-math",
            review_action="done",
            rating="good",
            verified_recall=True,
            effective_assistance="independent",
            task_hint="Derive Var(Q.K)=d_k.",
            note="Derived variance scaling independently.",
        )
        assert any("scaled-dot-product" in str(r).lower() for r in _mastery_records(runtime, ws_id))


@pytest.mark.parametrize("lang", ["zh-CN", "en-US"])
@pytest.mark.parametrize("budget", ["minimal", "standard", "full"])
def test_scenario_f_paired_pedagogy_decision_matrix_and_kv_prefix_invariance(
    tmp_path: Path, lang: str, budget: str
) -> None:
    """Scenario F: single-variable paired checks across languages and context budgets."""
    with build_client(tmp_path) as client:
        ws_id = f"ws-scenario-f-{lang}-{budget}"
        _start_workspace(client, ws_id, "Decision Matrix")
        runtime = runtime_of(client)
        assert runtime.event_ledger is not None
        base_msg = "Explain attention variance scaling." if lang == "en-US" else "请解释注意力方差缩放。"
        history = _lecture_history(4)

        # Pair 1: No recent attempt vs system-only review_scheduled/metadata MUST NOT reset convergence.
        metadata_history = [
            *history[:-1],
            {
                "role": "assistant",
                "content": "我为你安排了复习计划。",
                "training_card_id": "card-meta-only",
                "attempt_id": "att-meta-only",
                "review_scheduled": True,
                "scenario": "review",
            },
        ]
        runtime.event_ledger.record_event(
            EVENT_REVIEW_SCHEDULED,
            workspace_id=ws_id,
            actor="system",
            payload_ref={"concept": "attention", "source": "chat_demonstrated"},
            idempotency_key=f"auto-sched-{ws_id}",
        )
        convergence_heading = "教学收敛引导" if lang == "zh-CN" else "Pedagogical Convergence"
        ctx_no_attempt, msgs_no_attempt = _compose_messages(
            client, ws_id, base_msg, lang=lang, history=metadata_history, context_budget=budget
        )
        assert "productivity_convergence" in ctx_no_attempt
        assert convergence_heading in msgs_no_attempt[-1]["content"]

        # Pair 2: Real learner attempt resets convergence.
        runtime.event_ledger.record_event(
            EVENT_PRACTICE_SUBMISSION_RECORDED,
            workspace_id=ws_id,
            actor="user",
            payload_ref={"concept": "attention", "passed": False},
            idempotency_key=f"real-attempt-{ws_id}",
        )
        ctx_with_attempt, msgs_with_attempt = _compose_messages(
            client, ws_id, base_msg, lang=lang, history=history, context_budget=budget, has_completed_return=True
        )
        assert "productivity_convergence" not in ctx_with_attempt
        assert convergence_heading not in msgs_with_attempt[-1]["content"]
        assert msgs_with_attempt[0]["content"] == msgs_no_attempt[0]["content"]

        # Pair 3: Direct answer override suppresses convergence.
        assert (
            assess_conversation_productivity(
                messages=history,
                turn_mode="direct_answer",
                direct_answer_override=True,
            ).should_converge
            is False
        )

        # Pair 4: Personal explanation preference appears ONLY when remembered.
        pref_text = "SECRET_PREF_ANALOGY_FIRST"
        runtime.memory_service.personal_memory_service.remember(
            kind="preference",
            title="Analogy preference",
            content=pref_text,
            scope="global",
            confidence=0.95,
        )
        _ctx_pref, msgs_pref = _compose_messages(
            client, ws_id, base_msg, lang=lang, history=history, context_budget=budget
        )
        assert pref_text in msgs_pref[-1]["content"]
        assert msgs_pref[0]["content"] == msgs_no_attempt[0]["content"]

        # Pair 5: Closed-book recall suppresses teaching insights/spoilers & convergence nudge.
        ctx_cb, msgs_cb = _compose_messages(
            client, ws_id, base_msg, lang=lang, history=history, context_budget=budget, closed_book=True
        )
        assert "productivity_convergence" not in ctx_cb
        assert convergence_heading not in msgs_cb[-1]["content"]
        assert msgs_cb[0]["content"] == msgs_no_attempt[0]["content"]
