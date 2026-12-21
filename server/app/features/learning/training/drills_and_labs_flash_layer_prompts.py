"""drills_and_labs helpers: _CJK_TEXT_CORRECT_THRESHOLD, _ORDERED_MASTERY_STAGES, _FLASH_LAYER_LABELS, _FLASH_LAYER_PROMPTS, _ANSWER_MODE_ALIASES, _contains_cjk_answer_text, _dice_coefficient, _cjk_answer_similarity."""

from __future__ import annotations

import re
from collections import Counter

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
    "mcq": "single_choice",
    "choice": "single_choice",
    "single": "single_choice",
    "single-choice": "single_choice",
    "multiple": "multiple_choice",
    "multi": "multiple_choice",
    "multi_choice": "multiple_choice",
    "multi-choice": "multiple_choice",
    "multiple-choice": "multiple_choice",
    "fill": "fill_blank",
    "fill-blank": "fill_blank",
    "cloze": "fill_blank",
    "sort": "sorting",
    "order": "sorting",
    "ordering": "sorting",
    "truefalse": "true_false",
    "true-false": "true_false",
    "boolean": "true_false",
    "open": "text",
    "open_recall": "text",
    "open-recall": "text",
    "short": "text",
    "short_answer": "text",
    "short-answer": "text",
    "recall": "text",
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


def _lcs_length(left: str, right: str) -> int:
    if not left or not right:
        return 0
    # Bound DP size for long free-text answers while preserving exact order sensitivity.
    a, b = left[:120], right[:120]
    prev = [0] * (len(b) + 1)
    for ca in a:
        curr = [0]
        for j, cb in enumerate(b, start=1):
            curr.append(prev[j - 1] + 1 if ca == cb else (prev[j] if prev[j] >= curr[-1] else curr[-1]))
        prev = curr
    return prev[-1]


def _cjk_answer_similarity(expected: str, answer: str) -> float:
    normalized_expected = re.sub(r"[^a-z0-9\u3400-\u9fff]+", "", expected)
    normalized_answer = re.sub(r"[^a-z0-9\u3400-\u9fff]+", "", answer)
    if not normalized_expected or not normalized_answer:
        return 0.0
    if normalized_expected == normalized_answer:
        return 1.0
    # Accept concise Chinese answers that cleanly contain the key concept phrase.
    if len(normalized_expected) >= 2 and len(normalized_expected) <= 8 and normalized_expected in normalized_answer:
        return 1.0
    if len(normalized_answer) >= 4 and len(normalized_answer) <= 8 and normalized_answer in normalized_expected and len(normalized_answer) * 3 >= len(normalized_expected):
        return 0.85
    bigram = _dice_coefficient(normalized_expected, normalized_answer, size=2)
    # Ordered LCS ratio rejects clause permutations (e.g. A->B vs B->A) while accepting paraphrases.
    lcs_ratio = (2.0 * _lcs_length(normalized_expected, normalized_answer)) / (
        min(len(normalized_expected), 120) + min(len(normalized_answer), 120)
    )
    if bigram >= _CJK_TEXT_CORRECT_THRESHOLD:
        return bigram if lcs_ratio >= 0.45 else min(bigram, lcs_ratio)
    if min(len(normalized_expected), len(normalized_answer)) <= 8 and bigram >= 0.30 and lcs_ratio >= 0.60:
        return max(bigram, round(lcs_ratio, 4))
    return bigram if lcs_ratio < 0.68 else max(bigram, round(lcs_ratio, 4))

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
    """Terms a negation marker directly governs (pre-posed or post-posed modal negation)."""
    negated: set[str] = set()
    for index, token in enumerate(tokens):
        if token not in terms:
            continue
        found = False
        for back in range(1, 4):
            start = index - back
            if start < 0:
                break
            previous = tokens[start]
            if previous in _NEGATION_TOKENS:
                negated.add(token)
                found = True
                break
            if previous not in _NEGATION_GAP_TOKENS:
                break
        if found:
            continue
        for fwd in range(1, 4):
            end = index + fwd
            if end >= len(tokens):
                break
            nxt = tokens[end]
            if nxt in _NEGATION_TOKENS:
                negated.add(token)
                break
            if nxt not in _NEGATION_GAP_TOKENS:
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


_CJK_OPPOSING_PAIRS = (
    ("不要", "应该"), ("不要", "必须"), ("不要", "可以"), ("不要", "要"),
    ("禁止", "允许"), ("不能", "可以"), ("不应", "应该"), ("不可", "可以"),
    ("无需", "必须"), ("不会", "会"), ("避免", "优先"),
)


def _cjk_negation_conflict(reference: str, answer: str) -> bool:
    ref_clauses = [c.strip() for c in re.split(r"[，,；;。！？!?]+", reference) if c.strip()]
    ans_clauses = [c.strip() for c in re.split(r"[，,；;。！？!?]+", answer) if c.strip()]
    # Compare opposing pairs only inside overlapping clauses so an extra caveat clause is not flagged.
    for rc in ref_clauses:
        for ac in ans_clauses:
            rc_bi = {rc[i : i + 2] for i in range(max(0, len(rc) - 1))}
            ac_bi = {ac[i : i + 2] for i in range(max(0, len(ac) - 1))}
            if not (rc_bi & ac_bi):
                continue
            for neg, pos in _CJK_OPPOSING_PAIRS:
                if (neg in rc and pos in ac and neg not in ac) or (neg in ac and pos in rc and neg not in rc):
                    return True
            if _count_cjk_negation_markers(rc) != _count_cjk_negation_markers(ac) and len(rc_bi & ac_bi) >= 2:
                return True
    limit = min(len(reference), len(answer))
    prefix = 0
    while prefix < limit and reference[prefix] == answer[prefix]:
        prefix += 1
    suffix = 0
    while suffix < limit - prefix and reference[len(reference) - 1 - suffix] == answer[len(answer) - 1 - suffix]:
        suffix += 1
    reference_middle = reference[prefix : len(reference) - suffix]
    answer_middle = answer[prefix : len(answer) - suffix]
    if not reference_middle:
        return False
    return _count_cjk_negation_markers(reference_middle) != _count_cjk_negation_markers(answer_middle)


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
