"""Deterministic verification hooks for non-code subjects (P1 #8).

Pure-local, zero-cost checks behind the literature verifier pack: word-count
windows, banned-phrase lists, paragraph structure and quote balance. Hooks
return the same ``CheckResult`` shape as shell commands so downstream evidence
plumbing is unchanged. Locale-aware refinements (per-language counters) are
P1 #17; the counting rule below already treats CJK characters as units and
non-CJK runs as words so zh/ja/ko/en submissions measure sanely today.

Hooks are *deterministic evidence producers*: they never call a model, never
touch the network, and their PASSED/FAILED verdicts count toward the
"at least one deterministic check" rule in ``verifiers.combine_verdict``.
"""
from __future__ import annotations

import inspect
import logging
from collections.abc import Mapping
from dataclasses import dataclass as dataclass
from typing import Any, cast
from typing import Protocol as Protocol

from .formula_citation_hooks import CitationReferenceHook, FormulaStructureHook, _string_tuple
from .hook_locales import SUPPORTED_HOOK_LOCALES as SUPPORTED_HOOK_LOCALES
from .hook_locales import Hook
from .hook_locales import normalize_hook_locale as normalize_hook_locale
from .hook_locales import unit_count as unit_count
from .models import CheckResult, CheckStatus
from .text_hooks import BannedPhrasesHook, ParagraphStructureHook, QuoteBalanceHook, WordCountHook

logger = logging.getLogger(__name__)

def hooks_from_card_config(config: Mapping[str, Any], *, locale: str | None = None) -> tuple[Hook, ...]:
    """Build a card's hook set from its declaration.

    Accepted keys (all optional): ``word_count: {min, max}``,
    ``banned_phrases: [..]``, ``min_paragraphs: int``, ``quote_balance: bool``,
    ``formula`` / ``math_formula``, ``citations`` / ``page_citations``,
    ``locale: str``. Rejects ``unbounded`` hooks fail-closed (§9 risk table).
    """
    if config.get("unbounded") is True or "unbounded" in (config.get("hooks") or ()):
        raise ValueError("unbounded hooks are forbidden by profile governance")
    resolved_locale = str(config.get("locale") or locale or "").strip() or None
    hooks: list[Hook] = []
    word_count = config.get("word_count")
    if isinstance(word_count, Mapping):
        if word_count.get("unbounded") is True:
            raise ValueError("unbounded word_count hook is forbidden")
        hooks.append(
            WordCountHook(
                min_units=int(word_count.get("min", 0)),
                max_units=int(word_count.get("max", word_count.get("min", 0))),
                locale=resolved_locale,
            )
        )
    banned = config.get("banned_phrases")
    if isinstance(banned, (list, tuple)) and banned:
        hooks.append(
            BannedPhrasesHook(
                phrases=tuple(str(phrase) for phrase in banned),
                locale=resolved_locale,
            )
        )
    min_paragraphs = config.get("min_paragraphs")
    if min_paragraphs is not None:
        hooks.append(
            ParagraphStructureHook(
                min_paragraphs=int(min_paragraphs),
                locale=resolved_locale,
            )
        )
    if bool(config.get("quote_balance")):
        hooks.append(QuoteBalanceHook(locale=resolved_locale))

    formula_cfg = config.get("formula") if "formula" in config else config.get("math_formula")
    if formula_cfg is True:
        hooks.append(FormulaStructureHook(locale=resolved_locale))
    elif isinstance(formula_cfg, Mapping):
        if formula_cfg.get("unbounded") is True:
            raise ValueError("unbounded formula hook is forbidden")
        req_symbols = _string_tuple(
            formula_cfg.get("required_symbols")
            if "required_symbols" in formula_cfg
            else formula_cfg.get("required")
            if "required" in formula_cfg
            else formula_cfg.get("symbols")
            if "symbols" in formula_cfg
            else formula_cfg.get("anchors")
        )
        require_delimiters = bool(formula_cfg.get("require_delimiters", True))
        raw_min_formulas = formula_cfg.get("min_formulas")
        min_formulas = (
            int(raw_min_formulas)
            if raw_min_formulas is not None
            else (1 if require_delimiters else 0)
        )
        hooks.append(
            FormulaStructureHook(
                required_symbols=req_symbols,
                require_delimiters=require_delimiters,
                min_formulas=min_formulas,
                locale=resolved_locale,
            )
        )

    citations_cfg = config.get("citations") if "citations" in config else config.get("page_citations")
    if citations_cfg is True:
        hooks.append(CitationReferenceHook(min_citations=1, locale=resolved_locale))
    elif isinstance(citations_cfg, int) and not isinstance(citations_cfg, bool):
        hooks.append(CitationReferenceHook(min_citations=citations_cfg, locale=resolved_locale))
    elif isinstance(citations_cfg, Mapping):
        if citations_cfg.get("unbounded") is True:
            raise ValueError("unbounded citations hook is forbidden")
        req_citations = _string_tuple(
            citations_cfg.get("required_citations")
            if "required_citations" in citations_cfg
            else citations_cfg.get("required")
            if "required" in citations_cfg
            else citations_cfg.get("anchors")
        )
        raw_min_cit = (
            citations_cfg.get("min_citations")
            if "min_citations" in citations_cfg
            else citations_cfg.get("min")
            if "min" in citations_cfg
            else citations_cfg.get("min_count")
        )
        min_citations = int(raw_min_cit) if raw_min_cit is not None else 1
        hooks.append(
            CitationReferenceHook(
                min_citations=min_citations,
                required_citations=req_citations,
                locale=resolved_locale,
            )
        )

    return tuple(hooks)

def run_hooks(
    hooks: tuple[Hook, ...],
    submission: str,
    *,
    locale: str | None = None,
) -> tuple[CheckResult, ...]:
    """Run every hook; hook crashes fail closed as ERROR, never crash the lane."""
    results: list[CheckResult] = []
    for hook in hooks:
        try:
            params = inspect.signature(hook.run).parameters
            if "locale" in params or any(
                p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()
            ):
                results.append(hook.run(submission, locale=locale))
            else:
                legacy_run = cast(Any, hook.run)
                results.append(cast(CheckResult, legacy_run(submission)))
        except Exception as exc:  # noqa: BLE001 - a broken hook must not crash evaluation
            logger.warning("Verification hook %r raised an error: %s", hook.name, exc)
            results.append(
                CheckResult(
                    name=hook.name,
                    status=CheckStatus.ERROR,
                    summary=f"hook crashed: {exc}",
                )
            )
    return tuple(results)
