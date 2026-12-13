"""guided_packs helpers: _resolve_guided_spec, _GUIDED_PACK_META, _build_guided_scenario_pack_card, _guided_context_for_pack."""

from __future__ import annotations

from typing import Any

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
    TrainingCardType,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_DEPENDENCY,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _GUIDED_SCENARIO_PACK_RESOURCE,
    _guided_fact_text,
    _guided_pack_focus,
    _guided_pack_skill,
    _resource_knowledge_evidence,
)
from .guided_packs_apply_guided_workspace import (
    _apply_guided_workspace_facts as _apply_guided_workspace_facts,
)
from .guided_packs_guided_missing_fact import _guided_text
from .guided_packs_guided_pack_fallback import _GUIDED_PACK_FALLBACK_SPECS
from .guided_packs_scenario_cards import (
    _enforce_learning_loop_contract as _enforce_learning_loop_contract,
)
from .guided_packs_scenario_cards import _ensure_practice_contract as _ensure_practice_contract
from .guided_packs_scenario_cards import _guided_fact_path as _guided_fact_path
from .guided_packs_scenario_cards import _make_guided_scenario_pack_card_from_catalog


def _resolve_guided_spec(value: Any, context: CardGenerationContext) -> Any:
    if isinstance(value, tuple) and len(value) == 2 and all(isinstance(part, str) for part in value):
        return _guided_text(context, value[0], value[1])
    if isinstance(value, list):
        return [_resolve_guided_spec(item, context) for item in value]
    if isinstance(value, dict):
        return {k: _resolve_guided_spec(v, context) for k, v in value.items()}
    return value

_GUIDED_PACK_META: dict[str, tuple[tuple[str, str], str]] = {
    _GUIDED_SCENARIO_PACK_RESOURCE: (("resource knowledge", "资料知识"), ""),
    _GUIDED_SCENARIO_PACK_DEPENDENCY: (("dependency and API mastery", "依赖与 API 掌握"), ""),
    _GUIDED_SCENARIO_PACK_REMOTE: (("VS Code remote workspace", "VS Code remote workspace"), "remote workspace boundary"),
    _GUIDED_SCENARIO_PACK_DEBUG: (("VS Code debugging", "VS Code debugging"), "debug loop design"),
    _GUIDED_SCENARIO_PACK_FUNCTION: (("function guidance", "function guidance"), "function contract recovery"),
}


def _build_guided_scenario_pack_card(
    pack: str,
    context: CardGenerationContext,
    card_type: str,
    language: str = "en-US",
    catalog: dict[str, dict[str, Any]] | None = None,
) -> TrainingCardCandidateSnapshot:
    catalog_card = _make_guided_scenario_pack_card_from_catalog(
        pack, context, card_type, language, catalog=catalog,
    )
    if catalog_card is not None:
        if card_type == "practice":
            catalog_card = catalog_card.model_copy(update={"status": "needs_primer"})
        return catalog_card

    resolved_type: TrainingCardType = "flash" if card_type == "flash" else "practice"
    pack_specs = _GUIDED_PACK_FALLBACK_SPECS.get(pack) or _GUIDED_PACK_FALLBACK_SPECS[_GUIDED_SCENARIO_PACK_FUNCTION]
    fields = _resolve_guided_spec(pack_specs[resolved_type], context)
    fields["card_type"] = resolved_type
    (focus_en, focus_zh), default_skill = _GUIDED_PACK_META.get(pack, (("function guidance", "function guidance"), ""))
    focus = _guided_pack_focus(context, _guided_text(context, focus_en, focus_zh))
    fields["focus_area"] = focus
    fields["target_skill"] = _guided_pack_skill(context, default_skill or focus)
    if pack in {_GUIDED_SCENARIO_PACK_REMOTE, _GUIDED_SCENARIO_PACK_DEBUG, _GUIDED_SCENARIO_PACK_FUNCTION}:
        key = "context" if resolved_type == "flash" else "scenario"
        fields[key] = context.context_hint or fields.get(key, "")
        fields["difficulty"] = "medium"
    return TrainingCardCandidateSnapshot(**fields)


def _guided_context_for_pack(
    pack: str,
    context: CardGenerationContext,
) -> CardGenerationContext:
    if pack == _GUIDED_SCENARIO_PACK_DEPENDENCY:
        # A free-form hint must never masquerade as dependency usage evidence.
        return context.model_copy(update={"context_hint": ""})
    if pack != _GUIDED_SCENARIO_PACK_RESOURCE:
        return context
    evidence, _, _, focus, summary = _resource_knowledge_evidence(context)
    if evidence is None or _guided_fact_text(evidence.resource_id, limit=160) != _guided_fact_text(
        context.resource_id,
        limit=160,
    ):
        focus = ""
        summary = ""
    return context.model_copy(
        update={
            # Resource focus and prose must come from the indexed evidence projection,
            # never from the client-supplied card fields.
            "focus_area": focus,
            "target_skill": focus,
            "context_hint": summary,
        }
    )
