"""Check-name vocabularies and the shared English/Chinese text helper."""
from __future__ import annotations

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
