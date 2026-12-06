"""Flash deck, flashcard grading, theory drills, scenario labs, review artifacts, and dependency skill maps."""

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
    DependencySkillItemSnapshot,
    DependencySkillMapHistoryEntry,
    DependencySkillMapSnapshot,
    FlashcardAttempt,
    FlashDeckSnapshot,
    ReviewArtifactHistoryEntry,
    ReviewArtifactSnapshot,
    ReviewQueueAction,
    ScenarioLab,
    ScenarioLabHistoryEntry,
    TheoryDrillHistoryEntry,
    TheoryDrillQuestion,
    TheoryDrillSnapshot,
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


#: Free-text grading used to be polarity-blind: a negated or antonym answer that
#: reuses the key's vocabulary scored as a match, so "the cache must not be
#: invalidated" was credited as recall of "the cache must be invalidated".
#: These guards reject an answer whose polarity differs from the key's, without
#: penalising a paraphrase.
_NEGATION_TOKENS = frozenset(
    {"not", "never", "no", "none", "neither", "nor", "nothing", "nobody", "without", "cannot"}
)
#: Function words allowed between a negation marker and the term it governs, so
#: "must not be invalidated" negates "invalidated" while "don't forget to
#: invalidate" does not.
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
    """Whether the answer substitutes part of the key with a negated form.

    A pure insertion or deletion is not a polarity flip — learners routinely add
    a clause ("…，不要直接读库") — so only the differing middle is compared, and
    only when the key itself has text there.
    """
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


