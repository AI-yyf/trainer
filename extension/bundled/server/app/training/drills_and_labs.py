"""Flash deck, flashcard grading, and review queue actions."""

from __future__ import annotations

import logging
import re
from collections import Counter
from dataclasses import replace
from datetime import timedelta
from typing import TYPE_CHECKING, Any
from uuid import uuid4

from fastapi import HTTPException

from ..core.event_ledger import EVENT_PRACTICE_SUBMISSION_RECORDED
from ..core.models import (
    DependencyMasterySnapshot,
    FlashcardAttempt,
    FlashDeckSnapshot,
    ReviewQueueAction,
    TrainingCardCandidateSnapshot,
)
from ..core.workspace_plan_chrome import localized_memory_text, workspace_language
from .card_lifecycle import _normalize_dependency_key, _record_persisted_card_activity

logger = logging.getLogger(__name__)

if TYPE_CHECKING:
    from ..memory.service import MemoryService
    from ..memory.structured_memory_service import StructuredMemoryService

_CJK_TEXT_CORRECT_THRESHOLD = 0.60
_ORDERED_MASTERY_STAGES = ["understood", "recalled", "practiced", "applied", "transferable"]

_FLASH_LAYER_LABELS = {
    "api": ("API", "API"),
    "scenario": ("Minimum scenario", "最小场景"),
    "parameter": ("Parameter semantics", "参数语义"),
    "return_value": ("Return value semantics", "返回值语义"),
    "misuse": ("Misuse check", "误用检查"),
    "concept": ("Dependency selection", "依赖选择"),
    "verification": ("Verification method", "验证方法"),
    "transfer": ("Cross-context transfer", "跨场景迁移"),
}

_FLASH_LAYER_PROMPTS: dict[str, tuple[str, str, str, str]] = {
    "parameter": (
        "What does the parameter passed through {target} represent?",
        "经由 {target} 传入的这个参数到底表示什么？",
        "State the parameter meaning, the boundary it crosses, and why that input matters.",
        "说明这个参数的含义、它穿过的边界，以及为什么这个输入重要。",
    ),
    "return_value": (
        "What value comes back from {target} into the caller?",
        "{target} 返回给调用方的值是什么？",
        "State what value returns into the caller and how that value proves the dependency behavior.",
        "说明返回给调用方的值是什么，以及这个值如何证明依赖行为成立。",
    ),
    "misuse": (
        "What is the most common misuse to avoid around {target}?",
        "围绕 {target} 最常见、需要避免的误用是什么？",
        "Name the misuse, the boundary it breaks, and the guardrail that keeps the slice minimal.",
        "指出误用方式、它会破坏哪条边界，以及保持切片最小的保护规则是什么。",
    ),
    "verification": (
        "What is the smallest verification step for {dep} here?",
        "这里要验证 {dep}，最小的一步是什么？",
        "Name one concrete verification method tied to the smallest changed boundary.",
        "说出一个和最小改动边界直接对应的具体验证方法。",
    ),
    "transfer": (
        "How would you transfer this {dep} judgment into a second project slice?",
        "如果换到第二个项目切片里，你会怎样迁移这次对 {dep} 的判断？",
        "Name the same judgment, the new context, and the proof that it still holds.",
        "说出同样的判断、迁移后的新语境，以及它依然成立的证据。",
    ),
    "concept": (
        "Why is {dep} the right dependency choice for this boundary?",
        "为什么在这个边界上，{dep} 是合适的依赖选择？",
        "Explain the concrete pressure, the dependency choice, and why a simpler boundary is not enough.",
        "解释具体压力、依赖选择，以及为什么更简单的边界还不够。",
    ),
    "scenario": (
        "What is the minimum scenario that proves {dep} belongs here?",
        "什么样的最小场景可以证明 {dep} 应该放在这里？",
        "Describe the minimum scenario, the boundary, and the proof you expect back.",
        "描述最小场景、目标边界，以及你期待看到的验证结果。",
    ),
    "api": (
        "When does {target} belong in the current slice?",
        "在当前切片里，{target} 应该在什么情况下出现？",
        "Explain when the API belongs and what concrete pressure justifies it.",
        "解释这个 API 何时该出现，以及是什么具体压力让它合理。",
    ),
}

