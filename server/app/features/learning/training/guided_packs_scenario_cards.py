"""guided_packs helpers: _ensure_practice_contract, _MULTI_SCOPE_SEPARATOR, _UNVERIFIED_COMPLETION_CLAIM, _single_problem_focus, _truthful_completion_copy, _enforce_learning_loop_contract, _make_guided_scenario_pack_card_from_catalog, _guided_fact_path."""

from __future__ import annotations

import re
from typing import Any, cast

from ....core.models import (
    CardGenerationContext,
    DependencyUsageEvidence,
    TrainingCardCandidateSnapshot,
    TrainingCardType,
)
from ....platform.text import localized_text as _localized_text
from .card_templates import (
    _GUIDED_SCENARIO_PACK_DEBUG,
    _GUIDED_SCENARIO_PACK_DEPENDENCY,
    _GUIDED_SCENARIO_PACK_FUNCTION,
    _GUIDED_SCENARIO_PACK_REMOTE,
    _GUIDED_SCENARIO_PACK_RESOURCE,
    _feedback_dict,
    _guided_fact_text,
    _guided_pack_focus,
    _guided_pack_skill,
    _load_guided_scenario_pack_catalog,
    _localized_string,
    _localized_string_list,
    _normalize_function_guidance_card,
    _practice_defaults,
    _prefers_chinese,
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
    r"\s*(?:,|;|\bthen\b|\balso\b|\u3001|\uff0c|\uff1b)\s*",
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
        is_chinese = _prefers_chinese(language_name)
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
