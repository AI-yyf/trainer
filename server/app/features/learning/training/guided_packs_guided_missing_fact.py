"""guided_packs helpers: _guided_function_anchor, _guided_text, _guided_pack_label, _guided_scenario_skeleton_source, _guided_missing_fact_card, _grounded_pack_card."""

from __future__ import annotations

import re
from typing import Any

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from ....platform.text import localized_text as _localized_text
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_DEPENDENCY,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _GUIDED_SCENARIO_PACK_RESOURCE,
    _guided_fact_text,
    _localized_8,
)
from .guided_packs_scenario_cards import _guided_unique_items


def _guided_function_anchor(context: CardGenerationContext, path: str) -> str:
    source = _guided_fact_text(
        context.current_file_selection
        or context.current_file_excerpt
        or context.current_file_content,
        limit=2400,
    )
    if not source:
        return ""
    for pattern in (
        r"\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)",
        r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>",
        r"^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(",
        r"^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(",
        r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_]\w*)\s*[<(]",
    ):
        match = re.search(pattern, source, flags=re.MULTILINE)
        if match:
            symbol = match.group(1)
            return _localized_8(
                {
                    "en-US": f"function `{symbol}` in `{path}`",
                    "zh-CN": f"\u51fd\u6570`{symbol}`\u4f4d\u4e8e`{path}`",
                    "es-ES": f"función `{symbol}` en `{path}`",
                    "fr-FR": f"fonction `{symbol}` dans `{path}`",
                    "de-DE": f"Funktion `{symbol}` in `{path}`",
                    "ja-JP": f"`{path}` 内の関数 `{symbol}`",
                    "ko-KR": f"`{path}`의 함수 `{symbol}`",
                    "pt-BR": f"função `{symbol}` em `{path}`",
                },
                context.response_language,
            )
    selection_range = _guided_fact_text(context.current_file_selection_range, limit=120)
    if context.current_file_selection:
        range_label = selection_range or _localized_8(
            {
                "en-US": "range not supplied",
                "zh-CN": "\u672a\u63d0\u4f9b\u8303\u56f4",
                "es-ES": "rango no indicado",
                "fr-FR": "plage non fournie",
                "de-DE": "Bereich nicht angegeben",
                "ja-JP": "範囲未指定",
                "ko-KR": "범위가 제공되지 않음",
                "pt-BR": "intervalo não informado",
            },
            context.response_language,
        )
        return _localized_8(
            {
                "en-US": f"selected code ({range_label}) in `{path}`",
                "zh-CN": f"`{path}`\u4e2d\u7684\u9009\u4e2d\u4ee3\u7801\uff08{range_label}\uff09",
                "es-ES": f"código seleccionado ({range_label}) en `{path}`",
                "fr-FR": f"code sélectionné ({range_label}) dans `{path}`",
                "de-DE": f"ausgewählter Code ({range_label}) in `{path}`",
                "ja-JP": f"`{path}` の選択コード（{range_label}）",
                "ko-KR": f"`{path}`의 선택된 코드({range_label})",
                "pt-BR": f"código selecionado ({range_label}) em `{path}`",
            },
            context.response_language,
        )
    return _localized_8(
        {
            "en-US": f"current code in `{path}`",
            "zh-CN": f"`{path}`\u4e2d\u7684\u5f53\u524d\u4ee3\u7801",
            "es-ES": f"código actual en `{path}`",
            "fr-FR": f"code actuel dans `{path}`",
            "de-DE": f"aktueller Code in `{path}`",
            "ja-JP": f"`{path}` 内の現在のコード",
            "ko-KR": f"`{path}`의 현재 코드",
            "pt-BR": f"código atual em `{path}`",
        },
        context.response_language,
    )


def _guided_text(context: CardGenerationContext, english: str, chinese: str) -> str:
    return _localized_text(english, chinese, context.response_language)


def _guided_pack_label(pack: str, language: str | None) -> str:
    labels = {
        _GUIDED_SCENARIO_PACK_FUNCTION: ("function guidance", "\u51fd\u6570\u63d0\u793a"),
        _GUIDED_SCENARIO_PACK_DEBUG: ("debug loop", "\u8c03\u8bd5\u95ed\u73af"),
        _GUIDED_SCENARIO_PACK_REMOTE: ("remote workspace", "\u8fdc\u7a0b\u5de5\u4f5c\u533a"),
        _GUIDED_SCENARIO_PACK_RESOURCE: ("resource knowledge", "\u8d44\u6e90\u77e5\u8bc6"),
        _GUIDED_SCENARIO_PACK_DEPENDENCY: ("dependency and API mastery", "\u4f9d\u8d56\u4e0e API \u638c\u63e1"),
    }
    english, chinese = labels.get(pack, (pack.replace("_", " "), pack.replace("_", " ")))
    return _localized_text(english, chinese, language)


def _guided_scenario_skeleton_source(context: CardGenerationContext) -> str:
    return _guided_text(
        context,
        "Guided scenario skeleton",
        "\u5f15\u5bfc\u573a\u666f\u9aa8\u67b6",
    )


