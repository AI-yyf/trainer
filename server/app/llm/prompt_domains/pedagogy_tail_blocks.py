"""Tier 3 dynamic tail blocks for pedagogy convergence, proactive timing, and learner boundaries.

These blocks are rendered strictly inside ``build_turn_dynamic_tail()``
(``messages[-1]``) so byte-0 KV-cache prefix invariance on ``messages[0]`` is
preserved across turns, languages, and context budgets.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ..learner_code_guard import is_closed_book_turn
from .templates_and_system import _compact_list, _compact_text


def _learner_count(value: object) -> str:
    if isinstance(value, bool) or not isinstance(value, int):
        return "unknown"
    return str(value)


def build_learner_state_block(
    context: dict[str, Any],
    *,
    include_teaching_decision: bool = True,
) -> str:
    """Render dynamic cognitive/affect state and teaching decision into Tier 3."""
    state = context.get("learner_state")
    decision = context.get("teaching_decision") if include_teaching_decision else None
    state = state if isinstance(state, dict) else None
    decision = decision if isinstance(decision, dict) else None
    if state is None and decision is None:
        return ""

    parts: list[str] = []
    if state:
        raw_attempts = state.get("attempt_count_recent")
        has_attempts = isinstance(raw_attempts, int) and not isinstance(raw_attempts, bool) and raw_attempts > 0
        needs_review = bool(state.get("needs_review"))
        focus = _compact_text(state.get("active_focus"), 160)
        state_evidence = _compact_list(state.get("evidence"), 4)
        needs_rescue = bool(state.get("needs_rescue"))
        raw_frustration = state.get("frustration_level")
        frustration = (
            float(raw_frustration)
            if isinstance(raw_frustration, (int, float)) and not isinstance(raw_frustration, bool)
            else 0.0
        )
        learner_sig = _compact_text(state.get("learner_signal"), 48)
        has_affect = needs_rescue or frustration >= 0.4 or bool(learner_sig and learner_sig != "steady")
        if has_attempts or needs_review or focus or state_evidence or has_affect:
            lines = [f"- Recent attempts {_learner_count(raw_attempts)}", f"- Needs review: {'yes' if needs_review else 'no'}"]
            if focus:
                lines.append(f"- Active focus: {focus}")
            if learner_sig and learner_sig != "steady":
                lines.append(f"- Learner signal: {learner_sig}")
            if needs_rescue:
                lines.append("- Needs rescue: yes (give clear scaffolding and restore momentum)")
            elif frustration >= 0.4:
                lines.append(f"- Elevated friction: {frustration:.2f} (slow down and clarify prerequisites)")
            if state_evidence:
                lines.append("- Evidence: " + "; ".join(state_evidence))
            parts.append(
                "## Learner State — adapt to this, never announce it\n"
                "- Let it change how much you explain, how directly you push, and when you back off.\n"
                + "\n".join(lines)
            )

    if decision:
        lines = []
        mode = _compact_text(decision.get("turn_mode") or decision.get("mode"), 48)
        source = _compact_text(decision.get("turn_source"), 48)
        confidence = _compact_text(decision.get("turn_confidence"), 48)
        if mode:
            suffix = ""
            if source:
                suffix += f" (source: {source}"
                suffix += f", confidence: {confidence})" if confidence else ")"
            elif confidence:
                suffix += f" (confidence: {confidence})"
            lines.append(f"- Turn mode: {mode}{suffix}")
        reason = _compact_text(decision.get("reason"), 240)
        if reason:
            lines.append(f"- Why this turn is shaped this way: {reason}")
        decision_evidence = _compact_list(decision.get("evidence"), 5)
        if decision_evidence:
            lines.append("- Evidence: " + "; ".join(decision_evidence))
        if lines:
            parts.append(
                "## Teaching Decision — reasoning, not authority\n"
                "- This explains the turn; it never grants or removes a capability.\n"
                + "\n".join(lines)
            )

    return "\n\n".join(parts)


def _is_chinese_language(response_language: str | None) -> bool:
    return str(response_language or "").strip().lower().startswith("zh")


def _resource_mode_active(ctx: Mapping[str, Any]) -> bool:
    raw_mode = str(ctx.get("resource_composer_mode") or ctx.get("resource_composer_intent") or "").strip().lower()
    if raw_mode in {"analyze", "research", "reading"}:
        return True
    active_view = str(ctx.get("active_view") or "").strip().lower()
    return active_view == "resources"


def build_pedagogy_convergence_tail_block(
    ctx: Mapping[str, Any],
    *,
    response_language: str | None = None,
    answer_policy: str = "",
) -> str:
    """Render concise Tier 3 pedagogy convergence or proactive timing hint when appropriate."""
    policy = str(answer_policy or ctx.get("answer_policy") or "").strip().lower()
    if policy == "direct":
        return ""
    if is_closed_book_turn(dict(ctx)):
        return ""
    if _resource_mode_active(ctx):
        return ""

    decision = ctx.get("teaching_decision")
    if isinstance(decision, Mapping):
        turn_mode = str(decision.get("turn_mode") or "").strip().lower()
        if decision.get("direct_answer_override") is True or turn_mode in {"direct_answer", "chat", "clarify"}:
            return ""

    topic_raw = ctx.get("topic_thread_state")
    topic_state = (
        str(topic_raw.get("state") or topic_raw.get("thread_state") or "").strip().lower()
        if isinstance(topic_raw, Mapping)
        else str(topic_raw or "").strip().lower()
    )
    if topic_state == "fresh_topic":
        return ""

    is_zh = _is_chinese_language(response_language)
    convergence = ctx.get("productivity_convergence")
    if isinstance(convergence, Mapping) and convergence.get("should_converge") is True:
        turns = convergence.get("consecutive_unproductive_turns")
        turn_count = int(turns) if isinstance(turns, int) and not isinstance(turns, bool) and turns > 0 else 4
        if is_zh:
            return (
                "## 教学收敛引导（内部决策，勿生硬播报）\n"
                f"当前已连续 {turn_count} 轮以讲解为主，尚无学习者本人尝试或验证记录。\n"
                "- 先简明回答本轮问题，收束发散讲解。\n"
                "- 在结尾自然邀请**一个**轻量、具体的动手或自检动作（如预测输出、说出一个关键不变量、补全最小步骤或运行验证）。\n"
                "- 若学习者明确要求直接看答案、暂缓练习或切换话题，立即尊重，不要机械催促。"
            )
        return (
            "## Pedagogical Convergence (internal guidance; keep tone natural)\n"
            f"This thread has {turn_count} consecutive explanation turns without a learner attempt or verified check.\n"
            "- Answer the immediate question concisely and stop open-ended lecturing.\n"
            "- End by inviting **one** concrete, low-friction learner check (predict an output, state one key invariant, fill one minimal step, or run verification).\n"
            "- If the learner asks for a direct answer, defers practice, or switches topics, honor that immediately without pushing."
        )

    proactive = ctx.get("proactive_timing")
    if isinstance(proactive, Mapping):
        action = str(proactive.get("action") or "").strip().lower()
        if action in {"quiet_prep", "stay_quiet", "idle", ""}:
            return ""
        reason = str(proactive.get("reason") or proactive.get("prompt") or "").strip()
        if action == "offer_independent_check":
            if is_zh:
                return (
                    "## 独立验证时机\n"
                    f"{reason + ' ' if reason else ''}可在解释后轻声提议一次简短的不看答案独立验证，尊重学习者意愿。"
                )
            return (
                "## Independent Check Timing\n"
                f"{reason + ' ' if reason else ''}After answering, you may gently offer one brief unaided check if the learner is ready."
            )
        if action == "propose_recap":
            if is_zh:
                return f"## 复习衔接提示\n{reason or '自然衔接一次简短回忆，不打断当前主线。'}"
            return f"## Review Continuity Cue\n{reason or 'Weave in a brief recall cue naturally without interrupting the main thread.'}"
    return ""


def _maturity_tier_value(raw: object) -> str:
    if isinstance(raw, Mapping):
        return str(raw.get("tier") or raw.get("maturity_tier") or "").strip().lower()
    if raw is not None and not isinstance(raw, str):
        return str(getattr(raw, "tier", "") or "").strip().lower()
    return str(raw or "").strip().lower()


def build_new_domain_mastery_boundary_line(
    ctx: Mapping[str, Any],
    *,
    response_language: str | None = None,
) -> str:
    """Explicitly state zero verified domain mastery for familiar learners entering a new subject."""
    maturity = (
        _maturity_tier_value(ctx.get("user_relationship_maturity"))
        or _maturity_tier_value(ctx.get("relationship_maturity"))
        or _maturity_tier_value(ctx.get("maturity_tier"))
    )
    if maturity not in {"familiar", "long_term"}:
        return ""
    state = ctx.get("learner_state")
    if not isinstance(state, Mapping):
        return ""
    attempts = state.get("attempt_count_recent")
    has_attempts = isinstance(attempts, int) and not isinstance(attempts, bool) and attempts > 0
    if has_attempts or state.get("evidence"):
        return ""
    mastery_conf = str(state.get("mastery_confidence") or "").strip().lower()
    if mastery_conf and mastery_conf != "insufficient_evidence":
        return ""
    is_zh = _is_chinese_language(response_language)
    overview = ctx.get("capability_overview")
    cross_skills: list[str] = []
    if isinstance(overview, Mapping):
        for key in ("transferable_skills", "verified_skills", "strong_domains"):
            raw = overview.get(key)
            if isinstance(raw, list):
                for item in raw[:4]:
                    label = (
                        str(item.get("name") or item.get("concept") or item.get("domain") or "").strip()
                        if isinstance(item, Mapping)
                        else str(item or "").strip()
                    )
                    if label and label not in cross_skills:
                        cross_skills.append(label)
    if is_zh:
        prefix = (
            "## 新领域能力边界\n"
            "- 保持熟悉默契的教练关系与已确认的交流偏好；"
            "当前项目/学科的已验证掌握记录为 0（证据不足），不要假设基础已掌握，按实际表现重新判断。"
        )
        if cross_skills:
            return f"{prefix}\n- 仅以下跨项目已验证能力可直接借用：{', '.join(cross_skills[:4])}。"
        return prefix
    prefix = (
        "## New-Domain Mastery Boundary\n"
        "- Keep the established coaching rapport and confirmed style preferences; "
        "verified mastery in this project/subject is currently 0 (insufficient_evidence), so do not assume fundamentals are mastered without evidence."
    )
    if cross_skills:
        return f"{prefix}\n- Verified cross-project skills you may leverage: {', '.join(cross_skills[:4])}."
    return prefix
