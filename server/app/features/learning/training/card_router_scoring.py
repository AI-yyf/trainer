"""card_router helpers: FACTOR_WEIGHTS, FACTOR_LABELS, FACTOR_LABELS_ZH, PRACTICE_FIRST_FLASH_PENALTY, _prefers_chinese, _localized_text, _clamp, _has_content."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from ....core.models import (
    TrainingCardCandidateSnapshot,
)
from ....core.workspace_live_identity import live_training_card_title, live_training_why_this_card

FACTOR_WEIGHTS: dict[str, float] = {
    "plan_relevance": 0.19,
    "blocking_power": 0.17,
    "evidence_gap": 0.17,
    "recency_need": 0.12,
    "resource_trust": 0.08,
    "difficulty_fit": 0.10,
    "project_fit": 0.08,
    "transfer_value": 0.04,
    "recovery_priority": 0.05,
}

FACTOR_LABELS: dict[str, str] = {
    "plan_relevance": "plan relevance",
    "blocking_power": "blocking power",
    "evidence_gap": "evidence gap",
    "recency_need": "review timing",
    "resource_trust": "resource trust",
    "difficulty_fit": "difficulty fit",
    "project_fit": "project fit",
    "transfer_value": "transfer value",
    "recovery_priority": "recovery priority",
}

FACTOR_LABELS_ZH: dict[str, str] = {
    "plan_relevance": "计划相关性",
    "blocking_power": "阻塞力度",
    "evidence_gap": "证据缺口",
    "recency_need": "复习时机",
    "resource_trust": "资源可信度",
    "difficulty_fit": "难度匹配",
    "project_fit": "项目匹配",
    "transfer_value": "迁移价值",
    "recovery_priority": "恢复优先级",
}

PRACTICE_FIRST_FLASH_PENALTY = 1.2


def _prefers_chinese(language: str | None) -> bool:
    return bool((language or "").strip().lower().startswith("zh"))


def _localized_text(english: str, chinese: str, language: str | None) -> str:
    """Learner-facing routing template pick (zh catalog; others fall back)."""
    return chinese if _prefers_chinese(language) else english


def _clamp(value: float) -> float:
    """Clamp a factor value to [0.0, 1.0]."""
    if not isinstance(value, (int, float)):
        return 0.0
    return max(0.0, min(1.0, float(value)))


def _has_content(value: str | None) -> bool:
    """Check that a string field has non-empty content."""
    return bool(value and value.strip())


def _has_list_content(value: list | None) -> bool:
    """Check that a list field has non-empty content."""
    return bool(value and len(value) > 0)


def _topic_tokens(card: TrainingCardCandidateSnapshot) -> set[str]:
    """Build a small topic signature used to pair practice and flash cards."""
    tokens: set[str] = set()
    for raw in (card.scenario_pack, card.target_skill, card.focus_area):
        cleaned = str(raw or "").strip().lower()
        if cleaned:
            tokens.add(cleaned)
    return tokens


def _shares_learning_topic(
    left: TrainingCardCandidateSnapshot,
    right: TrainingCardCandidateSnapshot,
) -> bool:
    left_tokens = _topic_tokens(left)
    right_tokens = _topic_tokens(right)
    return bool(left_tokens and right_tokens and left_tokens & right_tokens)


def _is_pending_practice_card(card: TrainingCardCandidateSnapshot) -> bool:
    return card.card_type == "practice" and card.status not in {
        "implemented",
        "reviewed",
        "fed_back",
        "archived",
        "skipped",
    }


def _practice_first_score_adjustment(
    card: TrainingCardCandidateSnapshot,
    practice_anchors: list[TrainingCardCandidateSnapshot],
) -> float:
    """Prefer learn-first practice before same-topic flash follow-ups."""
    if card.card_type != "flash":
        return 0.0
    if card.created_from in {"review_due", "dependency_mastery"}:
        return 0.0
    for practice_card in practice_anchors:
        if practice_card.card_id == card.card_id:
            continue
        if _shares_learning_topic(card, practice_card):
            return -PRACTICE_FIRST_FLASH_PENALTY
    return 0.0


def _prefer_same_topic_practice_candidate(
    eligible: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Hard-prefer pending same-topic practice before flash follow-ups."""
    if not eligible:
        return None
    top_entry = eligible[0]
    top_card = top_entry["card"]
    if top_card.card_type != "flash":
        return None
    if top_card.created_from in {"review_due", "dependency_mastery"}:
        return None
    for entry in eligible:
        candidate = entry["card"]
        if candidate.card_type != "practice":
            continue
        if not _is_pending_practice_card(candidate):
            continue
        if _shares_learning_topic(top_card, candidate):
            return entry
    return None


