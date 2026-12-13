"""Acceptance-signal extraction for a submitted answer.

Split out of ``service`` so that module keeps one lane per file: converting a task
spec into the evaluator's own spec, reading acceptance progress out of a check
detail, and deciding which parts of a submission may count as code evidence
(string literals masked, so prose can never satisfy an identifier).
"""

from __future__ import annotations

import ast
import re

from ...core.models import TaskSpec as ApiTaskSpec
from ...features.learning.training.specs import RequirementItem, TaskSpec


def _convert_spec(
    spec: ApiTaskSpec | None,
    task_spec_id: str | None,
) -> TaskSpec:
    if spec is None:
        generated = TaskSpec.create(
            title="Trainer task", objective="Validate the current implementation against the task."
        )
        generated.id = task_spec_id or generated.id
        # A missing task is not an implicit keyword requirement on the code.
        # The executable checks still run, but cannot establish task completion.
        return generated
    generated = TaskSpec.create(title=spec.title, objective=spec.natural_language_goal)
    generated.id = spec.id
    generated.inputs = list(spec.inputs)
    generated.outputs = list(spec.outputs)
    generated.constraints = list(spec.constraints)
    generated.edge_cases = list(spec.edge_cases)
    generated.failure_conditions = list(spec.failure_conditions)
    generated.requirements = [
        RequirementItem(category="constraint", text=text, source="task_spec")
        for text in spec.constraints
    ] or [
        RequirementItem(category="constraint", text=spec.natural_language_goal, source="task_spec")
    ]
    return generated


def _pytest_collected_no_tests(return_code: int, stdout: str, stderr: str) -> bool:
    if return_code != 5:
        return False
    output = f"{stdout}\n{stderr}".lower()
    return bool(re.search(r"\bno tests (?:ran|collected)\b|\bcollected 0 items\b", output))


def _uses_training_acceptance_only(
    *,
    source: str | None,
    spec: ApiTaskSpec | None,
    acceptance_criteria: list[str],
    learner_deliverables: list[str],
    expected_symbols: list[str],
) -> bool:
    return (
        source == "training"
        and spec is None
        and bool(
            _dedupe_non_empty([*acceptance_criteria, *learner_deliverables])
            or _dedupe_non_empty(expected_symbols)
        )
    )


_TRAINING_SIGNAL_STOPWORDS = {
    "add",
    "and",
    "card",
    "code",
    "current",
    "ensure",
    "file",
    "for",
    "from",
    "implementation",
    "implement",
    "practice",
    "should",
    "that",
    "the",
    "this",
    "trainer",
    "using",
    "verify",
    "with",
    "使用",
    "当前",
    "文件",
    "代码",
    "实现",
    "应该",
    "需要",
}


_NON_CODE_LANGUAGE_IDS = {
    "markdown",
    "md",
    "plaintext",
    "plain-text",
    "text",
    "rst",
    "latex",
    "writing",
    "prose",
}

_PYTHON_LANGUAGE_IDS = {"python", "py", "python3"}
_SLASH_COMMENT_LANGUAGE_IDS = {
    "c",
    "cpp",
    "csharp",
    "cs",
    "css",
    "dart",
    "go",
    "java",
    "javascript",
    "js",
    "jsx",
    "kotlin",
    "php",
    "rust",
    "scala",
    "swift",
    "ts",
    "tsx",
    "typescript",
    "vue",
}
_IDENTIFIER_PATTERN = r"[A-Za-z_\u4e00-\u9fff][A-Za-z0-9_\u4e00-\u9fff]*"
_CODE_SYMBOL_PATTERN = re.compile(rf"{_IDENTIFIER_PATTERN}(?:\s*\.\s*{_IDENTIFIER_PATTERN})*")


