"""Host capability probe for the verify slice.

Nothing in this module is a constant claim about the host. Each answer is probed at
call time from the module that owns the behaviour:

- the kernel sandbox comes from ``library_exec_capability()``, the single source of
  truth that also gates the ``library_exec`` lane;
- the toolchain languages come from the suffix sets the deterministic planner
  actually dispatches on;
- the structural backends are probed by importing them, mirroring the fallbacks in
  ``.llm_judge``.

A host that has none of them reports none of them.
"""

from __future__ import annotations

import importlib
import importlib.util

from app.llm.library_exec_capability import library_exec_capability

from .schemas import (
    VerifyCapabilityResponse,
    VerifySandboxCapability,
    VerifyStructuralCapability,
)
from .verifiers import supported_toolchain_languages

_GRAMMAR_CANDIDATES: tuple[str, ...] = ("python", "typescript", "javascript", "go", "rust", "cpp")


def _module_available(module_name: str) -> bool:
    try:
        return importlib.util.find_spec(module_name) is not None
    except (ImportError, ValueError):
        return False


def _language_pack_grammars() -> list[str]:
    """Languages the language pack can hand back a real grammar for."""
    try:
        pack = importlib.import_module("tree_sitter_language_pack")
    except Exception:
        return []
    get_language = getattr(pack, "get_language", None)
    if not callable(get_language):
        return []
    available: list[str] = []
    for name in _GRAMMAR_CANDIDATES:
        try:
            if get_language(name) is not None:
                available.append(name)
        except Exception:
            continue
    return available


def _python_grammar_available() -> bool:
    """The single-grammar fallback used when the language pack is absent."""
    if not _module_available("tree_sitter"):
        return False
    try:
        tree_sitter = importlib.import_module("tree_sitter")
        python_grammar = importlib.import_module("tree_sitter_python")
    except Exception:
        return False
    return callable(getattr(tree_sitter, "Language", None)) and callable(
        getattr(python_grammar, "language", None)
    )


def build_verify_capability() -> VerifyCapabilityResponse:
    """Report the verification capability this host actually has."""
    exec_capability = library_exec_capability()
    pack_grammars = _language_pack_grammars()
    python_grammar = _python_grammar_available()

    grammar_languages = list(pack_grammars)
    if python_grammar and "python" not in grammar_languages:
        grammar_languages.insert(0, "python")

    return VerifyCapabilityResponse(
        sandbox=VerifySandboxCapability(
            kernel_sandbox=exec_capability.kernel_sandbox,
            backend=exec_capability.backend,
            reason_code=exec_capability.reason_code,
        ),
        structural=VerifyStructuralCapability(
            python_ast=_module_available("ast"),
            tree_sitter_core=_module_available("tree_sitter"),
            tree_sitter_language_pack=_module_available("tree_sitter_language_pack"),
            tree_sitter_python_grammar=python_grammar,
            grammar_languages=grammar_languages,
        ),
        toolchain_languages=list(supported_toolchain_languages()),
    )
