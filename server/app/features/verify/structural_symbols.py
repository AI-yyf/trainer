"""Structural symbol extraction: what identifiers does this code actually declare?

Reads symbols out of *source code* — Python AST first, tree-sitter for every
other language, and a comment/string-stripping regex only as the last resort.
Nothing here looks at a requirement sentence; that is
``requirement_signals``. Nothing here grades anything; that is ``llm_judge``.

The tree-sitter backends are imported statically rather than through
``importlib.import_module`` at call time: PyInstaller's analysis only bundles
modules it can see, so a call-time import would silently ship a frozen sidecar
without any tree-sitter grammar and degrade structural review to the regex
fallback. The guards keep source runs working when a backend is absent.
"""

from __future__ import annotations

import ast
import re
from typing import Any

try:
    import tree_sitter as _tree_sitter
except ImportError:  # pragma: no cover - optional structural backend
    _tree_sitter = None

try:
    import tree_sitter_language_pack as _tree_sitter_language_pack
except ImportError:  # pragma: no cover - optional structural backend
    _tree_sitter_language_pack = None

try:
    import tree_sitter_python as _tree_sitter_python
except ImportError:  # pragma: no cover - optional structural backend
    _tree_sitter_python = None

# The one identifier shape this codebase accepts as a code symbol. Shared with
# ``requirement_signals`` so a requirement can only name symbols this extractor
# could ever have found.
_IDENT_RE = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{1,64}\b")


def _extract_python_ast_symbols(code: str) -> set[str]:
    symbols: set[str] = set()
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return symbols
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            symbols.add(node.name)
        elif isinstance(node, ast.Name):
            symbols.add(node.id)
        elif isinstance(node, ast.Attribute):
            symbols.add(node.attr)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                symbols.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            if node.module:
                symbols.add(node.module.split(".")[0])
            for alias in node.names:
                symbols.add(alias.asname or alias.name)
    return symbols


_TS_IDENTIFIER_NODE_TYPES = frozenset(
    {
        "identifier",
        "property_identifier",
        "type_identifier",
        "field_identifier",
        "shorthand_property_identifier",
        "shorthand_property_identifier_pattern",
        "namespace_identifier",
        "package_identifier",
        "label_identifier",
    }
)
_TS_SKIP_SUBTREE_TYPES = frozenset(
    {"comment", "line_comment", "block_comment", "string", "string_literal", "raw_string_literal", "template_string"}
)


def _extract_tree_sitter_symbols(code: str, language_hint: str | None = None) -> set[str]:
    """Extract code identifiers via tree-sitter (ignoring comments & strings without brittle regex)."""
    if not code.strip() or _tree_sitter is None:
        return set()
    parser_cls = getattr(_tree_sitter, "Parser", None)
    lang_cls = getattr(_tree_sitter, "Language", None)
    if parser_cls is None:
        return set()

    language_obj: Any | None = None
    hint = (language_hint or "").strip().lower()
    get_lang = getattr(_tree_sitter_language_pack, "get_language", None)
    if callable(get_lang):
        candidate_langs = [hint] if hint else ["python", "typescript", "javascript", "go", "rust", "cpp"]
        for candidate in candidate_langs:
            if not candidate:
                continue
            try:
                language_obj = get_lang(candidate)
            except Exception:
                continue
            if language_obj is not None:
                break

    if language_obj is None and (not hint or hint == "python") and lang_cls is not None:
        py_lang_fn = getattr(_tree_sitter_python, "language", None)
        if callable(py_lang_fn):
            try:
                language_obj = lang_cls(py_lang_fn())
            except Exception:
                language_obj = None

    if language_obj is None:
        return set()

    try:
        parser = parser_cls(language_obj)
        source_bytes = code.encode("utf-8", errors="replace")
        tree = parser.parse(source_bytes)
    except Exception:
        return set()

    symbols: set[str] = set()
    stack: list[Any] = [tree.root_node]
    while stack:
        node = stack.pop()
        node_type = getattr(node, "type", "")
        if node_type in _TS_SKIP_SUBTREE_TYPES:
            continue
        if node_type in _TS_IDENTIFIER_NODE_TYPES:
            text = source_bytes[node.start_byte : node.end_byte].decode("utf-8", errors="replace").strip()
            if text and _IDENT_RE.fullmatch(text):
                symbols.add(text)
            continue
        children = getattr(node, "children", ())
        if children:
            stack.extend(children)
    return symbols


def _extract_structural_symbols(code: str, language_hint: str | None = None) -> tuple[set[str], set[str]]:
    """Return ``(exact_symbols, lowered_symbols)`` from Python AST + tree-sitter structural parsing."""
    ast_syms = _extract_python_ast_symbols(code)
    ts_syms = _extract_tree_sitter_symbols(code, language_hint=language_hint)
    combined = ast_syms | ts_syms
    if not combined:
        cleaned = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*", " ", code)
        cleaned = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'', " ", cleaned)
        combined = set(_IDENT_RE.findall(cleaned))
    return combined, {sym.casefold() for sym in combined}
