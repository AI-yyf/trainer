"""Artifact, docstring and type-hint requirement signals.

Split out of ``service`` so that module keeps one lane per file: deciding whether
a backticked word names a real artifact requirement (a docstring, a type hint, a
comment, out-of-file documentation, a runner) and reading those structurally out
of the parsed submission instead of matching prose.
"""

from __future__ import annotations

import ast
import re
from typing import Any, Callable, NamedTuple

from .acceptance_evidence import (
    _IDENTIFIER_PATTERN,
    _callable_symbol_from_literal,
    _matches_code_symbol,
    _normalize_code_symbol,
    _python_expression_key,
)

# Model-authored cards name process and artifact requirements with backticks:
# "use the `docstring` of `ppo_clip_loss` to explain ...", "add `type hints`
# to `clip`", "add a `comment` ...", "write a `README`", "run the submission
# via `pytest` or `python`". None of those words is an identifier a correct
# answer contains. Matched as code symbols they rejected every correct answer
# — a real-model journey failed a fully documented PPO implementation because
# the file did not contain the word "docstring".
#
#   * docstrings and type hints are checked structurally, against the AST;
#   * comments and out-of-file documentation are deliberately not code
#     evidence (a comment must never prove an identifier), so a requirement
#     about them can only defer to the reflection step — never block forever;
#   * runner names are satisfied by the run itself (see _criterion_result).
_DOCSTRING_TERM_RE = re.compile(r"^`?docstrings?`?$", re.IGNORECASE)
_DOCSTRING_MENTION_RE = re.compile(r"\bdocstrings?\b|文档字符串", re.IGNORECASE)
_TYPE_HINT_TERM_RE = re.compile(
    r"^`?(?:type\s+hints?|type\s+annotations?|类型注解|类型标注|类型提示)`?$", re.IGNORECASE
)
_TYPE_HINT_MENTION_RE = re.compile(
    r"\btype\s+(?:hints?|annotations?)\b|类型注解|类型标注|类型提示", re.IGNORECASE
)
_COMMENT_TERM_RE = re.compile(
    r"^`?(?:(?:code|inline)\s+)?comments?`?$|^`?注释`?$", re.IGNORECASE
)
_COMMENT_MENTION_RE = re.compile(r"\bcomments?\b|注释", re.IGNORECASE)
_DOCUMENT_TERM_RE = re.compile(
    r"^`?(?:readme(?:\.md)?|docs?|documentation|文档|说明文档|screenshots?|截图)`?$",
    re.IGNORECASE,
)
_DOCUMENT_MENTION_RE = re.compile(
    r"\breadme\b|\bdocs\b|\bdocumentation\b|\bscreenshots?\b|文档|截图", re.IGNORECASE
)
_RUNNER_TERM_RE = re.compile(r"^`?(?:py\.test|pytest|python3?|unittest)`?$", re.IGNORECASE)
_INTERVAL_PHRASING_RE = re.compile(
    r"裁剪到|限制在|范围|区间|上下界|\bclip(?:ped)?\s+(?:to|into|within)\b|"
    r"\bclamp(?:ed)?\s+(?:to|into|within)\b|\binterval\b|\brange\b|\bbetween\b",
    re.IGNORECASE,
)
_NO_CODE_SIGNAL = "a verifiable code symbol or explicit acceptance test"


def _closed_interval_identifiers(value: str, criterion: str) -> list[str] | None:
    """When a backticked 2-element ``[lo, hi]`` expresses a mathematical range
    (e.g. ``[1-clip_eps, 1+clip_eps]``) rather than a literal Python list, return
    the identifier names it references so code using ``min``/``max``/``clamp``
    is not rejected for omitting a literal 2-item list."""
    text = str(value or "").strip()
    if not (text.startswith("[") and text.endswith("]") and "," in text):
        return None
    if not _INTERVAL_PHRASING_RE.search(criterion):
        return None
    try:
        parsed = ast.parse(text, mode="eval").body
    except SyntaxError:
        return None
    if not isinstance(parsed, ast.List) or len(parsed.elts) != 2:
        return None
    names: list[str] = []
    for node in ast.walk(parsed):
        if isinstance(node, ast.Name) and node.id not in names:
            names.append(node.id)
    return names


