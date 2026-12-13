"""Check-name vocabularies and the shared English/Chinese text helper."""
from __future__ import annotations


def _prefers_chinese(language: str | None) -> bool:
    return bool((language or "").strip().lower().startswith("zh"))

def _localized_text(english: str, chinese: str, language: str | None) -> str:
    """Learner-facing summary/next-step template pick.

    Same convention as ``training.card_generator._localized_text``: zh requests
    get the zh catalog entry, every other (or unknown) locale falls back to the
    English template. The evidence semantics of each sentence stay identical in
    both languages.
    """
    return chinese if _prefers_chinese(language) else english

_STATIC_CHECK_NAMES = frozenset(
    {
        "ruff",
        "pyright",
        "tsc",
        "node-check",
        "go-vet",
        "cargo-check",
        "rustc",
        "c-syntax",
        "cpp-syntax",
        "c-compile",
        "cpp-compile",
    }
)

_DYNAMIC_CHECK_NAMES = frozenset(
    {
        "pytest",
        "hypothesis",
        "python-script",
        "node-test",
        "go-test",
        "cargo-test",
        "c-run",
        "cpp-run",
    }
)

_EXECUTION_VERIFIED_CHECK_NAMES = frozenset(
    {
        *_DYNAMIC_CHECK_NAMES,
        "tsc",
        "node-check",
        "go-vet",
        "cargo-check",
        "rustc",
        "c-syntax",
        "cpp-syntax",
        "c-compile",
        "cpp-compile",
    }
)

_NON_PYTHON_SUFFIXES = frozenset(
    {
        ".ts",
        ".tsx",
        ".mts",
        ".cts",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".go",
        ".rs",
        ".c",
        ".h",
        ".cpp",
        ".cc",
        ".cxx",
        ".hpp",
        ".hh",
        ".hxx",
    }
)