def _dedupe_non_empty(values: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for value in values:
        normalized = re.sub(r"\s+", " ", str(value)).strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        result.append(normalized)
    return result


def _acceptance_progress_from_detail(detail: str) -> tuple[int, int, str] | None:
    """Parse "Matched:/Missing:" breakdown lines of a training-acceptance check.

    Returns ``(matched, total, missing_preview)`` where ``missing_preview``
    joins up to three missing signal texts, or ``None`` when the detail does
    not carry an acceptance progress breakdown.
    """
    matched = 0
    missing_texts: list[str] = []
    for raw_line in str(detail or "").splitlines():
        line = raw_line.strip()
        if line.startswith("Matched:"):
            matched += 1
        elif line.startswith("Missing:"):
            text = line[len("Missing:"):].strip()
            text = text.split(" (", 1)[0].strip()
            if text:
                missing_texts.append(text)
    if matched == 0 and not missing_texts:
        return None
    total = matched + len(missing_texts)
    preview = "; ".join(missing_texts[:3])
    return matched, total, preview


def _practice_signals(text: str) -> list[str]:
    raw_tokens = re.findall(r"`[^`]+`|[A-Za-z_][A-Za-z0-9_.$-]*|[\u4e00-\u9fff]{2,}", text)
    signals: list[str] = []
    for token in raw_tokens:
        normalized = token.strip("`._-$").lower()
        if len(normalized) < 3 or normalized in _TRAINING_SIGNAL_STOPWORDS:
            continue
        if normalized not in signals:
            signals.append(normalized)
    return signals[:8]


def _requires_code_evidence(language_id: str | None) -> bool:
    return str(language_id or "").strip().lower() not in _NON_CODE_LANGUAGE_IDS


def _code_evidence_text(
    source: str,
    language_id: str | None,
    *,
    mask_strings: bool = True,
) -> str:
    characters = list(source)
    language = str(language_id or "").strip().lower()
    uses_hash_comments = language not in _SLASH_COMMENT_LANGUAGE_IDS
    uses_slash_comments = language not in _PYTHON_LANGUAGE_IDS
    index = 0

    def mask(start: int, end: int) -> None:
        for position in range(start, end):
            if characters[position] != "\n":
                characters[position] = " "

    while index < len(source):
        if uses_hash_comments and source[index] == "#":
            end = source.find("\n", index)
            end = len(source) if end == -1 else end
            mask(index, end)
            index = end
            continue
        if uses_slash_comments and source.startswith("//", index):
            end = source.find("\n", index)
            end = len(source) if end == -1 else end
            mask(index, end)
            index = end
            continue
        if uses_slash_comments and source.startswith("/*", index):
            closing = source.find("*/", index + 2)
            end = len(source) if closing == -1 else closing + 2
            mask(index, end)
            index = end
            continue

        quote = source[index]
        if quote not in {"'", '"', "`"}:
            index += 1
            continue

        delimiter = (
            quote * 3 if quote in {"'", '"'} and source.startswith(quote * 3, index) else quote
        )
        start = index
        index += len(delimiter)
        while index < len(source):
            if len(delimiter) == 1 and source[index] == "\\":
                index += 2
                continue
            if source.startswith(delimiter, index):
                index += len(delimiter)
                break
            index += 1
        if mask_strings:
            mask(start, min(index, len(source)))

    return "".join(characters)



_PYTHON_EVIDENCE_EXPRESSIONS = (
    ast.Name, ast.Attribute, ast.Subscript, ast.Call, ast.Dict, ast.List, ast.Tuple, ast.Set,
)


def _criterion_output_numbers(criterion: str) -> list[str]:
    """Recognize an explicit numeric stdout requirement; never scan input literals."""
    match = re.search(
        r"(?:\bprint\s+|跑出\s*|输出(?:分别)?(?:为|是|中包含)?\s*|outputs?\s+(?:is\s+|are\s+)?)"
        r"(?P<numbers>-?\d+(?:\.\d+)?(?:\s*[、,，]\s*-?\d+(?:\.\d+)?)*)",
        criterion, re.IGNORECASE,
    )
    return re.split(r"\s*[、,，]\s*", match.group("numbers")) if match else []


def _python_expression_key(value: str) -> str | None:
    """Compare expressions as syntax, never by prose, comments, or string contents."""
    try:
        expression = ast.parse(value.strip().strip("`").strip(), mode="eval").body
    except (SyntaxError, ValueError):
        return None
    if not isinstance(expression, _PYTHON_EVIDENCE_EXPRESSIONS):
        return None
    return ast.dump(expression, include_attributes=False)


def _normalize_code_symbol(value: str) -> str | None:
    normalized = value.strip().strip("`").strip()
    normalized = re.sub(r"\(\s*\)$", "", normalized)
    if not normalized or _CODE_SYMBOL_PATTERN.fullmatch(normalized) is None:
        return None
    return re.sub(r"\s*\.\s*", ".", normalized)


# Model-authored cards often quote a callable signature in full:
# "定义 `ppo_clip_loss(new_logprobs, old_logprobs, advantages, clip_eps=0.2)`".
# The function name is the required symbol; its parameter names are part of the
# signature illustration, not identifiers the answer must define. Scanning the
# raw criterion also picked those parameters up as required symbols, so a
# correct implementation that used different parameter names still failed.
_CALLABLE_LITERAL_PATTERN = re.compile(
    rf"^(?P<name>{_IDENTIFIER_PATTERN}(?:\s*\.\s*{_IDENTIFIER_PATTERN})*)\s*\([^()]*\)$"
)


def _callable_symbol_from_literal(value: str) -> str | None:
    normalized = value.strip().strip("`").strip()
    match = _CALLABLE_LITERAL_PATTERN.fullmatch(normalized)
    if match is None:
        return None
    return _normalize_code_symbol(match.group("name"))


def _matches_string_literal(symbol: str, code: str | None) -> bool:
    """Match an explicit returned string value without trusting comments.

    ``_code_evidence_text`` masks string literals so prose can never satisfy a
    symbol check. Some practice cards legitimately require an exact returned
    string (``"ask_clarification"`` / ``"answer"``). Match those only when the
    identifier appears as a quoted string in the original source.
    """

    if not code:
        return False
    normalized = _normalize_code_symbol(symbol)
    if normalized is None:
        return False
    return bool(
        re.search(
            rf"(['\"]){re.escape(normalized)}\1",
            code,
        )
    )


def _matches_code_symbol(symbol: str, evidence: str) -> bool:
    normalized = _normalize_code_symbol(symbol)
    if normalized is None:
        return False
    pattern = re.escape(normalized).replace(r"\.", r"\s*\.\s*")
    return bool(
        re.search(
            rf"(?<![A-Za-z0-9_\u4e00-\u9fff]){pattern}(?![A-Za-z0-9_\u4e00-\u9fff])",
            evidence,
            flags=re.IGNORECASE,
        )
    )