def theory_answer_matches(question: TheoryDrillQuestion, learner_answer: str) -> bool:
    """Compare the learner's explanation with the key. The prompt supplies no credit."""
    answer = " ".join(learner_answer.casefold().split())
    reference = " ".join(question.answer.casefold().split())
    prompt = " ".join(question.prompt.casefold().split())
    if not answer or not reference:
        return False
    if answer == reference:
        return True
    if answer.rstrip(" ?？.!。") == prompt.rstrip(" ?？.!。"):
        return False
    if _contains_cjk_answer_text(reference) and _contains_cjk_answer_text(answer):
        # Adjacent characters preserve word order and ignore spacing/punctuation.
        compact_key = re.sub(r"[^\w]+", "", reference)
        compact_answer = re.sub(r"[^\w]+", "", answer)
        if _cjk_negation_conflict(reference, answer):
            return False
        return _dice_coefficient(compact_key, compact_answer, size=2) >= _CJK_TEXT_CORRECT_THRESHOLD
    stop_words = {"and", "are", "for", "from", "the", "that", "this", "with"}
    def terms(text: str) -> set[str]:
        return {word for word in re.findall(r"[^\W_]+", text) if len(word) > 2} - stop_words

    key_terms = terms(reference)
    answer_terms = terms(answer)
    if _polarity_conflict(reference, answer, key_terms) or _antonym_conflict(key_terms, answer_terms):
        return False
    common = answer_terms & key_terms
    return bool(common - terms(prompt)) and len(common) >= max(2, (len(key_terms) + 1) // 2)


class DrillsAndLabsCoordinator:
    """Hosts flash decks, theory drills, scenario labs, review artifacts, and dependency skill maps."""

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
                if candidate not in normalized and _ORDERED_MASTERY_STAGES.index(candidate) < stage_index:
                    normalized.append(candidate)
            if stage not in normalized:
                normalized.append(stage)
        seen: set[str] = set()
        return [
            item
            for item in _ORDERED_MASTERY_STAGES
            if item in normalized and not (item in seen or seen.add(item))
        ]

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

    def _build_dependency_skill_map(
        self,
        structured: StructuredMemoryService,
        dependency: DependencyMasterySnapshot,
        *,
        previous: DependencySkillMapSnapshot | None = None,
        action: str = "derived",
        note: str = "",
    ) -> DependencySkillMapSnapshot:
        language = workspace_language(structured._workspace)

        def t(en: str, zh: str) -> str:
            return localized_memory_text(en, zh, language)

        items: list[DependencySkillItemSnapshot] = []
        apis = dependency.apis or []
        scenarios = dependency.scenarios or []
        weakest_text = " ".join(dependency.weakest_points).lower()
        evidence_text = " ".join(dependency.evidence).lower()
        primary_api = apis[0] if apis else ""
        primary_scenario = scenarios[0] if scenarios else ""

        for api in apis:
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-api-{api.lower()}",
                    label=t(f"API: {api}", f"API：{api}"),
                    layer="api",
                    related_api=api,
                    scenario=primary_scenario,
                    knowledge_type="engineering_concept",
                    question_style="short_answer",
                    verification_method=t(
                        f"Explain when {api} belongs before using it.",
                        f"先说明 {api} 什么时候该出现，再决定要不要用它。",
                    ),
                    hint_ladder=[
                        t(f"Name what problem {api} solves.", f"先说 {api} 解决了什么问题。"),
                        t("State the narrowest real scenario where it belongs.", "再说它最小、最真实的适用场景。"),
                    ],
                    priority=0.82,
                )
            )
        if scenarios:
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-scenario",
                    label=t("Minimum scenario", "最小场景"),
                    layer="scenario",
                    related_api=primary_api,
                    scenario=primary_scenario,
                    knowledge_type="scenario_judgment",
                    question_style="scenario_answer",
                    verification_method=t("Build one minimum scenario before widening scope.", "先做一个最小场景，再扩大范围。"),
                    hint_ladder=[
                        t("Keep exactly one boundary alive.", "只保留一个边界。"),
                        t("Verify one route or function before adding another branch.", "先验证一个 route 或 function，再加别的分支。"),
                    ],
                    priority=0.9,
                )
            )
        if apis:
            api_item_specs = [
                (
                    "parameter",
                    "parameter",
                    t(f"Parameter semantics: {primary_api}", f"参数语义：{primary_api}"),
                    "parameter_semantics",
                    "parameter_check",
                    t(f"Explain what gets passed into {primary_api} and why.", f"说明传入 {primary_api} 的是什么，以及为什么要这么传。"),
                    [
                        t("Describe the input boundary first.", "先说明输入边界。"),
                        t("Then explain what the dependency call contributes.", "再说明这次 dependency 调用贡献了什么。"),
                    ],
                    0.95 if "parameter" in weakest_text else 0.72,
                ),
                (
                    "return-value",
                    "return_value",
                    t(f"Return value semantics: {primary_api}", f"返回值语义：{primary_api}"),
                    "return_value_semantics",
                    "return_value_check",
                    t(f"State what {primary_api} returns into the caller boundary.", f"说清楚 {primary_api} 返回给调用方边界的是什么。"),
                    [
                        t("Name the output first.", "先说输出。"),
                        t("Then connect it back to the surrounding code path.", "再把它接回周围的 code path。"),
                    ],
                    0.94 if "return" in weakest_text else 0.7,
                ),
                (
                    "misuse",
                    "misuse",
                    t(f"Misuse check: {primary_api}", f"误用检查：{primary_api}"),
                    "misuse_correction",
                    "misuse_correction",
                    t(f"Name the smallest misuse risk around {primary_api} before coding.", f"先说出围绕 {primary_api} 最小的误用风险，再开始写代码。"),
                    [
                        t("Say what would be widened too early.", "先说什么会被过早扩大。"),
                        t("Then say the guardrail that keeps the slice minimal.", "再说哪条 guardrail 能把切片保持最小。"),
                    ],
                    0.92 if ("misuse" in weakest_text or "confuses" in weakest_text) else 0.68,
                ),
            ]
            for suffix, layer, label, ktype, qstyle, vmethod, hints, prio in api_item_specs:
                items.append(
                    DependencySkillItemSnapshot(
                        key=f"{dependency.dependency_key}-{suffix}",
                        label=label,
                        layer=layer,
                        related_api=primary_api,
                        scenario=primary_scenario,
                        knowledge_type=ktype,
                        question_style=qstyle,
                        verification_method=vmethod,
                        hint_ladder=hints,
                        priority=prio,
                    )
                )
        base_specs = [
            (
                "concept",
                "concept",
                t("Dependency selection", "依赖选择"),
                primary_scenario,
                "dependency_selection",
                "short_answer",
                t(
                    "Explain why this dependency belongs instead of a generic alternative.",
                    "说明为什么这里该用这个 dependency，而不是一个泛化替代。",
                ),
                [
                    t("State the concrete pressure first.", "先说具体压力点。"),
                    t("Then justify the dependency boundary.", "再说明这个 dependency 边界为什么成立。"),
                ],
                0.66,
            ),
            (
                "verification",
                "verification",
                t("Verification method", "验证方法"),
                primary_scenario,
                "verification_method",
                "short_answer",
                t(
                    "Name the smallest proof that the dependency behavior is correct.",
                    "说出能证明这个 dependency 行为正确的最小证据。",
                ),
                [
                    t("Start with one observable result.", "先从一个可观察结果开始。"),
                    t("Keep the proof tied to the boundary you changed.", "让证明紧扣你改动的那个边界。"),
                ],
                0.64 if evidence_text else 0.58,
            ),
            (
                "transfer",
                "transfer",
                t("Cross-context transfer", "跨场景迁移"),
                "cross_project_transfer",
                "cross_context_transfer",
                "scenario_answer",
                t(
                    "Describe how you would prove the same judgment in another project slice.",
                    "说明你会怎样在另一个 project slice 里证明同样的判断。",
                ),
                [
                    t("Keep the pattern the same.", "保持模式不变。"),
                    t("Change only the project context and restate the proof.", "只换 project context，再重述一次证明。"),
                ],
                0.62,
            ),
        ]
        for suffix, layer, label, scen, ktype, qstyle, vmethod, hints, prio in base_specs:
            items.append(
                DependencySkillItemSnapshot(
                    key=f"{dependency.dependency_key}-{suffix}",
                    label=label,
                    layer=layer,
                    related_api=primary_api,
                    scenario=scen,
                    knowledge_type=ktype,
                    question_style=qstyle,
                    verification_method=vmethod,
                    hint_ladder=hints,
                    priority=prio,
                )
            )
        top_review_items = sorted(items, key=lambda item: item.priority, reverse=True)[:4]
        covered_layers = sorted({item.layer for item in items if item.layer})
        priority_summary = (
            t(
                f"Review {top_review_items[0].label} before widening scope.",
                f"先复习 {top_review_items[0].label} 再扩大范围。",
            )
            if top_review_items
            else t("Review the smallest missing dependency skill first.", "先复习最小的缺失 dependency skill。")
        )
        return DependencySkillMapSnapshot(
            dependency_key=dependency.dependency_key,
            dependency_name=dependency.dependency_name,
            version=(
                previous.version + 1
                if previous and action != "derived"
                else previous.version if previous else 1
            ),
            covered_layers=covered_layers,
            items=items,
            top_review_items=top_review_items,
            priority_summary=priority_summary,
            project_first_cut=(
                scenarios[0]
                if scenarios
                else t(
                    f"Build one minimum {dependency.dependency_name or dependency.dependency_key} slice first.",
                    f"先做一个最小的 {dependency.dependency_name or dependency.dependency_key} 切片。",
                )
            ),
            suggested_scenario_lab=(
                scenarios[:2]
                or [
                    t(
                        f"Build one minimal {dependency.dependency_name or dependency.dependency_key} scenario.",
                        f"先做一个最小的 {dependency.dependency_name or dependency.dependency_key} 场景。",
                    )
                ]
            ),
            last_action=action or "derived",
            last_action_note=note,
            updated_at=self._memory._now().isoformat(),
        )

    def _sync_dependency_training_views(self, structured: StructuredMemoryService) -> None:
        synced: dict[str, DependencySkillMapSnapshot] = {}
        for dependency in self._dependency_mastery_snapshots(structured):
            previous = structured._dependency_skill_maps.get(dependency.dependency_key)
            if previous and previous.last_action != "derived":
                synced[dependency.dependency_key] = previous
            else:
                synced[dependency.dependency_key] = self._build_dependency_skill_map(
                    structured,
                    dependency,
                    previous=previous,
                )
        structured._dependency_skill_maps = synced
        if structured._dependency_mastery:
            dependency_keys = set(structured._dependency_skill_maps.keys())
            flash_deck_keys = {
                str(item.dependency_key or "").strip().lower()
                for item in (structured._flash_deck.cards if structured._flash_deck else [])
                if str(item.dependency_key or "").strip()
            }
            theory_drill_keys = {
                str(item or "").strip().lower()
                for item in (structured._theory_drill.dependency_keys if structured._theory_drill else [])
                if str(item or "").strip()
            }
            if structured._flash_deck is None or (flash_deck_keys and flash_deck_keys != dependency_keys):
                structured._flash_deck = self._build_flash_deck_snapshot(structured)
            if structured._theory_drill is None or (theory_drill_keys and theory_drill_keys != dependency_keys):
                structured._theory_drill = self._build_theory_drill_snapshot(structured)

    def _build_flash_deck_snapshot(self, structured: StructuredMemoryService) -> FlashDeckSnapshot:
        language = workspace_language(structured._workspace)

        def t(en: str, zh: str) -> str:
            return localized_memory_text(en, zh, language)

        cards: list[TrainingCardCandidateSnapshot] = []
        for dependency_key, skill_map in structured._dependency_skill_maps.items():
            dependency_name = skill_map.dependency_name or dependency_key
            for index, item in enumerate(skill_map.items):
                en_lbl, zh_lbl = _FLASH_LAYER_LABELS.get(item.layer, ("skill", "技能"))
                layer_label = t(en_lbl, zh_lbl)
                target = item.related_api or dependency_name
                if item.layer in _FLASH_LAYER_PROMPTS:
                    q_en, q_zh, a_en, a_zh = _FLASH_LAYER_PROMPTS[item.layer]
                    question = t(q_en, q_zh).format(target=target, dep=dependency_name)
                    expected_answer = t(a_en, a_zh)
                else:
                    question = t(
                        f"What should you verify about {dependency_name} next?",
                        f"下一步你最该验证 {dependency_name} 的哪一点？",
                    )
                    expected_answer = t(
                        "Give the smallest truthful explanation and one concrete proof.",
                        "给出最小但真实的解释，再补一个具体证据。",
                    )
                card = TrainingCardCandidateSnapshot(
                    card_id=f"skill-{dependency_key}-{item.layer}-{index}",
                    card_type="flash",
                    title=t(
                        f"Flash: {dependency_name} {item.layer or 'skill'}",
                        f"闪记卡：{dependency_name} {layer_label}",
                    ),
                    status="active",
                    created_from="dependency_mastery",
                    why_now=skill_map.priority_summary,
                    focus_area=skill_map.priority_summary,
                    target_skill=dependency_name,
                    knowledge_type=item.knowledge_type,
                    question=question,
                    answer_mode="text",
                    expected_answer=expected_answer,
                    hint_ladder=list(
                        item.hint_ladder
                        or [t("State the boundary first.", "先把边界说清楚。"), t("Then name the proof.", "再把证据说出来。")]
                    ),
                    common_mistakes=[t("Widening scope before stating the boundary.", "还没说明边界，就先把范围放大了。")],
                    feedback={
                        "correct": t("Good. The dependency explanation stayed grounded.", "很好，这次对依赖的解释是贴着真实边界的。"),
                        "incorrect": t(
                            "Return to the smallest boundary and explain the meaning before coding.",
                            "先回到最小边界，把含义说清楚，再决定要不要动手写代码。",
                        ),
                    },
                    dependency_key=dependency_key,
                    dependency_layer=item.layer,
                    question_style=item.question_style,
                    verification_method=item.verification_method,
                )
                cards.append(card)
                structured._training_cards[card.card_id] = card

            fallback_card = TrainingCardCandidateSnapshot(
                card_id=f"skill-{dependency_key}-fallback",
                card_type="flash",
                title=t(f"Flash: {dependency_name} scenario judgment", f"闪记卡：{dependency_name} 场景判断"),
                status="active",
                created_from="dependency_mastery",
                why_now=skill_map.priority_summary,
                focus_area=skill_map.priority_summary,
                target_skill=dependency_name,
                knowledge_type="scenario_judgment",
                question=t(
                    f"What is the smallest scenario that proves {dependency_name} belongs here?",
                    f"什么样的最小场景可以证明 {dependency_name} 应该放在这里？",
                ),
                answer_mode="text",
                expected_answer=t(
                    "State the minimum scenario, the dependency boundary, and one proof the behavior is correct.",
                    "先说最小场景、依赖边界，再补一个证明行为正确的证据。",
                ),
                hint_ladder=[
                    t("Name the scenario before the abstraction.", "先讲场景，再讲抽象。"),
                    t("Keep the slice to one boundary and one proof.", "只保留一条边界和一个证据。"),
                ],
                common_mistakes=[t("Naming the dependency without naming the real pressure first.", "先说依赖名字，却没有先说真实压力。")],
                feedback={
                    "correct": t("Good. The scenario stayed concrete.", "很好，这个场景保持得很具体。"),
                    "incorrect": t(
                        "Return to the concrete pressure before naming the dependency again.",
                        "先回到具体压力，再重新判断这项依赖。",
                    ),
                },
                dependency_key=dependency_key,
                dependency_layer="",
                question_style="scenario_answer",
                verification_method=t("Prove the same judgment in one minimum scenario.", "用一个最小场景证明这次判断依然成立。"),
            )
            cards.append(fallback_card)
            structured._training_cards[fallback_card.card_id] = fallback_card

        return FlashDeckSnapshot(
            id=f"flash-{uuid4().hex[:10]}",
            title=t("Dependency mastery flash deck", "dependency mastery 闪记卡组"),
            focus_area=t("dependency mastery", "dependency mastery"),
            cards=cards,
        )

    def _build_theory_drill_snapshot(self, structured: StructuredMemoryService) -> TheoryDrillSnapshot | None:
        language = workspace_language(structured._workspace)

        def t(en: str, zh: str) -> str:
            return localized_memory_text(en, zh, language)

        if not structured._dependency_skill_maps:
            return None
        questions: list[TheoryDrillQuestion] = []
        dependency_keys = list(structured._dependency_skill_maps.keys())
        for dependency_key, skill_map in structured._dependency_skill_maps.items():
            for index, item in enumerate(skill_map.items[:6]):
                # A saved project scenario can be recalled against an actual
                # reference. Explanations of API behavior need coach feedback.
                reference = item.scenario.strip() if item.layer == "scenario" else ""
                prompt = item.verification_method or item.label
                if reference:
                    name = skill_map.dependency_name or dependency_key
                    prompt = t(f"What example did we record for {name}?", f"我们为 {name} 记录过什么使用场景？")
                questions.append(
                    TheoryDrillQuestion(
                        id=f"theory-{dependency_key}-{item.layer}-{index}",
                        prompt=prompt,
                        grading_mode="reference" if reference else "coach_review",
                        answer=reference,
                        explanation=skill_map.priority_summary,
                        dependency_key=dependency_key,
                        dependency_layer=item.layer,
                        knowledge_type=item.knowledge_type,
                        question_style=item.question_style,
                    )
                )
        if not questions:
            return None
        return TheoryDrillSnapshot(
            id=f"theory-{uuid4().hex[:10]}",
            title=t("Theory drill: dependency mastery", "理论演练：dependency mastery"),
            focus_area=t("dependency mastery", "dependency mastery"),
            status="ready",
            summary=t("Rebuild the dependency judgment before widening scope.", "先重新建立对 dependency 的判断，再扩大范围。"),
            success_signal=t("The learner can explain the dependency boundary without bluffing.", "学习者能不靠猜测地讲清 dependency 边界。"),
            return_with=t("Return with the smallest explanation and one concrete proof.", "带着最小解释和一个具体证据回来。"),
            questions=questions,
            dependency_keys=dependency_keys,
        )

    def build_flash_deck(self, workspace_id: str) -> FlashDeckSnapshot:
        structured = self._memory._structured_for(workspace_id)
        self._sync_dependency_training_views(structured)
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
        self._sync_dependency_training_views(structured)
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
        dependency_history: list[DependencySkillMapHistoryEntry] = []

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
            conflicts = _text_answer_conflicts(
                expected, answer, expected_tokens, answer_tokens
            )
            correct = bool(
                exact
                or (
                    not conflicts
                    and (containment or (expected_tokens and overlap >= overlap_threshold))
                )
            )
            if not correct and card.dependency_key:
                # Dependency cards ask an open question whose key is a rubric, so the
                # dependency name is the only thing a free-text answer can match. The
                # route keeps such a pass out of recall evidence.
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
                self._sync_dependency_training_views(structured)
                current_map = structured._dependency_skill_maps.get(dependency_key)
                focus_item = next(
                    (
                        item
                        for item in (current_map.top_review_items if current_map else [])
                        if item.layer == card.dependency_layer
                    ),
                    None,
                ) or (current_map.top_review_items[0] if current_map and current_map.top_review_items else None)
                if current_map is not None and focus_item is not None:
                    entry = DependencySkillMapHistoryEntry(
                        entry_id=f"hist-{uuid4().hex[:10]}",
                        dependency_key=dependency_key,
                        action="flash_retry",
                        version=current_map.version,
                        focus_item_key=focus_item.key,
                        focus_label=focus_item.label,
                        note="Flashcard answer showed the dependency layer is still unstable.",
                        before_snapshot=current_map.model_dump(mode="json"),
                        after_snapshot=current_map.model_dump(mode="json"),
                        after_summary=current_map.priority_summary,
                    )
                    structured._dependency_skill_map_history.append(entry)
                    dependency_history = [entry]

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
            dependency_skill_map_history=dependency_history,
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

    def build_scenario_lab(self, workspace_id: str) -> ScenarioLab | None:
        structured = self._memory._structured_for(workspace_id)
        self._sync_dependency_training_views(structured)
        dependency_items = self._dependency_mastery_snapshots(structured)
        if not dependency_items:
            return None
        primary = dependency_items[0]
        workspace = structured._workspace
        scenario_lab = ScenarioLab(
            id=f"scenario-{uuid4().hex[:10]}",
            title=f"Scenario lab: {workspace.get('latest_learning_focus_area') or primary.dependency_name or primary.dependency_key}",
            focus_area=str(workspace.get("latest_learning_focus_area") or primary.dependency_name or primary.dependency_key),
            status="ready",
            summary=str(workspace.get("latest_learning_blocker") or "Rebuild the dependency judgment in one minimum scenario."),
            success_signal=str(
                workspace.get("latest_turn_success_signal")
                or "The minimum scenario proves the dependency behavior without widening scope."
            ),
            learner_deliverables=[
                str(workspace.get("latest_turn_expected_artifact") or "One minimum implementation artifact."),
            ],
            verification_steps=list(workspace.get("latest_turn_coach_checks") or ["Verify the boundary before widening scope."]),
            migrate_back_guidance=[
                str(workspace.get("latest_turn_after_try") or "Bring back the proof before migrating into the main project."),
                str(workspace.get("latest_turn_teach_back_prompt") or "Teach back why the dependency belongs."),
            ],
            dependency_keys=[primary.dependency_key],
            related_apis=list(primary.apis[:3]),
            minimum_environment=[
                "One isolated file, route, or function boundary.",
                "Exactly one dependency judgment under test.",
            ],
            last_action="created",
            version=1,
        )
        structured._scenario_lab = scenario_lab
        structured._scenario_lab_history.append(
            ScenarioLabHistoryEntry(
                entry_id=f"hist-{uuid4().hex[:10]}",
                scenario_lab_id=scenario_lab.id,
                action="created",
                version=1,
                note="Created from current dependency mastery and workspace signals.",
                before_snapshot={},
                after_snapshot=scenario_lab.model_dump(mode="json"),
            )
        )
        structured.update_workspace(latest_training_submode="practice")
        self._memory._persist_structured(workspace_id)
        return scenario_lab

    def apply_scenario_lab_action(
        self,
        workspace_id: str,
        scenario_lab_id: str,
        action: str,
        note: str = "",
        review_outcome: str = "",
        *,
        verified_by_evaluator: bool = False,
        verification_source: str = "",
    ) -> tuple[ScenarioLab | None, list[ScenarioLabHistoryEntry]]:
        structured = self._memory._structured_for(workspace_id)
        scenario_lab = structured._scenario_lab
        if scenario_lab is None or scenario_lab.id != scenario_lab_id:
            return None, []
        if action == "complete":
            if scenario_lab.status != "in_progress":
                raise ValueError("Start the current scenario lab before completing it.")
            if not verified_by_evaluator or not verification_source.strip():
                raise ValueError(
                    "Scenario lab completion needs server-side verification. Run a Trainer evaluation, then refresh this lab."
                )
        status_map = {"start": "in_progress", "complete": "completed", "archive": "archived"}
        history_action = {"start": "started", "complete": "completed", "archive": "archived"}.get(action, action)
        updated = scenario_lab.model_copy(
            update={
                "status": status_map.get(action, scenario_lab.status),
                "last_action": action,
                "review_outcome": review_outcome or scenario_lab.review_outcome,
                "version": scenario_lab.version + 1,
                "updated_at": self._memory._now().isoformat(),
            }
        )
        structured._scenario_lab = updated
        structured._scenario_lab_history.append(
            ScenarioLabHistoryEntry(
                entry_id=f"hist-{uuid4().hex[:10]}",
                scenario_lab_id=updated.id,
                action=history_action,
                version=updated.version,
                note=note,
                before_snapshot=scenario_lab.model_dump(mode="json"),
                after_snapshot=updated.model_dump(mode="json"),
            )
        )
        structured.update_workspace(latest_training_submode="practice")
        if action == "complete":
            self._memory.record_learning_outcome(
                workspace_id=workspace_id,
                concepts=updated.dependency_keys or [updated.focus_area],
                outcome="tests_passed",
                summary=note or "Scenario lab completed.",
                focus_area=updated.focus_area,
                scenario="scenario_lab",
                verified_result=review_outcome or updated.success_signal,
                verified_by_evaluator=True,
            )
            artifact = ReviewArtifactSnapshot(
                id=f"review-{uuid4().hex[:10]}",
                title=f"Review artifact: {updated.focus_area}",
                focus_area=updated.focus_area,
                source="scenario_lab",
                status="resolved",
                summary=note or updated.summary,
                root_cause=updated.summary,
                guardrail="Keep the same minimum boundary when migrating back.",
                next_self_implementation_rule="Migrate the same proven slice back into the project without widening scope.",
                recommended_recovery_mode="review",
                recommended_actions=["Move the same proven slice back into the project."],
                verified_result=review_outcome or updated.success_signal,
                last_action="resolved",
                version=1,
                metadata={"verification_source": verification_source.strip()},
            )
            structured._review_artifact = artifact
            structured._review_artifact_history.append(
                ReviewArtifactHistoryEntry(
                    entry_id=f"hist-{uuid4().hex[:10]}",
                    review_artifact_id=artifact.id,
                    action="resolved",
                    version=artifact.version,
                    note="Created from completed scenario lab.",
                    before_snapshot={},
                    after_snapshot=artifact.model_dump(mode="json"),
                )
            )
        self._memory._persist_structured(workspace_id)
        return updated, list(
            reversed([item for item in structured._scenario_lab_history if item.scenario_lab_id == updated.id])
        )

    def _restore_singleton_history(
        self,
        workspace_id: str,
        *,
        current_attr: str,
        history_attr: str,
        id_field: str,
        target_id: str,
        history_entry_id: str,
        history_version: int,
        snapshot_cls: Any,
        history_cls: Any,
        note: str,
        submode: str,
        scenario: str | None = None,
        prefer_before: bool = True,
    ) -> tuple[Any, list[Any]]:
        structured = self._memory._structured_for(workspace_id)
        current = getattr(structured, current_attr)
        history = getattr(structured, history_attr)
        target = next(
            (
                item
                for item in history
                if getattr(item, id_field) == target_id
                and item.entry_id == history_entry_id
                and item.version == history_version
            ),
            None,
        )
        if current is None or target is None:
            return None, []
        source_payload = (target.before_snapshot or target.after_snapshot) if prefer_before else target.after_snapshot
        restored = snapshot_cls.model_validate(source_payload).model_copy(
            update={
                "version": current.version + 1,
                "last_action": "restore_history",
                "updated_at": self._memory._now().isoformat(),
            }
        )
        setattr(structured, current_attr, restored)
        history.append(
            history_cls(
                **{
                    "entry_id": f"hist-{uuid4().hex[:10]}",
                    id_field: restored.id,
                    "action": "restore_history",
                    "version": restored.version,
                    "note": note,
                    "before_snapshot": current.model_dump(mode="json"),
                    "after_snapshot": restored.model_dump(mode="json"),
                }
            )
        )
        ws_updates: dict[str, Any] = {"latest_training_submode": submode}
        if scenario is not None:
            ws_updates["latest_learning_scenario"] = scenario
        structured.update_workspace(**ws_updates)
        self._memory._persist_structured(workspace_id)
        return restored, list(reversed([item for item in history if getattr(item, id_field) == restored.id]))

    def restore_scenario_lab_history(
        self,
        workspace_id: str,
        scenario_lab_id: str,
        history_entry_id: str,
        history_version: int,
        note: str = "",
    ) -> tuple[ScenarioLab | None, list[ScenarioLabHistoryEntry]]:
        return self._restore_singleton_history(
            workspace_id,
            current_attr="_scenario_lab",
            history_attr="_scenario_lab_history",
            id_field="scenario_lab_id",
            target_id=scenario_lab_id,
            history_entry_id=history_entry_id,
            history_version=history_version,
            snapshot_cls=ScenarioLab,
            history_cls=ScenarioLabHistoryEntry,
            note=note,
            submode="practice",
        )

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
        previous = structured._review_artifact
        same_review = bool(previous and previous.source == "review_queue" and previous.focus_area == concept)
        if action == "accept" or (action == "reset" and same_review):
            language = workspace_language(structured._workspace)
            artifact = (
                previous
                if same_review
                else ReviewArtifactSnapshot(
                    id=f"review-{uuid4().hex[:10]}",
                    title=localized_memory_text(f"Review: {concept}", f"复习：{concept}", language),
                    focus_area=concept,
                    source="review_queue",
                    status="active",
                    summary=task_hint or note or localized_memory_text(
                        f"Recall {concept} before the next attempt.",
                        f"先回忆「{concept}」，再核对答案。",
                        language,
                    ),
                    root_cause=note or localized_memory_text(
                        f"Explain the boundary of {concept}.",
                        f"解释「{concept}」的边界。",
                        language,
                    ),
                    guardrail=localized_memory_text(
                        "Recall first, then check one small example.",
                        "先回忆，再用一个小例子核对答案。",
                        language,
                    ),
                    next_self_implementation_rule=task_hint or localized_memory_text(
                        "Explain the rule without looking at your notes.",
                        "不看笔记，用一句话解释这条规则。",
                        language,
                    ),
                    recommended_recovery_mode="review_queue",
                    recommended_actions=[task_hint] if task_hint else [],
                    last_action="reviewed",
                    version=1,
                )
            )
            assert artifact is not None
            if same_review:
                artifact = artifact.model_copy(
                    update={
                        "status": "active",
                        "summary": task_hint or note or artifact.summary,
                        "root_cause": note or artifact.root_cause,
                        "last_action": "reviewed",
                        **(
                            {"verified_result": "", "blocker": "", "partial_progress": ""}
                            if artifact.status != "active"
                            else {}
                        ),
                        "version": artifact.version + 1,
                        "updated_at": now.isoformat(),
                    }
                )
            structured._review_artifact = artifact
            structured._review_artifact_history.append(
                ReviewArtifactHistoryEntry(
                    entry_id=f"hist-{uuid4().hex[:10]}",
                    review_artifact_id=artifact.id,
                    action="reviewed",
                    version=artifact.version,
                    note=note,
                    before_snapshot=previous.model_dump(mode="json") if same_review and previous else {},
                    after_snapshot=artifact.model_dump(mode="json"),
                )
            )
            structured.update_workspace(latest_training_submode="review_queue")
        elif action == "done" and previous and previous.focus_area in concepts:
            structured._review_artifact = previous.model_copy(
                update={
                    "status": "resolved",
                    "last_action": "resolved",
                    "version": previous.version + 1,
                    "updated_at": now.isoformat(),
                }
            )
            structured._review_artifact_history.append(
                ReviewArtifactHistoryEntry(
                    entry_id=f"hist-{uuid4().hex[:10]}",
                    review_artifact_id=previous.id,
                    action="resolved",
                    version=previous.version + 1,
                    note=note,
                    before_snapshot=previous.model_dump(mode="json"),
                    after_snapshot=structured._review_artifact.model_dump(mode="json"),
                )
            )
        self._memory._apply_review_queue_intervention(structured, action=action, now=now)
        self._memory._persist_structured(workspace_id)
        return created

    def apply_review_artifact_action(
        self,
        workspace_id: str,
        review_artifact_id: str,
        action: str,
        note: str = "",
        edit_patch: dict[str, Any] | None = None,
    ) -> tuple[ReviewArtifactSnapshot | None, list[ReviewArtifactHistoryEntry]]:
        structured = self._memory._structured_for(workspace_id)
        artifact = structured._review_artifact
        if artifact is None or artifact.id != review_artifact_id:
            return None, []
        now = self._memory._now()
        update_payload: dict[str, Any] = {
            "version": artifact.version + 1,
            "last_action": action,
            "updated_at": now.isoformat(),
        }
        if action in {"reviewed", "reopened"}:
            update_payload["status"] = "active"
        elif action == "resolved":
            update_payload.update(
                {"status": "resolved", "verified_result": artifact.verified_result or note, "blocker": "", "partial_progress": ""}
            )
        elif action == "archived":
            update_payload["status"] = "archived"
        elif action == "updated" and edit_patch:
            update_payload.update(edit_patch)
            update_payload["status"] = artifact.status
        updated = artifact.model_copy(update=update_payload)
        structured._review_artifact = updated
        if action == "resolved" and updated.focus_area:
            next_review_at = now + timedelta(days=2)
            weakness = structured._weaknesses.get(updated.focus_area)
            if weakness is not None:
                structured._weaknesses[updated.focus_area] = replace(
                    weakness,
                    updated_at=now,
                    next_review_at=next_review_at,
                )
            structured._review_queue_actions.append(
                ReviewQueueAction(
                    concept=updated.focus_area,
                    action="done",
                    outcome="completed",
                    note=note,
                    created_at=now.isoformat(),
                    next_review_at=next_review_at.isoformat(),
                )
            )
        structured._review_artifact_history.append(
            ReviewArtifactHistoryEntry(
                entry_id=f"hist-{uuid4().hex[:10]}",
                review_artifact_id=updated.id,
                action=action,
                version=updated.version,
                note=note,
                before_snapshot=artifact.model_dump(mode="json"),
                after_snapshot=updated.model_dump(mode="json"),
            )
        )
        structured.update_workspace(
            latest_training_submode="review" if action in {"reviewed", "resolved", "reopened", "updated"} else "review_queue",
            latest_learning_followup=updated.next_self_implementation_rule,
            latest_learning_verified_result=updated.verified_result,
        )
        self._memory._persist_structured(workspace_id)
        return updated, list(
            reversed([item for item in structured._review_artifact_history if item.review_artifact_id == updated.id])
        )

    def restore_review_artifact_history(
        self,
        workspace_id: str,
        review_artifact_id: str,
        history_entry_id: str,
        history_version: int,
        note: str = "",
    ) -> tuple[ReviewArtifactSnapshot | None, list[ReviewArtifactHistoryEntry]]:
        return self._restore_singleton_history(
            workspace_id,
            current_attr="_review_artifact",
            history_attr="_review_artifact_history",
            id_field="review_artifact_id",
            target_id=review_artifact_id,
            history_entry_id=history_entry_id,
            history_version=history_version,
            snapshot_cls=ReviewArtifactSnapshot,
            history_cls=ReviewArtifactHistoryEntry,
            note=note,
            submode="review",
            prefer_before=False,
        )

    def apply_theory_drill_action(
        self,
        workspace_id: str,
        theory_drill_id: str,
        action: str,
        note: str = "",
    ) -> tuple[TheoryDrillSnapshot | None, list[TheoryDrillHistoryEntry]]:
        structured = self._memory._structured_for(workspace_id)
        self._sync_dependency_training_views(structured)
        if structured._theory_drill is None:
            structured._theory_drill = self._build_theory_drill_snapshot(structured)
        theory_drill = structured._theory_drill
        if theory_drill is None or theory_drill.id != theory_drill_id:
            return None, []
        status_map = {"archive": "archived", "reopen": "in_progress"}
        history_action = {"archive": "archived", "reopen": "reopened"}.get(action, action)
        updated = theory_drill.model_copy(
            update={
                "status": status_map.get(action, theory_drill.status),
                "last_action": history_action,
                "version": theory_drill.version + 1,
                "updated_at": self._memory._now().isoformat(),
            }
        )
        structured._theory_drill = updated
        structured._theory_drill_history.append(
            TheoryDrillHistoryEntry(
                entry_id=f"hist-{uuid4().hex[:10]}",
                theory_drill_id=updated.id,
                action=history_action,
                version=updated.version,
                note=note,
                before_snapshot=theory_drill.model_dump(mode="json"),
                after_snapshot=updated.model_dump(mode="json"),
            )
        )
        structured.update_workspace(latest_training_submode="review", latest_learning_scenario="theory_drill")
        self._memory._persist_structured(workspace_id)
        return updated, list(
            reversed([item for item in structured._theory_drill_history if item.theory_drill_id == updated.id])
        )

    def restore_theory_drill_history(
        self,
        workspace_id: str,
        theory_drill_id: str,
        history_entry_id: str,
        history_version: int,
        note: str = "",
    ) -> tuple[TheoryDrillSnapshot | None, list[TheoryDrillHistoryEntry]]:
        return self._restore_singleton_history(
            workspace_id,
            current_attr="_theory_drill",
            history_attr="_theory_drill_history",
            id_field="theory_drill_id",
            target_id=theory_drill_id,
            history_entry_id=history_entry_id,
            history_version=history_version,
            snapshot_cls=TheoryDrillSnapshot,
            history_cls=TheoryDrillHistoryEntry,
            note=note,
            submode="review",
            scenario="theory_drill",
        )

    def apply_dependency_skill_map_action(
        self,
        workspace_id: str,
        *,
        dependency_key: str,
        action: str,
        note: str = "",
        focus_item_key: str = "",
        related_api: str = "",
        scenario: str = "",
        verified_result: str = "",
        transfer_source_workspace_id: str = "",
        transfer_target_workspace_id: str = "",
        transfer_source_context: str = "",
        transfer_target_context: str = "",
        transfer_evidence_summary: str = "",
        verified_by_evaluator: bool = False,
        verification_source: str = "",
    ) -> tuple[list[DependencySkillMapSnapshot], list[DependencySkillMapHistoryEntry], ScenarioLab | None]:
        structured = self._memory._structured_for(workspace_id)
        action = action.strip()
        trusted_verification_source = verification_source.strip()
        if action in {"mark_practiced", "mark_applied", "mark_transferable"}:
            if not verified_by_evaluator or not trusted_verification_source:
                raise ValueError(
                    "Trainer needs current-file verification before it can update dependency mastery."
                )
        trusted_verified_result = verified_result.strip() if verified_by_evaluator else ""
        normalized_key = _normalize_dependency_key(dependency_key)
        if normalized_key not in structured._dependency_mastery:
            raise HTTPException(
                status_code=404,
                detail="Dependency skill map not found. Refresh Training to load the current map.",
            )
        had_current_map = normalized_key in structured._dependency_skill_maps
        self._sync_dependency_training_views(structured)
        dependency = next(
            (item for item in self._dependency_mastery_snapshots(structured) if item.dependency_key == normalized_key),
            None,
        )
        current_map = structured._dependency_skill_maps.get(normalized_key)
        if dependency is None or current_map is None:
            raise HTTPException(
                status_code=409,
                detail="Dependency skill map is no longer current. Refresh Training and try again.",
            )
        current_payload = structured._dependency_mastery.get(normalized_key) or {}
        current_stage = str(current_payload.get("mastery_stage") or "understood")
        next_stage = current_stage
        progress = list(current_payload.get("mastery_stage_progress") or [])
        blocked_reason = str(current_payload.get("latest_transfer_blocked_reason") or "")
        transfer_evidence_id = str(current_payload.get("latest_transfer_evidence_id") or "")
        transfer_evidence_note = str(current_payload.get("latest_transfer_evidence_summary") or "")
        if action == "mark_practiced":
            next_stage = self._preserve_highest_mastery_stage(current_stage, "practiced")
            progress = self._ensure_stage_progress(progress, next_stage)
            blocked_reason = ""
        elif action == "mark_applied":
            next_stage = self._preserve_highest_mastery_stage(current_stage, "applied")
            progress = self._ensure_stage_progress(progress, next_stage)
            blocked_reason = ""
        elif action == "mark_transferable":
            if transfer_source_workspace_id and transfer_target_workspace_id and transfer_evidence_summary:
                next_stage = self._preserve_highest_mastery_stage(current_stage, "transferable")
                progress = self._ensure_stage_progress(progress, next_stage)
                blocked_reason = ""
                transfer_evidence_id = transfer_evidence_id or f"transfer-{uuid4().hex[:10]}"
                transfer_evidence_note = transfer_evidence_summary
            else:
                next_stage = self._preserve_highest_mastery_stage(current_stage, "applied")
                progress = self._ensure_stage_progress(progress, next_stage)
                blocked_reason = "Transferable mastery needs explicit cross-project migration evidence."
        structured.upsert_dependency_mastery(
            normalized_key,
            dependency_name=dependency.dependency_name,
            apis=list(dependency.apis),
            use_cases=list(dependency.use_cases),
            scenarios=list(dependency.scenarios),
            weakest_points=list(dependency.weakest_points),
            evidence=list(dependency.evidence),
            mastery_stage=next_stage,
            mastery_stage_progress=progress,
            latest_transfer_blocked_reason=blocked_reason,
            latest_transfer_evidence_id=transfer_evidence_id,
            latest_transfer_evidence_summary=transfer_evidence_note,
            latest_transfer_source_workspace_id=transfer_source_workspace_id,
            latest_transfer_target_workspace_id=transfer_target_workspace_id,
            latest_transfer_source_context=transfer_source_context,
            latest_transfer_target_context=transfer_target_context,
        )
        refreshed_dependency = next(
            (item for item in self._dependency_mastery_snapshots(structured) if item.dependency_key == normalized_key),
            dependency,
        )
        updated_map = self._build_dependency_skill_map(
            structured,
            refreshed_dependency,
            previous=current_map if had_current_map else None,
            action=action,
            note=note,
        )
        structured._dependency_skill_maps[normalized_key] = updated_map
        focus_item = next((item for item in updated_map.items if item.key == focus_item_key), None) or (
            updated_map.top_review_items[0] if updated_map.top_review_items else None
        )
        structured._dependency_skill_map_history.append(
            DependencySkillMapHistoryEntry(
                entry_id=f"hist-{uuid4().hex[:10]}",
                dependency_key=normalized_key,
                action=action,
                version=updated_map.version,
                focus_item_key=focus_item.key if focus_item else focus_item_key,
                focus_label=focus_item.label if focus_item else "",
                note=note,
                before_snapshot=current_map.model_dump(mode="json"),
                after_snapshot=updated_map.model_dump(mode="json"),
                after_summary=updated_map.priority_summary,
            )
        )
        structured.update_workspace(
            latest_learning_followup=note or updated_map.project_first_cut,
            latest_learning_verified_result=(
                trusted_verified_result
                or str(structured._workspace.get("latest_learning_verified_result") or "")
            ),
            latest_training_submode="practice",
        )
        scenario_lab = self.build_scenario_lab(workspace_id)
        self._memory._persist_structured(workspace_id)
        return (
            list(structured._dependency_skill_maps.values()),
            list(reversed(structured._dependency_skill_map_history)),
            scenario_lab,
        )

    def restore_dependency_skill_map_history(
        self,
        workspace_id: str,
        *,
        dependency_key: str,
        history_entry_id: str,
        note: str = "",
    ) -> tuple[list[DependencySkillMapSnapshot], list[DependencySkillMapHistoryEntry]]:
        structured = self._memory._structured_for(workspace_id)
        normalized_key = _normalize_dependency_key(dependency_key)
        current_map = structured._dependency_skill_maps.get(normalized_key)
        target = next(
            (
                item
                for item in structured._dependency_skill_map_history
                if item.dependency_key == normalized_key and item.entry_id == history_entry_id
            ),
            None,
        )
        if current_map is None or target is None:
            return [], []
        restored = DependencySkillMapSnapshot.model_validate(
            target.before_snapshot or target.after_snapshot
        ).model_copy(
            update={
                "version": current_map.version + 1,
                "last_action": "restore_history",
                "last_action_note": note,
                "updated_at": self._memory._now().isoformat(),
            }
        )
        structured._dependency_skill_maps[normalized_key] = restored
        structured._dependency_skill_map_history.append(
            DependencySkillMapHistoryEntry(
                entry_id=f"hist-{uuid4().hex[:10]}",
                dependency_key=normalized_key,
                action="restore_history",
                version=restored.version,
                focus_item_key=target.focus_item_key,
                focus_label=target.focus_label,
                note=note,
                before_snapshot=current_map.model_dump(mode="json"),
                after_snapshot=restored.model_dump(mode="json"),
                after_summary=restored.priority_summary,
            )
        )
        self._memory._persist_structured(workspace_id)
        return (
            list(structured._dependency_skill_maps.values()),
            list(reversed(structured._dependency_skill_map_history)),
        )
