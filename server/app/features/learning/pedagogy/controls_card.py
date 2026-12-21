"""Applying resolved controls to a generated card.

Resizes the hint ladder, withholds code dumps and shapes the profile
kwargs, in the learner's response language.
"""

from __future__ import annotations

from typing import Any

from .evidence_models import PedagogyControls
from .evidence_parsing import _casefold, _text


def _localized(en: str, zh: str, language: str | None) -> str:
    return zh if _casefold(language).startswith("zh") else en


def _resize_hint_ladder(
    hints: list[str], count: int, language: str | None, *, is_code_practice: bool = True,
) -> list[str]:
    extras = (
        [
            _localized("Name the smallest failing check first.", "先点名最小的失败检查。", language),
            _localized("Change one boundary, then re-run that check.", "只改一条边界，然后重跑那条检查。", language),
            _localized(
                "Write expected vs actual for that one check before widening.",
                "先写下这一条检查的期望与实际，再扩大范围。",
                language,
            ),
        ]
        if is_code_practice
        else [
            _localized("Recall the core definition or rule in your own words first.", "先用自己的话回忆核心定义或规则。", language),
            _localized("Test your explanation against one concrete example or boundary.", "再结合一个具体例子或边界核对你的解释。", language),
            _localized("Name the most likely misconception before finalizing.", "定稿前先指出最容易混淆的误区。", language),
        ]
    )
    cleaned = [item for item in hints if _text(item)]
    if len(cleaned) >= count:
        return cleaned[:count]
    for extra in extras:
        if extra not in cleaned:
            cleaned.append(extra)
        if len(cleaned) >= count:
            break
    return cleaned[:count] or extras[:count]


def _withhold_code_dump(text: str, language: str | None) -> str:
    cleaned = _text(text)
    looks_like_code = "```" in cleaned or "\ndef " in f"\n{cleaned}" or "\nfunction " in f"\n{cleaned}"
    if not looks_like_code:
        return cleaned
    return _localized(
        "Do not paste a full solution. Write the smallest next change yourself, then verify it.",
        "不要贴完整解法。自己写下最小的下一步改动，然后再验证。",
        language,
    )


def apply_controls_to_card(card: Any, controls: PedagogyControls | None, *, language: str | None = None) -> Any:
    if card is None or controls is None:
        return card
    hints = list(getattr(card, "hint_ladder", None) or [])
    is_code_practice = (
        str(getattr(card, "card_type", "practice")) == "practice"
        and str(getattr(card, "learning_family", "code")) == "code"
    )
    update: dict[str, Any] = {
        "difficulty": controls.difficulty,
        "hint_ladder": _resize_hint_ladder(hints, controls.hint_count, language, is_code_practice=is_code_practice),
    }
    action = _text(getattr(card, "suggested_workspace_action", ""))
    if controls.code_reveal == "withhold" and action:
        update["suggested_workspace_action"] = _withhold_code_dump(action, language)
    if controls.next_plan_step == "shrink":
        update["next_after_completion"] = _localized(
            "Stay on this recovery slice until one check passes.",
            "先停在这个恢复切片，直到一条检查通过。",
            language,
        )
    elif controls.next_plan_step == "widen" and controls.transferable:
        update["next_after_completion"] = _localized(
            "Apply the same move in a second scene before calling it transferable.",
            "把同样的动作用到第二个场景，才能记为可迁移。",
            language,
        )
    elif controls.next_plan_step == "widen":
        update["next_after_completion"] = _localized(
            "Stretch the next local slice. Do not treat this project win as global mastery.",
            "把下一步做难一点，但不要把这次项目成功当成全局掌握。",
            language,
        )
    copier = getattr(card, "model_copy", None)
    if callable(copier):
        return copier(update=update)
    for key, value in update.items():
        setattr(card, key, value)
    return card


def profile_kwargs_from_controls(controls: PedagogyControls, *, summary: str, evidence: list[str]) -> dict[str, Any]:
    return {
        "challenge_level": controls.challenge_level,
        "hint_depth": controls.hint_depth,
        "review_urgency": controls.review_urgency,
        "explanation_mode": controls.explanation_mode,
        "next_step_bias": controls.next_step_bias,
        "summary": summary,
        "evidence": evidence[:4],
        "difficulty": controls.difficulty,
        "hint_count": controls.hint_count,
        "explanation_depth": controls.explanation_depth,
        "code_reveal": controls.code_reveal,
        "practice_type": controls.practice_type,
        "review_frequency": controls.review_frequency,
        "material_recommendation": controls.material_recommendation,
        "next_plan_step": controls.next_plan_step,
        "should_reveal_code": controls.should_reveal_code,
        "success_streak": controls.success_streak,
        "failure_streak": controls.failure_streak,
        "pedagogy_mode": controls.pedagogy_mode,
        "transfer_scene_count": controls.transfer_scene_count,
        "time_budget": controls.time_budget,
        "project_complexity": controls.project_complexity,
        "task_urgency": controls.task_urgency,
    }


def streak_adapts_without_inventing_live_objects(
    *,
    failure_streak: int = 0,
    success_streak: int = 0,
    live_plan: bool = False,
    live_task: bool = False,
    live_card: bool = False,
) -> bool:
    """Consecutive fail/success adapts hints and pace only when no live object exists.

    Failure without a live plan/task stays hints/review. Success without a live
    card stays a harder question or transfer prompt. Neither mints a plan, card,
    or task that is not already live.
    """

    if int(failure_streak or 0) >= 2 and not live_plan and not live_task:
        return True
    if int(success_streak or 0) >= 2 and not live_plan and not live_task and not live_card:
        return True
    return False