_ANSWER_MODE_ALIASES = {
    "choice": "single_choice",
    "single": "single_choice",
    "multiple": "multiple_choice",
    "multi": "multiple_choice",
    "fill": "fill_blank",
    "truefalse": "true_false",
    "boolean": "true_false",
}


def _contains_cjk_answer_text(value: str) -> bool:
    return any("\u3400" <= char <= "\u9fff" for char in value)


def _dice_coefficient(left: str, right: str, *, size: int) -> float:
    if len(left) < size or len(right) < size:
        return 1.0 if left and left == right else 0.0
    left_counts = Counter(left[index : index + size] for index in range(len(left) - size + 1))
    right_counts = Counter(right[index : index + size] for index in range(len(right) - size + 1))
    overlap = sum((left_counts & right_counts).values())
    total = sum(left_counts.values()) + sum(right_counts.values())
    return (2.0 * overlap) / total if total else 0.0


def _cjk_answer_similarity(expected: str, answer: str) -> float:
    normalized_expected = re.sub(r"[^a-z0-9\u3400-\u9fff]+", "", expected)
    normalized_answer = re.sub(r"[^a-z0-9\u3400-\u9fff]+", "", answer)
    coefficient = _dice_coefficient(normalized_expected, normalized_answer, size=2)
    if coefficient < _CJK_TEXT_CORRECT_THRESHOLD:
        coefficient = max(
            coefficient,
            _dice_coefficient(normalized_expected, normalized_answer, size=1),
        )
    return coefficient


_NEGATION_TOKENS = frozenset(
    {"not", "never", "no", "none", "neither", "nor", "nothing", "nobody", "without", "cannot"}
)
_NEGATION_GAP_TOKENS = frozenset(
    {
        "be", "is", "are", "was", "were", "to", "the", "a", "an", "do", "does", "did",
        "have", "has", "had", "will", "would", "should", "must", "can", "could", "may",
        "might", "ever", "really", "just", "always", "usually", "immediately", "also",
        "you", "we", "it", "they", "that", "this", "these", "those", "your", "our",
    }
)
_ANTONYM_PREFIXES = ("in", "un", "dis", "non", "de", "mis", "im", "il", "ir", "anti", "counter")
_MIN_ANTONYM_STEM_CHARS = 5
_CJK_NEGATION_MARKERS = frozenset("不没未非无勿别免")


def _answer_tokens(text: str) -> list[str]:
    return re.findall(r"[^\W_]+", re.sub(r"n't\b", " not", text.casefold()))


def _negated_terms(tokens: list[str], terms: set[str]) -> set[str]:
    """Terms a negation marker directly governs (within 3 tokens, function words only between)."""
    negated: set[str] = set()
    for index, token in enumerate(tokens):
        if token not in terms:
            continue
        for back in range(1, 4):
            start = index - back
            if start < 0:
                break
            previous = tokens[start]
            if previous in _NEGATION_TOKENS:
                negated.add(token)
                break
            if previous not in _NEGATION_GAP_TOKENS:
                break
    return negated


def _polarity_conflict(reference: str, answer: str, terms: set[str]) -> bool:
    reference_negated = _negated_terms(_answer_tokens(reference), terms)
    answer_negated = _negated_terms(_answer_tokens(answer), terms)
    return reference_negated != answer_negated


def _antonym_conflict(reference_terms: set[str], answer_terms: set[str]) -> bool:
    """Whether a key term the answer dropped was replaced by its negation-prefixed form."""
    for key in reference_terms - answer_terms:
        for candidate in answer_terms:
            for prefix in _ANTONYM_PREFIXES:
                if key.startswith(prefix) and key[len(prefix) :] == candidate:
                    if len(candidate) >= _MIN_ANTONYM_STEM_CHARS:
                        return True
                if candidate.startswith(prefix) and candidate[len(prefix) :] == key:
                    if len(key) >= _MIN_ANTONYM_STEM_CHARS:
                        return True
    return False


def _count_cjk_negation_markers(text: str) -> int:
    return sum(1 for char in text if char in _CJK_NEGATION_MARKERS)


