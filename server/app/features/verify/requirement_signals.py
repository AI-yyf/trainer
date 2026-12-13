"""Requirement signals: what does this sentence actually demand?

Splits one requirement sentence into two kinds of signal, because they are
graded differently:

1. ``_explicit_symbol_candidates`` — code symbols the sentence names outright
   (backticked, declared with a keyword, or snake/camel shaped). A miss here is
   a hard failure unless a real dynamic test passed.
2. ``_prose_concept_tokens`` — soft concept words, used only as coaching hints
   so prose never false-fails a submission whose compiler/test checks passed.

Nothing here reads source code; that is ``structural_symbols``. Nothing here
grades anything; that is ``llm_judge``.
"""

from __future__ import annotations

import re

from .structural_symbols import _IDENT_RE

_HARD_STOPWORDS = frozenset(
    {
        "implement", "implementation", "create", "write", "build", "make", "add",
        "update", "handle", "support", "ensure", "check", "verify", "return",
        "function", "method", "class", "module", "file", "code", "logic", "test",
        "tests", "using", "with", "that", "this", "from", "into", "when", "should",
        "must", "without", "error", "errors", "valid", "invalid", "input", "output",
        "实现", "编写", "添加", "支持", "确保", "检查", "验证", "返回", "函数", "方法", "类", "模块", "代码",
    }
)

_BACKTICK_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_.]*)`")
_DECL_KEYWORD_RE = re.compile(
    r"\b(?:def|class|fn|func|function|struct|enum|interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)\b"
)

_FILE_EXTENSION_SUFFIXES = frozenset(
    {
        "py", "pyi", "ipynb", "js", "mjs", "cjs", "jsx", "ts", "tsx",
        "go", "rs", "c", "h", "cpp", "hpp", "cc", "cxx", "java", "kt",
        "md", "json", "yaml", "yml", "toml", "csv", "txt", "sql", "sh",
    }
)

_NON_SYMBOL_TECH_NAMES = frozenset(
    {
        "typescript", "javascript", "fastapi", "pytorch", "numpy", "pandas",
        "scipy", "postgresql", "sqlite", "mysql", "mongodb", "graphql",
        "tensorflow", "reactjs", "nextjs", "nodejs", "websocket", "websockets",
        "openai", "anthropic", "gemini", "github", "gitlab", "gitee", "vscode",
        "pydantic", "pytest", "pyright", "uvicorn", "starlette", "asyncio",
        "markdown", "html5", "css3",
    }
)

_CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
_PROSE_CJK_STOPWORDS = frozenset(
    {"如何", "这个", "那个", "使用", "注意", "需要", "可以", "如果", "以及", "或者", "没有", "已经", "完成", "进行"}
)


def _explicit_symbol_candidates(requirement_text: str) -> list[str]:
    """Extract explicitly named code symbols from a requirement sentence."""
    candidates: list[str] = []
    for match in _BACKTICK_RE.findall(requirement_text):
        parts = match.split(".")
        tail = parts[-1]
        if len(parts) >= 2 and tail.casefold() in _FILE_EXTENSION_SUFFIXES:
            continue
        if tail and tail.casefold() not in _NON_SYMBOL_TECH_NAMES and tail not in candidates:
            candidates.append(tail)
    for match in _DECL_KEYWORD_RE.findall(requirement_text):
        if match and match.casefold() not in _NON_SYMBOL_TECH_NAMES and match not in candidates:
            candidates.append(match)
    for token in _IDENT_RE.findall(requirement_text):
        lowered = token.casefold()
        if lowered in _HARD_STOPWORDS or lowered in _NON_SYMBOL_TECH_NAMES:
            continue
        is_snake = "_" in token
        is_camel = any(ch.isupper() for ch in token[1:]) and any(ch.islower() for ch in token)
        if (is_snake or is_camel) and token not in candidates:
            candidates.append(token)
    return candidates


def _prose_concept_tokens(requirement_text: str) -> list[str]:
    tokens: list[str] = []
    for raw in re.split(r"[\s,.;:!?()\[\]{}'\"`、，。；：！？]+", requirement_text.casefold()):
        cleaned = raw.strip()
        if not cleaned or cleaned in _HARD_STOPWORDS or cleaned in _PROSE_CJK_STOPWORDS:
            continue
        has_cjk = _CJK_CHAR_RE.search(cleaned) is not None
        min_len = 2 if has_cjk else 4
        if len(cleaned) < min_len:
            continue
        tokens.append(cleaned)
    return tokens