class _ArtifactRequirement(NamedTuple):
    """A requirement about an artifact of the code, not an identifier in it."""

    term: re.Pattern[str]
    mention: re.Pattern[str]
    label: str
    # (targets, defined) -> satisfied; None when the artifact cannot be
    # verified from this file at all.
    satisfied: Callable[[list[str], set[str]], bool] | None


_ARTIFACT_TERM_RES: tuple[re.Pattern[str], ...] = (
    _DOCSTRING_TERM_RE,
    _TYPE_HINT_TERM_RE,
    _COMMENT_TERM_RE,
    _DOCUMENT_TERM_RE,
)


def _is_artifact_term(value: str) -> bool:
    text = str(value or "").strip()
    return any(pattern.match(text) for pattern in _ARTIFACT_TERM_RES)


def _is_runner_term(value: str) -> bool:
    return bool(_RUNNER_TERM_RE.match(str(value or "").strip()))


def _python_definitions(syntax: ast.Module | None) -> tuple[set[str], set[str], set[str]]:
    """Every function/class name, those with a docstring, those with type hints."""
    defined: set[str] = set()
    documented: set[str] = set()
    annotated: set[str] = set()
    if syntax is None:
        return defined, documented, annotated
    if (ast.get_docstring(syntax) or "").strip():
        documented.add("<module>")
    for node in ast.walk(syntax):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            defined.add(node.name)
            if (ast.get_docstring(node) or "").strip():
                documented.add(node.name)
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            arguments = node.args
            parameters = [
                *arguments.posonlyargs,
                *arguments.args,
                *arguments.kwonlyargs,
                arguments.vararg,
                arguments.kwarg,
            ]
            if node.returns is not None or any(
                parameter is not None and parameter.annotation is not None
                for parameter in parameters
            ):
                annotated.add(node.name)
    return defined, documented, annotated


def _artifact_targets(criterion: str, defined: set[str]) -> list[str]:
    """The functions/classes an artifact requirement points at ([] = any)."""
    targets: list[str] = []
    for literal in re.findall(r"`([^`]+)`", criterion):
        normalized = _normalize_code_symbol(literal)
        if normalized and normalized in defined and normalized not in targets:
            targets.append(normalized)
    for token in re.findall(_IDENTIFIER_PATTERN, criterion):
        if token in defined and token not in targets:
            targets.append(token)
    return targets


def _targets_satisfy(targets: list[str], satisfied_names: set[str]) -> bool:
    return (
        all(target in satisfied_names for target in targets) if targets else bool(satisfied_names)
    )


def _artifact_requirements(
    documented: set[str], annotated: set[str]
) -> tuple[_ArtifactRequirement, ...]:
    return (
        _ArtifactRequirement(
            _DOCSTRING_TERM_RE,
            _DOCSTRING_MENTION_RE,
            "docstring on",
            lambda targets, _defined: _targets_satisfy(targets, documented),
        ),
        _ArtifactRequirement(
            _TYPE_HINT_TERM_RE,
            _TYPE_HINT_MENTION_RE,
            "type hints on",
            lambda targets, _defined: _targets_satisfy(targets, annotated),
        ),
        _ArtifactRequirement(_COMMENT_TERM_RE, _COMMENT_MENTION_RE, "comments on", None),
        _ArtifactRequirement(
            _DOCUMENT_TERM_RE, _DOCUMENT_MENTION_RE, "documentation for", None
        ),
    )


def _artifact_term_kind(
    value: str, kinds: tuple[_ArtifactRequirement, ...]
) -> _ArtifactRequirement | None:
    text = str(value or "").strip()
    return next((kind for kind in kinds if kind.term.match(text)), None)


def _artifact_requirement(
    criterion: str, kinds: tuple[_ArtifactRequirement, ...]
) -> _ArtifactRequirement | None:
    return next((kind for kind in kinds if kind.mention.search(criterion)), None)