def _recency_sort_value(card: TrainingCardCandidateSnapshot) -> float:
    """Prefer the most recently updated/generated card when scores tie."""
    for raw in (card.updated_at, card.created_at):
        cleaned = str(raw or "").strip()
        if not cleaned:
            continue
        try:
            parsed = datetime.fromisoformat(cleaned.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                from datetime import timezone
                parsed = parsed.replace(tzinfo=timezone.utc)
            return parsed.timestamp()
        except ValueError:
            continue
    return 0.0


def _leftover_runtime_from_plan_state(
    plan_state: dict[str, Any] | None,
) -> tuple[Any, dict[str, Any], str]:
    state = plan_state if isinstance(plan_state, dict) else {}
    leftover_runtime = state.get("leftover_runtime")
    runtime = leftover_runtime if isinstance(leftover_runtime, dict) else {}
    leftover_task_title = str(state.get("leftover_task_title") or "").strip()
    return state.get("leftover_plan"), runtime, leftover_task_title


def _live_routed_card_title(plan_state: dict[str, Any] | None, card_title: str) -> str:
    leftover_plan, leftover_runtime, leftover_task_title = _leftover_runtime_from_plan_state(
        plan_state
    )
    if leftover_plan is None and not leftover_runtime:
        return card_title
    return live_training_card_title(
        plan=leftover_plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        task_title=leftover_task_title,
        card_title=card_title,
    )


def _live_routed_why_now(plan_state: dict[str, Any] | None, why_now: str) -> str:
    leftover_plan, leftover_runtime, leftover_task_title = _leftover_runtime_from_plan_state(
        plan_state
    )
    if leftover_plan is None and not leftover_runtime:
        return why_now
    return live_training_why_this_card(
        plan=leftover_plan,
        runtime=leftover_runtime,
        existing=leftover_runtime,
        task_title=leftover_task_title,
        card_title="",
        why_now=why_now,
        kind="current",
    )


def _infer_blockers(
    card: TrainingCardCandidateSnapshot,
    response_language: str | None = None,
) -> list[str]:
    """Return reasons a card should be blocked from selection.

    Reasons are learner-facing (they flow into ``blocked_candidates`` and
    ``why_not_others``), so zh requests get the zh catalog and every other
    (or unknown) locale falls back to English — same convention as
    ``_localized_text``.
    """
    reasons: list[str] = []
    if card.review_state != "saved":
        reasons.append(_localized_text(
            "save the card to the library before practicing",
            "请先确认训练卡入库",
            response_language,
        ))

    # Untrusted/stale source without explicit acknowledgment
    if card.trust_state in ("untrusted", "stale") and not card.trust_acknowledged:
        reasons.append(_localized_text(
            "resource is not trusted or fresh enough",
            "资源不可信或新鲜度不足",
            response_language,
        ))

    # Practice cards require problem_statement, deliverable, validation_method
    if card.card_type == "practice":
        if not _has_content(card.problem_statement):
            reasons.append(_localized_text(
                "practice problem_statement is missing",
                "练习卡缺少 problem_statement",
                response_language,
            ))
        if not _has_content(card.deliverable):
            reasons.append(_localized_text(
                "practice deliverable is missing",
                "练习卡缺少 deliverable",
                response_language,
            ))
        if not _has_content(card.validation_method):
            reasons.append(_localized_text(
                "practice validation_method is missing",
                "练习卡缺少 validation_method",
                response_language,
            ))

    # Flash cards require expected_answer (standard_answer) and hint_ladder
    if card.card_type == "flash":
        has_structured_key = bool(
            (card.options and (card.correct_option_index is not None or card.correct_option_indices or card.correct_sort_order))
            or card.fill_blank_answers
        )
        if not _has_content(card.expected_answer) and not has_structured_key:
            reasons.append(_localized_text(
                "flash reference answer is missing",
                "闪卡缺少参考答案",
                response_language,
            ))
        if not _has_list_content(card.hint_ladder):
            reasons.append(_localized_text(
                "flash hint_ladder is missing",
                "闪卡缺少 hint_ladder",
                response_language,
            ))

    # Uncertain project context blocks project-specific practice cards
    if card.requires_project_context and not card.project_context_ready:
        if card.card_type == "practice":
            reasons.append(_localized_text(
                "project context is not ready for practice card",
                "练习卡的项目上下文尚未就绪",
                response_language,
            ))

    # No title at all — card is malformed
    if not _has_content(card.title):
        reasons.append(_localized_text(
            "card title is missing",
            "卡片缺少标题",
            response_language,
        ))

    return reasons
