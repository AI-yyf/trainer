"""Non-coding rubric item and card_config derivation wired to SubjectProfile."""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import TYPE_CHECKING, Any

from ....core.models import CardGenerationContext, TrainingCardCandidateSnapshot
from ....core.subject_taxonomy import classify_learning_subject

if TYPE_CHECKING:
    from .subject_profile import SubjectProfile

_PAPER_CUES = (
    "paper",
    "arxiv",
    "citation",
    "abstract",
    "theorem",
    "benchmark",
    "论文",
    "文献",
    "引文",
    "摘要",
)
_BACKTICK_ANCHOR_RE = re.compile(r"`([^`]+)`")
_QUOTED_ANCHOR_RE = re.compile(r"[“「『\"]([^”」』\"]{2,48})[”」』\"]")


def _hook_locale(response_language: str | None, profile: SubjectProfile) -> str:
    from ...verify.hooks import SUPPORTED_HOOK_LOCALES, normalize_hook_locale

    candidate = normalize_hook_locale(str(response_language or ""))
    if candidate in SUPPORTED_HOOK_LOCALES:
        return candidate
    default_locale = str(profile.locale_adaptation.get("default_content_locale") or "en")
    return normalize_hook_locale(default_locale)


def resolve_card_subject_family(
    context: CardGenerationContext,
    *,
    title: str = "",
    scenario: str = "",
    deliverable: str = "",
) -> str:
    """Map a card context onto a canonical SubjectProfile / VERIFIER_REGISTRY key."""
    parts = (
        context.target_skill,
        context.focus_area,
        context.context_hint,
        title,
        scenario,
        deliverable,
    )
    subject = classify_learning_subject(*parts)
    if subject.is_code:
        return "code"
    if subject.is_literature:
        return "literature"
    if subject.subtype == "derivation":
        return "math_theory"
    blob = " ".join(str(p or "").lower() for p in parts)
    if subject.subtype == "reading" and any(cue in blob for cue in _PAPER_CUES):
        return "research_paper"
    if subject.subtype == "writing":
        return "language_study"
    return "literature"


def build_non_code_card_config(
    subject_family: str,
    *,
    context: CardGenerationContext,
    required_symbols: list[str] | None = None,
) -> dict[str, Any]:
    """Build deterministic hook card_config grounded in SubjectProfile."""
    from .subject_profile import get_subject_profile

    profile = get_subject_profile(subject_family)
    config: dict[str, Any] = {
        "subject_family": subject_family,
        "profile_id": profile.id,
        "verifier_pack": profile.verifier_pack,
        "locale": _hook_locale(context.response_language, profile),
    }
    if subject_family == "math_theory":
        formula_cfg: dict[str, Any] = {"require_delimiters": False}
        clean_symbols = [str(s).strip() for s in (required_symbols or []) if str(s).strip()][:3]
        if clean_symbols:
            formula_cfg["required_symbols"] = clean_symbols
        config["formula"] = formula_cfg
        config["word_count"] = {"min": 12, "max": 2000}
    elif subject_family == "research_paper":
        config["citations"] = {"min_citations": 1}
        config["word_count"] = {"min": 15, "max": 2500}
    else:
        config["word_count"] = {"min": 15, "max": 1500}
    return config


def _extract_anchor(criterion: str, fallback: str) -> str:
    backtick = _BACKTICK_ANCHOR_RE.search(criterion)
    if backtick and backtick.group(1).strip():
        return backtick.group(1).strip()[:64]
    quoted = _QUOTED_ANCHOR_RE.search(criterion)
    if quoted and quoted.group(1).strip():
        return quoted.group(1).strip()[:64]
    cleaned = re.sub(r"[\s，。！？；：、,.!?;:()（）]+", " ", criterion).strip()
    if cleaned:
        words = cleaned.split()
        return (" ".join(words[:3]) if len(words) > 1 else cleaned)[:48]
    return fallback.strip()[:48] or "evidence"


def normalize_or_derive_rubric_items(
    raw_items: object,
    *,
    grading_rubric: list[str],
    acceptance_criteria: list[str],
    deliverable: str,
    target_skill: str,
) -> list[dict[str, Any]]:
    """Keep valid anchored LLM rubric items or derive anchored items from card criteria."""
    items: list[dict[str, Any]] = []
    if isinstance(raw_items, (list, tuple)):
        for entry in raw_items:
            if not isinstance(entry, Mapping):
                continue
            statement = str(entry.get("statement") or entry.get("text") or "").strip()
            anchor = str(entry.get("anchor") or "").strip()
            if not statement or not anchor:
                continue
            raw_criteria = entry.get("criteria")
            if isinstance(raw_criteria, (list, tuple)):
                criteria = [str(c).strip() for c in raw_criteria if str(c).strip()][:3]
            else:
                criteria = []
            items.append(
                {
                    "statement": statement,
                    "anchor": anchor,
                    **({"criteria": criteria} if criteria else {}),
                }
            )
    if items:
        return items[:5]
    fallback_anchor = str(target_skill or deliverable or "core concept").strip()[:48]
    sources = [s.strip() for s in (*acceptance_criteria, *grading_rubric) if str(s or "").strip()]
    if not sources and deliverable.strip():
        sources = [deliverable.strip()]
    for criterion in sources[:4]:
        items.append({"statement": criterion, "anchor": _extract_anchor(criterion, fallback_anchor)})
    return items


def enrich_non_code_practice_card(
    card: TrainingCardCandidateSnapshot,
    *,
    context: CardGenerationContext,
    raw_data: Mapping[str, Any] | None = None,
) -> TrainingCardCandidateSnapshot:
    """Attach SubjectProfile-grounded rubric_items and card_config to non-code practice cards."""
    if card.card_type != "practice":
        return card
    subject_family = resolve_card_subject_family(
        context,
        title=card.title,
        scenario=card.scenario,
        deliverable=card.deliverable,
    )
    if subject_family == "code":
        return card
    raw_rubric = raw_data.get("rubric_items") if isinstance(raw_data, Mapping) else None
    existing_rubric = getattr(card, "rubric_items", None)
    rubric_items = normalize_or_derive_rubric_items(
        raw_rubric if raw_rubric else existing_rubric,
        grading_rubric=list(card.grading_rubric or []),
        acceptance_criteria=list(card.acceptance_criteria or []),
        deliverable=card.deliverable,
        target_skill=card.target_skill or card.focus_area,
    )
    base_cfg = build_non_code_card_config(
        subject_family,
        context=context,
        required_symbols=list(card.expected_symbols or []),
    )
    card_cfg_attr = getattr(card, "card_config", None)
    existing_cfg = (
        dict(raw_data["card_config"])
        if isinstance(raw_data, Mapping) and isinstance(raw_data.get("card_config"), Mapping)
        else (dict(card_cfg_attr) if isinstance(card_cfg_attr, Mapping) else {})
    )
    merged_cfg = {**base_cfg, **existing_cfg, "subject_family": subject_family}
    return card.model_copy(update={"rubric_items": rubric_items, "card_config": merged_cfg})
