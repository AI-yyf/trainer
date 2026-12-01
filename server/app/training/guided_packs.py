"""Card generation service with LLM-backed content generation.

Generates TrainingCardCandidateSnapshot instances from different sources:
conversation_gap, plan_requirement, resource_knowledge, practice_feedback,
dependency_mastery, review_due.

Each source method attempts LLM generation first. On failure, it falls back
to a deterministic template.
"""

from __future__ import annotations

import re
from typing import Any, cast

from ..core.models import (
    CardGenerationContext,
    DependencyUsageEvidence,
    TrainingCardCandidateSnapshot,
    TrainingCardType,
)
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_DEPENDENCY,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _GUIDED_SCENARIO_PACK_RESOURCE,
    _derive_resource_trust_state,
    _feedback_dict,
    _guided_fact_text,
    _guided_pack_focus,
    _guided_pack_skill,
    _load_guided_scenario_pack_catalog,
    _localized_8,
    _localized_string,
    _localized_string_list,
    _localized_text,
    _normalize_function_guidance_card,
    _practice_defaults,
    _resource_knowledge_evidence,
    _string_list,
)


def _ensure_practice_contract(
    card: TrainingCardCandidateSnapshot,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    """Fill the visible loop fields when an otherwise usable practice card omits them.

    Provider output is intentionally treated as a draft. A practice card is not
    routable as a learning unit until it names a try, a check, a reflection, and
    a return path. Filling only absent fields keeps successful provider output
    intact while retaining a deterministic fallback when the provider is vague.
    """
    if card.card_type != "practice":
        return card

    defaults = _practice_defaults(context, context.response_language)
    card.scenario = card.scenario or context.context_hint or defaults["problem_statement"]
    card.problem_statement = card.problem_statement or defaults["problem_statement"]
    card.suggested_workspace_action = (
        card.suggested_workspace_action or defaults["suggested_workspace_action"]
    )
    card.api_hints = card.api_hints or list(defaults["api_hints"])
    card.deliverable = card.deliverable or defaults["deliverable"]
    card.self_check = card.self_check or list(defaults["self_check"])
    card.validation_method = card.validation_method or defaults["validation_method"]
    card.grading_rubric = card.grading_rubric or list(defaults["grading_rubric"])
    card.learner_deliverables = card.learner_deliverables or list(defaults["learner_deliverables"])
    card.verification_steps = card.verification_steps or list(defaults["verification_steps"])
    card.success_signal = card.success_signal or defaults["success_signal"]
    card.stuck_recovery = card.stuck_recovery or defaults["stuck_recovery"]
    card.reflection_prompt = card.reflection_prompt or defaults["reflection_prompt"]
    card.return_with = card.return_with or defaults["return_with"]
    card.next_after_completion = card.next_after_completion or defaults["next_after_completion"]
    return card


_MULTI_SCOPE_SEPARATOR = re.compile(
    r"\s*(?:,|;|\band\b|\bthen\b|\balso\b|\u3001|\uff0c|\uff1b|\u548c|\u4ee5\u53ca|\u5e76\u4e14)\s*",
    re.IGNORECASE,
)


_UNVERIFIED_COMPLETION_CLAIM = re.compile(
    r"\b(?:master(?:ed|y)|fully\s+understood|complete(?:d|ion)?|ready\s+to\s+advance)\b|\u638c\u63e1|\u5df2\u5b8c\u6210",
    re.IGNORECASE,
)


def _single_problem_focus(*values: str) -> str:
    """Return the first explicit learning target from a potentially broad request."""
    for value in values:
        cleaned = str(value or "").strip()
        if not cleaned:
            continue
        parts = [part.strip(" .:-") for part in _MULTI_SCOPE_SEPARATOR.split(cleaned) if part.strip(" .:-")]
        return parts[0] if parts else cleaned
    return "current learning target"


def _truthful_completion_copy(topic: str, language: str | None) -> str:
    return _localized_text(
        f"This card counts only after verifiable evidence confirms one result for {topic}; it does not establish long-term retention.",
        f"\u8fd9\u5f20\u5361\u53ea\u6709\u5728\u53ef\u9a8c\u8bc1\u8bc1\u636e\u786e\u8ba4 {topic} \u7684\u4e00\u4e2a\u7ed3\u679c\u540e\u624d\u80fd\u8ba1\u5165\u5b8c\u6210\uff1b\u5b83\u4e0d\u4ee3\u8868\u957f\u671f\u638c\u63e1\u3002",
        language,
    )


def _enforce_learning_loop_contract(
    card: TrainingCardCandidateSnapshot,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    """Attach one-problem, evidence-first semantics without changing the public model.

    ``TrainingCardCandidateSnapshot`` deliberately allows extension fields. The
    metadata below is therefore backward compatible with existing consumers,
    while the visible fields continue to drive older webviews and API clients.
    """
    language = context.response_language
    original_focus = card.target_skill or card.focus_area or context.target_skill or context.focus_area
    focus = _single_problem_focus(card.target_skill, card.focus_area, context.target_skill, context.focus_area)

    if card.target_skill:
        card.target_skill = focus
    elif card.focus_area:
        card.focus_area = focus
    else:
        card.target_skill = focus

    if card.focus_area and _MULTI_SCOPE_SEPARATOR.search(card.focus_area):
        card.focus_area = focus
    if original_focus and original_focus != focus and card.title:
        card.title = card.title.replace(original_focus, focus)

    if _UNVERIFIED_COMPLETION_CLAIM.search(card.success_signal or ""):
        card.success_signal = _truthful_completion_copy(focus, language)
    if _UNVERIFIED_COMPLETION_CLAIM.search(card.next_after_completion or ""):
        card.next_after_completion = _localized_text(
            f"Return with the verification output for {focus}; decide the next step after the evidence is reviewed.",
            f"\u5e26\u7740 {focus} \u7684\u9a8c\u8bc1\u8f93\u51fa\u56de\u6765\uff0c\u5728\u5ba1\u67e5\u8bc1\u636e\u540e\u518d\u51b3\u5b9a\u4e0b\u4e00\u6b65\u3002",
            language,
        )
    feedback = dict(card.feedback)
    if _UNVERIFIED_COMPLETION_CLAIM.search(str(feedback.get("correct", ""))):
        feedback["correct"] = _localized_text(
            "The answer is a useful attempt. Verify it against the stated check before counting the card as complete.",
            "\u8fd9\u4e2a\u7b54\u6848\u662f\u4e00\u6b21\u6709\u4ef7\u503c\u7684\u5c1d\u8bd5\u3002\u5728\u5c06\u5361\u7247\u8ba1\u5165\u5b8c\u6210\u524d\uff0c\u8bf7\u5148\u6309\u58f0\u660e\u7684\u68c0\u67e5\u8fdb\u884c\u9a8c\u8bc1\u3002",
            language,
        )
        card.feedback = feedback

    learn = card.problem_statement or card.question or card.scenario
    try_step = card.suggested_workspace_action or card.deliverable
    verify = list(card.verification_steps) or ([card.validation_method] if card.validation_method else [])
    return card.model_copy(
        update={
            "learning_loop": {
                "learn": learn,
                "try": try_step,
                "verify": verify,
                "reflect": card.reflection_prompt,
                "return": card.return_with,
                "single_problem_focus": focus,
                "completion_requires_verification": True,
                "durable_mastery_claimed": False,
            },
            "single_problem_focus": focus,
            "completion_requires_verification": True,
        }
    )


def _make_guided_scenario_pack_card_from_catalog(
    pack: str,
    context: CardGenerationContext,
    card_type: str,
    language: str = "en-US",
    catalog: dict[str, dict[str, Any]] | None = None,
) -> TrainingCardCandidateSnapshot | None:
    raw_pack = (_load_guided_scenario_pack_catalog() if catalog is None else catalog).get(pack)
    if not raw_pack:
        return None

    raw_card = raw_pack.get(card_type)
    if not isinstance(raw_card, dict):
        return None

    def _fallback_pack_focus_label(pack_name: str, language_name: str) -> str:
        is_chinese = language_name == "zh-CN"
        if pack_name == _GUIDED_SCENARIO_PACK_REMOTE:
            return "VS Code 远程工作区" if is_chinese else "VS Code remote workspace"
        if pack_name == _GUIDED_SCENARIO_PACK_DEBUG:
            return "VS Code 调试闭环" if is_chinese else "VS Code debug loop"
        if pack_name == _GUIDED_SCENARIO_PACK_FUNCTION:
            return "\u51fd\u6570\u5951\u7ea6\u5224\u65ad" if is_chinese else "function contract reading"
        if pack_name == _GUIDED_SCENARIO_PACK_RESOURCE:
            return "\u8d44\u6e90\u5230\u53ef\u4fe1\u77e5\u8bc6" if is_chinese else "resource to trusted knowledge"
        if pack_name == _GUIDED_SCENARIO_PACK_DEPENDENCY:
            return "\u4f9d\u8d56\u4e0e API \u638c\u63e1" if is_chinese else "dependency and API mastery"
        return pack_name.replace("_", " ")

    current_focus = _localized_string(raw_pack.get("currentFocus"), language) or _fallback_pack_focus_label(
        pack,
        language,
    )
    target_skill = _localized_string(raw_card.get("targetSkill"), language) or current_focus
    scenario = context.context_hint or _localized_string(raw_card.get("scenario"), language)
    next_step_key = "practiceNextStep" if card_type == "practice" else "flashNextStep"

    card = TrainingCardCandidateSnapshot(
        card_type=cast(TrainingCardType, card_type),
        scenario_pack=pack,
        title=_localized_string(raw_card.get("title"), language),
        why_now=_localized_string(raw_card.get("whyNow"), language),
        focus_area=_guided_pack_focus(context, current_focus),
        target_skill=_guided_pack_skill(context, target_skill),
        scenario=scenario,
        problem_statement=_localized_string(raw_card.get("problemStatement"), language),
        suggested_workspace_action=_localized_string(
            raw_card.get("suggestedWorkspaceAction"),
            language,
        ),
        api_hints=_string_list(raw_card.get("apiHints")),
        constraints=_localized_string_list(raw_card.get("constraints"), language),
        deliverable=_localized_string(raw_card.get("deliverable"), language),
        self_check=_localized_string_list(raw_card.get("selfCheck"), language),
        validation_method=_localized_string(raw_card.get("validationMethod"), language),
        learner_deliverables=_localized_string_list(raw_card.get("learnerDeliverables"), language),
        verification_steps=_localized_string_list(raw_card.get("verificationSteps"), language),
        success_signal=_localized_string(raw_card.get("successSignal"), language),
        hint_ladder=_localized_string_list(raw_card.get("hintLadder"), language),
        common_mistakes=_localized_string_list(raw_card.get("commonMistakes"), language),
        stuck_recovery=_localized_string(raw_card.get("stuckRecovery"), language),
        reflection_prompt=_localized_string(raw_card.get("reflectionPrompt"), language),
        return_with=_localized_string(raw_card.get("returnWith"), language),
        next_after_completion=
            _localized_string(raw_pack.get(next_step_key), language)
            or _localized_string(raw_card.get("returnWith"), language),
        expected_symbols=_string_list(raw_card.get("expectedSymbols")),
        files_to_touch=_string_list(raw_card.get("filesToTouch")),
        source_chain=_localized_string_list(raw_pack.get("sourceChain"), language),
        difficulty=context.difficulty or "medium",
    )

    if pack == _GUIDED_SCENARIO_PACK_FUNCTION:
        card = _normalize_function_guidance_card(card, language)

    if card_type == "flash":
        card.knowledge_type = _localized_string(raw_card.get("knowledgeType"), language)
        card.question = _localized_string(raw_card.get("question"), language)
        card.context = context.context_hint or _localized_string(raw_card.get("context"), language)
        card.answer_mode = _localized_string(raw_card.get("answerMode"), language) or "text"
        card.expected_answer = _localized_string(raw_card.get("expectedAnswer"), language)
        card.feedback = _feedback_dict(raw_card.get("feedback"), language)

    return card


def _guided_fact_path(value: object) -> str:
    path = _guided_fact_text(value, limit=480).replace("\\", "/")
    if path.startswith("<") and path.endswith(">"):
        return ""
    return path


_DEPENDENCY_GENERIC_IDENTIFIERS = frozenset(
    {
        "api",
        "dependency",
        "dependencies",
        "library",
        "package",
        "sdk",
        "usage",
        "use",
    }
)


def _dependency_identifier_candidates(dependency: str) -> list[str]:
    candidates: list[str] = []
    seen: set[str] = set()
    for raw_identifier in re.findall(r"[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*", dependency):
        parts = [part.casefold() for part in raw_identifier.split(".")]
        if not parts or all(part in _DEPENDENCY_GENERIC_IDENTIFIERS for part in parts):
            continue
        for end in range(len(parts), 0, -1):
            candidate = ".".join(parts[:end])
            if (
                len(candidate) >= 3
                and candidate not in _DEPENDENCY_GENERIC_IDENTIFIERS
                and candidate not in seen
            ):
                candidates.append(candidate)
                seen.add(candidate)
    return candidates


def _matches_dependency_usage(dependency: str, identifier: str) -> bool:
    evidence_identifier = _guided_fact_text(identifier, limit=240).casefold().strip(".")
    if not evidence_identifier:
        return False
    return any(
        evidence_identifier == candidate
        or candidate.startswith(f"{evidence_identifier}.")
        or evidence_identifier.startswith(f"{candidate}.")
        for candidate in _dependency_identifier_candidates(dependency)
    )


def _verified_dependency_usage(
    context: CardGenerationContext,
    dependency: str,
) -> DependencyUsageEvidence | None:
    for evidence in context.dependency_usage_evidence:
        kind = _guided_fact_text(evidence.kind, limit=40).lower()
        identifier = _guided_fact_text(evidence.identifier, limit=240)
        summary = _guided_fact_text(evidence.summary, limit=320)
        path = _guided_fact_path(evidence.file_path)
        if not identifier or not summary or not _matches_dependency_usage(dependency, identifier):
            continue
        if kind in {"import", "call"} and path:
            return evidence
        if kind == "declaration" and _guided_fact_text(evidence.summary, limit=320):
            return evidence
    return None


def _guided_unique_items(*groups: list[str]) -> list[str]:
    result: list[str] = []
    seen: set[str] = set()
    for group in groups:
        for value in group:
            cleaned = _guided_fact_text(value)
            if cleaned and cleaned not in seen:
                result.append(cleaned)
                seen.add(cleaned)
    return result


def _guided_remote_name(context: CardGenerationContext) -> str:
    direct_name = _guided_fact_text(context.remote_workspace_name)
    if direct_name:
        return direct_name
    for fact in context.remote_workspace_facts:
        cleaned = _guided_fact_text(fact)
        lowered = cleaned.lower()
        for prefix in ("remote identity:", "remote_name:", "remote:"):
            if lowered.startswith(prefix):
                return cleaned[len(prefix) :].strip()
    return ""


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
    ):
        match = re.search(pattern, source)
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


def _apply_guided_workspace_facts(
    card: TrainingCardCandidateSnapshot,
    *,
    pack: str,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    if pack not in {
        _GUIDED_SCENARIO_PACK_REMOTE,
        _GUIDED_SCENARIO_PACK_DEBUG,
        _GUIDED_SCENARIO_PACK_FUNCTION,
        _GUIDED_SCENARIO_PACK_RESOURCE,
        _GUIDED_SCENARIO_PACK_DEPENDENCY,
    }:
        return card

    if pack == _GUIDED_SCENARIO_PACK_RESOURCE:
        resource_id = _guided_fact_text(context.resource_id, limit=160)
        evidence, fragment_id, source_type, knowledge_focus, source_context = _resource_knowledge_evidence(context)
        trust_state = _derive_resource_trust_state(context)
        evidence_resource_id = _guided_fact_text(evidence.resource_id if evidence is not None else "", limit=160)
        if not resource_id or evidence_resource_id != resource_id or not fragment_id or not source_type or not knowledge_focus or not source_context:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a trusted indexed resource fragment and knowledge atom",
                missing_chinese="可信已索引资料的片段与知识原子",
                context=context,
            ).model_copy(update={"trust_state": trust_state})
        if trust_state != "trusted":
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a trusted indexed resource",
                missing_chinese="一份可信且已索引的资料",
                context=context,
            ).model_copy(update={"trust_state": trust_state})
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[],
            why_now_suffix=(
                f"Coach confirmed trusted resource `{resource_id}` for `{knowledge_focus}`.",
                f"Coach 已确认可信资料`{resource_id}`可用于`{knowledge_focus}`。",
            ),
            action=(
                f"Read trusted resource `{resource_id}`, state one knowledge atom about `{knowledge_focus}`, then queue one next card.",
                f"阅读可信资料`{resource_id}`，说明一个关于`{knowledge_focus}`的知识原子，再排入一张下一步卡片。",
            ),
            verification_steps=[
                (f"Confirm that `{resource_id}` remains trusted before extracting `{knowledge_focus}`.", f"提取`{knowledge_focus}`前，确认`{resource_id}`仍处于可信状态。"),
                ("Return one knowledge atom and the next card it should create.", "带回一个知识原子及其应生成的下一张卡片。"),
            ],
            source_chain=[
                (f"Resource ID: {resource_id}", f"资料 ID：{resource_id}"),
                (f"Fragment ID: {fragment_id}", f"片段 ID：{fragment_id}"),
                (f"Source type: {source_type}", f"来源类型：{source_type}"),
                (f"Trust state: {trust_state}", f"可信状态：{trust_state}"),
                (f"Knowledge atom: {knowledge_focus}", f"知识原子：{knowledge_focus}"),
                (f"Evidence: {source_context}", f"证据：{source_context}"),
            ],
            extra={"status": "candidate", "trust_state": trust_state},
        )

    if pack == _GUIDED_SCENARIO_PACK_DEPENDENCY:
        dependency = _guided_fact_text(context.target_skill or context.focus_area, limit=240)
        usage_evidence = _verified_dependency_usage(context, dependency)
        if not dependency or usage_evidence is None:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a dependency/API name and a verified import, call, or declaration",
                missing_chinese="依赖/API 名称及已验证的导入、调用或声明",
                context=context,
            )
        evidence_path = _guided_fact_path(usage_evidence.file_path)
        evidence_kind = _guided_fact_text(usage_evidence.kind, limit=40).lower()
        evidence_identifier = _guided_fact_text(usage_evidence.identifier, limit=240)
        evidence_summary = _guided_fact_text(usage_evidence.summary, limit=320)
        context_source = (
            (f"Verified declaration: {evidence_summary}", f"已验证声明：{evidence_summary}")
            if evidence_kind == "declaration"
            else (f"Verified {evidence_kind}: {evidence_summary} in {evidence_path}", f"已验证{evidence_kind}：{evidence_summary}，位于{evidence_path}")
        )
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[evidence_path] if evidence_path else [],
            why_now_suffix=(
                f"Coach verified `{dependency}` through {evidence_kind} `{evidence_identifier}`.",
                f"Coach 通过{evidence_kind}验证了`{dependency}`（`{evidence_identifier}`）。",
            ),
            action=(
                f"Use `{dependency}` through the verified usage, then record one output before claiming mastery.",
                f"通过已验证的使用方式使用`{dependency}`，并在声称掌握前记录一个输出。",
            ),
            verification_steps=[
                (f"Exercise one real capability of `{dependency}` through the verified usage.", f"通过已验证的使用方式练习`{dependency}`的一项真实能力。"),
                ("Return one verified output, response, or assertion and one sharp edge you checked.", "带回一个已验证的输出、响应或断言，以及一个已检查的边缘条件。"),
            ],
            source_chain=[
                (f"Dependency/API: {dependency}", f"依赖/API：{dependency}"),
                context_source,
                ("Verification target: one real output", "验证目标：一个真实输出"),
            ],
            extra={"status": "candidate"},
        )

    path = _guided_fact_path(context.current_file_path)
    workspace_root = _guided_fact_path(context.workspace_root_path)

    if pack == _GUIDED_SCENARIO_PACK_FUNCTION:
        anchor = _guided_function_anchor(context, path) if path else ""
        if not anchor:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a code-file path and selected code or file content",
                missing_chinese="代码文件路径与选中代码或文件内容",
                context=context,
            )
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[path],
            why_now_suffix=(
                f"Coach supplied {anchor}; use that real code instead of a template call site.",
                f"Coach 已提供{anchor}；请使用这段真实代码，而不是模板调用点。",
            ),
            action=(
                f"Open `{path}`, inspect {anchor} with Hover or Signature Help, then state its contract before editing.",
                f"打开`{path}`，用 Hover 或 Signature Help 检查{anchor}，再在编辑前说清其 contract。",
            ),
            constraints=[(f"Keep the investigation anchored to {anchor}.", f"将调查锁定在{anchor}。")],
            verification_steps=[
                (f"Inspect {anchor} in `{path}` with editor guidance.", f"在`{path}`中用编辑器提示检查{anchor}。"),
                (f"Record the parameter and return contract supported by the current code in `{path}`.", f"记录`{path}`当前代码支持的参数和 return contract。"),
            ],
            source_chain=[
                _guided_scenario_skeleton_source(context),
                (f"Current file: {path}", f"当前文件：{path}"),
                (f"Code anchor: {anchor}", f"代码锚点：{anchor}"),
            ],
        )

    if pack == _GUIDED_SCENARIO_PACK_DEBUG:
        diagnostics = [
            item_text for item in context.current_file_diagnostics if (item_text := _guided_fact_text(item, limit=360))
        ]
        if not path or not diagnostics:
            return _guided_missing_fact_card(
                card,
                pack=pack,
                missing="a current file path and at least one diagnostic",
                missing_chinese="当前文件路径与至少一条诊断",
                context=context,
            )
        diagnostic = diagnostics[0]
        return _grounded_pack_card(
            card,
            context,
            files_to_touch=[path],
            why_now_suffix=(
                f"Coach supplied a diagnostic for `{path}`: `{diagnostic}`.",
                f"Coach 已提供`{path}`的诊断：`{diagnostic}`。",
            ),
            action=(
                f"Reproduce the diagnostic in `{path}` before editing, then pause at the first useful state boundary.",
                f"编辑前先在`{path}`中复现诊断，然后在第一个有用的状态边界暂停。",
            ),
            constraints=[(f"Keep the debug loop anchored to the reported diagnostic in `{path}`.", f"将调试闭环锁定在`{path}`中已报告的诊断。")],
            verification_steps=[
                (f"Reproduce the reported diagnostic in `{path}`: `{diagnostic}`.", f"在`{path}`中复现已报告的诊断：`{diagnostic}`。"),
                (f"Record the first verified bad state before changing `{path}`.", f"修改`{path}`前，记录第一个已验证的错误状态。"),
            ],
            source_chain=[
                _guided_scenario_skeleton_source(context),
                (f"Current file: {path}", f"当前文件：{path}"),
                (f"Diagnostic: {diagnostic}", f"诊断：{diagnostic}"),
            ],
        )

    remote_name = _guided_remote_name(context)
    boundary = workspace_root or path
    if not remote_name or not boundary:
        return _guided_missing_fact_card(
            card,
            pack=pack,
            missing="a remote identity and a current workspace path or file path",
            missing_chinese="远程身份与当前工作区路径或文件路径",
            context=context,
        )
    return _grounded_pack_card(
        card,
        context,
        files_to_touch=[path] if path else [],
        why_now_suffix=(
            f"Coach supplied remote identity `{remote_name}` and boundary `{boundary}`.",
            f"Coach 已提供远程身份`{remote_name}`和边界`{boundary}`。",
        ),
        action=(
            f"Inspect remote identity `{remote_name}` against workspace boundary `{boundary}` before making a credential decision.",
            f"在做凭据决策前，先对照远程身份`{remote_name}`与工作区边界`{boundary}`。",
        ),
        constraints=[(f"Use only the reported remote identity `{remote_name}` and boundary `{boundary}`.", f"只使用已报告的远程身份`{remote_name}`和边界`{boundary}`。")],
        verification_steps=[
            (f"Confirm remote identity `{remote_name}` for workspace boundary `{boundary}`.", f"确认工作区边界`{boundary}`对应的远程身份`{remote_name}`。"),
            (f"State the credential decision for `{remote_name}` before touching project code.", f"触碰项目代码前，说明`{remote_name}`的凭据决策。"),
        ],
        source_chain=[
            _guided_scenario_skeleton_source(context),
            (f"Remote identity: {remote_name}", f"远程身份：{remote_name}"),
            (f"Workspace boundary: {boundary}", f"工作区边界：{boundary}"),
        ],
    )



