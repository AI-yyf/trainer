"""The system prompt's opening bytes do not change between turns, so a provider's prefix cache holds.

A provider reuses the beginning of a request only while it stays byte-identical. The learner profile
used to open the prompt, and the pedagogy service adapts its goal, teaching style and answer policy
between turns, so the first request of every new turn diverged after about 190 tokens and only the
calls inside one turn (after tool results) hit the cache. Measured on 2026-11-28 against a MiniMax
gateway: 128-188 cached tokens of 8-10k at the start of each turn.

Order now: the session-invariant rules, request priority, tool instructions and reply language first;
then the learner profile and the per-turn biases.
"""

from __future__ import annotations

from typing import Any

from app.core.identity import DEFAULT_SOUL_MARKDOWN
from app.core.model_domains.foundations_and_provider import UserProfile
from app.llm.prompt_domains.messages_and_turn_signals import (
    build_stable_cognition_layer,
    build_static_coaching_prefix,
)
from app.llm.prompt_domains.scenario_and_context_blocks import (
    build_coaching_messages,
    build_coaching_system_prompt,
)
from app.llm.prompt_domains.templates_and_system import (
    COACHING_SYSTEM_TEMPLATE,
    LEARNER_PROFILE_BLOCK,
    MINIMAL_COACHING_SYSTEM_TEMPLATE,
    MINIMAL_LEARNER_PROFILE_BLOCK,
)


def _profile(**overrides: Any) -> UserProfile:
    base = {
        "long_term_goal": "Build stronger implementation habits",
        "background": "Backend developer",
        "weekly_hours": 4,
        "teaching_style": "guided",
        "answer_policy": "guided",
        "target_project": "learner-project",
        "preferred_libraries": ["asyncio"],
    }
    return UserProfile.model_validate({**base, **overrides})


def test_rules_precede_everything_that_changes_between_turns() -> None:
    tuesday_prefix = build_static_coaching_prefix(
        _profile(), "zh-CN", "guided", agent_loop_enabled=True
    )
    wednesday_profile = _profile(
        long_term_goal="Understand idempotency",
        background="Not specified",
        teaching_style="hands-on",
        answer_policy="direct",
        target_project="other-repo",
        preferred_libraries=[],
    )
    wednesday_prefix = build_static_coaching_prefix(
        wednesday_profile, "zh-CN", "direct", agent_loop_enabled=True
    )

    assert tuesday_prefix == wednesday_prefix
    for section in ("Hard boundaries:", "## Request Priority", "## Agent Loop & Tools", "## Language"):
        assert section in tuesday_prefix, section
    for scoped in ("Build stronger implementation habits", "Understand idempotency", "learner-project", "other-repo"):
        assert scoped not in tuesday_prefix, scoped

    tier2 = build_stable_cognition_layer(wednesday_profile, answer_mode="direct")
    for expected in ("## Learner Profile", "Goal: Understand idempotency", "Target project: other-repo", "Teaching style: hands-on"):
        assert expected in tier2, expected


def test_the_opening_bytes_are_the_same_for_every_learner() -> None:
    openings = {
        build_static_coaching_prefix(_profile(long_term_goal=goal), "en-US", "guided", agent_loop_enabled=True)
        for goal in ("", "Learn Rust", "理解幂等")
    }

    assert len(openings) == 1
    assert openings.pop().startswith(DEFAULT_SOUL_MARKDOWN)


def test_system_message_stays_byte_identical_across_turns_when_dynamic_tail_changes() -> None:
    profile = _profile()
    turn_1 = build_coaching_messages(
        profile,
        "Explain how async locks work.",
        current_file={"path": "lock.py", "language_id": "python", "content": "x = 1"},
        response_language="en-US",
        agent_loop_enabled=True,
        coach_context={
            "topic_thread_state": "fresh_topic",
            "recalled_personal_memories": [{"kind": "cognitive_habit", "content": "Likes minimal repros"}],
        },
    )
    turn_2 = build_coaching_messages(
        profile,
        "Now check why this raises KeyError.",
        current_file={
            "path": "cache.py",
            "language_id": "python",
            "content": "d['missing']",
            "diagnostics": ["KeyError: 'missing'"],
        },
        response_language="en-US",
        agent_loop_enabled=True,
        coach_context={
            "topic_thread_state": "continuing",
            "recalled_personal_memories": [{"kind": "domain_gap", "content": "Watch dict lookup assumptions"}],
            "goal_mode": True,
        },
    )

    assert turn_1[0]["content"] == turn_2[0]["content"]
    assert "cache.py" not in turn_1[0]["content"]
    assert "KeyError" not in turn_2[0]["content"]
    assert "Goal Mode" in turn_2[-1]["content"]
    assert "KeyError" in turn_2[-1]["content"]


def test_minimal_and_full_system_prompt_preserve_tier1_before_tier2() -> None:
    profile = _profile(long_term_goal="Master Rust traits")
    full = build_coaching_system_prompt(profile, "zh-CN", "guided")
    lean = build_coaching_system_prompt(profile, "zh-CN", "guided", coach_context={"context_tier": "minimal"})

    assert full.startswith(DEFAULT_SOUL_MARKDOWN)
    assert lean.startswith(DEFAULT_SOUL_MARKDOWN)
    assert full.index("Hard boundaries:") < full.index("## Learner Profile")
    assert lean.index("Hard boundaries:") < lean.index("## Learner Profile")
    assert "Master Rust traits" in full and "Master Rust traits" in lean


def test_the_templates_carry_no_profile_placeholders() -> None:
    for template in (COACHING_SYSTEM_TEMPLATE, MINIMAL_COACHING_SYSTEM_TEMPLATE):
        for placeholder in ("{goal}", "{background}", "{weekly_hours}", "{teaching_style}", "{answer_policy}", "{target_project}", "{libraries}"):
            assert placeholder not in template, (template[:40], placeholder)
    for block in (LEARNER_PROFILE_BLOCK, MINIMAL_LEARNER_PROFILE_BLOCK):
        assert block.startswith("## Learner Profile")
        assert "{goal}" in block and "{target_project}" in block