def _defer_if_unsignalled(result: dict[str, Any]) -> None:
    """An unverifiable artifact never stays a permanent miss by itself."""
    if result["status"] == "missing" and result["missing_signals"] == [_NO_CODE_SIGNAL]:
        result["status"] = "deferred"
        result["missing_signals"] = []


def _criterion_code_signals(criterion: str, expected_symbols: list[str]) -> list[str]:
    signals: list[str] = []
    # File references provide location, not a required function named after
    # the file stem. Mask the complete reference before scanning identifiers.
    criterion = re.sub(r"`(?:python(?:3(?:\.\d+)?)?|py|pytest)\s+[^`]*`", " ", criterion)
    criterion = re.sub(
        r"[A-Za-z0-9_./\\-]+\.(?:py|pyi|js|jsx|ts|tsx|json|md|txt|rs|go|java|cpp|c|cs)\b",
        " ", criterion, flags=re.IGNORECASE,
    )

    def add(value: str) -> None:
        if _is_artifact_term(value):
            # An artifact word, not an identifier: checked structurally
            # against the AST, or deferred when it cannot be checked at all.
            return
        callable_name = _callable_symbol_from_literal(value)
        if callable_name is not None:
            # A quoted signature requires its callable, not the parameter
            # names used to illustrate the signature.
            if callable_name not in signals:
                signals.append(callable_name)
            return
        interval_names = _closed_interval_identifiers(value, criterion)
        if interval_names is not None:
            for name in interval_names:
                add(name)
            return
        normalized = _normalize_code_symbol(value) or (
            value.strip() if _python_expression_key(value) is not None else None
        )
        if normalized and normalized not in signals:
            signals.append(normalized)

    for literal in re.findall(r"`([^`]+)`", criterion):
        add(literal)
    for symbol in expected_symbols:
        normalized = _normalize_code_symbol(symbol)
        if normalized and _matches_code_symbol(normalized, criterion):
            add(normalized)
    # The quoted signature was already reduced to its callable above; scanning
    # its parameter list as free identifiers made a correct implementation
    # fail whenever it named the parameters differently.
    raw_scan = re.sub(
        r"`([^`]+)`",
        lambda match: " " if _callable_symbol_from_literal(match.group(1)) else match.group(0),
        criterion,
    )
    for token in re.findall(_IDENTIFIER_PATTERN, raw_scan):
        if "_" in token or (
            token[0].islower() and any(character.isupper() for character in token[1:])
        ):
            add(token)
    return signals


def _criterion_is_explanation_only(criterion: str) -> bool:
    """Only explicit explanation prompts may defer to reflection.

    A substantive code requirement without a code signal is a real gap, not a
    reflection item; deferring it would let an untouched file pass.
    """
    if re.search(
        r"实现|修复|补充|添加|编写|创建|优化|更新|完善|"
        r"\bimplement\b|\bfix\b|\badd\b|\bmodify\b|\brefactor\b|"
        r"\bcreate\b|\bupdate\b|\boptimize\b|\bimprove\b|\bwrite\b|\bbuild\b",
        criterion,
        flags=re.IGNORECASE,
    ):
        # An implementation/fix clause must not hide behind an explanation verb.
        return False
    return bool(
        re.search(
            r"解释|说明|为什么|描述|标出|指出|列出|总结|回答|对比|"
            r"记录.*(?:证据|输出)|调试控制台|测试输出|"
            r"\bexplain\b|\bwhy\b|\bdescribe\b|\bidentify\b|\bmark\b|"
            r"\blist\b|\bsummarize\b|\bcompare\b|"
            r"\bdebug console\b|\btest output\b",
            criterion,
            flags=re.IGNORECASE,
        )
    )


def _criterion_requires_explicit_evidence(criterion: str) -> bool:
    """Guardrail claims ("do not modify X") cannot be deferred to reflection."""
    return bool(
        re.search(
            r"不修改|不要修改|未修改|保持不变|不得修改|不要改动|不改动|保留|"
            r"without\s+(?:modifying|changing)|do\s+not\s+(?:modify|change)|"
            r"must\s+not\s+(?:modify|change)|unchanged",
            criterion,
            flags=re.IGNORECASE,
        )
    )
