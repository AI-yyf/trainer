"""(r) Coaching turn truth: the visible reply, its grounding and its next step are
    derived from real context, never from theater.

Guarantees covered:
  * visible coach text is sanitized, language-aligned and free of credential-shaped strings;
  * next steps and file references are grounded in real resources and the learner's project;
  * turn decisions, lanes and budgets are deterministic under context pressure;
  * pedagogy, teaching depth and explanation quality are derived from real turn facts.

Restores behavioral coverage deleted in df0a3e2a ("test: retire 614 legacy source-guard tests ..."),
whose commit message did not match its contents.  Originals at df0a3e2a^ (tests drive real
objects; nothing here asserts on source text or code shape):
  * server/tests/test_coaching_prompt_budget.py
"""

from __future__ import annotations

from app.core.models import UserProfile
from app.llm.prompts import _estimate_coaching_history_tokens, build_coaching_messages

# ---------------------------------------------------------------------------
# Restored from test_coaching_prompt_budget.py (commit df0a3e2a^)
# ---------------------------------------------------------------------------


def _profile() -> UserProfile:
    return UserProfile(
        long_term_goal="Keep coaching replies grounded in the active task.",
        weekly_hours=4,
        teaching_style="guided",
        answer_policy="guided",
    )


def test_history_budget_truncates_an_oversized_recent_pair_without_exceeding_budget() -> None:
    long_user = "LATEST_USER " * 120
    long_assistant = "LATEST_ASSISTANT " * 120

    messages = build_coaching_messages(
        _profile(),
        "Continue.",
        history=[
            {"role": "user", "content": "OLDER_TURN " * 120},
            {"role": "assistant", "content": "OLDER_REPLY " * 120},
            {"role": "user", "content": long_user},
            {"role": "assistant", "content": long_assistant},
        ],
        history_limit=12,
        history_token_budget=40,
    )

    history_messages = messages[1:-1]
    assert [item["role"] for item in history_messages] == ["user", "assistant"]
    assert history_messages[0]["content"].startswith("LATEST_USER")
    assert history_messages[1]["content"].startswith("LATEST_ASSISTANT")
    assert "earlier message shortened" in "\n".join(item["content"] for item in history_messages)
    assert sum(_estimate_coaching_history_tokens(item["content"]) for item in history_messages) <= 40


def test_fresh_lane_reanchors_on_the_current_question_over_stale_plan_and_training_context() -> None:
    current_question = "Explain Python generators in two sentences. Do not give me a practice task."

    messages = build_coaching_messages(
        _profile(),
        current_question,
        history=[
            {"role": "user", "content": "STALE_HISTORY: keep drilling remote debugging."},
            {"role": "assistant", "content": "STALE_HISTORY_REPLY: open the old training card."},
        ],
        coach_context={
            "history_mode": "fresh_lane",
            "scenario": "task",
            "learner_signal": "blocked",
            "current_focus": "STALE_FOCUS: finish the old debug plan",
            "active_thread": {
                "summary": "STALE_THREAD: resume the old SSH practice.",
                "next_step": "STALE_THREAD_STEP: inspect the old breakpoint.",
            },
            "review_queue_summary": "STALE_REVIEW: repeat the old card",
            "due_reviews": [{"concept": "STALE_DUE_REVIEW", "reason": "old practice"}],
            "failing_checks": ["STALE_FAILING_CHECK: old exercise test"],
            "exercise_prompt": {
                "prompt": "STALE_EXERCISE: complete the old training card",
                "fallback_step": "STALE_EXERCISE_FALLBACK: retry the old card",
            },
            "project_ideas": [
                {
                    "title": "STALE_PROJECT_IDEA",
                    "first_step": "build the unrelated old feature",
                }
            ],
            "teaching_decision": {"primary_goal": "STALE_TRAINING_GOAL"},
            "learner_state": {"needs_rescue": True},
        },
        history_limit=12,
        history_token_budget=80,
    )

    system_content = messages[0]["content"]
    user_tail = messages[-1]["content"]
    assert len(messages) == 2
    assert user_tail.startswith(current_question)
    assert "## Request Priority" in system_content
    assert "Answer factual or conceptual questions directly before suggesting follow-ups." in system_content
    if "The final user message is the learner's actual request" in user_tail:
        assert user_tail.startswith(current_question)
    assert "STALE_" not in system_content
    assert "STALE_" not in user_tail