def _guided_missing_fact_card(
    card: TrainingCardCandidateSnapshot,
    *,
    pack: str,
    missing: str,
    missing_chinese: str,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    missing_display = _guided_text(context, missing, missing_chinese)
    label = _guided_pack_label(pack, context.response_language)
    note = _guided_text(
        context,
        f"Grounding unavailable: {missing_display}.",
        f"\u7f3a\u5c11\u53ef\u9a8c\u8bc1\u4e8b\u5b9e\uff1a{missing_display}\u3002",
    )
    return card.model_copy(
        update={
            "status": "needs_primer",
            "files_to_touch": [],
            "why_now": (
                f"{card.why_now} {note} "
                + _guided_text(
                    context,
                    "Trainer will not treat catalog examples or placeholders as workspace facts.",
                    "Trainer \u4e0d\u4f1a\u628a\u76ee\u5f55\u793a\u4f8b\u6216\u5360\u4f4d\u7b26\u5f53\u4f5c\u5de5\u4f5c\u533a\u4e8b\u5b9e\u3002",
                )
            ).strip(),
            "suggested_workspace_action": _guided_text(
                context,
                f"Provide {missing_display}; then regenerate this {label} card from those facts.",
                f"\u8bf7\u63d0\u4f9b{missing_display}\uff0c\u518d\u7528\u8fd9\u4e9b\u4e8b\u5b9e\u91cd\u65b0\u751f\u6210\u8fd9\u5f20{label}\u5361\u3002",
            ),
            "constraints": _guided_unique_items(
                card.constraints,
                [
                    note,
                    _guided_text(
                        context,
                        "Do not treat catalog paths or placeholders as current workspace facts.",
                        "\u4e0d\u8981\u628a\u76ee\u5f55\u8def\u5f84\u6216\u5360\u4f4d\u7b26\u5f53\u4f5c\u5f53\u524d\u5de5\u4f5c\u533a\u4e8b\u5b9e\u3002",
                    ),
                ],
            ),
            "learner_deliverables": [
                _guided_text(
                    context,
                    f"Provide {missing_display}.",
                    f"\u8bf7\u63d0\u4f9b{missing_display}\u3002",
                ),
                _guided_text(
                    context,
                    "Name the supplied fact that will anchor the next card.",
                    "\u8bf4\u660e\u54ea\u6761\u63d0\u4f9b\u7684\u4e8b\u5b9e\u5c06\u9501\u5b9a\u4e0b\u4e00\u5f20\u5361\u3002",
                ),
            ],
            "verification_steps": [
                _guided_text(
                    context,
                    f"Provide {missing_display}.",
                    f"\u8bf7\u63d0\u4f9b{missing_display}\u3002",
                ),
                _guided_text(
                    context,
                    "Regenerate the card only after the facts can be verified.",
                    "\u53ea\u5728\u8fd9\u4e9b\u4e8b\u5b9e\u53ef\u9a8c\u8bc1\u540e\u518d\u91cd\u65b0\u751f\u6210\u5361\u7247\u3002",
                ),
            ],
            "validation_method": _guided_text(
                context,
                f"Validate the supplied {missing_display} before attempting the exercise.",
                f"\u5f00\u59cb\u7ec3\u4e60\u524d\uff0c\u5148\u9a8c\u8bc1\u63d0\u4f9b\u7684{missing_display}\u3002",
            ),
            "success_signal": _guided_text(
                context,
                f"Verified workspace facts are available for this {label} card.",
                f"\u8fd9\u5f20{label}\u5361\u5df2\u5177\u5907\u53ef\u9a8c\u8bc1\u7684\u5de5\u4f5c\u533a\u4e8b\u5b9e\u3002",
            ),
            "return_with": _guided_text(
                context,
                f"Return with {missing_display}.",
                f"\u8bf7\u5e26\u56de{missing_display}\u3002",
            ),
            "source_chain": [
                _guided_scenario_skeleton_source(context),
                note,
            ],
        }
    )


def _grounded_pack_card(
    card: TrainingCardCandidateSnapshot,
    context: CardGenerationContext,
    *,
    files_to_touch: list[str],
    why_now_suffix: tuple[str, str],
    action: tuple[str, str],
    verification_steps: list[tuple[str, str]],
    source_chain: list[Any],
    constraints: list[tuple[str, str]] | tuple[()] = (),
    extra: dict[str, Any] | None = None,
) -> TrainingCardCandidateSnapshot:
    update: dict[str, Any] = {
        "files_to_touch": files_to_touch,
        "why_now": f"{card.why_now} {_guided_text(context, *why_now_suffix)}".strip(),
        "suggested_workspace_action": _guided_text(context, *action),
        "verification_steps": _guided_unique_items(
            card.verification_steps,
            [_guided_text(context, *step) for step in verification_steps],
        ),
        "source_chain": [
            _guided_text(context, *item) if isinstance(item, tuple) else item
            for item in source_chain
        ],
    }
    if constraints:
        update["constraints"] = _guided_unique_items(
            card.constraints,
            [_guided_text(context, *item) for item in constraints],
        )
    if extra:
        update.update(extra)
    return card.model_copy(update=update)