_GUIDED_PACK_FALLBACK_SPECS = {'resource_knowledge': {'practice': {'title': ('Practice: Turn a resource into trusted knowledge',
                                               '练习：把资料变成可信知识'),
                                     'status': 'needs_primer',
                                     'scenario_pack': 'resource_knowledge',
                                     'why_now': ('A resource becomes useful only when its provenance and one '
                                                 'concept are explicit.',
                                                 '只有来源和一个概念明确时，资料才能真正用于学习。'),
                                     'problem_statement': ('Extract one trusted knowledge atom and queue its '
                                                           'next card.',
                                                           '提取一个可信知识原子，并排入它的下一张卡。'),
                                     'suggested_workspace_action': ('Read the resource before extracting one '
                                                                    'precise concept.',
                                                                    '提取一个精确概念前，先阅读资料。'),
                                     'deliverable': ('One knowledge atom with provenance and one next card.',
                                                     '一个带来源的知识原子和一张下一步卡。'),
                                     'validation_method': ('Confirm the resource is trusted before using it.',
                                                           '使用前确认资料可信。')},
                        'flash': {'title': ('Flash: Resource provenance', '闪记：资料溯源'),
                                  'status': 'needs_primer',
                                  'scenario_pack': 'resource_knowledge',
                                  'why_now': ('Recall the source and concept before treating resource content as '
                                              'learned knowledge.',
                                              '在将资料内容当作已掌握知识前，先回忆来源与概念。'),
                                  'validation_method': ('Check the indexed resource and its trust state.',
                                                        '核对已索引资料及其可信状态。'),
                                  'knowledge_type': 'resource_knowledge',
                                  'question': ('What provenance and concept must a trusted resource knowledge '
                                               'atom retain?',
                                               '一个可信资料知识原子必须保留哪些来源和概念信息？'),
                                  'context': ('Tie the answer to the indexed resource, not a generic summary.',
                                              '将答案绑定到已索引资料，不要只给出泛化摘要。'),
                                  'expected_answer': ('Name the resource, its trust state, the extracted '
                                                      'concept, and the next card it supports.',
                                                      '说明资料、其可信状态、提取概念和它支持的下一张卡。')}},
 'dependency_mastery': {'practice': {'title': ('Practice: Verify one dependency/API capability',
                                               '练习：验证一项依赖/API 能力'),
                                     'status': 'needs_primer',
                                     'scenario_pack': 'dependency_mastery',
                                     'why_now': ('Mastery needs one verified output in the real API context.',
                                                 '掌握需要在真实 API 上下文中产生一个已验证输出。'),
                                     'problem_statement': ('Use one real dependency/API capability and verify '
                                                           'one output.',
                                                           '使用一项真实依赖/API 能力并验证一个输出。'),
                                     'suggested_workspace_action': ('Keep the exercise to one API call and one '
                                                                    'check.',
                                                                    '将练习限定为一次 API 调用和一次检查。'),
                                     'deliverable': ('One verified output and one safe usage note.',
                                                     '一个已验证输出和一条安全使用笔记。'),
                                     'validation_method': ('Run one focused check against the dependency/API '
                                                           'output.',
                                                           '针对依赖/API 输出运行一次聚焦检查。')},
                        'flash': {'title': ('Flash: Dependency/API safe usage', '闪记：依赖/API 安全使用'),
                                  'status': 'needs_primer',
                                  'scenario_pack': 'dependency_mastery',
                                  'why_now': ('Recall a capability, sharp edge, and safe rule before relying on '
                                              'the API.',
                                              '依赖 API 前，先回忆一项能力、一个边缘与一条安全规则。'),
                                  'validation_method': ('Check the answer against one real usage context.',
                                                        '用一个真实使用上下文核对答案。'),
                                  'knowledge_type': 'dependency_mastery',
                                  'question': ('What capability, sharp edge, and safe usage rule matter for this '
                                               'dependency/API?',
                                               '这个依赖/API 的哪项能力、边缘和安全使用规则最重要？'),
                                  'context': ('Answer from one declared dependency/API context.',
                                              '从一个已声明的依赖/API 上下文作答。'),
                                  'expected_answer': ('State one capability, one sharp edge, and one safe rule '
                                                      'tied to the real context.',
                                                      '说明一项能力、一个边缘和一条绑定真实上下文的安全规则。'),
                                  'hint_ladder': [('Start with the verified import, call, or declaration.',
                                                   '先从已验证的导入、调用或声明开始。'),
                                                  ('Name one observable output before describing an edge case.',
                                                   '先说明一个可观察输出，再描述边缘情况。')],
                                  'feedback': {'correct': ('Good. The API claim is tied to a verified use and '
                                                           'output.',
                                                           '很好。这个 API 判断已绑定到可验证的使用与输出。'),
                                               'incorrect': ('Return to the verified usage and record one '
                                                             'observable output.',
                                                             '回到已验证的使用处，记录一个可观察输出。')},
                                  'common_mistakes': [('Treating a package name or free-form hint as proof of '
                                                       'usage.',
                                                       '把包名或自由提示当作使用证据。'),
                                                      ('Claiming mastery without one checked output.',
                                                       '没有一个已检查输出就声称已掌握。')],
                                  'next_after_completion': ('Return with the verified output and one checked '
                                                            'edge case.',
                                                            '带回已验证输出和一个已检查的边缘情况。')}},
 'remote_workspace': {'practice': {'title': 'Practice: Verify the remote workspace boundary',
                                   'status': 'needs_primer',
                                   'scenario_pack': 'remote_workspace',
                                   'scenario': 'You are coaching through Remote SSH, WSL, tunnels, or a dev '
                                               'container and need one honest boundary check before deeper work.',
                                   'problem_statement': 'Prove which machine owns the workspace files, which '
                                                        'credential mode is safe, and how Trainer should explain '
                                                        'that boundary before any deeper coaching continues.',
                                   'suggested_workspace_action': 'Inspect one real workspace URI or path, then '
                                                                 'explain the safe credential mode in one '
                                                                 'sentence before touching code.',
                                   'api_hints': ['detectRemoteWorkspaceType(uri)',
                                                 'getRecommendedCredentialMode(workspaceType)',
                                                 'isCredentialModeSecureForWorkspace(mode, workspaceType)'],
                                   'constraints': ['Do not patch project files just to test the remote boundary.',
                                                   'Keep the proof to one workspace path, one credential '
                                                   'decision, and one recovery note.'],
                                   'deliverable': 'A short remote-boundary judgment with one confirmed workspace '
                                                  'path and one credential-mode decision.',
                                   'self_check': ['Can you name which host owns the workspace files?',
                                                  'Can you explain whether the API key should stay local or '
                                                  'remote here?',
                                                  'Did you verify one real path or storage boundary without '
                                                  'changing project code?'],
                                   'validation_method': 'Read the current workspace metadata, name the remote '
                                                        'type, and confirm one concrete path or credential '
                                                        'boundary.',
                                   'stuck_recovery': 'If the path story is fuzzy, stop and prove only one thing: '
                                                     'which host owns the workspace files.',
                                   'reflection_prompt': 'Which part of the remote boundary was unclear before '
                                                        'you checked a real path?',
                                   'hint_ladder': ['Start with the workspace URI or remote name.',
                                                   'Then decide whether credentials should stay local or remote.',
                                                   'Finally prove the boundary with one real path or storage '
                                                   'fact.'],
                                   'common_mistakes': ['Assuming every remote machine should store the API key '
                                                       'remotely.',
                                                       'Treating the resource sandbox like the project workspace '
                                                       'boundary.'],
                                   'learner_deliverables': ['Name the remote workspace type and the host that '
                                                            'owns the files.',
                                                            'Confirm whether the API key should stay local or '
                                                            'remote for this workspace.',
                                                            'Bring back one concrete path or setting that proves '
                                                            'the boundary.'],
                                   'verification_steps': ['Capture the current remote surface (SSH / tunnels / '
                                                          'dev container / WSL / local).',
                                                          'Confirm one resolved workspace path or mount point.',
                                                          'Explain the safe credential mode and why Trainer '
                                                          'should use it here.'],
                                   'expected_symbols': ['detectRemoteWorkspaceType',
                                                        'getRecommendedCredentialMode',
                                                        'isCredentialModeSecureForWorkspace'],
                                   'success_signal': 'You can explain the remote boundary in one sentence and '
                                                     'support it with one real path or credential fact.',
                                   'return_with': 'Return with the remote type, the confirmed path, and the '
                                                  'credential decision.',
                                   'next_after_completion': 'Return with the remote boundary proof'},
                      'flash': {'title': 'Flash: Remote workspace boundary',
                                'scenario_pack': 'remote_workspace',
                                'knowledge_type': 'engineering_concept',
                                'question': 'When should Trainer keep the API key local instead of storing it in '
                                            'the workspace for a remote VS Code session?',
                                'context': 'Use the remote workspace boundary before trusting deeper coaching.',
                                'expected_answer': 'Keep the key local with ui_proxy when the remote host is '
                                                   'shared or not fully trusted. Use workspace_secret only when '
                                                   'the remote machine and file boundary are understood and '
                                                   'trustworthy.',
                                'hint_ladder': ['Start with the workspace type: SSH, tunnels, dev container, '
                                                'WSL, or local.',
                                                'Then ask which host owns the files and secret storage.',
                                                'Only after that decide whether credentials should stay local or '
                                                'remote.'],
                                'feedback': {'correct': 'Good. You tied credential mode to trust and host '
                                                        'ownership.',
                                             'incorrect': 'Decide the host and trust boundary first, then choose '
                                                          'the credential mode.'},
                                'common_mistakes': ['Assuming every remote machine should store the API key '
                                                    'remotely.',
                                                    'Treating the resource sandbox like the project workspace '
                                                    'boundary.'],
                                'next_after_completion': 'Return with the boundary rule, then continue the '
                                                         'paired remote practice step.'}},
 'debug_loop': {'practice': {'title': 'Practice: Narrow the debug loop',
                             'status': 'needs_primer',
                             'scenario_pack': 'debug_loop',
                             'scenario': 'A file is failing and you need one minimal VS Code debug loop before '
                                         'changing more code.',
                             'problem_statement': 'Build one minimal debug loop that reproduces the issue, stops '
                                                  'where the state first changes, and returns one verified '
                                                  'finding.',
                             'suggested_workspace_action': 'Pick one failing command or file, set the first '
                                                           'useful breakpoint at the state boundary, and run the '
                                                           'smallest repro.',
                             'api_hints': ['launch.json configurations',
                                           'Conditional breakpoints and exception breakpoints',
                                           'Watch expressions or Debug Console for the first bad value'],
                             'constraints': ['Do not refactor while you still cannot reproduce the bug.',
                                             'Prefer one breakpoint and one failing path over a full debug '
                                             'tour.'],
                             'deliverable': 'A reproducible failing step plus one verified explanation of where '
                                            'the state diverges.',
                             'self_check': ['Can you reproduce the failure on demand?',
                                            'Did at least one breakpoint or exception pause at the right '
                                            'boundary?',
                                            'Can you name the first wrong value or branch, not just the final '
                                            'symptom?'],
                             'validation_method': 'Reproduce once, pause at the boundary, and record the first '
                                                  'verified bad state.',
                             'stuck_recovery': 'If every breakpoint feels noisy, move it earlier and choose the '
                                               'first state transition you can explain.',
                             'reflection_prompt': 'What did the debugger prove that logs or guesswork did not?',
                             'hint_ladder': ['Start by making the failure repeat on demand.',
                                             'Then move the breakpoint earlier until the state first changes.',
                                             'Only after that record the first wrong value or branch.'],
                             'common_mistakes': ['Changing code before the failure is reproducible.',
                                                 'Setting breakpoints after the state is already corrupted.'],
                             'learner_deliverables': ['Write down the smallest repro step.',
                                                      'Pause at the first useful breakpoint or exception '
                                                      'boundary.',
                                                      'Record the first verified wrong value, branch, or missing '
                                                      'state.'],
                             'verification_steps': ['Run the smallest failing repro.',
                                                    'Pause at the first useful breakpoint or exception.',
                                                    'Write down the first verified wrong value or branch.'],
                             'expected_symbols': ['launch.json', 'breakpoint', 'Debug Console'],
                             'success_signal': 'You can state where the bad state first appears and what '
                                               'evidence proved it.',
                             'return_with': 'Return with the repro step, the pause location, and the first wrong '
                                            'value.',
                             'next_after_completion': 'Return with the debug evidence'},
                'flash': {'title': 'Flash: Minimal debug loop',
                          'scenario_pack': 'debug_loop',
                          'knowledge_type': 'engineering_concept',
                          'question': 'What is the smallest trustworthy debug loop before you change code?',
                          'context': 'The goal is to prove where the bad state begins, not to tour the whole '
                                     'stack.',
                          'expected_answer': 'Reproduce the failure, pause at the first useful breakpoint or '
                                             'exception boundary, and record the first verified wrong value or '
                                             'branch before editing.',
                          'hint_ladder': ['Start with a failing repro you can repeat.',
                                          'Then pause where the state first changes, not where the symptom ends.',
                                          'Only after that record the first wrong value or branch.'],
                          'feedback': {'correct': 'Nice. The loop is small enough to trust.',
                                       'incorrect': 'Shrink the loop to one repro, one pause, and one verified '
                                                    'finding.'},
                          'common_mistakes': ['Changing code before the failure is reproducible.',
                                              'Putting breakpoints after the state is already corrupted.'],
                          'next_after_completion': 'Return with the debug rule, then open the paired practice '
                                                   'card in the real failure path.'}},
 'function_guidance': {'practice': {'title': 'Practice: Recover a function contract with editor guidance',
                                    'status': 'needs_primer',
                                    'scenario_pack': 'function_guidance',
                                    'scenario': 'You need to understand an unfamiliar function using hover, '
                                                'signature help, definition, and one real call site.',
                                    'problem_statement': 'Use VS Code function guidance to recover one '
                                                         "function's contract: what it expects, what it returns, "
                                                         'and which call site proves it.',
                                    'suggested_workspace_action': 'Start from one live call site, then inspect '
                                                                  'hover, signature help, and definition before '
                                                                  'editing anything.',
                                    'api_hints': ['Hover / Peek Definition',
                                                  'Signature Help (parameter hints)',
                                                  'Go to Definition / Find All References'],
                                    'constraints': ['Do not copy an implementation before you understand the '
                                                    'contract.',
                                                    'Keep the investigation to one function and one call site.'],
                                    'deliverable': 'A short function-contract note plus one learner-authored '
                                                   'change or explanation that respects it.',
                                    'self_check': ['Can you name the parameters and return shape?',
                                                   'Did you inspect at least one real caller?',
                                                   'Can you explain one common misuse before editing?'],
                                    'validation_method': 'Cross-check hover, signature help, and one real '
                                                         'reference until the contract is stable.',
                                    'stuck_recovery': 'If the signature is still vague, stop editing and inspect '
                                                      'one more real caller or type definition.',
                                    'reflection_prompt': 'Which editor hint gave the missing piece: hover, '
                                                         'signature help, definition, or references?',
                                    'hint_ladder': ['Hover is the fast summary, not the final proof.',
                                                    'Signature help is strongest when you are inside a real call '
                                                    'site.',
                                                    'Definition and references confirm what really owns the '
                                                    'contract.'],
                                    'common_mistakes': ['Treating autocomplete as a verified contract.',
                                                        'Reading the hover text without checking a real caller '
                                                        'or definition.'],
                                    'learner_deliverables': ['Open one real call site.',
                                                             'Confirm the parameter and return contract from '
                                                             'editor guidance or definition.',
                                                             'Explain one misuse or edge case before editing.'],
                                    'verification_steps': ['Check hover or signature help from a live call site.',
                                                           'Open the definition or a real caller/reference.',
                                                           'Write down the contract and one safe next edit.'],
                                    'expected_symbols': ['Hover', 'Signature Help', 'Go to Definition'],
                                    'success_signal': 'You can explain the function contract and make one small '
                                                      'safe change without guessing.',
                                    'return_with': 'Return with the function contract, one checked call site, '
                                                   'and the safe next edit.',
                                    'next_after_completion': 'Return with the function contract'},
                       'flash': {'title': 'Flash: Function guidance contract',
                                 'scenario_pack': 'function_guidance',
                                 'knowledge_type': 'engineering_concept',
                                 'question': 'What do hover, signature help, and go-to-definition each prove '
                                             'about a function?',
                                 'context': 'Use editor guidance to verify a contract before you edit a live '
                                            'call site.',
                                 'expected_answer': 'Hover gives the quick summary, signature help confirms '
                                                    'parameters at the call site, and go-to-definition plus real '
                                                    'references prove the actual implementation boundary.',
                                 'hint_ladder': ['Hover is the fast summary, not the final proof.',
                                                 'Signature help is strongest when you are inside a real call '
                                                 'site.',
                                                 'Definition and references confirm what really owns the '
                                                 'contract.'],
                                 'feedback': {'correct': 'Good. You separated quick hints from the real source '
                                                         'of truth.',
                                              'incorrect': 'Distinguish quick editor hints from the definition '
                                                           'and live call sites that prove the contract.'},
                                 'common_mistakes': ['Treating autocomplete as a verified contract.',
                                                     'Reading the hover text without checking a real caller or '
                                                     'definition.'],
                                 'next_after_completion': 'Return with the contract rule, then recover one real '
                                                          'call site in the paired practice step.'}}}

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