def _cjk_negation_conflict(reference: str, answer: str) -> bool:
    limit = min(len(reference), len(answer))
    prefix = 0
    while prefix < limit and reference[prefix] == answer[prefix]:
        prefix += 1
    suffix = 0
    while (
        suffix < limit - prefix
        and reference[len(reference) - 1 - suffix] == answer[len(answer) - 1 - suffix]
    ):
        suffix += 1
    reference_middle = reference[prefix : len(reference) - suffix]
    answer_middle = answer[prefix : len(answer) - suffix]
    if not reference_middle:
        return False
    return _count_cjk_negation_markers(reference_middle) != _count_cjk_negation_markers(
        answer_middle
    )


def _text_answer_conflicts(
    reference: str, answer: str, reference_terms: set[str], answer_terms: set[str]
) -> bool:
    """Whether the answer flips the key's polarity or swaps a key term for its antonym."""
    if _contains_cjk_answer_text(reference) and _contains_cjk_answer_text(answer):
        return _cjk_negation_conflict(reference, answer)
    return _polarity_conflict(reference, answer, reference_terms) or _antonym_conflict(
        reference_terms, answer_terms
    )


def free_text_answer_matches(prompt: str, reference: str, learner_answer: str) -> bool:
    """Compare a learner's free-text recall with a reference key without crediting polarity flips."""
    answer = " ".join(learner_answer.casefold().split())
    ref = " ".join(reference.casefold().split())
    prompt_norm = " ".join(prompt.casefold().split())
    if not answer or not ref:
        return False
    if answer == ref:
        return True
    if answer.rstrip(" ?？.!。") == prompt_norm.rstrip(" ?？.!。"):
        return False
    if _contains_cjk_answer_text(ref) and _contains_cjk_answer_text(answer):
        compact_key = re.sub(r"[^\w]+", "", ref)
        compact_answer = re.sub(r"[^\w]+", "", answer)
        if _cjk_negation_conflict(ref, answer):
            return False
        return _dice_coefficient(compact_key, compact_answer, size=2) >= _CJK_TEXT_CORRECT_THRESHOLD
    stop_words = {"and", "are", "for", "from", "the", "that", "this", "with"}

    def terms(text: str) -> set[str]:
        return {word for word in re.findall(r"[^\W_]+", text) if len(word) > 2} - stop_words

    key_terms = terms(ref)
    answer_terms = terms(answer)
    if _polarity_conflict(ref, answer, key_terms) or _antonym_conflict(key_terms, answer_terms):
        return False
    common = answer_terms & key_terms
    return bool(common - terms(prompt_norm)) and len(common) >= max(2, (len(key_terms) + 1) // 2)


class DrillsAndLabsCoordinator:
    """Hosts flash decks, flashcard grading, and review queue actions."""

    def __init__(self, memory: MemoryService) -> None:
        self._memory = memory

    @staticmethod
    def _ensure_stage_progress(progress: list[str] | None, stage: str) -> list[str]:
        normalized = [item for item in (progress or []) if item in _ORDERED_MASTERY_STAGES]
        if not normalized:
            normalized = ["understood"]
        if stage in _ORDERED_MASTERY_STAGES:
            stage_index = _ORDERED_MASTERY_STAGES.index(stage)
            for candidate in _ORDERED_MASTERY_STAGES:
                if candidate == stage:
                    if candidate not in normalized:
                        normalized.append(candidate)
                    break
                if _ORDERED_MASTERY_STAGES.index(candidate) <= stage_index and candidate not in normalized:
                    normalized.append(candidate)
        return sorted(set(normalized), key=_ORDERED_MASTERY_STAGES.index)

    @staticmethod
    def _preserve_highest_mastery_stage(current: str, requested: str) -> str:
        current_index = _ORDERED_MASTERY_STAGES.index(current) if current in _ORDERED_MASTERY_STAGES else 0
        requested_index = (
            _ORDERED_MASTERY_STAGES.index(requested) if requested in _ORDERED_MASTERY_STAGES else current_index
        )
        return _ORDERED_MASTERY_STAGES[max(current_index, requested_index)]

    def _dependency_mastery_snapshots(
        self,
        structured: StructuredMemoryService,
    ) -> list[DependencyMasterySnapshot]:
        snapshots: list[DependencyMasterySnapshot] = []
        now_iso = self._memory._now().isoformat()
        for key, payload in structured._dependency_mastery.items():
            snapshot_payload = dict(payload)
            snapshot_payload["dependency_key"] = str(snapshot_payload.get("dependency_key") or key)
            snapshot_payload["dependency_name"] = str(snapshot_payload.get("dependency_name") or key)
            snapshot_payload["mastery_stage"] = str(snapshot_payload.get("mastery_stage") or "understood")
            progress = snapshot_payload.get("mastery_stage_progress")
            snapshot_payload["mastery_stage_progress"] = (
                [str(item) for item in progress if str(item).strip()]
                if isinstance(progress, list)
                else ["understood"]
            )
            for list_field in ("apis", "use_cases", "scenarios", "weakest_points", "evidence"):
                snapshot_payload[list_field] = [
                    str(item) for item in (snapshot_payload.get(list_field, []) or []) if str(item).strip()
                ]
            for field in (
                "latest_transfer_blocked_reason",
                "latest_transfer_evidence_id",
                "latest_transfer_evidence_summary",
                "latest_transfer_source_workspace_id",
                "latest_transfer_target_workspace_id",
                "latest_transfer_source_context",
                "latest_transfer_target_context",
            ):
                snapshot_payload[field] = str(snapshot_payload.get(field) or "")
            snapshot_payload["updated_at"] = str(snapshot_payload.get("updated_at") or now_iso)
            snapshots.append(DependencyMasterySnapshot.model_validate(snapshot_payload))
        return sorted(snapshots, key=lambda item: item.updated_at, reverse=True)

    def _build_flash_deck_snapshot(self, structured: StructuredMemoryService) -> FlashDeckSnapshot:
        language = workspace_language(structured._workspace)

        def t(en: str, zh: str) -> str:
            return localized_memory_text(en, zh, language)

        cards: list[TrainingCardCandidateSnapshot] = []
        for dependency in self._dependency_mastery_snapshots(structured):
            dependency_key = dependency.dependency_key
            dependency_name = dependency.dependency_name or dependency_key
            summary = dependency.weakest_points[0] if dependency.weakest_points else dependency_name
            layers: list[tuple[str, str]] = [("concept", dependency_name)]
            if dependency.apis:
                layers.append(("api", dependency.apis[0]))
            if dependency.scenarios:
                layers.append(("scenario", dependency_name))
            for index, (layer, target) in enumerate(layers):
                en_lbl, zh_lbl = _FLASH_LAYER_LABELS.get(layer, ("skill", "技能"))
                layer_label = t(en_lbl, zh_lbl)
                q_en, q_zh, a_en, a_zh = _FLASH_LAYER_PROMPTS[layer]
                question = t(q_en, q_zh).format(target=target, dep=dependency_name)
                expected_answer = t(a_en, a_zh)
                card = TrainingCardCandidateSnapshot(
                    card_id=f"skill-{dependency_key}-{layer}-{index}",
                    card_type="flash",
                    title=t(
                        f"Flash: {dependency_name} {layer}",
                        f"闪记卡：{dependency_name} {layer_label}",
                    ),
                    status="active",
                    created_from="dependency_mastery",
                    why_now=summary,
                    focus_area=summary,
                    target_skill=dependency_name,
                    knowledge_type="concept" if layer == "concept" else "api_usage",
                    question=question,
                    answer_mode="text",
                    expected_answer=expected_answer,
                    hint_ladder=[
                        t("State the boundary first.", "先把边界说清楚。"),
                        t("Then name the proof.", "再把证据说出来。"),
                    ],
                    common_mistakes=[
                        t("Widening scope before stating the boundary.", "还没说明边界，就先把范围放大了。")
                    ],
                    feedback={
                        "correct": t("Good. The dependency explanation stayed grounded.", "很好，这次对依赖的解释是贴着真实边界的。"),
                        "incorrect": t(
                            "Return to the smallest boundary and explain the meaning before coding.",
                            "先回到最小边界，把含义说清楚，再决定要不要动手写代码。",
                        ),
                    },
                    dependency_key=dependency_key,
                    dependency_layer=layer,
                    question_style="short_answer",
                )
                cards.append(card)
                structured._training_cards[card.card_id] = card

        return FlashDeckSnapshot(
            id=f"flash-{uuid4().hex[:10]}",
            title=t("Dependency mastery flash deck", "dependency mastery 闪记卡组"),
            focus_area=t("dependency mastery", "dependency mastery"),
            cards=cards,
        )

    def build_flash_deck(self, workspace_id: str) -> FlashDeckSnapshot:
        structured = self._memory._structured_for(workspace_id)
        if structured._flash_deck is None:
            structured._flash_deck = self._build_flash_deck_snapshot(structured)
        self._memory._persist_structured(workspace_id)
        return structured._flash_deck

    def submit_flashcard_answer(
        self,
        workspace_id: str,
        card_id: str,
        learner_answer: str = "",
        selected_option_index: int | None = None,
        selected_option_indices: list[int] | None = None,
        fill_blank_answers: dict[str, str] | None = None,
        sort_order: list[int] | None = None,
    ) -> FlashcardAttempt:
        structured = self._memory._structured_for(workspace_id)
        if structured._dependency_mastery and structured._flash_deck is None:
            structured._flash_deck = self._build_flash_deck_snapshot(structured)
        card = self._memory.get_card(workspace_id, card_id)
        if card is not None and (card.review_state != "saved" or card.status == "archived"):
            raise HTTPException(status_code=409, detail="Select an available card from your library.")
        if card is not None and card.reviewed_at and self._memory.live_selected_training_card_id(workspace_id) != card_id:
            raise HTTPException(status_code=409, detail="Open this card for practice before answering.")
        if card is None:
            raise HTTPException(status_code=404, detail="Flashcard not found. Refresh Training to load the current cards.")

        answer_text = learner_answer.strip()
        selected_indices = sorted(
            {int(index) for index in (selected_option_indices or []) if isinstance(index, int) and index >= 0}
        )
        if selected_option_index is not None and selected_option_index >= 0 and selected_option_index not in selected_indices:
            selected_indices.append(selected_option_index)
            selected_indices.sort()
        submitted_blanks = {
            str(key): str(value).strip()
            for key, value in (fill_blank_answers or {}).items()
            if str(value).strip()
        }
        submitted_sort_order = [int(index) for index in (sort_order or []) if isinstance(index, int) and index >= 0]

        answer_mode = _ANSWER_MODE_ALIASES.get(
            str(card.answer_mode or "text").strip().lower(),
            str(card.answer_mode or "text").strip().lower(),
        )
        expected_indices = sorted(
            {int(index) for index in (card.correct_option_indices or []) if isinstance(index, int) and index >= 0}
        )
        if not expected_indices and card.correct_option_index is not None:
            expected_indices = [card.correct_option_index]
        expected_blanks = {
            str(key): str(value).strip()
            for key, value in (card.fill_blank_answers or {}).items()
            if str(value).strip()
        }
        expected_sort_order = [int(index) for index in (card.correct_sort_order or []) if isinstance(index, int) and index >= 0]

        score = 0.0
        mismatches: list[str] = []
        correct = False
        keyword_fallback = False
        if answer_mode in {"single_choice", "true_false"}:
            correct = bool(expected_indices and selected_indices == expected_indices)
            score = 1.0 if correct else 0.0
            if not correct:
                mismatches.append("selected_option")
        elif answer_mode == "multiple_choice":
            expected_set, selected_set = set(expected_indices), set(selected_indices)
            if expected_set:
                score = len(expected_set & selected_set) / len(expected_set)
            correct = bool(expected_set and selected_set == expected_set)
            if selected_set - expected_set:
                mismatches.append("extra_options")
            if expected_set - selected_set:
                mismatches.append("missing_options")
        elif answer_mode == "sorting":
            if expected_sort_order:
                matched = sum(
                    expected == actual
                    for expected, actual in zip(expected_sort_order, submitted_sort_order, strict=False)
                )
                score = matched / len(expected_sort_order)
            correct = bool(expected_sort_order and submitted_sort_order == expected_sort_order)
            if not correct:
                mismatches.append("sort_order")
        elif answer_mode == "fill_blank" and expected_blanks:
            expected_values = [
                expected_blanks[key]
                for key in sorted(expected_blanks, key=lambda v: int(v) if v.isdigit() else v)
            ]
            submitted_values = [
                submitted_blanks[key]
                for key in sorted(submitted_blanks, key=lambda v: int(v) if v.isdigit() else v)
            ]
            if len(expected_values) == len(submitted_values):
                matched = sum(
                    re.sub(r"\s+", " ", expected.lower()) == re.sub(r"\s+", " ", actual.lower())
                    for expected, actual in zip(expected_values, submitted_values, strict=False)
                )
                score = matched / len(expected_values) if expected_values else 0.0
            correct = bool(expected_values and score == 1.0)
            if not correct:
                mismatches.append("fill_blank")
        elif card.expected_answer:
            expected = re.sub(r"\s+", " ", card.expected_answer.strip().lower())
            answer = re.sub(r"\s+", " ", answer_text.lower())
            exact = bool(answer and answer == expected)
            containment = bool(answer and (answer in expected or expected in answer))
            stop_words = {"a", "an", "and", "are", "for", "in", "is", "of", "on", "or", "the", "to", "use", "with"}
            expected_tokens = {
                token for token in re.split(r"[^a-z0-9]+", expected) if len(token) > 2 and token not in stop_words
            }
            answer_tokens = {
                token for token in re.split(r"[^a-z0-9]+", answer) if len(token) > 2 and token not in stop_words
            }
            overlap = len(expected_tokens & answer_tokens)
            overlap_threshold = max(3, (len(expected_tokens) + 1) // 2)
            conflicts = _text_answer_conflicts(expected, answer, expected_tokens, answer_tokens)
            correct = bool(
                exact
                or (
                    not conflicts
                    and (containment or (expected_tokens and overlap >= overlap_threshold))
                )
            )
            if not correct and card.dependency_key:
                keyword_fallback = card.dependency_key.replace("-", "") in answer.replace(" ", "")
                correct = keyword_fallback
            score = 1.0 if correct else 0.0
            if not correct and (_contains_cjk_answer_text(expected) or _contains_cjk_answer_text(answer)):
                coefficient = _cjk_answer_similarity(expected, answer)
                if coefficient >= _CJK_TEXT_CORRECT_THRESHOLD and not conflicts:
                    correct = True
                    score = coefficient
            if not correct:
                mismatches.append("text_answer")
        else:
            correct = False
            mismatches.append("missing_answer_key")

        if card.status == "active":
            self._memory.transition_card_status(
                workspace_id,
                card.card_id,
                "answered" if correct else "needs_primer",
                reason=(
                    "Flashcard answer submitted."
                    if correct
                    else "Flashcard answer was incorrect; keep the card for retry and reinforcement."
                ),
            )
            card = self._memory.get_card(workspace_id, card.card_id) or card

        detail = (
            "Flashcard answer matches the answer key."
            if correct
            else "Flashcard answer needs another pass against the answer key."
        )
        feedback: dict[str, Any] = {
            "kind": "flashcard_answer",
            "answer_mode": answer_mode,
            "correct": correct,
            "score": round(score, 3),
            "detail": detail,
            "retry_required": not correct,
            "recall_credited": not keyword_fallback,
            "mismatches": mismatches,
            "expected_option_indices": expected_indices,
            "selected_option_indices": selected_indices,
            "expected_sort_order": expected_sort_order,
            "submitted_sort_order": submitted_sort_order,
            "expected_fill_blank_answers": expected_blanks,
            "submitted_fill_blank_answers": submitted_blanks,
        }
        updated_card = card.model_copy(
            update={
                "last_feedback": feedback,
                "learner_answer": learner_answer,
                "learner_selected_option_indices": selected_indices,
                "learner_fill_blank_answers": submitted_blanks,
                "learner_sort_order": submitted_sort_order,
                "updated_at": self._memory._now().isoformat(),
            }
        )
        structured._training_cards[card.card_id] = updated_card
        card = updated_card

        if card.focus_area:
            structured.update_mastery(
                card.focus_area,
                delta=0.08 if correct else -0.02,
                confidence=0.72 if correct else 0.55,
                review_after_days=2 if correct else 1,
            )

        if card.dependency_key:
            dependency_key = _normalize_dependency_key(card.dependency_key)
            current = structured._dependency_mastery.get(dependency_key) or {}
            current_stage = str(current.get("mastery_stage") or "understood")
            next_stage = "recalled" if correct else current_stage
            if correct:
                structured.upsert_dependency_mastery(
                    dependency_key,
                    dependency_name=str(current.get("dependency_name") or dependency_key),
                    apis=list(current.get("apis") or []),
                    use_cases=list(current.get("use_cases") or []),
                    scenarios=list(current.get("scenarios") or []),
                    weakest_points=list(current.get("weakest_points") or []),
                    evidence=list(current.get("evidence") or []),
                    mastery_stage=next_stage,
                    mastery_stage_progress=self._ensure_stage_progress(
                        list(current.get("mastery_stage_progress") or []),
                        next_stage,
                    ),
                )
            else:
                structured.update_workspace(latest_flashcard_recovery_mode="flashcards")

        attempt = FlashcardAttempt(
            card_id=card.card_id,
            correct=correct,
            score=round(score, 3),
            detail=detail,
            learner_answer=learner_answer,
            selected_option_index=selected_option_index,
            selectedOptionIndices=selected_indices,
            fillBlankAnswers=submitted_blanks,
            sortOrder=submitted_sort_order,
            answer_mode=answer_mode,
            feedback=feedback,
            keyword_fallback=keyword_fallback,
            dependency_key=card.dependency_key,
            dependency_layer=card.dependency_layer,
            question_style=card.question_style,
            knowledge_type=card.knowledge_type,
            dependency_mastery=self._dependency_mastery_snapshots(structured),
        )
        structured._recent_flash_attempts.insert(0, attempt)
        structured._recent_flash_attempts = structured._recent_flash_attempts[:16]
        self._memory._persist_structured(workspace_id)
        _record_persisted_card_activity(
            self._memory,
            workspace_id,
            card,
            EVENT_PRACTICE_SUBMISSION_RECORDED,
            attempt.recorded_at,
        )
        return attempt

    def apply_review_queue_action(
        self,
        workspace_id: str,
        concept: str,
        action: str,
        *,
        scope: str = "single",
        focus_area: str = "",
        task_hint: str = "",
        note: str = "",
        batch_limit: int = 4,
    ) -> list[ReviewQueueAction]:
        structured = self._memory._structured_for(workspace_id)
        concept = concept.strip()
        concepts = [concept]
        if scope == "focus_area" and focus_area:
            concepts = [
                item.concept
                for item in structured._weaknesses.values()
                if item.last_seen_context == focus_area
            ][: max(1, min(batch_limit, 20))] or [concept]
        now = self._memory._now()
        outcomes = {
            "accept": "queued",
            "reset": "needs_more_practice",
            "snooze": "deferred",
            "skip": "dismissed",
            "done": "completed",
        }
        created: list[ReviewQueueAction] = []
        for entry_concept in concepts:
            deadline = None
            if action == "reset":
                structured.record_weakness(
                    entry_concept,
                    note or "Review queue signaled more practice is needed.",
                    severity=2,
                    review_after_days=0,
                    context=focus_area,
                )
                mastery = structured._mastery.get(entry_concept)
                if mastery is not None:
                    structured._mastery[entry_concept] = self._memory._process_mastery_again(mastery)
            elif action in {"snooze", "skip", "done"}:
                deadline = now + timedelta(days=1)
                mastery = structured._mastery.get(entry_concept)
                if mastery is not None:
                    structured._mastery[entry_concept] = replace(
                        mastery, next_review_at=deadline, due_date=deadline,
                    )
                weakness = structured._weaknesses.get(entry_concept)
                if weakness is not None:
                    structured._weaknesses[entry_concept] = replace(
                        weakness, next_review_at=deadline, updated_at=now,
                    )
            created.append(
                ReviewQueueAction(
                    entry_id=f"review-action-{uuid4().hex[:10]}",
                    concept=entry_concept,
                    action=action,
                    outcome=outcomes[action],
                    focus_area=focus_area,
                    task_hint=task_hint,
                    note=note,
                    scope=scope,
                    created_at=now.isoformat(),
                    next_review_at=deadline.isoformat() if deadline else "",
                )
            )
        structured._review_queue_actions.extend(created)
        if action in {"accept", "reset"}:
            structured.update_workspace(latest_training_submode="review_queue")
        self._memory._apply_review_queue_intervention(structured, action=action, now=now)
        self._memory._persist_structured(workspace_id)
        return created
